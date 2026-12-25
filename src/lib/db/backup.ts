// src/lib/db/backup.ts
// Exporta toda la base a un archivo JSON e importa de vuelta.
// Modelo: volcado completo + reemplazar todo.

import { query, queryBatch } from './client';
import { hoyISO } from '../format';
import { setMeta } from './meta';
import { ErrorValidacion } from '../errores';
import { marcarFotosPendientesDesde } from '../cartera';
import { SQL_RELLENAR_DETALLE_CATEGORIA } from './detalle_categoria_sql';

// Tablas ordenadas de "padres" a "hijas" (segun foreign keys).
// meta va al final: no tiene dependencias.
const TABLAS = [
	'perfil',
	'categoria',
	'subcategoria',
	'mapeo_detalle',
	'detalle_categoria',
	'tarjeta',
	'cuenta_inversion',
	'activo',
	'precio_historico',
	'gasto',
	'ingreso',
	'ingreso_fijo',
	'suscripcion',
	'suscripcion_registro',
	'ingreso_fijo_registro',
	'transaccion',
	'renta_activo',
	'inflacion',
	'cotizacion_dolar',
	'presupuesto',
	'reserva_credito',
	'snapshot',
	'liquidez',
	'mov_caja',
	'meta'
];

// ---------- SERIALIZAR (volcado completo en memoria) ----------
// Compartido por la exportacion descargable y por el auto-backup en OPFS.
export async function serializarBackup(): Promise<{ obj: any; json: string }> {
	const tablas: Record<string, any[]> = {};
	for (const t of TABLAS) {
		tablas[t] = await query(`SELECT * FROM ${t}`);
	}
	const obj = {
		app: 'rienda',
		version: 2,
		exportado_en: new Date().toISOString(),
		tablas
	};
	return { obj, json: JSON.stringify(obj, null, 2) };
}

// ---------- COMPARTIR / DESCARGAR (comun a export manual y autobackups) ----------
// Nombre .txt / MIME text/plain (no .json/application-json): Chromium bloquea
// Web Share con esa extension+MIME, los chequea por separado. El contenido
// (JSON) no cambia — leerFechasBackup ya parsea por contenido, no por
// extension. Intenta compartir desde el gesto del usuario si el navegador
// soporta compartir archivos; si no, o si falla, cae a la descarga de
// siempre. Usada por exportarDatos() (Brief 1) y por cada autobackup listado
// en /datos y por la copia de rescate de la pantalla de falla (Brief 2).
export async function compartirOdescargarTexto(contenido: string, nombreBase: string): Promise<void> {
	const nombre = `${nombreBase}.txt`;
	const blob = new Blob([contenido], { type: 'text/plain' });

	let compartido = false;
	try {
		const file = new File([blob], nombre, { type: 'text/plain' });
		if (navigator.canShare?.({ files: [file] })) {
			await navigator.share({ files: [file] });
			compartido = true;
		}
	} catch (e: any) {
		if (e?.name === 'AbortError') { compartido = true; } // el usuario cancelo el share sheet: no es error
		else console.warn('[backup] no se pudo compartir, cae a descarga:', e);
	}

	if (!compartido) {
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = nombre;
		a.click();
		URL.revokeObjectURL(url);
	}
}

// ---------- EXPORTAR ----------
export async function exportarDatos(): Promise<void> {
	const { json } = await serializarBackup();
	await compartirOdescargarTexto(json, `rienda-backup-${hoyISO()}`);
	// Registra cuando se exporto (para el recordatorio de backup), tanto por
	// share como por descarga.
	await setMeta('ultima_exportacion', new Date().toISOString());
}

// Tipo para la comparacion previa
export type FechasBackup = {
	valido: boolean;
	tieneMeta: boolean;
	edicion_finanzas: string | null;
	edicion_inversiones: string | null;
	exportado_en: string | null;
};

// ---------- LEER FECHAS DE UN BACKUP (sin importar) ----------
// Acepta un File (input) o un string JSON (auto-backups de OPFS).
export async function leerFechasBackup(src: File | string): Promise<{ backup: any; fechas: FechasBackup }> {
	const texto = typeof src === 'string' ? src : await src.text();
	let backup: any;
	try {
		backup = JSON.parse(texto);
	} catch {
		throw new ErrorValidacion('El archivo no es un JSON valido.');
	}
	if (backup?.app !== 'rienda' || !backup?.tablas) {
		throw new ErrorValidacion('El archivo no es un backup valido de Rienda.');
	}

	const metaRows: any[] = Array.isArray(backup.tablas.meta) ? backup.tablas.meta : [];
	const m: Record<string, string> = {};
	for (const r of metaRows) if (r?.clave) m[r.clave] = r.valor;

	const fechas: FechasBackup = {
		valido: true,
		tieneMeta: metaRows.length > 0,
		edicion_finanzas: m['ultima_edicion_finanzas'] ?? null,
		edicion_inversiones: m['ultima_edicion_inversiones'] ?? null,
		exportado_en: backup.exportado_en ?? null
	};

	return { backup, fechas };
}

// ---------- IMPORTAR ----------
// Acepta un backup ya parseado (de leerFechasBackup) o un File.
export async function importarDatos(fileOrBackup: File | any): Promise<void> {
	let backup: any;
	if (fileOrBackup instanceof File) {
		const texto = await fileOrBackup.text();
		try { backup = JSON.parse(texto); }
		catch { throw new ErrorValidacion('El archivo no es un JSON valido.'); }
	} else {
		backup = fileOrBackup;
	}

	if (backup?.app !== 'rienda' || !backup?.tablas) {
		throw new ErrorValidacion('El archivo no es un backup valido de Rienda.');
	}

	const tablas = backup.tablas as Record<string, any[]>;

	// Todo en UN lote atomico (un solo viaje al worker, transaccion incluida).
	// FK apagadas durante el import para tolerar backups viejos con huerfanos;
	// se reactivan siempre al final.
	const stmts: { sql: string; bind?: unknown[] }[] = [];
	for (const t of [...TABLAS].reverse()) {
		stmts.push({ sql: `DELETE FROM ${t}` }); // hijas primero
	}
	for (const t of TABLAS) {
		const filas = tablas[t];
		if (!Array.isArray(filas) || filas.length === 0) continue;
		for (const fila of filas) {
			const cols = Object.keys(fila);
			if (cols.length === 0) continue;
			const placeholders = cols.map(() => '?').join(', ');
			stmts.push({ sql: `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${placeholders})`, bind: cols.map((c) => fila[c]) });
		}
	}

	await query('PRAGMA foreign_keys=OFF');
	try {
		await queryBatch(stmts);
	} catch (err: any) {
		throw new Error('Fallo la importacion, no se modifico nada: ' + (err?.message ?? err));
	} finally {
		await query('PRAGMA foreign_keys=ON');
	}

	// Post-restauración (la base ya quedó importada; un fallo acá no debe mostrarse
	// como "falló la importación"):
	try {
		// Fecha de última copia: serializarBackup arma el JSON ANTES de que
		// exportarDatos actualice ultima_exportacion, así que la copia trae el valor
		// de la exportación ANTERIOR. Sin esto, exportar y restaurar esa misma copia
		// avisaba "hace N días que no hacés una copia". Se queda con el más reciente
		// entre lo que trae la copia y su exportado_en (ISO: compara como texto).
		const metaFilas: any[] = Array.isArray(tablas.meta) ? tablas.meta : [];
		const traida = metaFilas.find((r) => r?.clave === 'ultima_exportacion')?.valor ?? null;
		const candidatos = [traida, backup.exportado_en].filter((v): v is string => typeof v === 'string' && v.length > 0);
		if (candidatos.length) await setMeta('ultima_exportacion', candidatos.sort().pop()!);

		// Las fotos de la copia pueden no coincidir con el cálculo actual: se marca
		// recalcular desde la primera fecha con movimiento. El recálculo lo retoma la
		// app al arrancar (ver retomarFotosPendientes en cartera.ts).
		let primera: string | null = null;
		for (const t of ['transaccion', 'mov_caja', 'renta_activo']) {
			for (const fila of Array.isArray(tablas[t]) ? tablas[t] : []) {
				const f = typeof fila?.fecha === 'string' ? fila.fecha.slice(0, 10) : null;
				if (f && (primera == null || f < primera)) primera = f;
			}
		}
		if (primera) await marcarFotosPendientesDesde(primera);

		// Un backup viejo no trae detalle_categoria: se vuelve a rellenar desde los gastos.
		await queryBatch(SQL_RELLENAR_DETALLE_CATEGORIA.map((sql) => ({ sql })));
	} catch (e) {
		console.error('[backup] no se pudo completar el post-proceso de la restauración:', e);
	}
}

// ---------- RESETEAR (borrado total / "factory reset") ----------
export async function resetearBase(): Promise<void> {
	const stmts: { sql: string }[] = [...TABLAS].reverse().map((t) => ({ sql: `DELETE FROM ${t}` }));
	const seq = (await query(
		`SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'`
	)) as any[];
	if (seq.length) stmts.push({ sql: 'DELETE FROM sqlite_sequence' });
	try {
		await queryBatch(stmts);
	} catch (err: any) {
		throw new Error('Fallo el borrado, no se modifico nada: ' + (err?.message ?? err));
	}
}

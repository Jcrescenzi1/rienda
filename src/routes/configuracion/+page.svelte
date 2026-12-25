<script lang="ts">
	import { onMount } from 'svelte';
	import { query, queryBatch } from '$lib/db/client';
	import { cargarModo, type ModoPeriodo } from '$lib/periodo';
	import Guia from '$lib/Guia.svelte';

	let cargando = $state(true);
	let categorias = $state<any[]>([]);
	let tarjetas = $state<any[]>([]);
	let subcategorias = $state<any[]>([]);
	// Diccionario enriquecido: cada detalle con su subcat y las categorías
	// (de gastos reales) bajo las que aparece. Orden alfabético.
	let dicc = $state<any[]>([]);

	// Modo de período
	let modo = $state<ModoPeriodo>('sueldo');

	// Acordeón: una sección abierta a la vez. Arranca todo colapsado.
	let abierta = $state<string>('');
	function toggle(s: string) { abierta = abierta === s ? '' : s; }

	// Filtros del diccionario
	let filtroCat = $state('');   // '' = Todas (incluye huérfanos)
	let buscador = $state('');
	// Edición de fila del diccionario (detalle + categoría + subcategoría)
	let editRow = $state<string | null>(null);
	let eNombre = $state('');
	let eCat = $state('keep');   // 'keep' = sin cambios, o id de categoría
	let eSub = $state('keep');   // 'keep' = sin cambios, '' = sin asignar, o id de subcategoría
	let eVerTodas = $state(false);
	let catRef = $state<number | null>(null);          // categoría que filtra el desplegable de subcategorías
	let subsUsadas = $state<Set<number>>(new Set());   // subcategorías usadas en gastos de catRef
	// Fusión de detalles
	let fusAbierta = $state(false);
	let fOrigen = $state('');
	let fDestino = $state('');
	let fConfirm = $state('');
	let fPrev = $state<any>(null);

	// Alta de categoría
	let nuevaCat = $state('');
	// Alta de subcategoría
	let nuevaSub = $state('');
	// Alta de tarjeta
	let ntNombre = $state('');
	let ntProveedor = $state('Visa');
	let ntTipo = $state<'credito' | 'debito'>('credito');

	// Edición inline
	let editCatId = $state<number | null>(null);
	let editCatNombre = $state('');
	let editTarId = $state<number | null>(null);
	let editTarNombre = $state('');
	let editTarProveedor = $state('Visa');
	let editSubId = $state<number | null>(null);
	let editSubNombre = $state('');

	let msg = $state('');
	let msgErr = $state(false);

	const explicacionModo: Record<ModoPeriodo, string> = {
		sueldo: 'Cada período arranca el día que cobrás tu sueldo. Ideal si tenés un ingreso principal fijo.',
		calendario: 'Cada período es un mes corrido (del 1 al último día). Ideal si tus ingresos varían o no tenés un sueldo fijo.'
	};

	async function cargar() {
		modo = await cargarModo();

		categorias = (await query(`
			SELECT c.id, c.nombre, c.es_ahorro,
				(SELECT COUNT(*) FROM gasto g WHERE g.categoria_id = c.id)
				+ (SELECT COUNT(*) FROM suscripcion s WHERE s.categoria_id = c.id)
				+ (SELECT COUNT(*) FROM detalle_categoria dc WHERE dc.categoria_id = c.id) AS usos
			FROM categoria c WHERE c.perfil_id=1 ORDER BY c.nombre
		`)) as any[];

		tarjetas = (await query(`
			SELECT t.id, t.nombre, t.proveedor, t.tipo,
				(SELECT COUNT(*) FROM gasto g WHERE g.tarjeta_id = t.id)
				+ (SELECT COUNT(*) FROM suscripcion s WHERE s.tarjeta_id = t.id) AS usos
			FROM tarjeta t WHERE t.perfil_id=1 ORDER BY t.nombre
		`)) as any[];

		subcategorias = (await query(`
			SELECT sc.id, sc.nombre, sc.es_meta_ahorro,
				(SELECT COUNT(*) FROM mapeo_detalle m WHERE m.subcategoria_id = sc.id)
				+ (SELECT COUNT(*) FROM gasto g WHERE g.subcategoria_id = sc.id) AS usos
			FROM subcategoria sc WHERE sc.perfil_id=1 ORDER BY sc.nombre
		`)) as any[];

		// Diccionario: se FILTRA por categoría usando los gastos reales (no se
		// agrupa: un detalle puede aparecer bajo varias categorías). Los detalles
		// mapeados sin gasto asociado (huérfanos) entran solo en "Todas".
		const dg = (await query(
			"SELECT detalle, categoria_id, COUNT(*) AS n FROM gasto WHERE perfil_id=1 AND detalle IS NOT NULL AND detalle <> '' GROUP BY detalle, categoria_id"
		)) as any[];
		const mp = (await query('SELECT detalle, subcategoria_id FROM mapeo_detalle WHERE perfil_id=1')) as any[];
		// Subcategoría PROPIA de los gastos (Excel / gastos fijos la guardan en el gasto y gana sobre el diccionario).
		const sg = (await query(
			"SELECT detalle, subcategoria_id, COUNT(*) AS n FROM gasto WHERE perfil_id=1 AND detalle IS NOT NULL AND detalle <> '' AND subcategoria_id IS NOT NULL GROUP BY detalle, subcategoria_id"
		)) as any[];
		const subsGasto = new Map<string, Record<number, number>>();
		for (const r of sg) {
			if (!subsGasto.has(r.detalle)) subsGasto.set(r.detalle, {});
			subsGasto.get(r.detalle)![r.subcategoria_id] = r.n;
		}
		const susN = new Map<string, number>(
			((await query("SELECT detalle, COUNT(*) AS n FROM suscripcion WHERE perfil_id=1 AND detalle IS NOT NULL GROUP BY detalle")) as any[]).map((r): [string, number] => [r.detalle, r.n])
		);
		const by = new Map<string, { detalle: string; subcategoria_id: number | null; cats: Set<number>; catsN: Record<number, number>; catLink: number | null }>();
		for (const r of dg) {
			if (!by.has(r.detalle)) by.set(r.detalle, { detalle: r.detalle, subcategoria_id: null, cats: new Set(), catsN: {}, catLink: null });
			by.get(r.detalle)!.cats.add(r.categoria_id);
			by.get(r.detalle)!.catsN[r.categoria_id] = r.n;
		}
		for (const r of mp) {
			if (!by.has(r.detalle)) by.set(r.detalle, { detalle: r.detalle, subcategoria_id: null, cats: new Set(), catsN: {}, catLink: null });
			by.get(r.detalle)!.subcategoria_id = r.subcategoria_id;
		}
		// Categoría guardada del detalle (detalle_categoria). Si el detalle no tiene gastos,
		// es la única fuente de su categoría.
		const lk = (await query('SELECT detalle, categoria_id FROM detalle_categoria WHERE perfil_id=1')) as any[];
		for (const r of lk) {
			if (!by.has(r.detalle)) by.set(r.detalle, { detalle: r.detalle, subcategoria_id: null, cats: new Set(), catsN: {}, catLink: null });
			const e = by.get(r.detalle)!;
			e.catLink = r.categoria_id;
			if (e.cats.size === 0) e.cats.add(r.categoria_id);
		}
		dicc = [...by.values()]
			.map((d) => ({
				detalle: d.detalle, subcategoria_id: d.subcategoria_id, cats: [...d.cats], catsN: d.catsN, catLink: d.catLink,
				usos: Object.values(d.catsN).reduce((t, n) => t + n, 0) + (susN.get(d.detalle) ?? 0),
				subsGasto: subsGasto.get(d.detalle) ?? {},
				// "varias": algún gasto trae una subcategoría distinta a la del diccionario
				subVarias: Object.keys(subsGasto.get(d.detalle) ?? {}).some((k) => Number(k) !== d.subcategoria_id)
			}))
			.sort((a, b) => a.detalle.localeCompare(b.detalle, 'es', { sensitivity: 'base' }));

		cargando = false;
	}
	onMount(cargar);

	// Vista filtrada del diccionario (categoría + buscador).
	let diccFiltrado = $derived.by(() => {
		const q = buscador.trim().toLowerCase();
		let arr = dicc;
		if (filtroCat !== '') {
			const cid = Number(filtroCat);
			arr = arr.filter((d) => d.cats.includes(cid));
		}
		if (q) arr = arr.filter((d) => d.detalle.toLowerCase().includes(q));
		return arr;
	});

	function subNombre(id: number | null): string {
		if (id == null) return '— sin subcategoría —';
		return subcategorias.find((s) => s.id === id)?.nombre ?? '?';
	}

	function flash(t: string, isErr = false, ms = 3000) { msg = t; msgErr = isErr; setTimeout(() => (msg = ''), ms); }
	function esUnique(e: any) { return e?.message?.includes('UNIQUE'); }
	// Error técnico: nunca el mensaje crudo en pantalla (Brief H / B3) — detalle a consola.
	function flashError(e: any) { console.error(e); flash('Ocurrió un error. Contactá al administrador.', true); }

	// ===== Modo de período =====
	async function cambiarModo(nuevo: ModoPeriodo) {
		if (nuevo === modo) return;
		if (!confirm('Cambiar el modo recalcula cómo se agrupan tus gastos e ingresos por período. ¿Continuar?')) return;
		try {
			await query('UPDATE perfil SET modo_periodo=? WHERE id=1', [nuevo]);
			location.reload();
		} catch (e: any) { flashError(e); }
	}

	// ===== Categorías =====
	async function crearCat() {
		const n = nuevaCat.trim(); if (!n) return;
		try { await query('INSERT INTO categoria (perfil_id, nombre) VALUES (1, ?)', [n]); nuevaCat=''; await cargar(); flash('Categoría creada ✅'); }
		catch (e:any) { if (esUnique(e)) flash('Ya existe esa categoría.'); else flashError(e); }
	}
	function abrirEditCat(c:any){ editCatId=c.id; editCatNombre=c.nombre; }
	async function guardarCat(){
		const n=editCatNombre.trim(); if(editCatId==null||!n){editCatId=null;return;}
		try { await query('UPDATE categoria SET nombre=? WHERE id=? AND perfil_id=1',[n,editCatId]); editCatId=null; await cargar(); flash('Categoría renombrada ✅'); }
		catch(e:any){ if (esUnique(e)) flash('Ya existe esa categoría.'); else flashError(e); }
	}
	async function borrarCat(c:any){
		if(c.es_ahorro){ alert('No se puede eliminar — es tu categoría de ahorro. Registrá acá cualquier plata que apartes del gasto (dólares, plazo fijo, colchón, etc.).'); return; }
		if(c.usos>0){ alert(`No se puede eliminar "${c.nombre}": tiene ${c.usos} gasto(s) asociado(s).`); return; }
		if(!confirm(`¿Eliminar la categoría "${c.nombre}"?`)) return;
		try { await query('DELETE FROM categoria WHERE id=? AND perfil_id=1',[c.id]); await cargar(); flash('Categoría eliminada ✅'); }
		catch(e:any){ flashError(e); }
	}

	// ===== Subcategorías =====
	async function crearSub() {
		const n = nuevaSub.trim(); if (!n) return;
		try { await query('INSERT INTO subcategoria (perfil_id, nombre) VALUES (1, ?)', [n]); nuevaSub=''; await cargar(); flash('Subcategoría creada ✅'); }
		catch (e:any) { if (esUnique(e)) flash('Ya existe esa subcategoría.'); else flashError(e); }
	}
	function abrirEditSub(s:any){ editSubId=s.id; editSubNombre=s.nombre; }
	async function guardarSub(){
		const n=editSubNombre.trim(); if(editSubId==null||!n){editSubId=null;return;}
		try { await query('UPDATE subcategoria SET nombre=? WHERE id=? AND perfil_id=1',[n,editSubId]); editSubId=null; await cargar(); flash('Subcategoría renombrada ✅'); }
		catch(e:any){ if (esUnique(e)) flash('Ya existe esa subcategoría.'); else flashError(e); }
	}
	async function borrarSub(s:any){
		if(s.es_meta_ahorro){ alert('No se puede eliminar — es tu subcategoría de meta de ahorro, vinculada a Capacidad de ahorro.'); return; }
		if(s.usos>0){ alert(`No se puede eliminar "${s.nombre}": está usada en ${s.usos} regla(s)/gasto(s).`); return; }
		if(!confirm(`¿Eliminar la subcategoría "${s.nombre}"?`)) return;
		try {
			await query('DELETE FROM presupuesto WHERE subcategoria_id=? AND perfil_id=1',[s.id]);
			await query("DELETE FROM meta WHERE clave='susc_subcat_id' AND valor=?",[String(s.id)]);
			await query('DELETE FROM subcategoria WHERE id=? AND perfil_id=1',[s.id]);
			await cargar(); flash('Subcategoría eliminada ✅');
		}
		catch(e:any){ flashError(e); }
	}

	// ===== Tarjetas =====
	async function crearTar() {
		const n = ntNombre.trim(); if (!n) return;
		try { await query('INSERT INTO tarjeta (perfil_id, nombre, proveedor, tipo) VALUES (1, ?, ?, ?)', [n, ntProveedor, ntTipo]); ntNombre=''; await cargar(); flash('Tarjeta creada ✅'); }
		catch (e:any) { if (esUnique(e)) flash('Ya existe esa tarjeta.'); else flashError(e); }
	}
	function abrirEditTar(t:any){ editTarId=t.id; editTarNombre=t.nombre; editTarProveedor=t.proveedor ?? 'Visa'; }
	async function guardarTar(){
		const n=editTarNombre.trim(); if(editTarId==null||!n){editTarId=null;return;}
		try { await query('UPDATE tarjeta SET nombre=?, proveedor=? WHERE id=? AND perfil_id=1',[n,editTarProveedor,editTarId]); editTarId=null; await cargar(); flash('Tarjeta actualizada ✅'); }
		catch(e:any){ if (esUnique(e)) flash('Ya existe esa tarjeta.'); else flashError(e); }
	}
	async function borrarTar(t:any){
		if(t.usos>0){ alert(`No se puede eliminar "${t.nombre}": tiene ${t.usos} registro(s) asociado(s).`); return; }
		if(!confirm(`¿Eliminar la tarjeta "${t.nombre}"?`)) return;
		try { await query('DELETE FROM tarjeta WHERE id=? AND perfil_id=1',[t.id]); await cargar(); flash('Tarjeta eliminada ✅'); }
		catch(e:any){ flashError(e); }
	}

	// ===== Diccionario: edición de fila y fusión =====
	// Comparación de nombres de detalle: sin mayúsculas, tildes ni espacios sobrantes.
	const normDet = (t: string) => t.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
	const catNombre = (id: number) => categorias.find((c) => c.id === id)?.nombre ?? '?';
	const fmtMonto = (n: number) => Math.round(n).toLocaleString('es-AR');

	function textoCats(d: any): string {
		if (!d.cats.length) return '—';
		if (d.cats.length === 1) return catNombre(d.cats[0]);
		return 'varias';
	}
	function detalleCats(d: any): string {
		return d.cats.map((c: number) => `${catNombre(c)} (${d.catsN?.[c] ?? 0})`).join(', ');
	}

	function detalleSubs(d: any): string {
		const partes = Object.entries(d.subsGasto ?? {}).map(([k, n]) => `${subNombre(Number(k))} (${n})`);
		return `Diccionario: ${subNombre(d.subcategoria_id)}. Gastos con subcategoría propia: ${partes.join(', ')}.`;
	}

	async function cargarSubsUsadas(cid: number | null) {
		catRef = cid;
		if (cid == null) { subsUsadas = new Set(); return; }
		const r = (await query(
			`SELECT DISTINCT COALESCE(g.subcategoria_id, m.subcategoria_id) AS scid
			 FROM gasto g LEFT JOIN mapeo_detalle m ON m.perfil_id = g.perfil_id AND m.detalle = g.detalle
			 WHERE g.perfil_id=1 AND g.categoria_id=?`, [cid])) as any[];
		subsUsadas = new Set(r.map((x) => x.scid).filter((x) => x != null));
	}
	let subsOpciones = $derived(eVerTodas || catRef == null ? subcategorias : subcategorias.filter((s) => subsUsadas.has(s.id)));

	async function abrirEdicion(d: any) {
		editRow = d.detalle; eNombre = d.detalle; eCat = 'keep'; eSub = 'keep'; eVerTodas = false;
		await cargarSubsUsadas(d.cats.length === 1 ? d.cats[0] : null);
	}
	async function onCambioCat() {
		eSub = 'keep';
		await cargarSubsUsadas(eCat === 'keep' ? null : Number(eCat));
	}

	async function guardarFila(d: any) {
		const viejo: string = d.detalle;
		const nuevo = eNombre.trim();
		if (!nuevo) { flash('El detalle no puede quedar vacío.', true); return; }
		const renombra = nuevo !== viejo;
		const cambiaCat = eCat !== 'keep';
		const cambiaSub = eSub !== 'keep';
		if (!renombra && !cambiaCat && !cambiaSub) { editRow = null; return; }
		try {
			if (renombra) {
				const ex = (await query(
					`SELECT detalle FROM gasto WHERE perfil_id=1 AND detalle IS NOT NULL
					 UNION SELECT detalle FROM mapeo_detalle WHERE perfil_id=1
					 UNION SELECT detalle FROM detalle_categoria WHERE perfil_id=1
					 UNION SELECT detalle FROM suscripcion WHERE perfil_id=1 AND detalle IS NOT NULL`)) as any[];
				if (ex.some((r) => r.detalle !== viejo && normDet(r.detalle) === normDet(nuevo))) {
					flash(`"${nuevo}" ya existe. Elegí otro nombre (para unirlos usá Fusionar).`, true);
					return;
				}
			}
			const g = (await query(
				'SELECT categoria_id, moneda, COUNT(*) AS n, SUM(monto) AS s FROM gasto WHERE perfil_id=1 AND detalle=? GROUP BY categoria_id, moneda', [viejo])) as any[];
			const nG = g.reduce((t, r) => t + r.n, 0);
			const nS = Number(((await query('SELECT COUNT(*) AS n FROM suscripcion WHERE perfil_id=1 AND detalle=?', [viejo])) as any[])[0]?.n ?? 0);
			// Solo se mueve lo que NO está ya en la categoría destino.
			const tgt = cambiaCat ? Number(eCat) : -1;
			const gMove = g.filter((r) => r.categoria_id !== tgt);
			const nMove = gMove.reduce((t, r) => t + r.n, 0);
			const nMoveS = cambiaCat
				? Number(((await query('SELECT COUNT(*) AS n FROM suscripcion WHERE perfil_id=1 AND detalle=? AND categoria_id<>?', [viejo, tgt])) as any[])[0]?.n ?? 0)
				: 0;
			const muevoCat = cambiaCat && nMove + nMoveS > 0;
			// Cambia la categoría guardada del detalle aunque no haya gastos que mover.
			const catEfectiva = cambiaCat && (muevoCat || tgt !== d.catLink);
			const origenes = d.cats.filter((c: number) => c !== tgt).map((c: number) => `${catNombre(c)} (${d.catsN?.[c] ?? 0})`).join(', ');
			if (cambiaCat && !catEfectiva && !renombra && !cambiaSub) {
				editRow = null;
				flash(`"${viejo}" ya está en ${catNombre(tgt)}.`);
				return;
			}
			const totales = ['ARS', 'USD'].map((m) => {
				const t = gMove.filter((r) => r.moneda === m).reduce((a, r) => a + r.s, 0);
				return t > 0 ? `${m === 'USD' ? 'USD ' : '$'}${fmtMonto(t)}` : '';
			}).filter(Boolean).join(' + ');

			const lineas: string[] = [];
			if (renombra) lineas.push(`Renombrar "${viejo}" a "${nuevo}": ${nG} gasto(s) y ${nS} gasto(s) fijo(s).`);
			if (muevoCat) {
				lineas.push(`Categoría → ${catNombre(tgt)}: se mueven ${nMove} de ${nG} gasto(s)${totales ? ' por ' + totales : ''} y ${nMoveS} fijo(s).`);
				lineas.push(`Salen de: ${origenes}.`);
			} else if (catEfectiva) {
				lineas.push(`Categoría del detalle → ${catNombre(tgt)} (no hay gastos para mover).`);
			}
			if (cambiaSub) lineas.push(`Subcategoría: ${subNombre(d.subcategoria_id)} → ${eSub === '' ? 'sin asignar' : subNombre(Number(eSub))}.`);
			lineas.push('', '¿Confirmás?');
			if (!confirm(lineas.join('\n'))) return;

			const st: { sql: string; bind: unknown[] }[] = [];
			if (renombra) {
				st.push({ sql: 'UPDATE gasto SET detalle=? WHERE perfil_id=1 AND detalle=?', bind: [nuevo, viejo] });
				st.push({ sql: 'UPDATE suscripcion SET detalle=? WHERE perfil_id=1 AND detalle=?', bind: [nuevo, viejo] });
				st.push({ sql: 'UPDATE mapeo_detalle SET detalle=? WHERE perfil_id=1 AND detalle=?', bind: [nuevo, viejo] });
				st.push({ sql: 'UPDATE detalle_categoria SET detalle=? WHERE perfil_id=1 AND detalle=?', bind: [nuevo, viejo] });
			}
			if (catEfectiva) {
				if (muevoCat) {
					st.push({ sql: 'UPDATE gasto SET categoria_id=? WHERE perfil_id=1 AND detalle=? AND categoria_id<>?', bind: [tgt, nuevo, tgt] });
					st.push({ sql: 'UPDATE suscripcion SET categoria_id=? WHERE perfil_id=1 AND detalle=? AND categoria_id<>?', bind: [tgt, nuevo, tgt] });
				}
				st.push({ sql: 'INSERT INTO detalle_categoria (perfil_id, detalle, categoria_id) VALUES (1, ?, ?) ON CONFLICT(perfil_id, detalle) DO UPDATE SET categoria_id=excluded.categoria_id', bind: [nuevo, tgt] });
			}
			if (cambiaSub) {
				if (eSub === '') {
					st.push({ sql: 'DELETE FROM mapeo_detalle WHERE perfil_id=1 AND detalle=?', bind: [nuevo] });
					st.push({ sql: 'UPDATE gasto SET subcategoria_id=NULL WHERE perfil_id=1 AND detalle=?', bind: [nuevo] });
				} else {
					st.push({ sql: 'INSERT INTO mapeo_detalle (perfil_id, detalle, subcategoria_id) VALUES (1, ?, ?) ON CONFLICT(perfil_id, detalle) DO UPDATE SET subcategoria_id=excluded.subcategoria_id', bind: [nuevo, Number(eSub)] });
					st.push({ sql: 'UPDATE gasto SET subcategoria_id=? WHERE perfil_id=1 AND detalle=?', bind: [Number(eSub), nuevo] });
				}
			}
			await queryBatch(st);
			editRow = null;
			await cargar();
			flash(muevoCat ? `Listo: ${nMove} gasto(s) pasaron de ${origenes} a ${catNombre(tgt)}.` : 'Detalle actualizado ✅', false, muevoCat ? 8000 : 3000);
		} catch (e: any) { flashError(e); }
	}

	// Eliminar un detalle: solo si no tiene gastos ni gastos fijos asociados (misma regla que categorías y subcategorías).
	async function borrarDetalle(d: any) {
		if (d.usos > 0) { alert(`No se puede eliminar "${d.detalle}": tiene ${d.usos} gasto(s) asociado(s).`); return; }
		if (!confirm(`¿Eliminar el detalle "${d.detalle}" del diccionario?`)) return;
		try {
			// Re-chequeo contra la base por si cambió desde que se cargó la lista.
			const g = Number(((await query('SELECT COUNT(*) AS n FROM gasto WHERE perfil_id=1 AND detalle=?', [d.detalle])) as any[])[0]?.n ?? 0);
			const f = Number(((await query('SELECT COUNT(*) AS n FROM suscripcion WHERE perfil_id=1 AND detalle=?', [d.detalle])) as any[])[0]?.n ?? 0);
			if (g + f > 0) { await cargar(); alert(`No se puede eliminar "${d.detalle}": tiene ${g + f} gasto(s) asociado(s).`); return; }
			await queryBatch([
				{ sql: 'DELETE FROM mapeo_detalle WHERE perfil_id=1 AND detalle=?', bind: [d.detalle] },
				{ sql: 'DELETE FROM detalle_categoria WHERE perfil_id=1 AND detalle=?', bind: [d.detalle] }
			]);
			await cargar(); flash('Detalle eliminado ✅');
		} catch (e: any) { flashError(e); }
	}

	// ----- Fusionar dos detalles (origen se absorbe en destino; gana la categoría y subcategoría del destino) -----
	function abrirFusion() { fusAbierta = !fusAbierta; fOrigen = ''; fDestino = ''; fConfirm = ''; fPrev = null; }
	async function calcFusion() {
		fConfirm = '';
		if (!fOrigen || !fDestino) { fPrev = null; return; }
		if (fOrigen === fDestino) { fPrev = { error: 'Elegí dos detalles distintos.' }; return; }
		const o = dicc.find((x) => x.detalle === fOrigen);
		const t = dicc.find((x) => x.detalle === fDestino);
		if (!o || !t) { fPrev = null; return; }
		if (t.cats.length === 0) { fPrev = { error: `"${fDestino}" no tiene gastos, así que no tiene categoría. Elegí otro destino.` }; return; }
		if (t.cats.length > 1) { fPrev = { error: `"${fDestino}" está en varias categorías (${detalleCats(t)}). Unificalo primero con Editar.` }; return; }
		const g = (await query(
			'SELECT moneda, COUNT(*) AS n, SUM(monto) AS s FROM gasto WHERE perfil_id=1 AND detalle=? GROUP BY moneda', [fOrigen])) as any[];
		const nS = Number(((await query('SELECT COUNT(*) AS n FROM suscripcion WHERE perfil_id=1 AND detalle=?', [fOrigen])) as any[])[0]?.n ?? 0);
		const nG = g.reduce((a, r) => a + r.n, 0);
		const totales = g.filter((r) => r.s > 0).map((r) => `${r.moneda === 'USD' ? 'USD ' : '$'}${fmtMonto(r.s)}`).join(' + ');
		fPrev = {
			error: null, nG, nS, totales,
			origen: `${o.detalle} (${textoCats(o) === 'varias' ? detalleCats(o) : textoCats(o)} › ${subNombre(o.subcategoria_id)})`,
			destino: `${t.detalle} (${catNombre(t.cats[0])} › ${subNombre(t.subcategoria_id)})`,
			destCat: t.cats[0], destSub: t.subcategoria_id
		};
	}
	async function fusionar() {
		if (!fPrev || fPrev.error) return;
		if (normDet(fConfirm) !== normDet(fDestino)) return;
		const o = fOrigen, t = fDestino;
		try {
			await queryBatch([
				{ sql: 'UPDATE gasto SET detalle=?, categoria_id=?, subcategoria_id=? WHERE perfil_id=1 AND detalle=?', bind: [t, fPrev.destCat, fPrev.destSub, o] },
				{ sql: 'UPDATE suscripcion SET detalle=?, categoria_id=? WHERE perfil_id=1 AND detalle=?', bind: [t, fPrev.destCat, o] },
				{ sql: 'DELETE FROM mapeo_detalle WHERE perfil_id=1 AND detalle=?', bind: [o] },
				{ sql: 'DELETE FROM detalle_categoria WHERE perfil_id=1 AND detalle=?', bind: [o] },
				{ sql: 'INSERT INTO detalle_categoria (perfil_id, detalle, categoria_id) VALUES (1, ?, ?) ON CONFLICT(perfil_id, detalle) DO UPDATE SET categoria_id=excluded.categoria_id', bind: [t, fPrev.destCat] }
			]);
			const n = fPrev.nG;
			fusAbierta = false; fOrigen = ''; fDestino = ''; fConfirm = ''; fPrev = null;
			await cargar();
			flash(`Fusionado: ${n} gasto(s) de "${o}" pasaron a "${t}".`, false, 8000);
		} catch (e: any) { flashError(e); }
	}
</script>

<div class="titulo-guia">
	<h1>Configuración</h1>
	<Guia
		clave="configuracion"
		para="Definir cómo se clasifica todo lo que cargás."
		uso="Administrá categorías, tarjetas y el diccionario que conecta cada detalle con su subcategoría. Ojo: cambiar el diccionario reclasifica todo tu historial de una."
	/>
</div>

{#if msg}<p class="msg" class:err={msgErr}>{#if msgErr}<span class="err-x">✗</span> {/if}{msg}</p>{/if}

{#if cargando}
	<p>Cargando…</p>
{:else}
	<h2>Modo de período</h2>
	<p class="sub">Define cómo se agrupan tus gastos e ingresos. Cambiarlo recalcula todo (no borra datos).</p>
	<div class="modo-btns">
		<button type="button" class:activo={modo === 'sueldo'} onclick={() => cambiarModo('sueldo')}>Por mi sueldo</button>
		<button type="button" class:activo={modo === 'calendario'} onclick={() => cambiarModo('calendario')}>Por mes calendario</button>
	</div>
	<p class="modo-exp">{explicacionModo[modo]}</p>

	<section class="acc">
		<button class="acc-h" onclick={() => toggle('tarjetas')}>
			<span class="flecha">{abierta === 'tarjetas' ? '▾' : '▸'}</span> Edición de Tarjetas
		</button>
		{#if abierta === 'tarjetas'}
			<div class="acc-body">
				<div class="alta">
					<input bind:value={ntNombre} placeholder="Nombre de la tarjeta" onkeydown={(e) => e.key === 'Enter' && crearTar()} />
					<select bind:value={ntProveedor}><option>Visa</option><option>Mastercard</option><option>Amex</option></select>
					<select bind:value={ntTipo}><option value="credito">Crédito</option><option value="debito">Débito</option></select>
					<button class="btn btn-primary" onclick={crearTar}>+ Agregar</button>
				</div>
				<div class="tabla-scroll">
				<table>
					<thead><tr><th>Nombre</th><th>Proveedor</th><th>Tipo</th><th class="num">Usos</th><th></th></tr></thead>
					<tbody>
						{#each tarjetas as t (t.id)}
							<tr>
								<td>
									{#if editTarId === t.id}
										<input class="edit" bind:value={editTarNombre} onkeydown={(e) => e.key === 'Enter' && guardarTar()} />
										<button aria-label="Guardar" class="okp" onclick={guardarTar}>✓</button>
										<button aria-label="Cancelar" class="cancp" onclick={() => (editTarId = null)}>✕</button>
									{:else}{t.nombre}{/if}
								</td>
								<td>
									{#if editTarId === t.id}
										<select class="edit" bind:value={editTarProveedor}><option>Visa</option><option>Mastercard</option><option>Amex</option></select>
									{:else}{t.proveedor ?? '—'}{/if}
								</td>
								<td>{t.tipo === 'credito' ? 'Crédito' : 'Débito'}</td>
								<td class="num">{t.usos}</td>
								<td class="acciones">
									{#if editTarId !== t.id}
										<button aria-label="Editar" class="lapiz" onclick={() => abrirEditTar(t)} title="Renombrar">✏</button>
										<button aria-label="Eliminar" class="del" class:off={t.usos > 0} onclick={() => borrarTar(t)} title={t.usos > 0 ? 'Tiene registros asociados' : 'Eliminar'}>✕</button>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
				</div>
			</div>
		{/if}
	</section>

	<section class="acc">
		<button class="acc-h" onclick={() => toggle('categorias')}>
			<span class="flecha">{abierta === 'categorias' ? '▾' : '▸'}</span> Edición de Categorías
		</button>
		{#if abierta === 'categorias'}
			<div class="acc-body">
				<div class="alta">
					<input bind:value={nuevaCat} placeholder="Nueva categoría" onkeydown={(e) => e.key === 'Enter' && crearCat()} />
					<button class="btn btn-primary" onclick={crearCat}>+ Agregar</button>
				</div>
				<div class="tabla-scroll">
				<table>
					<thead><tr><th>Nombre</th><th class="num">Gastos</th><th></th></tr></thead>
					<tbody>
						{#each categorias as c (c.id)}
							<tr>
								<td>
									{#if editCatId === c.id}
										<input class="edit" bind:value={editCatNombre} onkeydown={(e) => e.key === 'Enter' && guardarCat()} />
										<button aria-label="Guardar" class="okp" onclick={guardarCat}>✓</button>
										<button aria-label="Cancelar" class="cancp" onclick={() => (editCatId = null)}>✕</button>
									{:else}{c.nombre}{/if}
								</td>
								<td class="num">{c.usos}</td>
								<td class="acciones">
									{#if editCatId !== c.id}
										<button aria-label="Editar" class="lapiz" onclick={() => abrirEditCat(c)} title="Renombrar">✏</button>
										<button aria-label="Eliminar" class="del" class:off={c.usos > 0 || c.es_ahorro} onclick={() => borrarCat(c)} title={c.es_ahorro ? 'Es tu categoría de ahorro' : c.usos > 0 ? 'Tiene gastos asociados' : 'Eliminar'}>✕</button>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
				</div>
				<p class="nota">Renombrar no afecta los gastos ya cargados. Solo se puede eliminar lo que no tenga registros asociados.</p>
			</div>
		{/if}
	</section>

	<section class="acc">
		<button class="acc-h" onclick={() => toggle('subcategorias')}>
			<span class="flecha">{abierta === 'subcategorias' ? '▾' : '▸'}</span> Edición de Subcategorías
		</button>
		{#if abierta === 'subcategorias'}
			<div class="acc-body">
				<div class="alta">
					<input bind:value={nuevaSub} placeholder="Nueva subcategoría" onkeydown={(e) => e.key === 'Enter' && crearSub()} />
					<button class="btn btn-primary" onclick={crearSub}>+ Agregar</button>
				</div>
				<div class="tabla-scroll">
				<table>
					<thead><tr><th>Nombre</th><th class="num">Usos</th><th></th></tr></thead>
					<tbody>
						{#each subcategorias as s (s.id)}
							<tr>
								<td>
									{#if editSubId === s.id}
										<input class="edit" bind:value={editSubNombre} onkeydown={(e) => e.key === 'Enter' && guardarSub()} />
										<button aria-label="Guardar" class="okp" onclick={guardarSub}>✓</button>
										<button aria-label="Cancelar" class="cancp" onclick={() => (editSubId = null)}>✕</button>
									{:else}{s.nombre}{/if}
								</td>
								<td class="num">{s.usos}</td>
								<td class="acciones">
									{#if editSubId !== s.id}
										<button aria-label="Editar" class="lapiz" onclick={() => abrirEditSub(s)} title="Renombrar">✏</button>
										<button aria-label="Eliminar" class="del" class:off={s.usos > 0 || s.es_meta_ahorro} onclick={() => borrarSub(s)} title={s.es_meta_ahorro ? 'Es tu subcategoría de meta de ahorro' : s.usos > 0 ? 'Está en uso' : 'Eliminar'}>✕</button>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
				</div>
				<p class="nota">Podés crear o renombrar subcategorías aunque todavía no tengan detalle ni gasto.</p>
			</div>
		{/if}
	</section>

	<section class="acc">
		<button class="acc-h" onclick={() => toggle('diccionario')}>
			<span class="flecha">{abierta === 'diccionario' ? '▾' : '▸'}</span> Diccionario de detalles
		</button>
		{#if abierta === 'diccionario'}
			<div class="acc-body">
				<p class="sub">Cada detalle con su categoría y subcategoría. Tocá ✏ para renombrarlo o reclasificarlo: el cambio se aplica a todo el historial de ese detalle. El filtro por categoría usa tus gastos reales.</p>
				<div class="dicc-controls">
					<select bind:value={filtroCat}>
						<option value="">Todas (+ huérfanos)</option>
						{#each categorias as c (c.id)}<option value={String(c.id)}>{c.nombre}</option>{/each}
					</select>
					<input placeholder="Buscar detalle…" bind:value={buscador} />
					<button type="button" class="btn btn-secondary" onclick={abrirFusion}>Fusionar</button>
				</div>
				{#if fusAbierta}
					<div class="fusion">
						<p class="sub">Los gastos del detalle de origen pasan al destino y toman su categoría y subcategoría. No se puede deshacer.</p>
						<label>Detalle a fusionar (origen)
							<select bind:value={fOrigen} onchange={calcFusion}>
								<option value="">— Elegir —</option>
								{#each dicc as x (x.detalle)}<option value={x.detalle}>{x.detalle}</option>{/each}
							</select>
						</label>
						<label>Se fusiona en (destino)
							<select bind:value={fDestino} onchange={calcFusion}>
								<option value="">— Elegir —</option>
								{#each dicc as x (x.detalle)}<option value={x.detalle}>{x.detalle}</option>{/each}
							</select>
						</label>
						{#if fPrev?.error}<p class="msg err">{fPrev.error}</p>{/if}
						{#if fPrev && !fPrev.error}
							<p class="resumen-fus"><strong>{fPrev.nG}</strong> gasto(s){fPrev.totales ? ' por ' + fPrev.totales : ''} y <strong>{fPrev.nS}</strong> fijo(s) de <em>{fPrev.origen}</em> pasan a <em>{fPrev.destino}</em>.</p>
							<label>Para confirmar, escribí el nombre del destino: <strong>{fDestino}</strong>
								<input bind:value={fConfirm} placeholder={fDestino} />
							</label>
							<button type="button" class="btn btn-primary" disabled={normDet(fConfirm) !== normDet(fDestino)} onclick={fusionar}>Fusionar</button>
						{/if}
						<button type="button" class="btn btn-secondary" onclick={abrirFusion}>Cancelar</button>
					</div>
				{/if}
				<div class="tabla-scroll">
				<table>
					<thead><tr><th>Detalle</th><th>Categoría</th><th>Subcategoría</th><th></th></tr></thead>
					<tbody>
						{#each diccFiltrado as d (d.detalle)}
							{#if editRow === d.detalle}
								<tr class="fila-edit"><td colspan="4">
									<div class="edit-grid">
										<label>Detalle<input bind:value={eNombre} /></label>
										<label>Categoría
											<select bind:value={eCat} onchange={onCambioCat}>
												<option value="keep">{d.cats.length === 0 ? '— sin categoría —' : d.cats.length === 1 ? `(sin cambios: ${catNombre(d.cats[0])})` : '— elegir una —'}</option>
												{#each categorias as c (c.id)}<option value={String(c.id)}>{c.nombre}</option>{/each}
											</select>
										</label>
										{#if d.cats.length > 1}<p class="sub">Hoy: {detalleCats(d)}</p>{/if}
										<label>Subcategoría
											<select bind:value={eSub}>
												<option value="keep">{d.subVarias ? '— elegir una —' : `(sin cambios: ${subNombre(d.subcategoria_id)})`}</option>
												<option value="">— Sin asignar —</option>
												{#each subsOpciones as s (s.id)}<option value={String(s.id)}>{s.nombre}</option>{/each}
											</select>
										</label>
										{#if d.subVarias}<p class="sub">{detalleSubs(d)}</p>{/if}
										{#if catRef != null}<label class="chk"><input type="checkbox" bind:checked={eVerTodas} /> Ver todas las subcategorías</label>{/if}
										<div class="edit-btns">
											<button type="button" class="btn btn-primary" onclick={() => guardarFila(d)}>Guardar</button>
											<button type="button" class="btn btn-secondary" onclick={() => (editRow = null)}>Cancelar</button>
										</div>
									</div>
								</td></tr>
							{:else}
								<tr>
									<td>{d.detalle}</td>
									<td title={d.cats.length > 1 ? detalleCats(d) : ''}>{#if d.cats.length > 1}<span class="varias">varias ⚠</span>{:else}{textoCats(d)}{/if}</td>
									<td title={d.subVarias ? detalleSubs(d) : ''}>{#if d.subVarias}<span class="varias">varias ⚠</span>{:else}{subNombre(d.subcategoria_id)}{/if}</td>
									<td class="acciones">
										<button aria-label="Editar detalle" class="lapiz" onclick={() => abrirEdicion(d)} title="Editar">✏</button>
										<button aria-label="Eliminar detalle" class="del" class:off={d.usos > 0} onclick={() => borrarDetalle(d)} title={d.usos > 0 ? 'Tiene gastos asociados' : 'Eliminar'}>✕</button>
									</td>
								</tr>
							{/if}
						{:else}
							<tr><td colspan="4" class="vacio">No hay detalles para este filtro.</td></tr>
						{/each}
					</tbody>
				</table>
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	:global(body) { max-width: 820px; margin: 0 auto; padding: 16px; }
	h2 { font-size: 1.02rem; margin-top: 26px; border-left: 3px solid var(--accent); padding-left: 12px; }
	.sub { font-size: 0.8rem; color: var(--text-dim); margin: 4px 0 8px; }
	.msg { font-weight: 600; color: var(--pos); margin: 6px 0; }
	.msg.err { color: var(--neg); display: flex; align-items: center; gap: 6px; }
	.err-x { font-size: 1.3em; line-height: 1; }
	.alta { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0; }
	.alta input { padding: 7px; flex: 1; min-width: 160px; }
	.alta select { padding: 7px; }
	table { border-collapse: collapse; width: 100%; font-size: 0.9rem; margin-bottom: 8px; }
	th, td { padding: 6px 8px; text-align: left; }
	td.num, th.num { text-align: right; }
	td.acciones { text-align: right; white-space: nowrap; }
	td select { padding: 4px 6px; }
	.edit { width: 60%; padding: 3px 6px; }
	.vacio { text-align: center; color: var(--text-dim); font-style: italic; }
	.nota { font-size: 0.8rem; color: var(--text-dim); margin-top: 12px; }
	.modo-btns { display: flex; gap: 8px; margin: 8px 0; }
	.modo-exp { font-size: 0.8rem; color: var(--text-dim); margin: 0 0 4px; line-height: 1.35; }

	.acc { border: 1px solid transparent; border-radius: 8px; margin-top: 10px; overflow: hidden; background: var(--surface); }
	.acc-h {
		width: 100%; text-align: left; background: none; color: var(--text);
		border: none; padding: 12px 14px; font-family: var(--font-display); font-size: 0.95rem; font-weight: 600; cursor: pointer;
		display: flex; align-items: center; gap: 8px;
		transition: background 0.12s ease;
	}
	.acc-h:hover { background: var(--surface-2); }
	.flecha { color: var(--text-dim); font-size: 0.85rem; width: 14px; display: inline-block; }
	.acc-body { padding: 12px 14px; }
	.acc-body table { margin-bottom: 0; }

	.dicc-controls { display: flex; gap: 8px; flex-wrap: wrap; margin: 4px 0 12px; }
	.dicc-controls select { padding: 7px; }
	.dicc-controls input { padding: 7px; flex: 1; min-width: 160px; }
	.varias { color: var(--warn); border: 1px dashed var(--warn); border-radius: 999px; padding: 2px 10px; font-size: 0.82rem; font-weight: 600; white-space: nowrap; }
	.fila-edit td { background: var(--surface-2); padding: 10px; }
	.edit-grid { display: flex; flex-direction: column; gap: 8px; }
	.edit-grid label, .fusion label { display: flex; flex-direction: column; gap: 3px; font-size: 0.82rem; color: var(--text-dim); }
	.edit-grid input, .edit-grid select, .fusion input, .fusion select { padding: 7px; }
	.edit-grid .chk { flex-direction: row; align-items: center; gap: 6px; }
	.edit-btns { display: flex; gap: 8px; }
	.fusion { display: flex; flex-direction: column; gap: 8px; padding: 10px; margin-bottom: 12px; background: var(--surface-2); border-radius: 8px; }
	.resumen-fus { font-size: 0.88rem; margin: 0; }
</style>

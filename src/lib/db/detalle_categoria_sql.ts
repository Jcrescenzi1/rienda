// src/lib/db/detalle_categoria_sql.ts
// Relleno de detalle_categoria (detalle -> categoría) a partir de lo ya cargado.
// Idempotente (INSERT OR IGNORE): un detalle entra solo si TODOS sus gastos (o gastos
// fijos) están en una única categoría; los repartidos en varias quedan sin fila hasta
// que el usuario los unifique desde Configuración. Lo comparten el worker (al arrancar)
// y la restauración de backups (un backup viejo no trae esta tabla).
export const SQL_RELLENAR_DETALLE_CATEGORIA: string[] = [
	`INSERT OR IGNORE INTO detalle_categoria (perfil_id, detalle, categoria_id)
	 SELECT perfil_id, detalle, MIN(categoria_id) FROM gasto
	 WHERE detalle IS NOT NULL AND detalle <> ''
	 GROUP BY perfil_id, detalle HAVING COUNT(DISTINCT categoria_id) = 1`,
	`INSERT OR IGNORE INTO detalle_categoria (perfil_id, detalle, categoria_id)
	 SELECT perfil_id, detalle, MIN(categoria_id) FROM suscripcion
	 WHERE detalle IS NOT NULL AND detalle <> ''
	 GROUP BY perfil_id, detalle HAVING COUNT(DISTINCT categoria_id) = 1`
];

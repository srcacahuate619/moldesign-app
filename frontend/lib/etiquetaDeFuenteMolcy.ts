/**
 * Texto de cada fuente en el desplegable «Selecciona una fuente» de Molcy.
 *
 * El desplegable del sistema se ensancha hasta la opción más larga y se salía
 * de la columna (2026-12-01). El nombre se recorta; el receptor y el
 * identificador, que distinguen dos corridas del mismo caso, se conservan, y el
 * texto entero queda en el `title` de la opción.
 */
export const LARGO_DE_OPCION = 46;

export interface FuenteConEtiqueta {
  readonly caso?: { readonly nombre: string } | null;
  readonly nombre: string;
  readonly receptor?: string | null;
  readonly task_id?: string | null;
}

export function etiquetaDeFuente(item: FuenteConEtiqueta): { corta: string; completa: string } {
  const nombre = `${item.caso ? `${item.caso.nombre} · ` : ""}${item.nombre}`;
  const cola = `${item.receptor ? ` · ${item.receptor}` : ""}${item.task_id ? ` · ${item.task_id.slice(0, 8)}` : ""}`;
  const completa = nombre + cola;
  const espacio = Math.max(LARGO_DE_OPCION - cola.length, 12);
  const corta = nombre.length > espacio ? `${nombre.slice(0, espacio - 1).trimEnd()}…${cola}` : completa;
  return { corta, completa };
}

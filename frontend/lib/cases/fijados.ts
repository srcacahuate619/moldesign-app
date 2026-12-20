// =====================================================================
// Casos fijados — la subsección «Fijados» del panel de casos
// =====================================================================
//
// Fijar es una preferencia de la persona sobre SU lista, no un dato del caso:
// vive en el almacenamiento local, por cuenta, como el ancho del panel. No se
// escribe en `case.json`, que es el registro científico del caso y viaja con
// su carpeta a otra máquina (decisión de diseño, 2026-12-02).
//
// Un id que ya no está en la lista (caso eliminado u olvidado) no estorba: no
// se pinta, y si el caso vuelve a abrirse, vuelve fijado.

import type { CaseIndexEntry } from "./types";

const PREFIJO = "moldesign_casos_fijados";

function clave(ownerUserId: string | undefined): string {
  return `${PREFIJO}:${ownerUserId ?? "anonymous"}`;
}

export function leerFijados(ownerUserId: string | undefined): string[] {
  if (typeof window === "undefined") return [];
  try {
    const crudo = window.localStorage.getItem(clave(ownerUserId));
    const valor: unknown = crudo ? JSON.parse(crudo) : [];
    return Array.isArray(valor) ? valor.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function guardarFijados(ownerUserId: string | undefined, ids: readonly string[]): void {
  try {
    window.localStorage.setItem(clave(ownerUserId), JSON.stringify(ids));
  } catch {
    // Un almacenamiento bloqueado no puede impedir usar el panel: el fijado dura lo que la sesión.
  }
}

/** El último que se fija va arriba; fijar otra vez lo quita. */
export function alternarFijado(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((otro) => otro !== id) : [id, ...ids];
}

/**
 * Reparte las filas: los fijados (en el orden en que se fijaron) y el resto (en su orden de siempre). Un caso
 * archivado no sale en «Fijados»: archivar gana, y al restaurarlo vuelve fijado.
 */
export function separarFijados<T extends Pick<CaseIndexEntry, "id" | "archived">>(
  entries: readonly T[],
  fijados: readonly string[],
): { fijados: T[]; resto: T[] } {
  const porId = new Map(entries.map((entry) => [entry.id, entry]));
  const arriba = fijados.flatMap((id) => {
    const entry = porId.get(id);
    return entry && !entry.archived ? [entry] : [];
  });
  const elegidos = new Set(arriba.map((entry) => entry.id));
  return { fijados: arriba, resto: entries.filter((entry) => !elegidos.has(entry.id)) };
}

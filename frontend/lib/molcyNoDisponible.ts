import type { MolcyJob } from "./molcy";

/**
 * Por qué un trabajo de Molcy está «no disponible»: su caso ya no está en MolDesign, la carpeta de salida no se
 * encuentra (un disco desconectado) o esta instalación no la reconoce. Coincide con `UbicacionNoDisponible.causa`
 * del backend (`services/molcy/storage.py`). Una causa desconocida da null: entonces sólo se enseña el motivo.
 */
export const CAUSAS_NO_DISPONIBLE = ["caso", "salida_ausente", "salida_desconocida"] as const;
export type CausaNoDisponible = (typeof CAUSAS_NO_DISPONIBLE)[number];

export function causaNoDisponible(job: Pick<MolcyJob, "estado" | "causa">): CausaNoDisponible | null {
  if (job.estado !== "no_disponible") return null;
  return (CAUSAS_NO_DISPONIBLE as readonly string[]).includes(job.causa ?? "") ? job.causa as CausaNoDisponible : null;
}

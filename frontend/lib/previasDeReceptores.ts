/**
 * Qué receptores del catálogo tienen vista previa animada, y de qué.
 *
 * Cada vista previa es el bucle `sitio_activo` de Molcy (3 s, 90 fotogramas), recodificado a 320 px por
 * `scripts/construir_previas_receptores.py`, que también escribe el mapa que se importa aquí y el manifiesto de
 * procedencia (`public/receptores/previas/manifiesto.json`). El mapa va en el bundle: un receptor sin vista previa no
 * hace ninguna petición, así que no hay imágenes rotas.
 *
 * Lo que enseñan: el ligando del depósito en su sitio (`ligando_cocristal`) o el receptor solo (`receptor_solo`).
 * Nunca una pose acoplada.
 */
import mapa from "./previasDeReceptores.json";

export type SujetoDePrevia = "ligando_cocristal" | "receptor_solo";

export interface PreviaDeReceptor {
  pdbId: string;
  sujeto: SujetoDePrevia;
  poster: string;
  video: string;
}

/** Rutas del export estático: Tauri sirve `out/` desde la raíz. */
export const RUTA_DE_PREVIAS = "/receptores/previas";

const RECEPTORES: Readonly<Record<string, SujetoDePrevia>> = mapa.receptores as Record<string, SujetoDePrevia>;

/** Lo que basta para decidir si un receptor es del catálogo y no algo que subió el usuario o una variante suya. */
export interface ReceptorConOrigen {
  pdb_id?: string | null;
  is_private?: boolean | null;
  is_community?: boolean | null;
  preparation_parent_id?: string | null;
}

/**
 * La vista previa de un receptor del catálogo, o `null`. Un receptor propio, de la comunidad o una variante no la
 * tiene aunque comparta el PDB: su estructura preparada no es la que se renderizó.
 */
export function previaDeReceptor(pdbId: string | null | undefined): PreviaDeReceptor | null {
  const id = pdbId?.trim().toUpperCase();
  if (!id || !Object.prototype.hasOwnProperty.call(RECEPTORES, id)) return null;
  return {
    pdbId: id,
    sujeto: RECEPTORES[id],
    poster: `${RUTA_DE_PREVIAS}/${id}.webp`,
    video: `${RUTA_DE_PREVIAS}/${id}.webm`,
  };
}

export function previaDelCatalogo(target: ReceptorConOrigen | null | undefined): PreviaDeReceptor | null {
  if (!target || target.is_private || target.is_community || target.preparation_parent_id) return null;
  return previaDeReceptor(target.pdb_id);
}

export function receptoresConPrevia(): readonly string[] {
  return Object.keys(RECEPTORES);
}

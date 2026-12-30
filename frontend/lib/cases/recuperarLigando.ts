// Devolver su SMILES a un caso que se quedó con un molfile en su lugar.
//
// EL DAÑO (hasta el 2026-12-29, `lib/indigoEnFila.ts`). Ketcher contestaba con el molfile a quien le pedía el SMILES, y el
// caso lo guardaba como ligando. El fallo está corregido, pero los casos ya dañados siguen así: no evalúan, no abren el
// visor 2.5D y no reconocen su corrida. La corrida sí conserva el SMILES con el que se lanzó, y de ahí se recupera.

import { elevacionDelEditor } from "../elevacion";
import { esMolfile, esTextoDeSmiles } from "../lecturasDeKetcher";
import type { CaseInputs, CaseRun } from "./types";

/**
 * El molfile guardado donde va el SMILES, o `null` si el caso está sano.
 *
 * Sólo reconoce esa huella. El otro daño del mismo fallo, el SMILES de OTRO caso, no se distingue de una molécula que la
 * persona cambió a propósito, y no se insinúa que lo sea.
 */
export function dibujoEnVezDeSmiles(inputs: CaseInputs | undefined): string | null {
  const guardado = inputs?.ligand?.inputSmiles;
  return guardado && esMolfile(guardado) ? guardado : null;
}

/** La corrida más reciente que guardó un SMILES. Una dañada pudo guardar también el molfile: ésa no sirve. */
export function corridaConSmiles(runs: readonly CaseRun[] | undefined): (CaseRun & { ligandSmiles: string }) | null {
  for (const run of [...(runs ?? [])].reverse()) {
    const smiles = run.ligandSmiles?.trim();
    if (smiles && esTextoDeSmiles(smiles)) return { ...run, ligandSmiles: smiles };
  }
  return null;
}

/** `distinto` incluye un dibujo que no se puede leer: en los dos casos hay que mirar antes de fiarse. */
export type Parecido = "igual" | "distinto" | "sin_comprobar";

/**
 * ¿El dibujo guardado es la molécula de esa corrida? Si no lo es, pudo cambiarse después de evaluar, y hay que decirlo
 * antes de sustituirla. Lo contesta el backend (RDKit, con la estereoquímica) al decir de qué dibujo parte el visor 2.5D.
 */
export async function compararConElDibujo(smiles: string, molfile: string, signal?: AbortSignal): Promise<Parecido> {
  try {
    const { dibujo } = await elevacionDelEditor(smiles, signal, { molfile, rapida: true });
    return dibujo?.fuente === "ketcher" ? "igual" : dibujo ? "distinto" : "sin_comprobar";
  } catch {
    return "sin_comprobar";
  }
}

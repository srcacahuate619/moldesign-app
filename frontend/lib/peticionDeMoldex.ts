// Historial → Moldex: «abre esta corrida guardada en la bioteca».
//
// Las dos pestañas viven montadas a la vez (PersistentKeepAliveLayout) y no
// comparten estado. Si Moldex todavía no se montó, la petición queda esperando
// aquí y la toma al montarse; si ya está montado, la recibe de inmediato.

export interface PeticionDeMoldex {
  /** Identidad de la molécula guardada. */
  readonly moleculeId: string;
  /** Corrida concreta que se pidió abrir, si consta. */
  readonly taskId?: string;
}

export interface PeticionDeMoldexRecibida extends PeticionDeMoldex {
  readonly nonce: number;
}

type Oyente = (peticion: PeticionDeMoldexRecibida) => boolean;

let pendiente: PeticionDeMoldexRecibida | null = null;
let contador = 0;
const oyentes = new Set<Oyente>();

function ofrecer(oyente: Oyente, peticion: PeticionDeMoldexRecibida): void {
  if (oyente(peticion) && pendiente === peticion) pendiente = null;
}

export function pedirMoldex(peticion: PeticionDeMoldex): void {
  const recibida = { ...peticion, nonce: ++contador };
  pendiente = recibida;
  for (const oyente of oyentes) {
    ofrecer(oyente, recibida);
    if (pendiente !== recibida) break;
  }
}

/** Una petición espera hasta que un oyente devuelva true al recibirla. */
export function escucharPeticionesDeMoldex(oyente: Oyente): () => void {
  oyentes.add(oyente);
  if (pendiente) ofrecer(oyente, pendiente);
  return () => {
    oyentes.delete(oyente);
  };
}

/** Sólo para pruebas. */
export function olvidarPeticionesDeMoldex(): void {
  pendiente = null;
  oyentes.clear();
}

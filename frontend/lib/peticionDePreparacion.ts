// Moldex → Preparación: «audita la preparación de esta corrida guardada».
//
// Moldex guarda CORRIDAS (molécula, receptor, `task_id`); Preparación audita el
// caso que contiene esa corrida, porque la auditoría necesita la proyección del
// caso —contexto, decisiones, relación con los inputs— y Moldex no la tiene.
//
// Por eso lo que viaja es el `task_id`, y Preparación busca cuál de los casos del
// investigador lo tiene en su libro. Si ninguno lo tiene, lo dice: la corrida se
// guardó en Moldex pero su caso ya no está (se olvidó, o la guardó otra persona),
// y no hay nada que auditar sin él.
//
// El canal es el mismo mecanismo de `lib/peticionDeEvaluacion.ts`: las dos pestañas
// viven montadas a la vez y no comparten proveedor. Si Preparación no se ha montado
// todavía, la petición espera aquí y la toma el primer oyente.

export interface PeticionDePreparacion {
  /** Identidad durable de la corrida guardada. Sin ella no se puede buscar el caso. */
  readonly taskId: string;
  /** Para nombrarla mientras se busca; nunca decide nada. */
  readonly etiqueta?: string;
}

export interface PeticionDePreparacionRecibida extends PeticionDePreparacion {
  /** Distingue dos peticiones iguales seguidas: cada clic se atiende. */
  readonly nonce: number;
}

type Oyente = (peticion: PeticionDePreparacionRecibida) => boolean;

let pendiente: PeticionDePreparacionRecibida | null = null;
let contador = 0;
const oyentes = new Set<Oyente>();

function ofrecer(oyente: Oyente, peticion: PeticionDePreparacionRecibida): void {
  if (oyente(peticion) && pendiente === peticion) pendiente = null;
}

export function pedirPreparacion(peticion: PeticionDePreparacion): void {
  const recibida = { ...peticion, nonce: ++contador };
  pendiente = recibida;
  for (const oyente of oyentes) {
    ofrecer(oyente, recibida);
    if (pendiente !== recibida) break;
  }
}

/** Una petición espera hasta que un oyente devuelva true al recibirla. */
export function escucharPeticionesDePreparacion(oyente: Oyente): () => void {
  oyentes.add(oyente);
  if (pendiente) ofrecer(oyente, pendiente);
  return () => {
    oyentes.delete(oyente);
  };
}

/** Sólo para pruebas. */
export function olvidarPeticionesDePreparacion(): void {
  pendiente = null;
  oyentes.clear();
}

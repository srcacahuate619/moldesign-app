// Leer el dibujo de Ketcher comprobando que lo que llega es lo que se pidió.
//
// Segunda barrera tras `lib/indigoEnFila.ts`, que evita que las respuestas se crucen. Si algo volviera a cruzarlas (otra
// versión de Ketcher, otra vía de lectura), esto falla en voz alta en vez de dejar pasar un formato por otro: un fallo se
// reintenta; un molfile guardado como SMILES cambia el ligando del caso y le quita su comprobación previa.

/**
 * ¿Puede ser un SMILES, y no una estructura en otro formato? Un SMILES va en una línea. No comprueba la química: eso es
 * del backend, y un SMILES a medio escribir tiene que poder guardarse.
 */
export function esTextoDeSmiles(texto: string): boolean {
  const limpio = texto.trim();
  return !ocupaVariasLineas(limpio) && !/V[23]000|M {2}END/.test(limpio) && !/^(\{|<|InChI=|\$RXN|\$MDL)/.test(limpio);
}

/**
 * ¿Es una estructura de varias líneas, y no un SMILES? La regla de quien guarda el caso, más laxa que `esTextoDeSmiles`:
 * lo que la persona teclea va en una línea y se conserva tal cual, aunque sea un disparate.
 */
export function ocupaVariasLineas(texto: string | null | undefined): boolean {
  return /[\r\n]/.test(texto?.trim() ?? "");
}

/** ¿Es un molfile? Su línea de recuento declara la versión. */
export function esMolfile(texto: string): boolean {
  return /[\r\n]/.test(texto) && /V[23]000/.test(texto);
}

/** Ketcher contestó con otro formato. */
export class LecturaDeOtroFormato extends Error {
  constructor(pedido: "SMILES" | "molfile") {
    super(`Ketcher no devolvió un ${pedido}: la respuesta es de otro formato.`);
    this.name = "LecturaDeOtroFormato";
  }
}

/** El SMILES del dibujo. Vacío es una respuesta válida: el lienzo está vacío. */
export async function leerSmiles(ketcher: { getSmiles: () => Promise<string> }): Promise<string> {
  const smiles = await ketcher.getSmiles();
  if (typeof smiles === "string" && !esTextoDeSmiles(smiles)) throw new LecturaDeOtroFormato("SMILES");
  return smiles;
}

/** El molfile del dibujo. */
export async function leerMolfile(ketcher: { getMolfile: () => Promise<string> }): Promise<string> {
  const molfile = await ketcher.getMolfile();
  if (typeof molfile === "string" && molfile.trim() && !esMolfile(molfile)) throw new LecturaDeOtroFormato("molfile");
  return molfile;
}

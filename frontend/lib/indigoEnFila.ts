// Una petición a Indigo cada vez, para que ninguna reciba la respuesta de otra (ketcher-standalone 3.18.0).
//
// EL FALLO (2026-12-29). Un caso guardó un molfile entero como SMILES y perdió su comprobación previa. El editor leía el
// SMILES mientras el visor 2.5D pedía el molfile del mismo dibujo, y Ketcher no distingue de quién es cada respuesta: el
// servicio apunta a quien espera con `EE.once(tipo, …)`, así que la primera respuesta de un tipo despierta a TODOS los
// que esperan ese tipo. `convert` sólo compara el dibujo de entrada (no el formato pedido); `layout`, `check`,
// `calculate` y las demás, nada. Y el worker es uno para toda la página, pero cada editor crea su servicio y se queda con
// sus respuestas: al cambiar de caso con una carga a medias, la molécula del caso anterior podía entrar en el nuevo.
//
// EL ARREGLO. Un solo servicio de Ketcher para la página, y sus operaciones de una en una. El worker contesta una
// respuesta por petición y en orden, así que con una sola en curso la que llega es la suya. No es más lento: el worker ya
// las hacía en serie. Pasa también por aquí lo que Ketcher pide por su cuenta (guardar, comprobar, limpiar, calcular),
// no sólo lo que lee MolDesign.
//
// NO HAY PLAZO, a propósito. Dar por perdida una petición que sólo va lenta y soltar la siguiente volvería a tener dos en
// curso, que es el fallo. El worker contesta también cuando falla (`hasError`), y un fallo no detiene la fila.

import type { StructService, StructServiceProvider } from "ketcher-core";

/** Las tareas, de una en una y en orden. Que una falle no afecta a las siguientes. */
export function crearFila(): <T>(tarea: () => Promise<T>) => Promise<T> {
  let anterior: Promise<void> = Promise.resolve();
  const nada = () => undefined;
  return (tarea) => {
    const turno = anterior.then(tarea);
    // Sin el resultado: la fila no retiene el último dibujo.
    anterior = turno.then(nada, nada);
    return turno;
  };
}

/**
 * El proveedor de Ketcher con sus peticiones en fila. Uno por página: el worker de Indigo también es uno.
 *
 * El objeto se escribe entero, sin `Proxy`: si una versión nueva de Ketcher añade una operación, `tsc` falla aquí en vez
 * de dejarla fuera de la fila.
 */
export function conIndigoEnFila(proveedor: StructServiceProvider): StructServiceProvider {
  const enFila = crearFila();
  let unico: StructService | null = null;
  return {
    mode: proveedor.mode,
    createStructService(opciones) {
      const servicio = (unico ??= proveedor.createStructService(opciones));
      // Cada editor tiene su identificador, del que Ketcher saca sus ajustes. Se pone al llegarle el turno.
      let editor: string | null = null;
      const turno = <T>(operacion: () => Promise<T>): Promise<T> => enFila(() => {
        if (editor !== null) servicio.addKetcherId(editor);
        return operacion();
      });
      return {
        addKetcherId: (id) => { editor = id; },
        info: () => turno(() => servicio.info()),
        convert: (datos, o) => turno(() => servicio.convert(datos, o)),
        layout: (datos, o) => turno(() => servicio.layout(datos, o)),
        clean: (datos, o) => turno(() => servicio.clean(datos, o)),
        aromatize: (datos, o) => turno(() => servicio.aromatize(datos, o)),
        dearomatize: (datos, o) => turno(() => servicio.dearomatize(datos, o)),
        calculateCip: (datos, o) => turno(() => servicio.calculateCip(datos, o)),
        automap: (datos, o) => turno(() => servicio.automap(datos, o)),
        check: (datos, o) => turno(() => servicio.check(datos, o)),
        calculate: (datos, o) => turno(() => servicio.calculate(datos, o)),
        recognize: (imagen, version) => turno(() => servicio.recognize(imagen, version)),
        getInChIKey: (dibujo) => turno(() => servicio.getInChIKey(dibujo)),
        generateImageAsBase64: (dibujo, o) => turno(() => servicio.generateImageAsBase64(dibujo, o)),
        toggleExplicitHydrogens: (datos, o) => turno(() => servicio.toggleExplicitHydrogens(datos, o)),
        calculateMacromoleculeProperties: (datos, o) => turno(() => servicio.calculateMacromoleculeProperties(datos, o)),
        // El worker es de la página: el cierre de un editor no puede dejar sin Indigo a los demás.
        destroy: () => undefined,
      };
    },
  };
}

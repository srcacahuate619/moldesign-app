// Un Mol* de usar y tirar, para Moldex. El de Evaluación sigue siendo el residente (`molstarResidente.ts`) y no se toca.
//
// POR QUÉ OTRO Y NO EL MISMO. El residente es uno por sesión y se presta a un solo dueño. Evaluación y Moldex viven a la
// vez (las pestañas no se desmontan), así que si Moldex lo tomara, Evaluación lo perdería y al volver vería el lienzo
// vacío. Decisión del propietario (2026-12-18): el de Evaluación queda como está, y Moldex crea el suyo sólo cuando el
// usuario pide Mol*, y lo destruye al salir de la pestaña, volver a 3Dmol o cambiar de complejo.
//
// LO QUE CUESTA (medido el 2026-12-18 en Edge con Mol* 5.9.0, un complejo de 3 440 átomos y otro Mol* vivo al lado):
//
//   · vivo y a pantalla completa (1920×1000): +22 MB de página y +320 MB del proceso de GPU con escala 1,0 (+540 con
//     1,25: la GPU escala con los píxeles del lienzo);
//   · crearlo 50–85 ms y cargar el complejo 30–90 ms: `molstar.js` y su React ya están cargados por Evaluación;
//   · 30 veces crear y destruir: nada se acumula.
//
// LO QUE NO SE PUEDE SOLTAR. `Viewer.create` monta su interfaz con `createRoot(caja).render(...)` y descarta la raíz:
// `dispose()` no la desmonta y nadie puede hacerlo desde fuera (`molstar.lib` no expone React). Basta con que la caja
// salga del documento y nadie la guarde; entonces el recolector se lleva todo, MENOS la última raíz: el React 18 que
// trae Mol* guarda en `rootWithNestedUpdates` la última raíz que hizo commit con trabajo síncrono pendiente y no la
// limpia nunca. Es una sola instancia (~15 MB) y la sustituye el siguiente Mol* que dibuje: acotada, no acumulativa.

import type { Prestamo, VisorMolstar } from "./molstarResidente";

/** Cuántos se han creado y destruido en esta página. Lo leen las pruebas y la prueba de resistencia. */
export const cuentaDeDesechables = { creados: 0, destruidos: 0, vivos: 0 };

/**
 * Crea un Mol* propio dentro de `destino` y lo entrega con la misma interfaz que el residente, para que el componente
 * que lo usa no distinga uno de otro. `devolver()` y `descartar()` lo destruyen: no hay a quién pasárselo.
 *
 * Quien lo pide puede haberse desmontado mientras se creaba: debe comprobarlo al recibirlo y, en ese caso, devolverlo.
 */
export async function crearMolstarDesechable(
  destino: HTMLElement,
  crear: (caja: HTMLElement) => Promise<VisorMolstar>,
): Promise<Prestamo> {
  const caja = document.createElement("div");
  caja.dataset.molstarDesechable = "";
  caja.style.cssText = "position:relative;width:100%;height:100%";
  destino.appendChild(caja);

  let visor: VisorMolstar;
  try {
    visor = await crear(caja);
  } catch (fallo) {
    caja.remove();
    throw fallo;
  }
  cuentaDeDesechables.creados++;
  cuentaDeDesechables.vivos++;

  let vivo = true;
  let cola: Promise<void> = Promise.resolve();
  let ultimaCarga = 0;
  let vacio = true;

  const encolar = (paso: () => Promise<void>): Promise<void> => {
    const resultado = cola.then(paso, paso);
    cola = resultado.then(() => undefined, () => undefined);
    return resultado;
  };

  const destruir = () => {
    if (!vivo) return;
    vivo = false;
    ultimaCarga++;
    cuentaDeDesechables.destruidos++;
    cuentaDeDesechables.vivos--;
    caja.style.visibility = "hidden";
    try { visor?.plugin?.animationLoop?.stop?.(); } catch { /* sin bucle que parar */ }
    // `dispose()` de Mol* ya fuerza `WEBGL_lose_context`: el contexto no espera al recolector.
    try { visor?.dispose?.(); } catch { /* ya estaba roto */ }
    caja.remove();
    visor = null;
  };

  return {
    get visor() {
      return visor;
    },
    cargar(trabajo) {
      const carga = ++ultimaCarga;
      const vigente = () => vivo && ultimaCarga === carga;
      return encolar(async () => {
        if (!vigente()) return;
        if (!vacio) {
          try { await visor.plugin.clear(); } catch { /* un visor a medio destruir no se puede vaciar */ }
          vacio = true;
        }
        if (!vigente()) return;
        vacio = false;
        await trabajo(visor, vigente);
      });
    },
    actualizar(trabajo) {
      const carga = ++ultimaCarga;
      const vigente = () => vivo && ultimaCarga === carga;
      return encolar(async () => {
        if (!vigente()) return;
        vacio = false;
        await trabajo(visor, vigente);
      });
    },
    devolver: destruir,
    descartar: destruir,
  };
}

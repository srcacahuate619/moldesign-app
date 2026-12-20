/**
 * Ketcher no se lleva el foco al arrancar.
 *
 * EL FALLO QUE ARREGLA (HI-04, CI pública del 2026-12-20). Ketcher 3.18 enfoca su `.cliparea` al montarse
 * (`focusCliparea()` en el efecto que elige entre los editores de moléculas y macromoléculas) y el editor se carga
 * perezoso: puede terminar de arrancar segundos después de que la pantalla del caso ya responde. Quien abría
 * «Evaluaciones anteriores» con el teclado y lo cerraba con Escape recuperaba el foco en el botón, y un instante después
 * Ketcher se lo quitaba; el `blur()` de 100 ms que había en `KetcherEditorInner` lo dejaba entonces en el `<body>`.
 * El usuario de teclado perdía su sitio sin haber tocado el editor. Sólo pasaba cuando el editor tardaba más que el
 * diálogo, así que la prueba fallaba unas veces sí y otras no.
 *
 * QUÉ HACE. Mientras el editor arranca, un foco que entra en él sin que el usuario lo haya pedido vuelve a donde estaba
 * (el `relatedTarget` del `focusin`) o, si no había nada, se suelta, como hacía el `blur()` de antes. Lo pide el usuario
 * si pulsa dentro del editor o si acaba de pulsar Tab: entonces el foco se queda.
 */

/** Una pulsación de Tab anterior a esto ya no explica que el foco entre en el editor. */
const TAB_RECIENTE_MS = 1_000;

/** Empieza a guardar el foco de `caja`. Devuelve cómo dejar de hacerlo; llamarlo más de una vez no hace nada. */
export function retenerFocoAlArrancar(caja: HTMLElement): () => void {
  const documento = caja.ownerDocument;
  let tabEn = Number.NEGATIVE_INFINITY;
  let pedidoPorElUsuario = false;
  const dentro = (objetivo: EventTarget | null) => objetivo instanceof Node && caja.contains(objetivo);

  const alTeclear = (evento: KeyboardEvent) => {
    if (evento.key === "Tab") tabEn = Date.now();
    else if (dentro(evento.target)) pedidoPorElUsuario = true;
  };
  const alPulsar = (evento: Event) => {
    if (dentro(evento.target)) pedidoPorElUsuario = true;
  };
  const alEnfocar = (evento: FocusEvent) => {
    const destino = evento.target;
    if (pedidoPorElUsuario || !(destino instanceof HTMLElement) || !dentro(destino)) return;
    if (Date.now() - tabEn < TAB_RECIENTE_MS) return;
    const previo = evento.relatedTarget;
    if (previo instanceof HTMLElement && previo !== documento.body && previo.isConnected && !dentro(previo)) {
      previo.focus({ preventScroll: true });
    }
    // Si no había adónde volver, o el elemento ya no acepta el foco (se deshabilitó), se suelta como hacía el `blur()`
    // de antes. El navegador ya tiene el foco en `destino` cuando avisa del `focusin`; por si un entorno lo pone
    // después, se comprueba otra vez al acabar el evento, sin pisar un foco que el usuario haya puesto entre tanto.
    soltarSiSigueDentro();
    queueMicrotask(soltarSiSigueDentro);
  };
  const soltarSiSigueDentro = () => {
    const activo = documento.activeElement;
    if (!pedidoPorElUsuario && activo instanceof HTMLElement && dentro(activo)) activo.blur();
  };

  documento.addEventListener("keydown", alTeclear, true);
  documento.addEventListener("pointerdown", alPulsar, true);
  documento.addEventListener("mousedown", alPulsar, true);
  documento.addEventListener("focusin", alEnfocar, true);
  let suelto = false;
  return () => {
    if (suelto) return;
    suelto = true;
    documento.removeEventListener("keydown", alTeclear, true);
    documento.removeEventListener("pointerdown", alPulsar, true);
    documento.removeEventListener("mousedown", alPulsar, true);
    documento.removeEventListener("focusin", alEnfocar, true);
  };
}

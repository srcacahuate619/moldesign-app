// =====================================================================
// Soltar un visor 3Dmol de verdad, incluida la GPU
// =====================================================================
import { parseAtomRecord } from "./pdb/parse";
//
// EL FALLO. Los dos componentes que crean un visor 3Dmol —`MoleculeViewer3D`
// y `MoleculeTechViewer`— llamaban a `$3Dmol.createViewer` y no lo destruían
// nunca. Cada navegación entre Evaluación, Estructura e Informe dejaba un
// contexto WebGL huérfano con sus búferes de vértices vivos.
//
// Dos consecuencias, y la segunda no se ve venir mirando la memoria:
//
//   · en una máquina virtual sin GPU —donde WebView2 cae al renderizador por
//     software— el proceso pasaba de ~180 MB a más de 600 MB tras varias
//     evaluaciones seguidas;
//   · Chromium mantiene un máximo de ~16 contextos WebGL vivos. Al pasarse,
//     PIERDE el más antiguo: un visor que el usuario tenía abierto se queda en
//     negro sin ningún error en consola.
//
// `MoleculeTechViewer` además dejaba `spin("y", 0.015)` girando después de
// desmontarse: un bucle de render indefinido sobre un contexto que ya nadie
// mira, que en software rendering cuesta CPU real.
//
// POR QUÉ HACE FALTA `WEBGL_lose_context`. La build de 3Dmol que se empaqueta
// (`public/3Dmol-min.js`) no expone `destroy()`, `dispose()` ni
// `forceContextLoss()` — comprobado sobre el archivo—. `removeAllModels()` y
// compañía sí liberan la geometría, porque 3Dmol emite `dispose` por cada una y
// su renderizador responde con `deleteBuffer`; pero el CONTEXTO sobrevive hasta
// que el recolector de Chromium decide actuar, y es el contexto lo que está
// racionado. La extensión estándar es la única forma de soltarlo en el acto.

/**
 * El carbono de cada ligando cuando se superponen dos en el visor de 3Dmol (`greenCarbon` y `magentaCarbon`, cuyo
 * carbono es 0x00FF00 y 0xFF00FF en la build empaquetada). Viven aquí para que la leyenda de quien superpone pinte
 * exactamente lo que el visor dibuja, sin copiar los números a mano en cada componente.
 */
export const CARBONO_DE_LIGANDO = {
  primero: "#00ff00",
  superpuesto: "#ff00ff",
} as const;

/**
 * Paleta de carbonos de alto contraste para distinguir poses simultáneas en la vista «Todas las poses» del
 * comparador 3D. Los heteroátomos (N, O, S, halógenos) conservan su color elemental estándar en 3Dmol.
 */
export const PALETA_TODAS_LAS_POSES = [
  "#22c55e", // verde (pose 1)
  "#e879f9", // magenta (pose 2)
  "#38bdf8", // cian (pose 3)
  "#f59e0b", // ámbar (pose 4)
  "#fb7185", // coral (pose 5)
  "#a78bfa", // violeta (pose 6)
  "#2dd4bf", // turquesa (pose 7)
  "#fb923c", // naranja (pose 8)
  "#a3e635", // lima (pose 9)
] as const;

export function colorDePoseEnConjunto(rank: number): string {
  const idx = Math.max(0, Math.floor(rank) - 1) % PALETA_TODAS_LAS_POSES.length;
  return PALETA_TODAS_LAS_POSES[idx];
}

/** El gris de un contacto que las dos poses tienen: no es de ninguna, así que no lleva el color de ningún ligando. */
export const CONTACTO_COMPARTIDO = "#a1a1aa";

/** Lo mínimo que se le pide a un contexto WebGL para soltarlo. */
type ContextoGL = { getExtension: (nombre: string) => { loseContext?: () => void } | null };

/** Un visor de 3Dmol. La build empaquetada no trae tipos. */
type Visor3Dmol = {
  spin?: (eje: string | boolean, velocidad?: number) => void;
  removeAllModels?: () => void;
  removeAllSurfaces?: () => void;
  removeAllShapes?: () => void;
  removeAllLabels?: () => void;
  /**
   * El renderizador de 3Dmol. Su contexto WebGL vive en un `OffscreenCanvas` que el visor mantiene aparte; el
   * `<canvas>` que se ve en la página sólo tiene un contexto `bitmaprenderer`, así que `lienzo.getContext("webgl")`
   * devuelve `null` aunque el visor esté dibujando.
   */
  renderer?: {
    getContext?: () => ContextoGL | null;
    isLost?: () => boolean;
    /** El `OffscreenCanvas` COMPARTIDO por todos los visores de la página; vacío si el visor tiene contexto propio. */
    _offscreen?: unknown;
  };
  /** Observadores que 3Dmol conecta al contenedor al crearse y que él mismo no desconecta nunca. */
  divwatcher?: { disconnect?: () => void };
  intwatcher?: { disconnect?: () => void };
  /** El contenedor al que 3Dmol vuelve a mirar cuando cambia el tamaño de la ventana. */
  container?: unknown;
  resize?: () => void;
  render?: () => void;
};

/** ¿Dibuja este visor en el contexto que 3Dmol reparte entre todos? Entonces no es suyo y no se puede perder. */
export function usaContextoCompartido(visor: Visor3Dmol | null | undefined): boolean {
  try {
    return visor?.renderer?._offscreen != null;
  } catch {
    return false;
  }
}

/**
 * Deja el visor y su contenedor sin nada vivo detrás.
 *
 * Es seguro llamarla con `null`, con un visor a medio inicializar o dos veces:
 * cada paso va en su propio `try`, porque abandonar la limpieza a la primera
 * excepción dejaría vivo justamente lo que se quiere soltar.
 */
export function liberarVisor3D(
  contenedor: HTMLElement | null | undefined,
  visor: Visor3Dmol | null | undefined,
): void {
  // 0. Los observadores de tamaño y de visibilidad que 3Dmol deja conectados al contenedor: sin esto siguen llamando
  //    a `resize()` de un visor que ya no existe.
  try {
    visor?.divwatcher?.disconnect?.();
    visor?.intwatcher?.disconnect?.();
  } catch {
    /* no los había */
  }

  // 1. Parar la animación ANTES de tocar la escena: `spin` sigue pidiendo
  //    fotogramas, y un render sobre una escena a medio desmontar puede lanzar.
  try {
    visor?.spin?.(false);
  } catch {
    /* el visor no giraba, o ya no responde */
  }

  // 2. Soltar la geometría, que es lo que ocupa memoria de GPU.
  try {
    visor?.removeAllSurfaces?.();
    visor?.removeAllShapes?.();
    visor?.removeAllLabels?.();
    visor?.removeAllModels?.();
  } catch {
    /* un visor a medio inicializar no debe impedir el resto */
  }

  // 3. Perder el contexto. Ver arriba: es el recurso racionado. El de 3Dmol está en su renderizador (un
  //    `OffscreenCanvas`); preguntarle al `<canvas>` visible no lo encuentra y dejaba el contexto vivo para siempre,
  //    porque además 3Dmol deja un listener de `resize` en `window` que retiene el visor entero. El canvas queda como
  //    respaldo para otras builds de 3Dmol que sí dibujen en él.
  //
  //    EXCEPTO SI EL CONTEXTO ES EL COMPARTIDO (2026-12-18). La build empaquetada crea UN solo `OffscreenCanvas` con
  //    UN contexto WebGL2 en variables de módulo y lo reparte entre TODOS los visores 3Dmol de la página
  //    (`initGL`: `null==ve||ve.isContextLost()` → `ge=new OffscreenCanvas(...)`, `this._offscreen=ge,this._gl=ve`).
  //    Perderlo al cerrar el comparador de poses dejaba sin contexto al visor general de Moldex (y a cualquier otro
  //    3Dmol vivo, también en las pestañas ocultas): sus búferes y programas eran del contexto perdido y, aunque
  //    `resize()` cree uno nuevo, la escena ya no se dibuja bien. Un contexto compartido cuenta una sola vez contra el
  //    límite de Chromium y 3Dmol lo retiene igualmente en su módulo, así que soltarlo no libera nada que haga falta.
  //    Sólo se pierde el contexto propio de un visor (`_offscreen` vacío: rejillas o navegadores sin OffscreenCanvas).
  try {
    if (!usaContextoCompartido(visor)) {
      let gl: ContextoGL | null | undefined = visor?.renderer?.getContext?.();
      if (!gl) {
        const lienzo = contenedor?.querySelector("canvas");
        gl =
          (lienzo?.getContext("webgl") as ContextoGL | null) ??
          (lienzo?.getContext("experimental-webgl") as ContextoGL | null);
      }
      gl?.getExtension("WEBGL_lose_context")?.loseContext?.();
    }
  } catch {
    /* `getContext` lanza si ya se había perdido; era el objetivo */
  }

  // 4. 3Dmol no quita su listener de `resize` de `window`: seguirá llamando a `visor.resize()` mientras la página
  //    viva. Con el contexto perdido y un contenedor con tamaño, `resize()` reconstruye el renderizador (sobre el
  //    lienzo de quien haya tomado ese contenedor después). Apuntar el visor a un contenedor suelto, sin tamaño, lo
  //    deja inerte.
  try {
    if (visor && typeof document !== "undefined") visor.container = document.createElement("div");
  } catch {
    /* sin DOM no hay listener que neutralizar */
  }

  // 5. Quitar el lienzo del DOM para que el contenedor no lo retenga.
  try {
    if (contenedor) contenedor.innerHTML = "";
  } catch {
    /* React puede haber desmontado el nodo antes */
  }
}

/**
 * Las líneas ATOM de una proteína PDB/PDBQT con su residuo (`cadena:resSeq` o
 * `cadena:resSeq:iCode` con código de inserción, columnas fijas del formato,
 * leídas por `parseAtomRecord`), de la última proteína consultada: cambiar de
 * pose vuelve a preguntar por la misma.
 */
let ultimaProteina: { fuente: string; filas: ReadonlyArray<{ residuo: string; texto: string }> } | null = null;

/**
 * Un PDB sólo con los residuos pedidos (el bolsillo de una pose), o cadena vacía si ninguno está en la proteína.
 *
 * Los residuos del bolsillo se dibujan como varillas sobre el cartoon. Si esas varillas son un estilo de la propia
 * proteína, cada pose con otro bolsillo obliga a 3Dmol a reconstruir la geometría ENTERA del receptor (12–22 ms con
 * 2 900 átomos, y crece con el receptor). Como modelo aparte, cambiar de pose sólo reconstruye ~130 átomos (2–3 ms). Sólo
 * `ATOM`: el bolsillo se mide contra átomos de proteína, no contra hetero-átomos que comparten número de residuo.
 */
export function pdbDelBolsillo(proteinData: string, residuos: ReadonlySet<string>): string {
  if (!ultimaProteina || ultimaProteina.fuente !== proteinData) {
    const filas: Array<{ residuo: string; texto: string }> = [];
    for (const linea of proteinData.split("\n")) {
      const registro = parseAtomRecord(linea);
      if (!registro || registro.recordType !== "ATOM") continue;
      filas.push({ residuo: registro.residueKey, texto: linea });
    }
    ultimaProteina = { fuente: proteinData, filas };
  }
  const elegidas = ultimaProteina.filas.filter((fila) => residuos.has(fila.residuo)).map((fila) => fila.texto);
  return elegidas.length > 0 ? `${elegidas.join("\n")}\nEND\n` : "";
}

/** ¿Perdió el visor su contexto WebGL? Sin renderizador conocido, no se sabe que sí. */
export function visorSinContexto(visor: Visor3Dmol | null | undefined): boolean {
  try {
    return visor?.renderer?.isLost?.() === true;
  } catch {
    return false;
  }
}

/**
 * Dibuja el visor, o dice que no pudo.
 *
 * 3Dmol no lanza cuando el contexto se perdió: en cada `render()` intenta compilar sus shaders y escribe «could not
 * initialize shader» en la consola, una vez por programa y por fotograma. Aquí se intenta lo que 3Dmol sí sabe hacer
 * (`resize()` reconstruye el renderizador cuando el contenedor tiene tamaño) y, si sigue sin contexto, no se dibuja:
 * el que llama enseña que la vista se perdió y ofrece reabrirla.
 */
/** Resultado memorizado de si `OffscreenCanvas` puede crear un contexto WebGL2. */
let soporteOffscreenWebGL2: boolean | null = null;

/**
 * ¿Puede `OffscreenCanvas` crear un contexto WebGL2 en este motor web?
 *
 * En WebKitGTK 2.52.6 (`gir1.2-webkit2-4.1`), `typeof OffscreenCanvas !== "undefined"` es `true`
 * y `<canvas>.getContext("webgl2")` funciona, pero `new OffscreenCanvas(1, 1).getContext("webgl2")`
 * devuelve `null`. La build empaquetada de 3Dmol entra en esa rama, queda con `this._gl = null` y
 * lanza en `setDefaultGLState()` (`this._gl.clearDepth(1)`). Comprobarlo una vez permite ocultarlo
 * sólo durante `createViewer()` / `resize()` para que 3Dmol dibuje en el `<canvas>` directamente.
 */
export function soportaOffscreenWebGL2(): boolean {
  if (soporteOffscreenWebGL2 !== null) return soporteOffscreenWebGL2;
  if (typeof globalThis === "undefined") return false;
  const Offscreen = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => { getContext: (t: string) => unknown } }).OffscreenCanvas;
  if (typeof Offscreen !== "function") {
    soporteOffscreenWebGL2 = false;
    return false;
  }
  try {
    const lienzo = new Offscreen(1, 1);
    const gl = lienzo.getContext("webgl2") as ContextoGL | null;
    if (!gl) {
      soporteOffscreenWebGL2 = false;
      return false;
    }
    try {
      gl.getExtension?.("WEBGL_lose_context")?.loseContext?.();
    } catch {
      /* si no permite perderlo, igual ya sabemos que existe */
    }
    soporteOffscreenWebGL2 = true;
    return true;
  } catch {
    soporteOffscreenWebGL2 = false;
    return false;
  }
}

/** Olvida el resultado memorizado de `soportaOffscreenWebGL2` (para pruebas). */
export function reiniciarPruebaOffscreenWebGL2(): void {
  soporteOffscreenWebGL2 = null;
}

function ejecutarSinOffscreenInvalido<T>(fn: () => T): T {
  const globalObj = typeof globalThis !== "undefined" ? (globalThis as Record<string, unknown>) : null;
  if (!globalObj || typeof globalObj.OffscreenCanvas === "undefined" || soportaOffscreenWebGL2()) {
    return fn();
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalObj, "OffscreenCanvas");
  const original = globalObj.OffscreenCanvas;
  let ocultadoConDefine = false;
  try {
    if (!descriptor || descriptor.writable) {
      globalObj.OffscreenCanvas = undefined;
    } else if (descriptor.configurable) {
      Object.defineProperty(globalObj, "OffscreenCanvas", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      ocultadoConDefine = true;
    }
    return fn();
  } finally {
    if (ocultadoConDefine && descriptor) {
      Object.defineProperty(globalObj, "OffscreenCanvas", descriptor);
    } else if (!descriptor || descriptor.writable) {
      globalObj.OffscreenCanvas = original;
    }
  }
}

/** Las piezas internas del renderizador de 3Dmol 2.5.4 con las que dibuja fuera de pantalla antes de copiar al lienzo. */
type RenderizadorConTexturas = {
  _gl: WebGL2RenderingContext;
  _fb: WebGLFramebuffer;
  _targetTexture: WebGLTexture;
  _depthTexture: WebGLTexture;
  _shadingTexture: WebGLTexture;
  _scratchTexture: WebGLTexture;
  _viewportWidth: number;
  _viewportHeight: number;
};

type TexturasReservadas = {
  gl: WebGL2RenderingContext;
  fb: WebGLFramebuffer;
  texturas: readonly WebGLTexture[];
  ancho: number;
  alto: number;
};

const texturasPorRenderizador = new WeakMap<object, TexturasReservadas>();
const prototiposConTexturasConservadas = new WeakSet<object>();

/** ¿Tiene este renderizador todas las piezas de 2.5.4? Si falta una, dibuja el `setFrameBuffer` de 3Dmol. */
function tieneTexturasConocidas(r: Partial<RenderizadorConTexturas>): r is RenderizadorConTexturas {
  return !!(r._gl && r._fb && r._targetTexture && r._depthTexture && r._shadingTexture && r._scratchTexture
    && r._viewportWidth && r._viewportHeight);
}

function prepararTexturas(r: RenderizadorConTexturas): void {
  const { _gl: gl, _fb: fb, _viewportWidth: ancho, _viewportHeight: alto } = r;
  const enlazar = (punto: number, textura: WebGLTexture) =>
    gl.framebufferTexture2D(gl.FRAMEBUFFER, punto, gl.TEXTURE_2D, textura, 0);
  const previas = texturasPorRenderizador.get(r);
  const texturas = [r._targetTexture, r._depthTexture, r._shadingTexture, r._scratchTexture] as const;
  const sirven = !!previas && previas.gl === gl && previas.fb === fb && previas.ancho === ancho && previas.alto === alto
    && texturas.every((textura, i) => textura === previas.texturas[i]);

  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.viewport(0, 0, ancho, alto);
  if (!sirven) {
    // `setSize` crea otro juego y olvida el anterior sin borrarlo (~100 MB con el lienzo a 3840×1640).
    if (previas && previas.gl === gl) {
      for (const textura of previas.texturas) if (!texturas.includes(textura)) gl.deleteTexture(textura);
      if (previas.fb !== fb) gl.deleteFramebuffer(previas.fb);
    }
    texturas.forEach((textura, i) => {
      gl.bindTexture(gl.TEXTURE_2D, textura);
      if (i === 0) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ancho, alto, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT32F, ancho, alto, 0, gl.DEPTH_COMPONENT, gl.FLOAT, null);
      const filtro = i === 0 ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filtro);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filtro);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    });
    // El primer borrado, SIN recorte: así cubre la textura entera y WebGL no tiene que ponerla a cero antes.
    gl.disable(gl.SCISSOR_TEST);
    gl.clearDepth(1);
    enlazar(gl.COLOR_ATTACHMENT0, r._targetTexture);
    for (const profundidad of [r._scratchTexture, r._depthTexture]) {
      enlazar(gl.DEPTH_ATTACHMENT, profundidad);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    texturasPorRenderizador.set(r, { gl, fb, texturas, ancho, alto });
  }

  // Lo que 3Dmol deja hecho antes de cada fotograma: el sombreado sin nada y la profundidad de la escena enlazada.
  gl.disable(gl.SCISSOR_TEST);
  enlazar(gl.COLOR_ATTACHMENT0, r._targetTexture);
  enlazar(gl.DEPTH_ATTACHMENT, r._shadingTexture);
  gl.clearDepth(1);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  enlazar(gl.DEPTH_ATTACHMENT, r._depthTexture);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, 0, ancho, alto);
}

/**
 * Que 3Dmol reserve sus texturas de pantalla completa cuando cambia el tamaño, y no en cada fotograma.
 *
 * EL FALLO (medido el 2026-12-29 en WebKitGTK 2.52.6 con una Radeon Vega 3, Moldex a 1920×1010). `setFrameBuffer()` de
 * 3Dmol 2.5.4 vuelve a reservar en CADA dibujo una textura de color y tres de profundidad del tamaño del lienzo. WebGL
 * obliga a que una textura nueva se lea como ceros, y WebKitGTK la rellena desde el procesador. De los 1 290 ms de un
 * fotograma, 1 219 se iban en el `clear()` que lo dispara: girar la proteína iba a 0,8 fotogramas por segundo con la GPU
 * parada. El relleno se evita si el primer borrado cubre la textura entera, y 3Dmol borra con el recorte
 * (`SCISSOR_TEST`) activo.
 *
 * EN CHROMIUM (el motor de WebView2, en Windows) no pasaba: 13,9 ms por fotograma antes y 11,5 ahora, a 3840×1640 en el
 * mismo equipo. Lleva el mismo código porque dibuja lo mismo, píxel a píxel, en los dos motores; y ahí todos los
 * visores comparten contexto, así que las texturas se recuerdan por renderizador. No se ha medido en Windows.
 *
 * Se cambia en el prototipo del renderizador, no en el visor: 3Dmol crea otro renderizador cuando recupera un contexto
 * perdido, y ése también tiene que llevarlo. El archivo empaquetado no se toca.
 */
export function conservarTexturasDe3Dmol(visor: Visor3Dmol | null | undefined): void {
  const renderizador = visor?.renderer as object | undefined;
  const prototipo = renderizador && (Object.getPrototypeOf(renderizador) as { setFrameBuffer?: () => void } | null);
  if (!prototipo || typeof prototipo.setFrameBuffer !== "function") return;
  if (prototiposConTexturasConservadas.has(prototipo)) return;
  const original = prototipo.setFrameBuffer;
  prototipo.setFrameBuffer = function (this: Partial<RenderizadorConTexturas> & { isWebGL1?: () => boolean }) {
    if (this.isWebGL1?.() || !tieneTexturasConocidas(this)) {
      original.call(this);
      return;
    }
    prepararTexturas(this);
  };
  prototiposConTexturasConservadas.add(prototipo);
}

/**
 * Crea un visor 3Dmol evitando el `OffscreenCanvas` sin WebGL2 de WebKitGTK y la reserva de texturas por fotograma.
 */
export function crearVisor3D(
  $3dmol: { createViewer: (el: HTMLElement, cfg: Record<string, unknown>) => any },
  contenedor: HTMLElement,
  opciones: Record<string, unknown>,
): any {
  const visor = ejecutarSinOffscreenInvalido(() => $3dmol.createViewer(contenedor, opciones));
  conservarTexturasDe3Dmol(visor);
  return visor;
}

export function pintarVisor3D(visor: Visor3Dmol | null | undefined): boolean {
  if (!visor) return false;
  try {
    if (visorSinContexto(visor)) {
      ejecutarSinOffscreenInvalido(() => visor.resize?.());
      if (visorSinContexto(visor)) return false;
    }
    visor.render?.();
    return true;
  } catch (error) {
    // Una excepción con el contexto perdido es consecuencia de eso; con contexto, es un defecto y no se esconde.
    if (visorSinContexto(visor)) return false;
    throw error;
  }
}

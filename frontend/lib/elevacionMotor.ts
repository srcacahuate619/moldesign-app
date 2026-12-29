/**
 * El motor del visor 2.5D del editor: un lienzo, un bucle, y ninguno de los dos corre quieto.
 *
 * EL FALLO QUE ARREGLA. El visor anterior rehacía su SVG entero con `innerHTML` en cada
 * fotograma y giraba sin fin por defecto. Medido en WebKitGTK (Ryzen 3 3200U, 2026-12-29):
 * 1 305 nodos por segundo y 79 % de un núcleo con la aspirina, 3 330 y 114 % con el imatinib,
 * mientras el visor estuviera a la vista. Aquí:
 *
 *   - se pinta sobre un lienzo 2D, así que no se crea ni se tira ningún nodo;
 *   - los gestos sólo anotan y piden fotograma: varios `pointermove` seguidos son un pintado;
 *   - al levantarse da UNA vuelta y se queda quieta. Quieta, no hay bucle;
 *   - React no interviene en la animación: se le avisa cuando cambia algo que él pinta.
 */

import {
  IDENTIDAD,
  multiplicar,
  prefiereMenosMovimiento,
  rotX,
  rotY,
  suavizar,
  type Matriz,
  type ModeloElevacion,
} from "./elevacion";
import {
  anclar,
  dibujarEscena,
  enlaceEnPantalla,
  extension,
  montarEscena,
  proyectarEscena,
  type Adornos,
  type Ancla,
  type DibujoDeKetcher,
  type EscenaDelVisor,
  type Marca,
  type Mirada,
  type Proyeccion,
} from "./elevacionEscena";

const VUELTA_MS = 9000;
const SUBIDA_MS = 700;
const BAJADA_MS = 340;
const MEZCLA_MS = 420;
/** Constante de tiempo del zoom y del frenado del giro. */
const ZOOM_MS = 70;
const FRENADO_MS = 190;
const RADIANES_POR_PX = 0.01;
const INCLINACION = 0.35;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;
/** Hueco hasta el borde: el rótulo de un átomo del extremo. */
const MARGEN = 30;
/** Y hasta los lados, que además llevan las barras (36 px y su margen de 6). */
const MARGEN_LATERAL = 74;
/** Alto de la barra de notas, que flota sobre el pie del lienzo: la molécula se centra en lo que queda. */
const PIE = 36;
/** Una molécula pequeña no se amplía más allá de esto, px por enlace (Ketcher dibuja a 40). */
const ENLACE_MAX = 58;

/** Qué hace arrastrar con el botón principal. Con Mayús, lo otro. */
export type ModoDeArrastre = "girar" | "mover";

/** Qué hace la molécula por su cuenta: nada, la vuelta de presentación o girar sin parar. */
export type Giro = "no" | "vuelta" | "continuo";

export interface EstadoDelMotor {
  giro: Giro;
  /** Levantada o levantándose; falso, en el plano del dibujo. */
  levantada: boolean;
  /** Zoom de destino, en %. */
  zoom: number;
}

export interface OyentesDelMotor {
  alCambiar?: (estado: EstadoDelMotor) => void;
  alSenalar?: (atomo: number | null, x: number, y: number) => void;
  /** Mientras se posa para salir: cuánto le queda, de 1 a 0. En cada fotograma, fuera de React. */
  alPosar?: (altura: number) => void;
}

type Gesto = { id: number; tipo: "girar" | "mover"; x: number; y: number; t: number; vx: number; vy: number };

export class MotorDeElevacion {
  /** Pintados desde el principio. Quieto, no aumenta: es lo que comprueban las pruebas y el banco. */
  pintados = 0;

  private readonly ctx: CanvasRenderingContext2D | null;
  private escena: EscenaDelVisor | null = null;
  private dibujo: DibujoDeKetcher | null = null;
  private ancla: Ancla | null = null;
  private proyeccion: Proyeccion | undefined;
  private desde: Float64Array | null = null;
  /** Encuadre del último fotograma, y el de antes de cambiar de geometría. */
  private escala = 1;
  private escalaDesde = 1;
  private mezcla = 1;
  private R: Matriz = IDENTIDAD;
  private s = 0;
  private meta = 1;
  private giro: Giro = "no";
  private fase = 0;
  private zoom = 1;
  private zoomMeta = 1;
  private px = 0;
  private py = 0;
  private pxMeta = 0;
  private pyMeta = 0;
  private vx = 0;
  private vy = 0;
  private gesto: Gesto | null = null;
  private senalado: number | null = null;
  private marcas: readonly Marca[] = [];
  private conMarcas = true;
  private conNumeros = false;
  private modo: ModoDeArrastre = "girar";
  private resaltados: readonly number[] = [];
  private colorDelResalte = "#167782";
  private frame = 0;
  private ultimo = 0;
  private visible = true;
  private ancho = 0;
  private alto = 0;
  private alPosarse: (() => void) | null = null;
  private avisado = "";
  private readonly soltar: (() => void)[] = [];

  constructor(private readonly lienzo: HTMLCanvasElement, private readonly oyentes: OyentesDelMotor = {}) {
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = lienzo.getContext("2d"); } catch { /* sin lienzo 2D (jsdom): el estado avanza igual */ }
    this.ctx = ctx;
    this.escuchar();
    this.medir();
  }

  // ── Datos ───────────────────────────────────────────────────────────────────

  /** Dónde está el dibujo en Ketcher. Se fija antes de enseñar el modelo; en px del propio lienzo. */
  ponerDibujo(dibujo: DibujoDeKetcher | null): void {
    this.dibujo = dibujo;
    if (!this.escena) return;
    // Ketcher pudo desplazarse mientras el visor estaba oculto.
    this.ancla = anclar(this.escena.modelo, dibujo);
    this.escena = montarEscena(this.escena.modelo, this.ancla?.aromaticos);
    this.proyeccion = undefined;
    this.invalidar();
  }

  /**
   * Enseña un modelo. `misma`: es la molécula que ya se ve (llegaron las tres semillas, o la
   * otra vista): se conserva la mirada y se pasa de una geometría a otra. Si no, se levanta.
   */
  ponerModelo(modelo: ModeloElevacion | null, misma: boolean): void {
    if (!modelo) {
      this.escena = null;
      this.giro = "no";
      this.senalar(null);
      this.parar();
      this.pintar();
      this.avisar();
      return;
    }
    const previa = this.escena;
    this.ancla = anclar(modelo, this.dibujo);
    this.escena = montarEscena(modelo, this.ancla?.aromaticos);
    this.proyeccion = undefined;
    this.desde = null;
    this.mezcla = 1;
    if (misma && previa) {
      const mismosAtomos = previa.modelo.atomos.length === modelo.atomos.length
        && previa.modelo.atomos.every((a, i) => a.elemento === modelo.atomos[i].elemento);
      if (mismosAtomos && !prefiereMenosMovimiento()) {
        this.desde = montarEscena(modelo, this.ancla?.aromaticos, previa.modelo).xyz;
        this.escalaDesde = this.escala;
        this.mezcla = 0;
      }
      if (!modelo.fiel) this.s = this.meta;
    } else {
      this.R = multiplicar(rotX(INCLINACION), IDENTIDAD);
      this.zoom = this.zoomMeta = 1;
      this.px = this.py = this.pxMeta = this.pyMeta = 0;
      this.vx = this.vy = 0;
      this.senalar(null);
      this.s = 0;
      this.levantar(true);
    }
    this.avisar();
    this.invalidar();
  }

  ponerMarcas(marcas: readonly Marca[]): void {
    this.marcas = marcas;
    this.invalidar();
  }

  /** Lo que se superpone a la molécula. */
  ponerCapas(capas: { marcas: boolean; numeros: boolean }): void {
    if (capas.marcas === this.conMarcas && capas.numeros === this.conNumeros) return;
    this.conMarcas = capas.marcas;
    this.conNumeros = capas.numeros;
    this.invalidar();
  }

  ponerModo(modo: ModoDeArrastre): void {
    this.modo = modo;
  }

  resaltar(atomos: readonly number[], color: string): void {
    if (!atomos.length && !this.resaltados.length) return;
    this.resaltados = atomos;
    this.colorDelResalte = color;
    this.invalidar();
  }

  // ── Órdenes ─────────────────────────────────────────────────────────────────

  /** Del dibujo a la geometría. Con `vuelta`, se presenta dando una y se para. */
  levantar(vuelta = false): void {
    this.meta = 1;
    const quieto = prefiereMenosMovimiento();
    // Sin levantar (el dibujo no se corresponde con la geometría) o sin animaciones: se enseña ya en su sitio.
    if (quieto || !this.escena?.modelo.fiel) this.s = 1;
    if (vuelta) { this.giro = quieto ? "no" : "vuelta"; this.fase = 0; }
    this.avisar();
    this.invalidar();
  }

  /** De vuelta al dibujo, con su tamaño y en su sitio. `alPosarse` se llama al llegar. */
  posar(alPosarse?: () => void): void {
    this.meta = 0;
    this.giro = "no";
    this.vx = this.vy = 0;
    this.zoomMeta = 1;
    this.pxMeta = this.pyMeta = 0;
    this.alPosarse = alPosarse ?? null;
    if (prefiereMenosMovimiento() || !this.escena?.modelo.fiel) {
      this.s = 0;
      this.zoom = 1;
      this.px = this.py = 0;
    }
    this.avisar();
    if (!this.visible || !this.escena) {
      // Sin bucle no se posaría nunca, y quien espera se quedaría esperando.
      this.alPosarse = null;
      alPosarse?.();
    } else this.invalidar();
  }

  /** ¿El dibujo plano coincide con el de Ketcher? Sólo entonces tiene sentido posarse antes de volver a él. */
  get anclado(): boolean {
    return this.ancla !== null && Boolean(this.escena?.modelo.fiel);
  }

  ponerGiro(girar: boolean): void {
    this.giro = girar ? "continuo" : "no";
    this.vx = this.vy = 0;
    if (girar) this.meta = 1;
    this.avisar();
    this.invalidar();
  }

  /** Orientación, tamaño y sitio de partida. */
  centrar(): void {
    this.R = multiplicar(rotX(INCLINACION), IDENTIDAD);
    this.zoomMeta = 1;
    this.pxMeta = this.pyMeta = 0;
    this.vx = this.vy = 0;
    this.giro = "no";
    this.avisar();
    this.invalidar();
  }

  /** Multiplica el zoom dejando quieto el punto (`x`, `y`) del lienzo; sin punto, el centro. */
  acercar(factor: number, x = this.ancho / 2, y = this.altoUtil / 2): void {
    const nuevo = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.zoomMeta * factor));
    const k = nuevo / this.zoomMeta;
    this.pxMeta = (x - this.ancho / 2) * (1 - k) + this.pxMeta * k;
    this.pyMeta = (y - this.altoUtil / 2) * (1 - k) + this.pyMeta * k;
    this.zoomMeta = nuevo;
    if (prefiereMenosMovimiento()) { this.zoom = nuevo; this.px = this.pxMeta; this.py = this.pyMeta; }
    this.avisar();
    this.invalidar();
  }

  girar(dx: number, dy: number): void {
    this.meta = 1;
    this.R = multiplicar(multiplicar(rotY(dx), rotX(dy)), this.R);
    this.invalidar();
  }

  /** Alto útil, sin el pie. */
  private get altoUtil(): number {
    return Math.max(1, this.alto - PIE);
  }

  /** Oculto (otra pestaña, o fuera de pantalla) no pinta nada. */
  ponerVisible(visible: boolean): void {
    this.visible = visible;
    if (visible) this.invalidar(); else this.parar();
  }

  destruir(): void {
    this.parar();
    this.soltar.splice(0).forEach((f) => f());
    this.escena = null;
  }

  // ── Bucle ───────────────────────────────────────────────────────────────────

  /** Pide un fotograma. Varias peticiones antes de él son uno solo. */
  invalidar(): void {
    if (this.frame || !this.visible || !this.escena) return;
    this.frame = requestAnimationFrame(this.paso);
  }

  private parar(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.ultimo = 0;
  }

  private readonly paso = (ahora: number): void => {
    this.frame = 0;
    if (!this.escena || !this.visible) return;
    const dt = this.ultimo ? Math.min(64, Math.max(0, ahora - this.ultimo)) : 16;
    this.ultimo = ahora;
    const sigue = this.avanzar(dt);
    this.pintar();
    if (this.s === 0 && this.meta === 0 && this.alPosarse) {
      const llegar = this.alPosarse;
      this.alPosarse = null;
      llegar();
    }
    if (sigue) this.invalidar();
    else if (!this.frame) this.ultimo = 0;
  };

  /** Avanza las animaciones; devuelve si queda alguna. */
  private avanzar(dt: number): boolean {
    let sigue = false;
    if (this.s !== this.meta) {
      this.s = this.s < this.meta ? Math.min(this.meta, this.s + dt / SUBIDA_MS) : Math.max(this.meta, this.s - dt / BAJADA_MS);
      sigue = sigue || this.s !== this.meta;
    }
    if (this.mezcla < 1) {
      this.mezcla = Math.min(1, this.mezcla + dt / MEZCLA_MS);
      if (this.mezcla < 1) sigue = true; else this.desde = null;
    }
    const cerca = 1 - Math.exp(-dt / ZOOM_MS);
    const hacia = (v: number, meta: number, fin: number) => (Math.abs(meta - v) < fin ? meta : v + (meta - v) * cerca);
    if (this.zoom !== this.zoomMeta || this.px !== this.pxMeta || this.py !== this.pyMeta) {
      this.zoom = hacia(this.zoom, this.zoomMeta, 0.002);
      this.px = hacia(this.px, this.pxMeta, 0.2);
      this.py = hacia(this.py, this.pyMeta, 0.2);
      sigue = true;
    }
    if (!this.gesto && this.giro === "continuo") {
      this.R = multiplicar(rotY((dt / VUELTA_MS) * 2 * Math.PI), this.R);
      sigue = true;
    } else if (!this.gesto && this.giro === "vuelta") {
      // Arranca y frena sola, y termina exactamente como empezó.
      const antes = suavizar(this.fase);
      this.fase = Math.min(1, this.fase + dt / VUELTA_MS);
      this.R = multiplicar(rotY((suavizar(this.fase) - antes) * 2 * Math.PI), this.R);
      if (this.fase >= 1) { this.giro = "no"; this.avisar(); } else sigue = true;
    }
    if (!this.gesto && (this.vx || this.vy)) {
      this.R = multiplicar(multiplicar(rotY(this.vx * dt * RADIANES_POR_PX), rotX(this.vy * dt * RADIANES_POR_PX)), this.R);
      const f = Math.exp(-dt / FRENADO_MS);
      this.vx *= f;
      this.vy *= f;
      if (Math.hypot(this.vx, this.vy) < 0.01) this.vx = this.vy = 0; else sigue = true;
    }
    return sigue;
  }

  private mirada(): Mirada {
    const e = this.escena as EscenaDelVisor;
    const ocupa = extension(e, this.R);
    const encaje = Math.min(
      Math.max(20, this.ancho / 2 - MARGEN_LATERAL) / Math.max(1, ocupa.ancho),
      Math.max(20, this.altoUtil / 2 - MARGEN) / Math.max(1, ocupa.alto),
      ENLACE_MAX / e.enlace,
    );
    const escala = this.mezcla < 1 ? this.escalaDesde + (encaje - this.escalaDesde) * suavizar(this.mezcla) : encaje;
    this.escala = escala;
    let k = this.ancla?.k ?? 0, dx = this.ancla?.dx ?? 0, dy = this.ancla?.dy ?? 0;
    if (!this.ancla) {
      // Sin el dibujo de Ketcher en pantalla, el plano se centra.
      const lado = e.modelo.lienzo;
      k = Math.min((Math.min(this.ancho, this.altoUtil) - 2 * MARGEN) / lado, 40 / e.enlace);
      dx = (this.ancho - k * lado) / 2;
      dy = (this.altoUtil - k * lado) / 2;
    }
    return {
      R: this.R, s: suavizar(this.s), escala, zoom: this.zoom, px: this.px, py: this.py,
      ancho: this.ancho, alto: this.altoUtil, k, dx, dy, mezcla: suavizar(this.mezcla), desde: this.desde,
    };
  }

  private pintar(): void {
    const { ctx, escena } = this;
    this.pintados++;
    const dpr = this.densidad();
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, this.ancho, this.alto);
    }
    if (!escena || !this.ancho) return;
    const m = this.mirada();
    this.proyeccion = proyectarEscena(escena, m, this.proyeccion);
    const adornos: Adornos = {
      marcas: this.conMarcas ? this.marcas : [], numeros: this.conNumeros, resaltados: this.resaltados, colorDelResalte: this.colorDelResalte, senalado: this.senalado,
    };
    if (ctx) dibujarEscena(ctx, escena, this.proyeccion, m, adornos);
    if (this.alPosarse) this.oyentes.alPosar?.(this.s);
    // La etiqueta del átomo señalado lo sigue mientras la molécula gira.
    const i = this.senalado;
    if (i !== null) this.oyentes.alSenalar?.(i, this.proyeccion.x[i], this.proyeccion.y[i]);
  }

  private densidad(): number {
    return Math.min(2, (typeof window !== "undefined" && window.devicePixelRatio) || 1);
  }

  /** Ajusta el lienzo a su caja. Lo llama el observador, y el visor al mostrarse (el observador llega un fotograma tarde). */
  readonly medir = (): void => {
    const { clientWidth, clientHeight } = this.lienzo;
    // Oculto mide 0: se conserva el tamaño, y al volver no se reasigna el lienzo si no cambió.
    if (!clientWidth || !clientHeight) return;
    const dpr = this.densidad();
    const w = Math.round(clientWidth * dpr), h = Math.round(clientHeight * dpr);
    if (this.lienzo.width === w && this.lienzo.height === h && this.ancho === clientWidth && this.alto === clientHeight) return;
    this.ancho = clientWidth;
    this.alto = clientHeight;
    this.lienzo.width = w;
    this.lienzo.height = h;
    // Cambiar el tamaño borra el lienzo: se repinta en el acto, sin un fotograma en blanco.
    this.pintar();
  };

  private avisar(): void {
    const estado: EstadoDelMotor = { giro: this.giro, levantada: this.meta === 1, zoom: Math.round(this.zoomMeta * 100) };
    const firma = `${estado.giro}|${estado.levantada}|${estado.zoom}`;
    if (firma === this.avisado) return;
    this.avisado = firma;
    this.oyentes.alCambiar?.(estado);
  }

  // ── Gestos ──────────────────────────────────────────────────────────────────

  private escuchar(): void {
    const l = this.lienzo;
    const oir = <K extends keyof HTMLElementEventMap>(tipo: K, f: (e: HTMLElementEventMap[K]) => void, opciones?: AddEventListenerOptions) => {
      l.addEventListener(tipo, f, opciones);
      this.soltar.push(() => l.removeEventListener(tipo, f, opciones));
    };
    oir("pointerdown", (e) => {
      if (!this.escena || this.gesto || this.alPosarse) return;
      const mover = e.button === 2 || e.button === 1 || (this.modo === "mover") !== e.shiftKey;
      try { l.setPointerCapture?.(e.pointerId); } catch { /* puntero ya suelto */ }
      l.focus?.({ preventScroll: true });
      this.gesto = { id: e.pointerId, tipo: mover ? "mover" : "girar", x: e.clientX, y: e.clientY, t: e.timeStamp, vx: 0, vy: 0 };
      this.vx = this.vy = 0;
      // Tomarla con la mano termina la vuelta de presentación; el giro continuo se reanuda al soltar.
      if (this.giro === "vuelta") this.giro = "no";
      if (!mover) this.meta = 1;
      this.senalar(null);
      l.style.cursor = "grabbing";
      this.avisar();
      this.invalidar();
    });
    oir("pointermove", (e) => {
      const g = this.gesto;
      if (!g) { this.buscar(e); return; }
      if (e.pointerId !== g.id) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      const dt = Math.max(1, e.timeStamp - g.t);
      g.x = e.clientX;
      g.y = e.clientY;
      g.t = e.timeStamp;
      if (g.tipo === "mover") {
        this.px = this.pxMeta = this.pxMeta + dx;
        this.py = this.pyMeta = this.pyMeta + dy;
        this.invalidar();
        return;
      }
      g.vx = 0.6 * (dx / dt) + 0.4 * g.vx;
      g.vy = 0.6 * (dy / dt) + 0.4 * g.vy;
      this.girar(dx * RADIANES_POR_PX, dy * RADIANES_POR_PX);
    });
    const terminar = (e: PointerEvent) => {
      const g = this.gesto;
      if (!g || e.pointerId !== g.id) return;
      this.gesto = null;
      l.style.cursor = "";
      // Soltarla en movimiento la deja ir un momento; parar antes de soltar la deja donde está.
      if (g.tipo === "girar" && this.giro === "no" && e.timeStamp - g.t < 60 && !prefiereMenosMovimiento()) {
        this.vx = Math.max(-3, Math.min(3, g.vx));
        this.vy = Math.max(-3, Math.min(3, g.vy));
      }
      this.invalidar();
    };
    oir("pointerup", terminar);
    oir("pointercancel", terminar);
    oir("pointerleave", () => { if (!this.gesto) this.senalar(null); });
    oir("contextmenu", (e) => e.preventDefault());
    oir("dblclick", () => this.centrar());
    // Como en Ketcher: Ctrl + rueda hace zoom, y la rueda sola sigue desplazando la página.
    oir("wheel", (e) => {
      if (!this.escena || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const caja = l.getBoundingClientRect();
      this.acercar(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.004), e.clientX - caja.left, e.clientY - caja.top);
    }, { passive: false });
    oir("keydown", (e) => {
      if (!this.escena || this.alPosarse || e.ctrlKey || e.metaKey || e.altKey) return;
      const paso = Math.PI / 18;
      const giros: Record<string, [number, number]> = { ArrowLeft: [-paso, 0], ArrowRight: [paso, 0], ArrowUp: [0, -paso], ArrowDown: [0, paso] };
      if (giros[e.key]) {
        if (this.giro === "vuelta") { this.giro = "no"; this.avisar(); }
        this.girar(...giros[e.key]);
      } else if (e.key === "+" || e.key === "=") this.acercar(1.2);
      else if (e.key === "-") this.acercar(1 / 1.2);
      else if (e.key === "0" || e.key === "Home") this.centrar();
      else if (e.key === " ") this.ponerGiro(this.giro === "no");
      else return;
      e.preventDefault();
    });
    if (typeof ResizeObserver !== "undefined") {
      const observador = new ResizeObserver(this.medir);
      observador.observe(l);
      this.soltar.push(() => observador.disconnect());
    }
  }

  /** El átomo bajo el cursor, a menos de un tercio de enlace. */
  private buscar(e: PointerEvent): void {
    const p = this.proyeccion, escena = this.escena;
    if (!p || !escena || e.pointerType === "touch") return;
    const caja = this.lienzo.getBoundingClientRect();
    const x = e.clientX - caja.left, y = e.clientY - caja.top;
    let mejor = Math.max(10, 0.34 * enlaceEnPantalla(escena, this.mirada()));
    let atomo: number | null = null;
    for (let i = 0; i < escena.modelo.atomos.length; i++) {
      const d = Math.hypot(p.x[i] - x, p.y[i] - y) - p.z[i] * 2; // a igual distancia, el de delante
      if (d < mejor) { mejor = d; atomo = i; }
    }
    this.senalar(atomo);
  }

  private senalar(atomo: number | null): void {
    if (atomo === this.senalado) return;
    this.senalado = atomo;
    if (atomo === null) this.oyentes.alSenalar?.(null, 0, 0);
    this.invalidar(); // Señalar uno se anuncia al pintarlo, ya con su posición.
  }
}

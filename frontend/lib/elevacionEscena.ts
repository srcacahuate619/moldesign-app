/**
 * La escena del visor 2.5D del editor: qué se dibuja y dónde, sin lienzo ni bucle.
 *
 * EL PUNTO DE PARTIDA ES KETCHER. En reposo (`s = 0`) cada trazo está donde Ketcher lo
 * tiene en pantalla, con sus medidas (enlace de 40 px, trazo de 2, letra de 13) y sus
 * colores: la molécula se levanta del dibujo que el investigador estaba mirando, no de una
 * copia centrada. Las medidas salen de Ketcher 3.18 (`ketcher-core`, `render/options`).
 *
 * TODO SON PUNTOS. El segundo trazo de un doble enlace y el círculo de un anillo aromático
 * tienen su propia posición 3D, así que giran con la molécula: de canto, un doble enlace se
 * cierra, en vez de mantener una separación fija en pantalla.
 */

import type { Matriz, ModeloElevacion } from "./elevacion";

/** Lo que Ketcher tiene dibujado, en px relativos a la caja del editor. */
export interface DibujoDeKetcher {
  atomos: { elemento: string; x: number; y: number }[];
  /** Enlaces dibujados como aromáticos (con círculo), por posición en `atomos`. */
  aromaticos: [number, number][];
}

/** De px del lienzo del modelo a px de la caja: `x' = dx + k·x`. */
export interface Ancla {
  k: number;
  dx: number;
  dy: number;
  /** Enlaces del modelo que Ketcher dibuja aromáticos, como `clave(a, b)`. */
  aromaticos: Set<string>;
}

export interface Trazo {
  /** Índices de punto. */
  a: number;
  b: number;
}

export interface EnlaceDeEscena {
  a: number;
  b: number;
  trazos: Trazo[];
  /** Semiancho del conjunto de trazos, en enlaces: lo que tapa al cruzar por delante. */
  semiancho: number;
  cambiado: boolean;
}

export interface Rotulo {
  texto: string;
  hidrogenos: number;
  carga: string;
  color: Rgb;
}

export type Rgb = readonly [number, number, number];

export interface EscenaDelVisor {
  modelo: ModeloElevacion;
  /** Longitud de enlace, px del lienzo del modelo. */
  enlace: number;
  radio: number;
  /** Posición plana de cada punto (px del lienzo, y hacia abajo). */
  plano: Float64Array;
  /** Posición 3D de cada punto, centrada, y hacia arriba. */
  xyz: Float64Array;
  enlaces: EnlaceDeEscena[];
  /** Círculos aromáticos: puntos en orden y centro. */
  circulos: { puntos: number[]; atomos: number[] }[];
  rotulos: (Rotulo | null)[];
  vecinos: number[][];
}

const ENLACE_KETCHER = 40;
/** Separación del segundo trazo, en enlaces: `bondSpace` (40/7 px) hacia dentro, ±3 px si va centrado. */
const SEPARACION_LATERAL = 1 / 7;
const SEPARACION_CENTRADA = 0.075;
/** Radio del círculo aromático frente a la apotema del anillo (`reloop`). */
const CIRCULO = 0.7;
const PUNTOS_POR_LADO = 5;
const SUBINDICE = "₀₁₂₃₄₅₆₇₈₉";

/** Los colores por elemento de Ketcher (`ElementColor`). El resto, como en Ketcher, en negro. */
const COLORES: Record<string, Rgb> = {
  B: [193, 137, 137], N: [48, 79, 247], O: [255, 13, 13], F: [120, 188, 66], Si: [178, 148, 120], P: [255, 128, 0],
  S: [201, 154, 25], Cl: [31, 208, 31], Se: [229, 145, 0], Br: [166, 41, 41], I: [148, 0, 148],
};
const NEGRO: Rgb = [0, 0, 0];

export function clave(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

/** Los anillos mínimos que forman unos enlaces: el ciclo más corto que pasa por cada uno. */
export function anillosDe(enlaces: readonly [number, number][], maximo = 8): number[][] {
  const vecinos = new Map<number, number[]>();
  const unir = (a: number, b: number) => { const v = vecinos.get(a); if (v) v.push(b); else vecinos.set(a, [b]); };
  for (const [a, b] of enlaces) { unir(a, b); unir(b, a); }
  const vistos = new Map<string, number[]>();
  for (const [a, b] of enlaces) {
    // De `a` a `b` sin usar el propio enlace.
    const previo = new Map<number, number>([[a, -1]]);
    let frontera = [a];
    for (let salto = 1; salto < maximo && frontera.length && !previo.has(b); salto++) {
      const siguiente: number[] = [];
      for (const i of frontera) for (const j of vecinos.get(i) ?? []) {
        if (previo.has(j) || (i === a && j === b)) continue;
        previo.set(j, i);
        siguiente.push(j);
      }
      frontera = siguiente;
    }
    if (!previo.has(b)) continue;
    const anillo: number[] = [];
    for (let i = b; i !== -1; i = previo.get(i) as number) anillo.push(i);
    vistos.set([...anillo].sort((x, y) => x - y).join(","), anillo);
  }
  return [...vistos.values()];
}

/**
 * Casa el modelo con lo que Ketcher tiene en pantalla, o `null` si no es el mismo dibujo.
 *
 * El `plano` del modelo es el molfile de Ketcher a otra escala, así que los une una escala y
 * un desplazamiento. No se supone: cada átomo tiene que caer sobre uno de Ketcher del mismo
 * elemento a menos de un cuarto de enlace. Si uno falla, no hay ancla y el visor centra la
 * molécula, en vez de levantarla desde un sitio que no es el suyo.
 */
export function anclar(modelo: ModeloElevacion, dibujo: DibujoDeKetcher | null | undefined): Ancla | null {
  if (!dibujo || modelo.dibujo?.fuente !== "ketcher") return null;
  const pesados = dibujo.atomos.map((a, i) => ({ ...a, i })).filter((a) => a.elemento !== "H");
  const n = modelo.atomos.length;
  if (!n || pesados.length !== n) return null;
  const media = (v: number[]) => v.reduce((s, x) => s + x, 0) / n;
  const px = media(modelo.atomos.map((a) => a.plano[0])), py = media(modelo.atomos.map((a) => a.plano[1]));
  const qx = media(pesados.map((a) => a.x)), qy = media(pesados.map((a) => a.y));
  const dispersion = (v: [number, number][]) => Math.sqrt(media(v.map(([x, y]) => x * x + y * y)));
  const rp = dispersion(modelo.atomos.map((a) => [a.plano[0] - px, a.plano[1] - py]));
  const rq = dispersion(pesados.map((a) => [a.x - qx, a.y - qy]));
  const k = rp > 1e-6 ? rq / rp : 1;
  if (!(k > 0)) return null;
  const dx = qx - k * px, dy = qy - k * py;
  const tolerancia = 0.25 * k * (modelo.enlace_px ?? ENLACE_KETCHER);
  const deKetcher = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const a = modelo.atomos[i];
    const x = dx + k * a.plano[0], y = dy + k * a.plano[1];
    const pareja = pesados.find((p) => p.elemento === a.elemento && !deKetcher.has(p.i) && Math.hypot(p.x - x, p.y - y) <= tolerancia);
    if (!pareja) return null;
    deKetcher.set(pareja.i, i);
  }
  const aromaticos = new Set<string>();
  for (const [a, b] of dibujo.aromaticos) {
    const i = deKetcher.get(a), j = deKetcher.get(b);
    if (i !== undefined && j !== undefined) aromaticos.add(clave(i, j));
  }
  return { k, dx, dy, aromaticos };
}

function textoDeCarga(carga: number): string {
  if (!carga) return "";
  const signo = carga > 0 ? "+" : "−";
  return Math.abs(carga) === 1 ? signo : `${Math.abs(carga)}${signo}`;
}

/** Como en Ketcher: el carbono sólo lleva rótulo en los extremos, cargado o aislado. */
function rotuloDe(atomo: ModeloElevacion["atomos"][number], vecinos: number): Rotulo | null {
  if (atomo.elemento === "C" && !atomo.carga && vecinos > 1) return null;
  return {
    texto: atomo.elemento,
    hidrogenos: atomo.hidrogenos,
    carga: textoDeCarga(atomo.carga),
    color: COLORES[atomo.elemento] ?? NEGRO,
  };
}

/** El color con el que Ketcher escribe un elemento. */
export function colorDeElemento(elemento: string): string {
  return `rgb(${(COLORES[elemento] ?? NEGRO).join(",")})`;
}

/** El rótulo en una línea, para leerlo: NH₂, O−. */
export function rotuloEnTexto(atomo: ModeloElevacion["atomos"][number]): string {
  const h = atomo.hidrogenos > 0 ? `H${atomo.hidrogenos > 1 ? SUBINDICE[atomo.hidrogenos] ?? atomo.hidrogenos : ""}` : "";
  return `${atomo.elemento}${h}${textoDeCarga(atomo.carga)}`;
}

type V3 = [number, number, number];
const resta = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const punto = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const largo = (a: V3) => Math.hypot(a[0], a[1], a[2]);

/** La parte de `v` perpendicular a `eje`, unitaria; `null` si van en la misma dirección. */
function perpendicular(v: V3, eje: V3): V3 | null {
  const e2 = punto(eje, eje);
  const t = e2 > 1e-9 ? punto(v, eje) / e2 : 0;
  const r: V3 = [v[0] - t * eje[0], v[1] - t * eje[1], v[2] - t * eje[2]];
  const l = largo(r);
  return l > 1e-3 * Math.max(1, largo(v)) ? [r[0] / l, r[1] / l, r[2] / l] : null;
}

/**
 * Los puntos y trazos del modelo. `xyzDe` permite montar la misma topología sobre otra
 * geometría (la del modelo anterior), para pasar de una a otra sin un salto.
 */
export function montarEscena(modelo: ModeloElevacion, aromaticos: ReadonlySet<string> = new Set(), xyzDe: ModeloElevacion = modelo): EscenaDelVisor {
  const n = modelo.atomos.length;
  const enlace = modelo.enlace_px ?? ENLACE_KETCHER;
  const plano: V3[] = modelo.atomos.map((a) => [a.plano[0], a.plano[1], 0]);
  const crudo: V3[] = xyzDe.atomos.map((a) => [a.xyz[0], -a.xyz[1], a.xyz[2]]);
  const c = [0, 1, 2].map((k) => crudo.reduce((s, p) => s + p[k], 0) / Math.max(1, n)) as V3;
  const xyz: V3[] = crudo.map((p) => resta(p, c));
  const radio = Math.max(enlace * 0.6, xyz.reduce((r, p) => Math.max(r, largo(p)), 0));

  const vecinos = modelo.atomos.map(() => [] as number[]);
  for (const e of modelo.enlaces) { vecinos[e.a].push(e.b); vecinos[e.b].push(e.a); }

  const cambios = modelo.especie_acoplada?.cambios.enlaces ?? [];
  const cambiados = new Set(cambios.map((e) => clave(e.a, e.b)));
  // Un enlace que la preparación cambió ya no es el que Ketcher dibujó.
  const conCirculo = modelo.enlaces.filter((e) => aromaticos.has(clave(e.a, e.b)) && !cambiados.has(clave(e.a, e.b)));
  const anillosAromaticos = anillosDe(conCirculo.map((e) => [e.a, e.b] as [number, number]));
  const enCirculo = new Set<string>();
  for (const anillo of anillosAromaticos) anillo.forEach((a, i) => enCirculo.add(clave(a, anillo[(i + 1) % anillo.length])));
  const enAnillo = new Map<string, number[]>();
  for (const anillo of anillosDe(modelo.enlaces.map((e) => [e.a, e.b] as [number, number]))) {
    anillo.forEach((a, i) => {
      const k = clave(a, anillo[(i + 1) % anillo.length]);
      const previo = enAnillo.get(k);
      if (!previo || anillo.length < previo.length) enAnillo.set(k, anillo);
    });
  }

  const nuevo = (p: V3, q: V3) => { plano.push(p); xyz.push(q); return plano.length - 1; };
  const desplazado = (i: number, j: number, t: number, op: V3, oq: V3, d: number) => nuevo(
    [0, 1, 2].map((k) => plano[i][k] + (plano[j][k] - plano[i][k]) * t + op[k] * d) as V3,
    [0, 1, 2].map((k) => xyz[i][k] + (xyz[j][k] - xyz[i][k]) * t + oq[k] * d) as V3,
  );
  const centroDe = (puntos: V3[], indices: number[]) =>
    [0, 1, 2].map((k) => indices.reduce((s, i) => s + puntos[i][k], 0) / indices.length) as V3;

  const enlaces: EnlaceDeEscena[] = modelo.enlaces.map(({ a, b, orden }) => {
    const base = { a, b, cambiado: cambiados.has(clave(a, b)) };
    if (orden === 1 || enCirculo.has(clave(a, b))) return { ...base, trazos: [{ a, b }], semiancho: 0 };
    const ejeP = resta(plano[b], plano[a]), ejeQ = resta(xyz[b], xyz[a]);
    const anillo = enAnillo.get(clave(a, b));
    const lateral = orden === 2 && (anillo !== undefined || (vecinos[a].length > 1 && vecinos[b].length > 1));
    // Hacia dónde cae el segundo trazo: el centro del anillo o, sin anillo, un sustituyente.
    const otro = vecinos[a].find((j) => j !== b) ?? vecinos[b].find((j) => j !== a);
    const lado = (puntos: V3[], eje: V3): V3 | null => {
      const hacia = anillo ? centroDe(puntos, anillo) : otro !== undefined ? puntos[otro] : null;
      return hacia ? perpendicular(resta(hacia, puntos[a]), eje) : null;
    };
    const enPantalla: V3 = [-ejeP[1], ejeP[0], 0];
    const op = lado(plano, ejeP) ?? perpendicular(enPantalla, ejeP) ?? [0, 1, 0];
    // Sin plano de referencia (un triple enlace es recto), el mismo lado que en el dibujo.
    const oq = lado(xyz, ejeQ) ?? perpendicular([op[0], -op[1], 0], ejeQ) ?? perpendicular([0, 0, 1], ejeQ) ?? [0, 0, 1];
    if (lateral) {
      const d = SEPARACION_LATERAL * enlace;
      return { ...base, trazos: [{ a, b }, { a: desplazado(a, b, 0.13, op, oq, d), b: desplazado(b, a, 0.13, op, oq, d) }], semiancho: SEPARACION_LATERAL };
    }
    const d = (orden === 3 ? SEPARACION_LATERAL * 0.8 : SEPARACION_CENTRADA) * enlace;
    const pares = [d, -d].map((x) => ({ a: desplazado(a, b, 0, op, oq, x), b: desplazado(b, a, 0, op, oq, x) }));
    return { ...base, trazos: orden === 3 ? [{ a, b }, ...pares] : pares, semiancho: d / enlace };
  });

  const circulos = anillosAromaticos.map((anillo) => {
    const muestras = (puntos: V3[]) => {
      const centro = centroDe(puntos, anillo);
      const lados = anillo.map((i, k) => resta(puntos[i], puntos[anillo[(k + 1) % anillo.length]]));
      const apotemas = anillo.map((i, k) => {
        const p = perpendicular(resta(puntos[i], centro), lados[k]);
        return p ? Math.abs(punto(resta(puntos[i], centro), p)) : 0;
      });
      const r = CIRCULO * Math.min(...apotemas);
      const salida: V3[] = [];
      anillo.forEach((i, k) => {
        const u = resta(puntos[i], centro), v = resta(puntos[anillo[(k + 1) % anillo.length]], centro);
        for (let paso = 0; paso < PUNTOS_POR_LADO; paso++) {
          const t = paso / PUNTOS_POR_LADO;
          const d: V3 = [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t, u[2] + (v[2] - u[2]) * t];
          const l = largo(d) || 1;
          salida.push([centro[0] + (d[0] / l) * r, centro[1] + (d[1] / l) * r, centro[2] + (d[2] / l) * r]);
        }
      });
      return salida;
    };
    const p = muestras(plano.slice(0, n)), q = muestras(xyz.slice(0, n));
    return { puntos: p.map((_, i) => nuevo(p[i], q[i])), atomos: anillo };
  });

  return {
    modelo,
    enlace,
    radio,
    plano: Float64Array.from(plano.flatMap((p) => [p[0], p[1]])),
    xyz: Float64Array.from(xyz.flat()),
    enlaces,
    circulos,
    rotulos: modelo.atomos.map((a, i) => rotuloDe(a, vecinos[i].length)),
    vecinos,
  };
}

/** Cómo se mira la escena en un instante. */
export interface Mirada {
  R: Matriz;
  /** Elevación ya suavizada, 0 (dibujo) a 1. */
  s: number;
  /** px por px del lienzo del modelo, levantada y sin zoom. */
  escala: number;
  zoom: number;
  /** Desplazamiento del investigador. */
  px: number;
  py: number;
  ancho: number;
  alto: number;
  /** Colocación del dibujo plano. */
  k: number;
  dx: number;
  dy: number;
  /** 0 a 1: de `desde` a la geometría de la escena. */
  mezcla: number;
  desde: Float64Array | null;
}

export interface Proyeccion {
  x: Float64Array;
  y: Float64Array;
  /** Profundidad hacia quien mira, en radios (−1 a 1), ya multiplicada por la elevación. */
  z: Float64Array;
}

/**
 * Lo que ocupa la molécula mirada con `R`, en px del lienzo del modelo: el radio alrededor del
 * eje vertical y la altura. Girarla sobre ese eje no cambia ninguno de los dos, así que el
 * encuadre no respira mientras da la vuelta; inclinarla sí, y entonces se reencuadra.
 */
export function extension(escena: EscenaDelVisor, R: Matriz): { ancho: number; alto: number } {
  let ancho = 0, alto = 0;
  for (let i = 0; i < escena.modelo.atomos.length; i++) {
    const X = escena.xyz[i * 3], Y = escena.xyz[i * 3 + 1], Z = escena.xyz[i * 3 + 2];
    const rx = R[0][0] * X + R[0][1] * Y + R[0][2] * Z;
    const ry = R[1][0] * X + R[1][1] * Y + R[1][2] * Z;
    const rz = R[2][0] * X + R[2][1] * Y + R[2][2] * Z;
    ancho = Math.max(ancho, Math.hypot(rx, rz));
    alto = Math.max(alto, Math.abs(ry));
  }
  return { ancho, alto };
}

/** Distancia del ojo, en radios: una perspectiva suave, que dice qué está delante sin deformar. */
const OJO = 5;

export function proyectarEscena(escena: EscenaDelVisor, m: Mirada, salida?: Proyeccion): Proyeccion {
  const n = escena.plano.length / 2;
  const p = salida && salida.x.length === n ? salida : { x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n) };
  const { R, s, zoom } = m;
  const cx = m.ancho / 2, cy = m.alto / 2;
  const k = m.escala * zoom;
  const ojo = OJO * escena.radio;
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    let X = escena.xyz[j], Y = escena.xyz[j + 1], Z = escena.xyz[j + 2];
    if (m.desde && m.mezcla < 1) {
      X = m.desde[j] + (X - m.desde[j]) * m.mezcla;
      Y = m.desde[j + 1] + (Y - m.desde[j + 1]) * m.mezcla;
      Z = m.desde[j + 2] + (Z - m.desde[j + 2]) * m.mezcla;
    }
    const rx = R[0][0] * X + R[0][1] * Y + R[0][2] * Z;
    const ry = R[1][0] * X + R[1][1] * Y + R[1][2] * Z;
    const rz = R[2][0] * X + R[2][1] * Y + R[2][2] * Z;
    const f = (k * ojo) / (ojo - rz);
    // El dibujo plano también responde al zoom y al desplazamiento, alrededor del centro.
    const fx = cx + (m.dx + m.k * escena.plano[i * 2] - cx) * zoom;
    const fy = cy + (m.dy + m.k * escena.plano[i * 2 + 1] - cy) * zoom;
    p.x[i] = m.px + fx + (cx + f * rx - fx) * s;
    p.y[i] = m.py + fy + (cy - f * ry - fy) * s;
    p.z[i] = (rz / escena.radio) * s;
  }
  return p;
}

export interface Cruce {
  /** Enlace que pasa por delante y el que queda detrás. */
  delante: number;
  detras: number;
  /** Dónde, en fracción del de delante. */
  t: number;
  /** Seno del ángulo entre los dos. */
  seno: number;
}

/**
 * Los sitios donde un enlace pasa por delante de otro que no toca.
 *
 * EL FALLO QUE ARREGLA. El visor anterior ponía a cada enlace un halo blanco de hasta 15 px a
 * lo largo de su tramo central. Con la molécula encogida, ese halo era más ancho que los
 * enlaces vecinos y se los comía: un anillo de canto se veía como rayitas sueltas. El corte va
 * ahora sólo donde hay un cruce de verdad, y mide lo que mide el trazo que hay que separar.
 */
export function crucesDe(escena: EscenaDelVisor, p: Proyeccion): Cruce[] {
  const cruces: Cruce[] = [];
  const e = escena.enlaces;
  for (let i = 0; i < e.length; i++) {
    const { a, b } = e[i];
    const ux = p.x[b] - p.x[a], uy = p.y[b] - p.y[a];
    for (let j = i + 1; j < e.length; j++) {
      const { a: c, b: d } = e[j];
      if (a === c || a === d || b === c || b === d) continue;
      const vx = p.x[d] - p.x[c], vy = p.y[d] - p.y[c];
      const den = ux * vy - uy * vx;
      if (Math.abs(den) < 1e-6) continue;
      const wx = p.x[c] - p.x[a], wy = p.y[c] - p.y[a];
      const t = (wx * vy - wy * vx) / den, u = (wx * uy - wy * ux) / den;
      if (t <= 0.02 || t >= 0.98 || u <= 0.02 || u >= 0.98) continue;
      const seno = Math.abs(den) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
      const zi = p.z[a] + (p.z[b] - p.z[a]) * t, zj = p.z[c] + (p.z[d] - p.z[c]) * u;
      cruces.push(zi >= zj ? { delante: i, detras: j, t, seno } : { delante: j, detras: i, t: u, seno });
    }
  }
  return cruces;
}

// ── Pintado ───────────────────────────────────────────────────────────────────

/** Los avisos señalan átomos con anillo discontinuo; lo que la preparación cambió, con disco. No se confunden. */
export interface Marca {
  atomos: readonly number[];
  forma: "anillo" | "disco";
  color: string;
}

export interface Adornos {
  marcas: readonly Marca[];
  /** Átomos de la nota que se está leyendo. */
  resaltados: readonly number[];
  colorDelResalte: string;
  /** Átomo bajo el cursor. */
  senalado: number | null;
  /** El número con el que las notas nombran a cada átomo (N31). */
  numeros: boolean;
}

export const COLOR_CAMBIO = "#d97706";
export const COLOR_DETECTOR = "#7c3aed";
/** El contorno con el que Ketcher señala un átomo. */
const COLOR_SENALADO = "#0097A8";
/** El papel de Ketcher. */
export const FONDO = "#fcfcfc";
const LETRA = 13;
const NUMERO: Rgb = [22, 119, 130];
const FUENTE = "Arial, Helvetica, sans-serif";

/** Lo lejano se aclara hacia el papel; lo cercano queda en su color. 16 escalones: los textos de color se reutilizan. */
const tintas = new Map<number, string>();
function tinta([r, g, b]: Rgb, z: number): string {
  const n = Math.round(Math.min(1, Math.max(0, -z / 0.9)) * 15);
  const k = ((r << 16) | (g << 8) | b) * 16 + n;
  let t = tintas.get(k);
  if (!t) {
    const f = (n / 15) * 0.62;
    const c = (v: number) => Math.round(v + (255 - v) * f);
    t = `rgb(${c(r)},${c(g)},${c(b)})`;
    tintas.set(k, t);
  }
  return t;
}

const anchos = new Map<string, number>();
/** Ancho de un texto a 13 px. Se mide una vez: `measureText` por fotograma y rótulo no es gratis. */
function anchoDe(ctx: CanvasRenderingContext2D, texto: string): number {
  let w = anchos.get(texto);
  if (w === undefined) {
    ctx.font = `${LETRA}px ${FUENTE}`;
    w = ctx.measureText(texto).width;
    anchos.set(texto, w);
  }
  return w;
}

/** px por enlace en este instante: de él salen el grosor y la letra. */
export function enlaceEnPantalla(escena: EscenaDelVisor, m: Mirada): number {
  return escena.enlace * m.zoom * (m.k + (m.escala - m.k) * m.s);
}

export function dibujarEscena(ctx: CanvasRenderingContext2D, escena: EscenaDelVisor, p: Proyeccion, m: Mirada, adornos: Adornos): void {
  const px = enlaceEnPantalla(escena, m) / ENLACE_KETCHER;
  // El grosor y la letra acompañan a la escala, sin desaparecer ni volverse un cartel.
  const g = Math.min(2.2, Math.max(0.62, px));
  // A medio píxel: con un tamaño distinto en cada fotograma (al inclinarla cambia el encuadre) WebKitGTK prepara una
  // fuente nueva cada vez. Arrastrando el imatinib eran 19 puntos de CPU, de 86 a 67 (2026-12-29).
  const letra = Math.round(LETRA * Math.min(1.9, Math.max(0.8, px)) * 2) / 2;
  const e = letra / LETRA;
  const { x, y, z } = p;
  const TAU = Math.PI * 2;

  // Debajo de todo: marcas y resalte.
  const radioDeMarca = 13 * e;
  for (const marca of adornos.marcas) {
    ctx.save();
    ctx.strokeStyle = marca.color;
    ctx.fillStyle = marca.color;
    ctx.lineWidth = 1.4 * g;
    if (marca.forma === "anillo") ctx.setLineDash([3 * g, 2.6 * g]);
    for (const i of marca.atomos) {
      if (i >= escena.modelo.atomos.length) continue;
      ctx.beginPath();
      ctx.arc(x[i], y[i], radioDeMarca, 0, TAU);
      ctx.globalAlpha = marca.forma === "disco" ? 0.2 : 0.75;
      if (marca.forma === "disco") ctx.fill(); else ctx.stroke();
    }
    ctx.restore();
  }
  if (adornos.resaltados.length) {
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.fillStyle = adornos.colorDelResalte;
    for (const i of adornos.resaltados) {
      if (i >= escena.modelo.atomos.length) continue;
      ctx.beginPath();
      ctx.arc(x[i], y[i], radioDeMarca * 1.2, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  // A qué lado van los hidrógenos. Como en Ketcher: a la derecha, salvo en un extremo cuyo único vecino está a
  // ese lado. Girando aparece un caso que el dibujo no tiene, un enlace horizontal sobre la H: se pasa al lado libre.
  const izquierda = escena.rotulos.map((r, i) => {
    if (!r || !r.hidrogenos) return false;
    const v = escena.vecinos[i];
    if (v.length === 1) return x[v[0]] > x[i] + 0.5;
    const tapa = (signo: number) => v.some((j) => (x[j] - x[i]) * signo > 0 && Math.abs(y[j] - y[i]) < 0.36 * Math.abs(x[j] - x[i]));
    return tapa(1) && !tapa(-1);
  });
  // Lo que hay que apartar de cada enlace para no tachar su rótulo: la caja que usa Ketcher.
  const recorte = (i: number, ux: number, uy: number, justo = false) => {
    const r = escena.rotulos[i];
    if (!r) return 0;
    // Justo a la letra, sin el aire que deja Ketcher.
    if (justo) return Math.min(((anchoDe(ctx, r.texto) / 2 + 1.5) * e) / Math.max(1e-6, Math.abs(ux)), (6.5 * e) / Math.max(1e-6, Math.abs(uy)));
    let w = anchoDe(ctx, r.texto) / 2 + 6;
    // Casi horizontal y hacia los hidrógenos (los dos lados ocupados): también los salta a ellos.
    if (r.hidrogenos && Math.abs(uy) < 0.36 * Math.abs(ux) && ux < 0 === izquierda[i]) {
      w += anchoDe(ctx, "H") + (r.hidrogenos > 1 ? anchoDe(ctx, String(r.hidrogenos)) : 0);
    }
    return Math.min((w * e) / Math.max(1e-6, Math.abs(ux)), (12.7 * e) / Math.max(1e-6, Math.abs(uy)));
  };

  const cruces = m.s > 0.05 ? crucesDe(escena, p) : [];
  const porDelante = new Map<number, Cruce[]>();
  for (const c of cruces) { const l = porDelante.get(c.delante); if (l) l.push(c); else porDelante.set(c.delante, [c]); }

  const pintarEnlace = (k: number) => {
    const en = escena.enlaces[k];
    const dx = x[en.b] - x[en.a], dy = y[en.b] - y[en.a];
    const l = Math.hypot(dx, dy);
    if (l < 0.5) return;
    const ux = dx / l, uy = dy / l;
    const suelto = 2.4 * g;
    for (const c of porDelante.get(k) ?? []) {
      // El tramo del de detrás que hay que cortar, visto a lo largo del de delante.
      const otro = escena.enlaces[c.detras];
      const medio = Math.min(12 * g, (otro.semiancho * px * ENLACE_KETCHER + g + suelto) / Math.max(0.25, c.seno));
      const t0 = Math.max(0.06, c.t - medio / l), t1 = Math.min(0.94, c.t + medio / l);
      if (t1 <= t0) continue;
      ctx.strokeStyle = FONDO;
      ctx.lineCap = "butt";
      ctx.lineWidth = 2 * (en.semiancho * px * ENLACE_KETCHER + g + suelto);
      ctx.beginPath();
      ctx.moveTo(x[en.a] + dx * t0, y[en.a] + dy * t0);
      ctx.lineTo(x[en.a] + dx * t1, y[en.a] + dy * t1);
      ctx.stroke();
    }
    if (en.cambiado) {
      ctx.save();
      ctx.globalAlpha = 0.3;
      ctx.strokeStyle = COLOR_CAMBIO;
      ctx.lineCap = "round";
      ctx.lineWidth = 11 * g;
      ctx.beginPath();
      ctx.moveTo(x[en.a], y[en.a]);
      ctx.lineTo(x[en.b], y[en.b]);
      ctx.stroke();
      ctx.restore();
    }
    let ca = recorte(en.a, ux, uy), cb = recorte(en.b, ux, uy);
    // Acortado por la perspectiva, el aire de los rótulos se lo comería entero y el átomo parecería suelto: se cede ese aire.
    const falta = 0.45 * l - (l - ca - cb);
    if (falta > 0 && ca + cb > 0) {
      const ja = Math.min(ca, recorte(en.a, ux, uy, true)), jb = Math.min(cb, recorte(en.b, ux, uy, true));
      const cede = Math.min(1, falta / Math.max(1e-6, ca + cb - ja - jb));
      ca -= (ca - ja) * cede;
      cb -= (cb - jb) * cede;
    }
    if (ca + cb > 0.94 * l) return; // Casi de frente: los rótulos se tocan y no queda enlace que ver.
    const za = z[en.a], zb = z[en.b];
    ctx.fillStyle = tinta(NEGRO, (za + zb) / 2);
    for (const tr of en.trazos) {
      const tx = x[tr.b] - x[tr.a], ty = y[tr.b] - y[tr.a];
      const tl = Math.hypot(tx, ty);
      if (tl < 0.5) continue;
      const vx = tx / tl, vy = ty / tl;
      // El trazo desplazado empieza ya más dentro: sólo se recorta lo que le falta.
      const da = Math.max(0, ca - ((x[tr.a] - x[en.a]) * ux + (y[tr.a] - y[en.a]) * uy));
      const db = Math.max(0, cb - ((x[en.b] - x[tr.b]) * ux + (y[en.b] - y[tr.b]) * uy));
      if (da + db >= tl) continue;
      const ax = x[tr.a] + vx * da, ay = y[tr.a] + vy * da, bx = x[tr.b] - vx * db, by = y[tr.b] - vy * db;
      // Más grueso el extremo cercano: el trazo se afila hacia el fondo.
      const wa = g * (1 + 0.4 * za), wb = g * (1 + 0.4 * zb);
      const an = Math.atan2(vy, vx);
      ctx.beginPath();
      ctx.arc(ax, ay, wa, an + Math.PI / 2, an + Math.PI * 1.5);
      ctx.arc(bx, by, wb, an - Math.PI / 2, an + Math.PI / 2);
      ctx.closePath();
      ctx.fill();
    }
  };

  const pintarCirculo = (k: number) => {
    const c = escena.circulos[k];
    const prof = c.atomos.reduce((s, i) => s + z[i], 0) / c.atomos.length;
    ctx.strokeStyle = tinta(NEGRO, prof);
    ctx.lineWidth = 2 * g * (1 + 0.4 * prof);
    ctx.lineJoin = "round";
    ctx.beginPath();
    c.puntos.forEach((i, n) => (n ? ctx.lineTo(x[i], y[i]) : ctx.moveTo(x[i], y[i])));
    ctx.closePath();
    ctx.stroke();
  };

  const pintarRotulo = (i: number) => {
    const r = escena.rotulos[i];
    if (!r) return;
    const cx = x[i], cy = y[i] + 0.5 * e;
    const w = anchoDe(ctx, r.texto) * e;
    const aLaIzquierda = izquierda[i];
    const partes: { t: string; x: number; y: number; f: number }[] = [{ t: r.texto, x: cx - w / 2, y: cy, f: letra }];
    let fin = cx + w / 2;
    if (r.hidrogenos > 0) {
      const wh = anchoDe(ctx, "H") * e;
      const num = r.hidrogenos > 1 ? String(r.hidrogenos) : "";
      const wn = num ? (anchoDe(ctx, num) + 0.8) * e : 0;
      const x0 = aLaIzquierda ? cx - w / 2 - wn - wh : fin - 0.4 * e;
      partes.push({ t: "H", x: x0, y: cy, f: letra });
      // El subíndice de Ketcher es del mismo cuerpo, 3 px más abajo.
      if (num) partes.push({ t: num, x: x0 + wh + 0.5 * e, y: cy + 3 * e, f: letra });
      if (!aLaIzquierda) fin = x0 + wh + wn;
    }
    if (r.carga) partes.push({ t: r.carga, x: fin + 0.5 * e, y: cy - 5 * e, f: letra * 0.85 });
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.lineJoin = "round";
    ctx.strokeStyle = FONDO;
    ctx.lineWidth = 4 * e;
    for (const q of partes) { ctx.font = `${q.f}px ${FUENTE}`; ctx.strokeText(q.t, q.x, q.y); }
    ctx.fillStyle = tinta(r.color, z[i]);
    for (const q of partes) { ctx.font = `${q.f}px ${FUENTE}`; ctx.fillText(q.t, q.x, q.y); }
  };

  // De atrás adelante, cada cosa a su profundidad. El rótulo va con su átomo, por encima de los enlaces que llegan a él.
  const orden: { z: number; tipo: 0 | 1 | 2; i: number }[] = [];
  escena.enlaces.forEach((en, i) => orden.push({ z: (z[en.a] + z[en.b]) / 2, tipo: 0, i }));
  escena.circulos.forEach((c, i) => orden.push({ z: c.atomos.reduce((s, j) => s + z[j], 0) / c.atomos.length, tipo: 1, i }));
  escena.rotulos.forEach((r, i) => { if (r) orden.push({ z: z[i] + 0.02, tipo: 2, i }); });
  orden.sort((a, b) => a.z - b.z || a.tipo - b.tipo);
  for (const o of orden) {
    if (o.tipo === 0) pintarEnlace(o.i);
    else if (o.tipo === 1) pintarCirculo(o.i);
    else pintarRotulo(o.i);
  }

  if (adornos.numeros) {
    const cuerpo = Math.round(letra * 0.7 * 2) / 2;
    ctx.font = `${cuerpo}px ${FUENTE}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3 * e;
    ctx.strokeStyle = FONDO;
    for (let i = 0; i < escena.modelo.atomos.length; i++) {
      // En el hueco más ancho entre sus enlaces; los hidrógenos del rótulo cuentan como uno más.
      const lados = escena.vecinos[i].map((j) => Math.atan2(y[j] - y[i], x[j] - x[i]));
      if (escena.rotulos[i]?.hidrogenos) lados.push(izquierda[i] ? Math.PI : 0);
      lados.sort((a, b) => a - b);
      let hueco = 0, rumbo = -Math.PI / 4;
      lados.forEach((a, n) => {
        const abre = n + 1 < lados.length ? lados[n + 1] - a : lados[0] + TAU - a;
        if (abre > hueco + 1e-6) { hueco = abre; rumbo = a + abre / 2; }
      });
      const d = (escena.rotulos[i] ? 14 : 9.5) * e;
      const nx = x[i] + Math.cos(rumbo) * d, ny = y[i] + Math.sin(rumbo) * d, texto = String(i + 1);
      ctx.strokeText(texto, nx, ny);
      ctx.fillStyle = tinta(NUMERO, z[i]);
      ctx.fillText(texto, nx, ny);
    }
  }

  if (adornos.senalado !== null && adornos.senalado < escena.modelo.atomos.length) {
    const i = adornos.senalado;
    ctx.strokeStyle = COLOR_SENALADO;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(x[i], y[i], radioDeMarca, 0, TAU);
    ctx.stroke();
  }
}

import { describe, expect, it } from "vitest";
import { IDENTIDAD, multiplicar, rotX, rotY, type ModeloElevacion } from "../elevacion";
import { anclar, anillosDe, clave, crucesDe, dibujarEscena, extension, montarEscena, proyectarEscena, type DibujoDeKetcher, type Mirada } from "../elevacionEscena";

type Sitio = [string, number, number, number, number];

/** Átomos como [elemento, x, y del dibujo, y z y desvío en x de la geometría]. */
function modeloCon(atomos: Sitio[], enlaces: [number, number, (1 | 2 | 3)?][], extra: Partial<ModeloElevacion> = {}): ModeloElevacion {
  return {
    contrato: "elevacion/v1", fuente: "conformador_calculado", lienzo: 300, svg: "", desajuste_px: 1, enlace_px: 30, razon_enlaces: 0.1, fiel: true,
    dibujo: { fuente: "ketcher", motivo: null },
    atomos: atomos.map(([elemento, x, y, z, dx]) => ({ elemento, carga: 0, hidrogenos: 0, plano: [x, y], xyz: [x + dx, y, z] })),
    enlaces: enlaces.map(([a, b, orden = 1]) => ({ a, b, orden })),
    ...extra,
  };
}

/** Un benceno con su O, de enlace 30 px. */
const anillo: Sitio[] = Array.from({ length: 6 }, (_, i) => ["C", 150 + 30 * Math.sin((i * Math.PI) / 3), 150 - 30 * Math.cos((i * Math.PI) / 3), 0, 0]);
const fenol = modeloCon([...anillo, ["O", 150, 90, 6, 0]], [[0, 1, 2], [1, 2], [2, 3, 2], [3, 4], [4, 5, 2], [5, 0], [0, 6]]);

const enKetcher = (m: ModeloElevacion, k: number, dx: number, dy: number, aromaticos: [number, number][] = []): DibujoDeKetcher => ({
  atomos: m.atomos.map((a) => ({ elemento: a.elemento, x: dx + k * a.plano[0], y: dy + k * a.plano[1] })),
  aromaticos,
});

const mirada = (m: Partial<Mirada> = {}): Mirada => ({
  R: IDENTIDAD, s: 1, escala: 1.5, zoom: 1, px: 0, py: 0, ancho: 700, alto: 480, k: 1.3, dx: 40, dy: 20, mezcla: 1, desde: null, ...m,
});

describe("ancla: la molécula se levanta de donde Ketcher la tiene", () => {
  it("encuentra la escala y el desplazamiento sin depender del orden de los átomos", () => {
    const d = enKetcher(fenol, 1.333, 87, -12);
    const revuelto = { ...d, atomos: [...d.atomos].reverse() };
    const a = anclar(fenol, revuelto);
    expect(a?.k).toBeCloseTo(1.333, 6);
    expect(a?.dx).toBeCloseTo(87, 6);
    expect(a?.dy).toBeCloseTo(-12, 6);
  });

  it("traduce los enlaces aromáticos de Ketcher a los átomos del modelo", () => {
    const d = enKetcher(fenol, 1, 0, 0, [[0, 1]]);
    // Con el orden invertido, el átomo i de Ketcher es el 6 − i del modelo.
    const a = anclar(fenol, { atomos: [...d.atomos].reverse(), aromaticos: [[6, 5]] });
    expect([...(a?.aromaticos ?? [])]).toEqual([clave(0, 1)]);
  });

  it("no ancla si un átomo no cae en su sitio, si cambia un elemento, si faltan átomos o si el dibujo es de RDKit", () => {
    const d = enKetcher(fenol, 1.3, 10, 10);
    const con = (f: (a: DibujoDeKetcher["atomos"]) => void) => { const c = structuredClone(d); f(c.atomos); return c; };
    expect(anclar(fenol, d)).not.toBeNull();
    expect(anclar(fenol, con((a) => { a[3].x += 25; }))).toBeNull();
    expect(anclar(fenol, con((a) => { a[6].elemento = "N"; }))).toBeNull();
    expect(anclar(fenol, con((a) => { a.pop(); }))).toBeNull();
    expect(anclar({ ...fenol, dibujo: { fuente: "rdkit", motivo: null } }, d)).toBeNull();
    expect(anclar(fenol, null)).toBeNull();
  });

  it("los hidrógenos dibujados no cuentan", () => {
    const d = enKetcher(fenol, 1.3, 10, 10);
    expect(anclar(fenol, { ...d, atomos: [...d.atomos, { elemento: "H", x: 0, y: 0 }] })).not.toBeNull();
  });
});

describe("proyección", () => {
  it("sin levantar, cada átomo está exactamente donde lo tiene Ketcher, esté como esté girada", () => {
    const m = mirada({ s: 0, R: multiplicar(rotX(0.7), rotY(2)) });
    const p = proyectarEscena(montarEscena(fenol), m);
    fenol.atomos.forEach((a, i) => {
      expect(p.x[i]).toBeCloseTo(m.dx + m.k * a.plano[0], 9);
      expect(p.y[i]).toBeCloseTo(m.dy + m.k * a.plano[1], 9);
      expect(Math.abs(p.z[i])).toBe(0);
    });
  });

  it("girarla sobre el eje vertical no cambia lo que ocupa: el encuadre no respira", () => {
    const e = montarEscena(fenol);
    const inclinada = rotX(0.35);
    const quieta = extension(e, inclinada);
    for (const angulo of [0.4, 1.7, 3, 5.5]) {
      const girada = extension(e, multiplicar(rotY(angulo), inclinada));
      expect(girada.ancho).toBeCloseTo(quieta.ancho, 6);
      expect(girada.alto).toBeCloseTo(quieta.alto, 6);
    }
  });

  it("lo cercano se ve mayor que lo lejano", () => {
    const e = montarEscena(modeloCon([["C", 100, 100, 40, 0], ["C", 130, 100, 40, 0], ["C", 100, 130, -40, 0], ["C", 130, 130, -40, 0]], [[0, 1], [2, 3], [0, 2]]));
    const p = proyectarEscena(e, mirada());
    expect(Math.abs(p.x[1] - p.x[0])).toBeGreaterThan(Math.abs(p.x[3] - p.x[2]));
  });

  it("entre dos geometrías empieza en la anterior y acaba en la nueva", () => {
    const otra = modeloCon([...anillo, ["O", 150, 90, 24, 9]], [[0, 1, 2], [1, 2], [2, 3, 2], [3, 4], [4, 5, 2], [5, 0], [0, 6]]);
    const desde = montarEscena(otra, undefined, fenol).xyz;
    const antes = proyectarEscena(montarEscena(fenol), mirada());
    const inicio = proyectarEscena(montarEscena(otra), mirada({ mezcla: 0, desde }));
    // El punto de vista depende del tamaño de la nueva: un par de centésimas de px, no un salto.
    for (let i = 0; i < 7; i++) expect(Math.abs(inicio.x[i] - antes.x[i])).toBeLessThan(0.1);
    const fin = proyectarEscena(montarEscena(otra), mirada({ mezcla: 1, desde }));
    expect([...fin.x]).toEqual([...proyectarEscena(montarEscena(otra), mirada()).x]);
  });
});

describe("escena", () => {
  it("anillosDe: dos anillos fusionados son dos, y una cadena ninguno", () => {
    const naftaleno: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [4, 6], [6, 7], [7, 8], [8, 9], [9, 5]];
    expect(anillosDe(naftaleno).map((a) => a.length).sort()).toEqual([6, 6]);
    expect(anillosDe([[0, 1], [1, 2]])).toEqual([]);
  });

  it("dibuja el anillo como lo dibujó Ketcher: con círculo si es aromático, con dobles si no", () => {
    const ciclo = [0, 1, 2, 3, 4, 5].map((i) => clave(i, (i + 1) % 6));
    const conCirculo = montarEscena(fenol, new Set(ciclo));
    expect(conCirculo.circulos).toHaveLength(1);
    expect(conCirculo.enlaces.every((e) => e.trazos.length === 1)).toBe(true);
    const conDobles = montarEscena(fenol);
    expect(conDobles.circulos).toHaveLength(0);
    expect(conDobles.enlaces.filter((e) => e.trazos.length === 2)).toHaveLength(3);
  });

  it("un enlace que la preparación cambió no conserva el círculo del dibujo", () => {
    const ciclo = [0, 1, 2, 3, 4, 5].map((i) => clave(i, (i + 1) % 6));
    const cambiado = { ...fenol, especie_acoplada: { cambios: { atomos: [], enlaces: [{ a: 0, b: 1, orden: [1.5, 1] }] } } } as unknown as ModeloElevacion;
    expect(montarEscena(cambiado, new Set(ciclo)).circulos).toHaveLength(0);
  });

  it("el segundo trazo de un doble enlace gira con la molécula: con el anillo de canto, se cierra", () => {
    const e = montarEscena(fenol);
    const doble = e.enlaces[0];
    const separacion = (R: Mirada["R"]) => {
      const p = proyectarEscena(e, mirada({ R }));
      const t = doble.trazos[1];
      const ux = p.x[doble.b] - p.x[doble.a], uy = p.y[doble.b] - p.y[doble.a];
      return Math.abs((p.x[t.a] - p.x[doble.a]) * uy - (p.y[t.a] - p.y[doble.a]) * ux) / Math.hypot(ux, uy);
    };
    expect(separacion(IDENTIDAD)).toBeGreaterThan(5);
    expect(separacion(rotX(Math.PI / 2))).toBeLessThan(0.6);
  });

  it("sólo hay corte donde dos enlaces que no se tocan se cruzan, y delante va el cercano", () => {
    const cruz = montarEscena(modeloCon([["C", 100, 150, 20, 0], ["C", 200, 150, 20, 0], ["C", 150, 100, -20, 0], ["C", 150, 200, -20, 0]], [[0, 1], [2, 3], [1, 2]]));
    const cruces = crucesDe(cruz, proyectarEscena(cruz, mirada()));
    expect(cruces).toHaveLength(1);
    expect(cruces[0]).toMatchObject({ delante: 0, detras: 1 });
    // Un anillo plano visto de frente no se cruza consigo mismo: el halo de antes sí le comía los enlaces.
    const e = montarEscena(fenol);
    expect(crucesDe(e, proyectarEscena(e, mirada()))).toEqual([]);
  });
});

/** Un contexto 2D que anota lo que se le pide. */
function contexto() {
  const llamadas: { que: string; args: unknown[] }[] = [];
  const estado: Record<string, unknown> = {};
  const ctx = new Proxy(estado, {
    get: (o, k: string) => {
      if (k === "measureText") return (t: string) => ({ width: t.length * 9 });
      if (k in o) return o[k];
      return (...args: unknown[]) => { llamadas.push({ que: k, args }); };
    },
    set: (o, k: string, v) => { if (k === "font" && o.font !== v) llamadas.push({ que: "fuente", args: [v] }); o[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, llamadas };
}
const sinAdornos = { marcas: [], resaltados: [], colorDelResalte: "#000", senalado: null, numeros: false };

describe("pintado", () => {
  it("al cambiar el encuadre poco a poco no pide una fuente nueva en cada fotograma", () => {
    const e = montarEscena(fenol);
    const { ctx, llamadas } = contexto();
    for (let i = 0; i < 60; i++) {
      const m = mirada({ escala: 1.5 + i * 0.002 });
      dibujarEscena(ctx, e, proyectarEscena(e, m), m, sinAdornos);
    }
    const tamanos = new Set(llamadas.filter((l) => l.que === "fuente").map((l) => l.args[0]));
    // Los 13 px de medir y los medios píxeles por los que pasa: no 60 fuentes.
    expect(tamanos.size).toBeLessThanOrEqual(6);
    for (const f of tamanos) expect((parseFloat(String(f)) * 2) % 1).toBe(0);
  });

  it("los números de átomo empiezan en 1, como en las notas, y sólo salen si se piden", () => {
    const e = montarEscena(fenol);
    const m = mirada();
    const textos = (numeros: boolean) => {
      const { ctx, llamadas } = contexto();
      dibujarEscena(ctx, e, proyectarEscena(e, m), m, { ...sinAdornos, numeros });
      return llamadas.filter((l) => l.que === "fillText").map((l) => l.args[0]);
    };
    expect(textos(false)).toEqual(["O"]);
    expect(textos(true)).toEqual(expect.arrayContaining(["1", "7"]));
    expect(textos(true)).toHaveLength(8);
  });

  it("un enlace casi de frente no desaparece bajo el rótulo mientras quepa algo de él", () => {
    const co = montarEscena(modeloCon([["C", 100, 100, 0, 0], ["C", 130, 100, 0, 0], ["O", 160, 100, 0, 0]], [[0, 1], [1, 2]]));
    const m = mirada({ escala: 0.75 });
    const p = proyectarEscena(co, m);
    // C–O visto casi de frente, 8,5 px: el hueco que deja Ketcher (8,4) no dejaría nada de él.
    p.x[2] = p.x[1] + 8.5;
    const { ctx, llamadas } = contexto();
    dibujarEscena(ctx, co, p, m, sinAdornos);
    expect(llamadas.filter((l) => l.que === "fill")).toHaveLength(2);
  });
});

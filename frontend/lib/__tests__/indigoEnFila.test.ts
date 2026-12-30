/**
 * Ninguna petición a Indigo recibe la respuesta de otra (`lib/indigoEnFila.ts`).
 *
 * El 2026-12-29 un caso guardó un molfile como SMILES y perdió su comprobación previa. Aquí corre el servicio REAL de
 * ketcher-standalone sobre un worker de mentira que contesta como el suyo (`indigoWorker`): una respuesta por petición, en
 * orden, y con el dibujo de entrada sólo en `convert`. Las pruebas «sin la fila» son el control: demuestran que el banco
 * ve el fallo. Si una versión nueva de Ketcher lo arregla, fallarán ellas, y se podrá decidir si la fila sobra.
 */
import type { ChemicalMimeType, StructServiceProvider } from "ketcher-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conIndigoEnFila, crearFila } from "../indigoEnFila";

// paper.js, que ketcher-core carga, pide un lienzo 2D al importarse, y jsdom no tiene.
vi.hoisted(() => {
  const lienzo: unknown = new Proxy(() => undefined, { get: (_o, k) => (k === Symbol.toPrimitive ? () => 0 : lienzo), set: () => true, apply: () => lienzo });
  HTMLCanvasElement.prototype.getContext = (() => lienzo) as never;
});

type Mensaje = { type: number; data?: { struct: string; format?: string } };
const MOLFILE = "\n  -INDIGO-12292606292D\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\nM  END\n";
const DIBUJO = '{"root":{"nodes":[{"$ref":"mol0"}]}}';
/** `ChemicalMimeType` de ketcher-core. */
const SMILES = "chemical/x-daylight-smiles" as ChemicalMimeType, MOL = "chemical/x-mdl-molfile" as ChemicalMimeType;
const INFO = 0, CONVERTIR = 1, CARGAR = 2;

class WorkerDeMentira {
  static ultimo: WorkerDeMentira;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  recibidos: Mensaje[] = [];
  sinContestar: Mensaje[] = [];
  fallos = new Set<number>();
  terminado = false;
  constructor() { WorkerDeMentira.ultimo = this; }
  postMessage(m: Mensaje) { this.recibidos.push(m); this.sinContestar.push(m); }
  terminate() { this.terminado = true; }
  /** Contesta la petición más antigua, como el worker de Indigo. */
  contestar() {
    const m = this.sinContestar.shift();
    if (!m) return false;
    const salida = m.type === CONVERTIR ? (m.data?.format === "molfile" ? MOLFILE : "CCO")
      : m.type === CARGAR ? { struct: `cargado:${m.data?.struct}` } : "1.46.0";
    const n = this.recibidos.indexOf(m);
    this.onmessage?.({ data: this.fallos.has(n)
      ? { type: m.type, hasError: true, error: "no se puede", inputData: m.data?.struct }
      : { type: m.type, hasError: false, payload: salida, ...(m.type === CONVERTIR ? { inputData: m.data?.struct } : {}) } });
    return true;
  }
  async contestarTodo() {
    for (let i = 0; i < 50; i++) { await Promise.resolve(); if (i % 5 === 4) this.contestar(); }
  }
}

let ketcher: StructServiceProvider;
beforeEach(async () => {
  vi.resetModules(); // El worker de Ketcher es un módulo: uno nuevo por prueba.
  vi.stubGlobal("Worker", WorkerDeMentira);
  // El mismo servicio que usa la aplicación, sin los 21 MB del WASM dentro del archivo. Su paquete no publica los tipos de esta entrada.
  // @ts-expect-error TS7016
  const { StandaloneStructServiceProvider } = await import("ketcher-standalone/dist/binaryWasmNoRender");
  ketcher = new StandaloneStructServiceProvider() as StructServiceProvider;
});
afterEach(() => vi.unstubAllGlobals());

const aSmiles = { struct: DIBUJO, output_format: SMILES };
const aMolfile = { struct: DIBUJO, output_format: MOL };
const texto = (r: { struct: string }) => r.struct;

describe("el SMILES y el molfile del mismo dibujo, a la vez", () => {
  it("sin la fila, Ketcher da a las dos lecturas la primera respuesta (control)", async () => {
    const s = ketcher.createStructService({});
    const lecturas = Promise.all([s.convert(aMolfile), s.convert(aSmiles)]);
    await WorkerDeMentira.ultimo.contestarTodo();
    expect((await lecturas).map(texto)).toEqual([MOLFILE, MOLFILE]);
  });

  it.each([["el molfile", [aMolfile, aSmiles], [MOLFILE, "CCO"]], ["el SMILES", [aSmiles, aMolfile], ["CCO", MOLFILE]]] as const)(
    "con la fila, cada una recibe la suya (primero %s)", async (_quien, pedidas, esperadas) => {
      const s = conIndigoEnFila(ketcher).createStructService({});
      const lecturas = Promise.all(pedidas.map((d) => s.convert(d)));
      await WorkerDeMentira.ultimo.contestarTodo();
      expect((await lecturas).map(texto)).toEqual(esperadas);
    });

  it("nunca hay dos peticiones en el worker, sean del tipo que sean", async () => {
    const s = conIndigoEnFila(ketcher).createStructService({});
    const todas = Promise.all([s.info(), s.layout(aMolfile), s.convert(aSmiles), s.convert(aMolfile), s.layout(aSmiles)]);
    const w = WorkerDeMentira.ultimo;
    const tipos: number[] = [];
    for (let i = 0; i < 60; i++) {
      await Promise.resolve();
      expect(w.sinContestar.length).toBeLessThanOrEqual(1);
      if (i % 6 === 5 && w.sinContestar.length) { tipos.push(w.sinContestar[0].type); w.contestar(); }
    }
    await todas;
    expect(tipos).toEqual([INFO, CARGAR, CONVERTIR, CONVERTIR, CARGAR]);
  });
});

describe("dos editores y un solo worker", () => {
  const delCaso = (n: number) => ({ struct: `caso-${n}`, output_format: MOL });

  it("sin la fila, el caso nuevo carga la molécula del anterior (control)", async () => {
    void ketcher.createStructService({}).layout(delCaso(1));
    const nuevo = ketcher.createStructService({}).layout(delCaso(2));
    await WorkerDeMentira.ultimo.contestarTodo();
    expect((await nuevo).struct).toBe("cargado:caso-1");
  });

  it("con la fila, cada caso carga la suya", async () => {
    const enFila = conIndigoEnFila(ketcher);
    const anterior = enFila.createStructService({}).layout(delCaso(1));
    const nuevo = enFila.createStructService({}).layout(delCaso(2));
    await WorkerDeMentira.ultimo.contestarTodo();
    expect([(await anterior).struct, (await nuevo).struct]).toEqual(["cargado:caso-1", "cargado:caso-2"]);
  });

  it("cerrar un editor no apaga el worker de los demás", async () => {
    const enFila = conIndigoEnFila(ketcher);
    enFila.createStructService({}).destroy?.();
    const lectura = enFila.createStructService({}).convert(aSmiles);
    await WorkerDeMentira.ultimo.contestarTodo();
    expect(WorkerDeMentira.ultimo.terminado).toBe(false);
    expect((await lectura).struct).toBe("CCO");
  });

  it("cada petición se hace con el identificador de su editor", async () => {
    const vistos: string[] = [];
    let actual = "";
    const falso = { mode: "standalone", createStructService: () => ({
      addKetcherId: (id: string) => { actual = id; }, convert: async () => { vistos.push(actual); return { struct: "", format: "" }; },
    }) } as unknown as StructServiceProvider;
    const enFila = conIndigoEnFila(falso);
    const a = enFila.createStructService({}), b = enFila.createStructService({});
    a.addKetcherId("editor-a"); b.addKetcherId("editor-b");
    await Promise.all([a.convert(aSmiles), b.convert(aSmiles), a.convert(aSmiles)]);
    expect(vistos).toEqual(["editor-a", "editor-b", "editor-a"]);
  });
});

describe("un fallo no detiene la fila", () => {
  it("la petición que falla se rechaza y la siguiente recibe lo suyo", async () => {
    const s = conIndigoEnFila(ketcher).createStructService({});
    WorkerDeMentira.ultimo.fallos.add(0);
    const primera = s.convert(aMolfile).catch((e: Error) => e.message);
    const segunda = s.convert(aSmiles);
    await WorkerDeMentira.ultimo.contestarTodo();
    expect(await primera).toBe("no se puede");
    expect((await segunda).struct).toBe("CCO");
  });

  it("tampoco si la tarea lanza antes de llegar al worker", async () => {
    const enFila = crearFila();
    await expect(enFila(() => { throw new Error("formato desconocido"); })).rejects.toThrow("formato desconocido");
    await expect(enFila(async () => 7)).resolves.toBe(7);
  });
});

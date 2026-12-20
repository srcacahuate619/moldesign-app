/**
 * El Mol* desechable de Moldex: se crea al pedirlo y se destruye del todo al devolverlo. Nada pasa a otro dueño.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { crearMolstarDesechable, cuentaDeDesechables } from "../molstarDesechable";

function visorFalso() {
  const estructuras: string[] = [];
  return {
    estructuras,
    plugin: {
      animationLoop: { stop: vi.fn() },
      clear: vi.fn(async () => { await Promise.resolve(); estructuras.length = 0; }),
    },
    dispose: vi.fn(),
  };
}

const destino = () => { const d = document.createElement("div"); document.body.appendChild(d); return d; };
const caja = () => document.querySelector<HTMLElement>("[data-molstar-desechable]");

beforeEach(() => { document.body.innerHTML = ""; });

describe("crearMolstarDesechable", () => {
  it("crea el visor en una caja propia dentro de quien lo pide", async () => {
    const d = destino();
    const visor = visorFalso();
    const crear = vi.fn(async () => visor);
    const prestamo = await crearMolstarDesechable(d, crear);
    expect(caja()?.parentElement).toBe(d);
    expect(crear).toHaveBeenCalledWith(caja());
    expect(prestamo.visor).toBe(visor);
  });

  it("devolver lo destruye: para el bucle, `dispose()`, saca la caja y suelta el visor", async () => {
    const visor = visorFalso();
    const antes = { ...cuentaDeDesechables };
    const prestamo = await crearMolstarDesechable(destino(), async () => visor);
    expect(cuentaDeDesechables.vivos).toBe(antes.vivos + 1);
    prestamo.devolver();
    expect(visor.plugin.animationLoop.stop).toHaveBeenCalled();
    expect(visor.dispose).toHaveBeenCalledTimes(1);
    expect(caja()).toBeNull();
    expect(prestamo.visor).toBeNull();
    expect(cuentaDeDesechables.vivos).toBe(antes.vivos);
    expect(cuentaDeDesechables.destruidos).toBe(antes.destruidos + 1);
    // Dos veces no destruye dos veces.
    prestamo.descartar();
    expect(visor.dispose).toHaveBeenCalledTimes(1);
    expect(cuentaDeDesechables.destruidos).toBe(antes.destruidos + 1);
  });

  it("las cargas van en orden, cada una parte de un visor vacío y la que quedó vieja no sigue", async () => {
    const visor = visorFalso();
    const prestamo = await crearMolstarDesechable(destino(), async () => visor);
    let soltar!: () => void;
    const aMedias = new Promise<void>((r) => { soltar = r; });
    let empezo!: () => void;
    const haEmpezado = new Promise<void>((r) => { empezo = r; });
    const primera = prestamo.cargar(async (v, vigente) => {
      v.estructuras.push("A");
      empezo();
      await aMedias;
      if (vigente()) v.estructuras.push("A-bolsillo");
    });
    await haEmpezado;
    // Llega otro complejo mientras el primero está a medias.
    const segunda = prestamo.cargar(async (v) => { v.estructuras.push("B"); });
    soltar();
    await Promise.all([primera, segunda]);
    expect(visor.estructuras).toEqual(["B"]);
    expect(visor.plugin.clear).toHaveBeenCalledTimes(1);
  });

  it("actualizar no vacía la escena", async () => {
    const visor = visorFalso();
    const prestamo = await crearMolstarDesechable(destino(), async () => visor);
    await prestamo.cargar(async (v) => { v.estructuras.push("receptor"); });
    await prestamo.actualizar(async (v) => { v.estructuras.push("ligando"); });
    expect(visor.estructuras).toEqual(["receptor", "ligando"]);
  });

  it("tras destruirlo, nada encolado llega a ejecutarse", async () => {
    const visor = visorFalso();
    const prestamo = await crearMolstarDesechable(destino(), async () => visor);
    const trabajo = vi.fn(async () => {});
    const pendiente = prestamo.cargar(trabajo);
    prestamo.devolver();
    await pendiente;
    expect(trabajo).not.toHaveBeenCalled();
  });

  it("si crear falla, no queda ninguna caja a medias", async () => {
    await expect(crearMolstarDesechable(destino(), async () => { throw new Error("sin contexto"); })).rejects.toThrow("sin contexto");
    expect(caja()).toBeNull();
  });
});

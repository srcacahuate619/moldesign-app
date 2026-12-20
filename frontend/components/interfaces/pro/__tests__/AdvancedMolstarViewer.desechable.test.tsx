import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { cuentaDeVisores, olvidarResidente } from "../../../../lib/molstarResidente";
import { cuentaDeDesechables } from "../../../../lib/molstarDesechable";
import type { EstadoVisorMolstar } from "../../../../lib/molstarEstado";
import { reiniciarComprobacionWebGL } from "../../../../lib/webgl";
import AdvancedMolstarViewer from "../AdvancedMolstarViewer";

const getContextOriginal = HTMLCanvasElement.prototype.getContext;
const PROTEINA = "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n";
const POSE_1 = "Pose1\n  MolDesign\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    1.0000    1.0000    1.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n";
const POSE_2 = "Pose2\n  MolDesign\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    2.0000    2.0000    2.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n";

function molstarConArbol() {
  let seq = 0;
  const structures: Array<{ cell: { transform: { ref: string }; obj?: { data?: { models: Array<{ entities: { data: { pdbx_description: { rowCount: number; value: (i: number) => string[] } } } }> } } } }> = [];
  const deletedRefs: string[] = [];
  const rawLoads: Array<{ ref: string; data: string; label?: string }> = [];
  const parseFormats: string[] = [];
  const presetCalls: Array<{ preset: string }> = [];
  const reprCalls: Array<{ type?: string; typeParams?: { visuals?: string[] }; color?: string; colorParams?: { value?: number } }> = [];
  const entityDescriptions: string[][] = [];
  const cameraSnapshot = { position: [10, 20, 30], target: [1, 2, 3], radius: 15 };
  const setSnapshot = vi.fn();
  const clear = vi.fn(async () => { structures.length = 0; });

  const crearModelo = () => {
    const desc = ["Unknown Entity"];
    entityDescriptions.push(desc);
    return {
      entities: {
        data: {
          pdbx_description: { rowCount: 1, value: () => desc },
        },
      },
    };
  };

  const visor = {
    deletedRefs,
    rawLoads,
    parseFormats,
    presetCalls,
    reprCalls,
    entityDescriptions,
    setSnapshot,
    clear,
    plugin: {
      canvas3d: {
        props: { renderer: { backgroundColor: 0xffffff } },
        setProps: vi.fn(),
        didDraw: { subscribe: (f: () => void) => { f(); queueMicrotask(f); return { unsubscribe: () => {} }; } },
        requestDraw: vi.fn(),
      },
      selectionMode: false,
      behaviors: { interaction: { selectionMode: { subscribe: (f: (v: boolean) => void) => { f(false); return { unsubscribe: () => {} }; } } } },
      layout: { events: { updated: { subscribe: () => ({ unsubscribe: () => {} }) } }, state: { isExpanded: false }, setProps: vi.fn() },
      clear,
      builders: {
        data: {
          rawData: vi.fn(async ({ data, label }: { data: string; label?: string }) => {
            const ref = `raw-${++seq}`;
            rawLoads.push({ ref, data, label });
            return { ref };
          }),
        },
        structure: {
          parseTrajectory: vi.fn(async (raw: { ref: string }, format: string) => {
            parseFormats.push(format);
            return { ref: `traj-${raw.ref}` };
          }),
          createModel: vi.fn(async (traj: { ref: string }) => ({ ref: `model-${traj.ref}`, obj: { data: crearModelo() } })),
          createStructure: vi.fn(async (model: { ref: string; obj?: { data?: unknown } }) => ({
            ref: `struct-${model.ref}`,
            obj: { data: { models: model.obj?.data ? [model.obj.data] : [] } },
          })),
          representation: {
            addRepresentation: vi.fn(async (_structure: { ref: string }, params: { type?: string; typeParams?: { visuals?: string[] }; color?: string; colorParams?: { value?: number } }) => {
              reprCalls.push(params);
            }),
          },
          hierarchy: {
            applyPreset: vi.fn(async (traj: { ref: string }, preset: string) => {
              presetCalls.push({ preset });
              structures.push({ cell: { transform: { ref: `struct-${traj.ref}` }, obj: { data: { models: [crearModelo()] } } } });
            }),
          },
        },
      },
      state: {
        data: {
          build: () => {
            const pending: string[] = [];
            return {
              delete(ref: string) {
                pending.push(ref);
                return this;
              },
              async commit() {
                deletedRefs.push(...pending);
              },
            };
          },
        },
      },
      managers: {
        structure: { hierarchy: { current: { structures } } },
        camera: {
          getSnapshot: vi.fn(() => cameraSnapshot),
          setSnapshot,
          reset: vi.fn(),
        },
      },
    },
    loadStructureFromData: vi.fn(async (_data: string, _format: string) => {
      structures.push({ cell: { transform: { ref: `receptor-${++seq}` } } });
    }),
    dispose: vi.fn(),
  };

  (window as { molstar?: unknown }).molstar = {
    Viewer: {
      create: vi.fn(async (contenedor: HTMLElement) => {
        contenedor.appendChild(document.createElement("canvas"));
        return visor;
      }),
    },
  };
  return visor;
}

beforeEach(() => {
  olvidarResidente();
  reiniciarComprobacionWebGL();
  for (const id of ["molstar-css", "molstar-js"]) {
    const marca = document.createElement("meta");
    marca.id = id;
    document.head.appendChild(marca);
  }
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    getExtension: (nombre: string) => (nombre === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 1 } : nombre === "WEBGL_lose_context" ? { loseContext: () => {} } : null),
    getParameter: () => "ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)",
  })) as never;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  olvidarResidente();
  document.getElementById("molstar-css")?.remove();
  document.getElementById("molstar-js")?.remove();
  delete (window as { molstar?: unknown }).molstar;
  HTMLCanvasElement.prototype.getContext = getContextOriginal;
  reiniciarComprobacionWebGL();
});


// Moldex crea su propio Mol* (desechable) y lo destruye al desmontarse; el de Evaluación (residente) ni se entera.
describe("AdvancedMolstarViewer · instancia desechable (Moldex)", () => {
  it("crea un visor propio, no toca el residente y lo destruye al desmontar", async () => {
    const visor = molstarConArbol();
    const antes = { ...cuentaDeDesechables };
    const { unmount } = render(<AdvancedMolstarViewer instancia="desechable" proteinData={PROTEINA} poseData={POSE_1} />);
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });
    expect(cuentaDeVisores.creados).toBe(0);
    expect(document.querySelector("[data-molstar-desechable]")).not.toBeNull();
    expect(document.querySelector("[data-molstar-residente]")).toBeNull();
    expect(cuentaDeDesechables.creados).toBe(antes.creados + 1);

    unmount();
    expect(visor.dispose).toHaveBeenCalledTimes(1);
    expect(cuentaDeDesechables.destruidos).toBe(antes.destruidos + 1);
    expect(document.querySelector("[data-molstar-desechable]")).toBeNull();
  });

  it("al desmontarse entrega cómo lo dejó el usuario: cámara, lienzo, modo selección y capas", async () => {
    const visor = molstarConArbol();
    const guardar = vi.fn();
    const { unmount } = render(
      <AdvancedMolstarViewer instancia="desechable" proteinData={PROTEINA} poseData={POSE_1} onGuardarEstado={guardar} />,
    );
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });
    visor.plugin.selectionMode = true;
    unmount();
    expect(guardar).toHaveBeenCalledTimes(1);
    expect(guardar.mock.calls[0][0]).toEqual({
      camara: { position: [10, 20, 30], target: [1, 2, 3], radius: 15 },
      lienzo: { renderer: { backgroundColor: 0xffffff } },
      seleccion: true,
      capas: { bolsillo: true, interacciones: true },
    });
  });

  it("al volver a crearse aplica lo guardado tras la carga, y la primera carga ya sale con el bolsillo apagado", async () => {
    const visor = molstarConArbol();
    const guardado: EstadoVisorMolstar = {
      camara: { position: [7, 8, 9], target: [0, 0, 0], up: [0, 0, 1], radius: 4 },
      lienzo: { renderer: { backgroundColor: 0x203040 } },
      seleccion: true,
      capas: { bolsillo: false, interacciones: true },
    };
    render(<AdvancedMolstarViewer instancia="desechable" proteinData={PROTEINA} poseData={POSE_1} leerEstadoGuardado={() => guardado} />);
    await waitFor(() => expect(visor.setSnapshot).toHaveBeenCalledWith(guardado.camara, 0), { timeout: 8000 });
    expect(visor.plugin.canvas3d.setProps).toHaveBeenCalledWith(guardado.lienzo);
    expect(visor.plugin.selectionMode).toBe(true);
    // Bolsillo apagado: sólo el ligando, sin la carga del bolsillo, y una sola carga del receptor.
    expect(visor.rawLoads).toHaveLength(1);
    expect(visor.loadStructureFromData).toHaveBeenCalledTimes(1);
  });

  it("un visor cerrado antes de cargar no guarda nada (no pisa la vista del usuario con la de por defecto)", async () => {
    molstarConArbol();
    const guardar = vi.fn();
    const { unmount } = render(<AdvancedMolstarViewer instancia="desechable" onGuardarEstado={guardar} />);
    await waitFor(() => expect(document.querySelector("[data-molstar-desechable]")).not.toBeNull(), { timeout: 8000 });
    unmount();
    expect(guardar).not.toHaveBeenCalled();
  });

  it("Evaluación (sin `instancia`) sigue usando el residente", async () => {
    const visor = molstarConArbol();
    const antes = cuentaDeDesechables.creados;
    const { unmount } = render(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={POSE_1} />);
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });
    expect(cuentaDeVisores.creados).toBe(1);
    expect(cuentaDeDesechables.creados).toBe(antes);
    unmount();
    expect(visor.dispose).not.toHaveBeenCalled();
  });

  it("con `ranuraDeControles` pone en ella accesos directos a acciones de Mol*, y cada uno hace lo mismo que el de Mol*", async () => {
    const visor = molstarConArbol();
    const ranura = document.createElement("div");
    document.body.appendChild(ranura);
    render(<AdvancedMolstarViewer instancia="desechable" proteinData={PROTEINA} poseData={POSE_1} ranuraDeControles={ranura} />);
    const atajos = await waitFor(() => within(ranura).getByRole("group", { name: "Accesos directos de Mol*" }), { timeout: 8000 });
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });

    fireEvent.click(within(atajos).getByRole("button", { name: "Restablecer vista" }));
    expect(visor.plugin.managers.camera.reset).toHaveBeenCalled();

    fireEvent.click(within(atajos).getByRole("button", { name: "Modo selección" }));
    expect(visor.plugin.selectionMode).toBe(true);

    // «Ampliar» no está: en Moldex no hacía nada visible.
    expect(within(atajos).queryByRole("button", { name: "Ampliar" })).toBeNull();

    // El bolsillo del pie es el mismo interruptor que el del menú de capas: apagarlo quita su capa.
    const bolsillo = within(atajos).getByRole("button", { name: "Bolsillo 5 Å" });
    expect(bolsillo).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(bolsillo);
    expect(bolsillo).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(visor.deletedRefs).toContain(visor.rawLoads[1].ref), { timeout: 8000 });
    // Sin interacciones ProLIF no se ofrece su atajo.
    expect(within(atajos).queryByRole("button", { name: /Interacciones/ })).toBeNull();
    ranura.remove();
  });

  it("con interacciones ProLIF, el pie ofrece «Interacciones (n)», encendido como en Evaluación, y apaga la misma capa que el menú de Mol*", async () => {
    const visor = molstarConArbol();
    const ranura = document.createElement("div");
    document.body.appendChild(ranura);
    const interacciones = [{
      type: "hbond", residue: "ASP25", distance: 2.9, angle: null, strength: null,
      ligand_coords: { x: 0, y: 0, z: 0 }, protein_coords: { x: 2.9, y: 0, z: 0 },
    }];
    render(<AdvancedMolstarViewer instancia="desechable" proteinData={PROTEINA} poseData={POSE_1} poseRank={1} interactions={interacciones} ranuraDeControles={ranura} />);
    const atajos = await waitFor(() => within(ranura).getByRole("group", { name: "Accesos directos de Mol*" }), { timeout: 8000 });
    const boton = await waitFor(() => within(atajos).getByRole("button", { name: /Interacciones \(1\)/ }), { timeout: 8000 });
    expect(boton).toHaveAttribute("aria-pressed", "true");
    // Ligando, bolsillo e interacciones (el receptor va aparte): la capa se dibuja.
    await waitFor(() => expect(visor.rawLoads).toHaveLength(3), { timeout: 8000 });
    const capa = visor.rawLoads[2].ref;
    fireEvent.click(boton);
    expect(boton).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(visor.deletedRefs).toContain(capa), { timeout: 8000 });
    ranura.remove();
  });

  it("sin `ranuraDeControles` (Evaluación) no hay accesos directos", async () => {
    const visor = molstarConArbol();
    render(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={POSE_1} />);
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });
    expect(screen.queryByRole("group", { name: "Accesos directos de Mol*" })).toBeNull();
  });
});

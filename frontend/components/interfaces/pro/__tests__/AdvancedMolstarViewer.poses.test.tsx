import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { olvidarResidente } from "../../../../lib/molstarResidente";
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
      canvas3d: {},
      layout: { events: { updated: { subscribe: () => ({ unsubscribe: () => {} }) } }, state: { isExpanded: false } },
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

describe("AdvancedMolstarViewer · cambio de pose sin reiniciar la escena", () => {
  it("reemplaza únicamente el ligando y el bolsillo, no recarga el receptor y conserva la cámara del usuario", async () => {
    const visor = molstarConArbol();
    const { rerender } = render(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={POSE_1} />);

    // Carga inicial: ligando (raw-2) + bolsillo 5 Å (raw-3)
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });
    expect(visor.loadStructureFromData).toHaveBeenCalledTimes(1); // Sólo el receptor
    expect(visor.reprCalls[0]?.type).toBe("ball-and-stick");
    const clearTrasCargaInicial = visor.clear.mock.calls.length;

    rerender(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={POSE_2} />);

    await waitFor(() => expect(visor.rawLoads).toHaveLength(4), { timeout: 8000 });
    // Ni `plugin.clear()` ni una segunda carga del receptor.
    expect(visor.clear).toHaveBeenCalledTimes(clearTrasCargaInicial);
    expect(visor.loadStructureFromData).toHaveBeenCalledTimes(1);
    // Se eliminaron exactamente el ligando y el bolsillo anteriores, y se restauró la cámara sin transición.
    expect(visor.deletedRefs).toEqual([visor.rawLoads[0].ref, visor.rawLoads[1].ref]);
    expect(visor.rawLoads[2].data).toContain("2.0000");
    expect(visor.setSnapshot).toHaveBeenCalledWith(
      { position: [10, 20, 30], target: [1, 2, 3], radius: 15 },
      0,
    );
  });

  it("con showAllPoses carga todas las poses en el mismo receptor con el preset all-models y oculta el bolsillo", async () => {
    const visor = molstarConArbol();
    const { rerender } = render(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={POSE_1} />);
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });
    const clearAntes = visor.clear.mock.calls.length;

    rerender(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={`${POSE_1}${POSE_2}`} showAllPoses />);
    await waitFor(() => expect(visor.rawLoads).toHaveLength(3), { timeout: 8000 });

    expect(visor.clear).toHaveBeenCalledTimes(clearAntes);
    expect(visor.loadStructureFromData).toHaveBeenCalledTimes(1);
    expect(visor.presetCalls.at(-1)).toEqual({ preset: "all-models" });
    expect(visor.rawLoads[2].data).toContain("Pose n.º 1");
    expect(visor.rawLoads[2].data).toContain("Pose n.º 2");
    expect(visor.rawLoads[2].data).not.toContain("Candidato_Ligando_MolDesign");
    expect(visor.entityDescriptions.every((d) => d[0] !== "Unknown Entity")).toBe(true);
    expect(visor.setSnapshot).toHaveBeenCalledWith(
      { position: [10, 20, 30], target: [1, 2, 3], radius: 15 },
      0,
    );
  });

  it("conserva la línea de conteos V2000 en SDF multipose de RDKit/Meeko con título en blanco y etiquetas <meeko>", async () => {
    const rdkitPose = (x: number) =>
      `\n     RDKit          3D\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    ${x}.0000    1.0000    1.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n>  <meeko>\n{"free_energy": -6.3}\n$$$$\n`;
    const visor = molstarConArbol();
    const { rerender } = render(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={rdkitPose(1)} poseRank={1} />);
    await waitFor(() => expect(visor.rawLoads).toHaveLength(2), { timeout: 8000 });
    expect(visor.rawLoads[0].data.split("\n")[0]).toBe("Pose n.º 1");
    expect(visor.entityDescriptions[0]).toEqual(["Ligando acoplado"]);

    rerender(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={`${rdkitPose(1)}${rdkitPose(2)}`} showAllPoses />);
    await waitFor(() => expect(visor.rawLoads).toHaveLength(3), { timeout: 8000 });

    const bloques = visor.rawLoads[2].data.split("$$$$\n").filter(Boolean);
    expect(bloques).toHaveLength(2);
    for (const [idx, bloque] of bloques.entries()) {
      const lineas = bloque.split("\n");
      expect(lineas[0]).toBe(`Pose n.º ${idx + 1}`);
      expect(lineas[1]).toContain("RDKit");
      expect(lineas[3]).toContain("V2000");
      expect(bloque).not.toContain("<meeko>");
    }
  });

  it("dibuja interacciones ProLIF como guiones SDF explícitos y permite apagar/encender sin recargar receptor ni ligando", async () => {
    const visor = molstarConArbol();
    const interactions = [
      {
        type: "hbond",
        residue: "ALA1A",
        residue_name: "ALA",
        residue_number: 1,
        residue_chain: "A",
        distance: 2.8,
        angle: null,
        strength: null,
        ligand_coords: { x: 1, y: 1, z: 1 },
        protein_coords: { x: 0, y: 0, z: 0 },
      },
    ];
    render(<AdvancedMolstarViewer proteinData={PROTEINA} poseData={POSE_1} poseRank={2} interactions={interactions} />);

    // Ligando + Bolsillo 5 Å + Interacciones ProLIF (como SDF con enlaces explícitos por guión)
    await waitFor(() => expect(visor.rawLoads).toHaveLength(3), { timeout: 8000 });
    expect(visor.parseFormats).toEqual(["sdf", "pdb", "sdf"]);
    expect(visor.reprCalls.some((r) => r.color === "uniform" && r.colorParams?.value === 0xfacc15 && r.typeParams?.visuals?.includes("intra-bond"))).toBe(true);
    expect(visor.entityDescriptions.every((d) => d[0] !== "Unknown Entity")).toBe(true);

    // Abrir el menú integrado en la barra derecha de Mol* para acceder a los toggles y la leyenda ProLIF.
    fireEvent.click(screen.getByRole("button", { name: "Capas y vista · MolDesign" }));
    expect(screen.getByText("Interacciones · ProLIF")).toBeInTheDocument();

    const ligandoRef = visor.rawLoads[0].ref;
    const bolsilloRef = visor.rawLoads[1].ref;
    const interaccionRef = visor.rawLoads[2].ref;

    // Apagar Interacciones elimina sólo la capa ProLIF, sin tocar ligando ni bolsillo ni receptor.
    fireEvent.click(screen.getByRole("button", { name: /Interacciones \(1\)/ }));
    await waitFor(() => expect(visor.deletedRefs).toContain(interaccionRef), { timeout: 8000 });
    expect(visor.deletedRefs).not.toContain(ligandoRef);
    expect(visor.deletedRefs).not.toContain(bolsilloRef);
    expect(visor.loadStructureFromData).toHaveBeenCalledTimes(1);

    // Apagar Bolsillo 5 Å elimina sólo la capa del bolsillo, dejando intacto el ligando.
    fireEvent.click(screen.getByRole("button", { name: "Bolsillo 5 Å" }));
    await waitFor(() => expect(visor.deletedRefs).toContain(bolsilloRef), { timeout: 8000 });
    expect(visor.deletedRefs).not.toContain(ligandoRef);

    // Escape cierra el menú acoplado a la barra derecha.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Capas y vista · MolDesign" })).toBeNull();
  });
});

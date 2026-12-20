import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Moldex alterna su visor 3Dmol con un Mol* DESECHABLE (decisión del propietario, 2026-12-18): se crea al pedirlo y se
// destruye al salir de la pestaña, volver a 3Dmol o cambiar de complejo; al volver a Moldex se reabre y queda como el
// usuario lo dejó. El Mol* de Evaluación (residente) no participa.

const state = vi.hoisted(() => ({
  locale: "es" as "es" | "en",
  activo: true,
  montajes: [] as Array<{ instancia?: string; leido: unknown; proteina?: string; interacciones?: number; poseRank?: number | null }>,
  vistas3d: [] as Array<{ clave: string; leido: unknown }>,
  desmontajes: 0,
}));
vi.mock("../../context/LanguageContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../context/LanguageContext")>();
  const t = (key: string, vars?: Record<string, unknown>) => {
    let texto = actual.TRANSLATIONS[state.locale][key] ?? key;
    for (const [k, v] of Object.entries(vars ?? {})) texto = texto.replace(`{${k}}`, String(v));
    return texto;
  };
  return { ...actual, useLanguage: () => ({ locale: state.locale, t }) };
});
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ user: { user_id: "qa", email: "qa@local" }, isLoading: false }) }));
vi.mock("../../context/KeepAliveContext", () => ({ useKeepAliveActive: () => state.activo }));
vi.mock("../../hooks/useApiUrl", () => ({ useApiUrl: () => "http://qa.local" }));
vi.mock("../../hooks/useDownload", () => ({
  useDownload: () => ({ initialized: true, engine: { state: "ready" }, retryEngine: vi.fn() }),
}));
vi.mock("../../lib/tauri", () => ({ isDesktopRuntime: () => false }));
vi.mock("../../lib/api", () => ({
  getMoldex: vi.fn(),
  checkBlockchainHealth: vi.fn(async () => ({ available: false })),
  getProteinFile: vi.fn(async (_m: string, task: string) => `PDB-${task}`),
  getPoseFile: vi.fn(async (_m: string, task: string) => `SDF-${task}`),
  getInteractions: vi.fn(async (_m: string, rank: number, task: string) => ({
    task_id: task, pose_rank: rank,
    interactions: [{ type: "hbond", residue: "ASP25", distance: 2.9, angle: null, strength: null, ligand_coords: { x: 0, y: 0, z: 0 }, protein_coords: { x: 2.9, y: 0, z: 0 } }],
  })),
  downloadCertificate: vi.fn(async () => undefined),
  downloadComplexFile: vi.fn(async () => undefined),
}));
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent }: { data: unknown[]; itemContent: (i: number, d: unknown) => React.ReactNode }) => (
    <div>{data.map((d, i) => <div key={i}>{itemContent(i, d)}</div>)}</div>
  ),
}));
vi.mock("../MoleculeViewer3D", () => ({
  MoleculeViewer3D: function TresDmolFalso({ ranuraDeControles, hideLegend, claveDeVista, leerVista, onGuardarVista }: {
    ranuraDeControles?: HTMLElement | null;
    hideLegend?: boolean;
    claveDeVista?: string;
    leerVista?: (clave: string) => unknown;
    onGuardarVista?: (clave: string, estado: unknown) => void;
  }) {
    // Como el de verdad: lee la vista del complejo cuando tiene sus datos y entrega la última al desmontarse.
    const ultima = useRef<string | undefined>(undefined);
    useEffect(() => {
      if (!claveDeVista) return;
      state.vistas3d.push({ clave: claveDeVista, leido: leerVista?.(claveDeVista) ?? null });
      ultima.current = claveDeVista;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [claveDeVista]);
    useEffect(() => () => {
      if (ultima.current) onGuardarVista?.(ultima.current, { vista: [7, 7, 7, -40, 0, 0, 0, 1], modo: "surface", alcance: "sitio", proximidad: false, hotspots: true });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="visor-3dmol" data-sin-leyenda={hideLegend ? "1" : "0"} data-con-ranura={ranuraDeControles ? "1" : "0"} />;
  },
}));
vi.mock("../interfaces/pro/AdvancedMolstarViewer", () => ({
  default: function MolstarFalso(props: {
    instancia?: string;
    proteinData?: string;
    poseRank?: number | null;
    interactions?: unknown[];
    onSwitchViewer?: () => void;
    ranuraDeControles?: HTMLElement | null;
    onNoDisponible?: () => void;
    leerEstadoGuardado?: () => unknown;
    onGuardarEstado?: (e: unknown) => void;
  }) {
    // Como el de verdad: lee lo guardado al montar y entrega su estado al desmontar.
    useEffect(() => {
      state.montajes.push({ instancia: props.instancia, leido: props.leerEstadoGuardado?.() ?? null, proteina: props.proteinData });
      const guardar = props.onGuardarEstado;
      const n = state.montajes.length;
      return () => {
        state.desmontajes++;
        guardar?.({ camara: { marca: `vista-${n}` }, lienzo: { fondo: "oscuro" }, seleccion: false, capas: { bolsillo: false, interacciones: true } });
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <div data-testid="visor-molstar" data-interacciones={props.interactions?.length ?? 0} data-pose={props.poseRank ?? ""} data-con-ranura={props.ranuraDeControles ? "1" : "0"} data-con-boton-propio={props.onSwitchViewer ? "1" : "0"}>
        <button type="button" onClick={props.onNoDisponible}>simular fallo</button>
      </div>
    );
  },
}));
vi.mock("../interfaces/pro/PoseComparisonDialog", () => ({ PoseComparisonDialog: () => null }));
vi.mock("../PDFReportViewer", () => ({ PDFReportViewer: () => null }));
vi.mock("../CertificationModal", () => ({ CertificationModal: () => null }));
vi.mock("../MoldexCard", () => ({
  default: ({ molecule, onClick }: { molecule: { entry_id: string; provenance: { task_id: string | null } }; onClick: (id: string) => void }) => (
    <button type="button" data-testid={`ficha-${molecule.provenance.task_id}`} onClick={() => onClick(molecule.entry_id)} />
  ),
}));

import { getInteractions, getMoldex } from "../../lib/api";
import type { MoldexMolecule } from "../../lib/moldex";
import MoldexPage from "../../app/moldex/page";

function ficha(id: string, taskId: string): MoldexMolecule {
  return {
    id,
    entry_id: `${id}:${taskId}`,
    saved_name: null,
    name: id,
    smiles: "CCO",
    smiles_hash: "abcd".repeat(16),
    created_at: "2026-10-05T01:00:00Z",
    evaluated_at: "2026-10-05T02:00:00Z",
    target: { pdb_id: "1HSG", name: "Protease", family: "protease", hotspots: [], spearman_rho: null },
    metrics: { affinity: -6, log_p: null, mw: null, tpsa: null, score: 40, gnn_score: null, lipinski_pass: null, veber_pass: null },
    provenance: { task_id: taskId, receptor_sha256: null, engine_version: null, random_seed: null, docking_protocol: null },
    scientific_warnings: [],
    hotspots_hit: [],
    blockchain: { certified: false, tx_signature: null, certified_task_id: null, certified_total_score: null, matches_current_run: null },
  };
}

async function abrirMolstar() {
  await screen.findByTestId("visor-3dmol");
  fireEvent.click(within(screen.getByRole("group", { name: "Visor" })).getByRole("button", { name: "Mol*" }));
  await screen.findByTestId("visor-molstar");
}

describe("Moldex: Mol* desechable junto al visor 3Dmol", () => {
  beforeEach(() => {
    state.activo = true;
    state.montajes = [];
    state.desmontajes = 0;
    state.vistas3d = [];
    vi.mocked(getInteractions).mockClear();
    vi.mocked(getMoldex).mockReset();
    vi.mocked(getMoldex).mockResolvedValue({
      count: 2, total: 2, limit: 100, offset: 0, has_next: false,
      results: [ficha("mol-1", "run-A"), ficha("mol-2", "run-B")],
    });
  });

  it("empieza en 3Dmol; el selector «Visor» del pie crea un Mol* desechable y vuelve a 3Dmol destruyéndolo", async () => {
    render(<MoldexPage />);
    expect(await screen.findByTestId("visor-3dmol")).toBeInTheDocument();
    const selector = screen.getByRole("group", { name: "Visor" });
    expect(within(selector).getByRole("button", { name: "3Dmol" })).toHaveAttribute("aria-pressed", "true");
    await abrirMolstar();
    expect(within(selector).getByRole("button", { name: "Mol*" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("visor-3dmol")).not.toBeInTheDocument();
    expect(state.montajes).toEqual([{ instancia: "desechable", leido: null, proteina: expect.any(String) }]);
    // Un solo sitio para cambiar de visor: Mol* no lleva su botón de cubo, y sus atajos van al pie.
    expect(screen.getByTestId("visor-molstar")).toHaveAttribute("data-con-boton-propio", "0");
    expect(screen.getByTestId("visor-molstar")).toHaveAttribute("data-con-ranura", "1");
    fireEvent.click(within(selector).getByRole("button", { name: "3Dmol" }));
    expect(screen.queryByTestId("visor-molstar")).not.toBeInTheDocument();
    expect(state.desmontajes).toBe(1);
    expect(screen.getByTestId("visor-3dmol")).toBeInTheDocument();
  });

  it("al salir de la pestaña se destruye; al volver se reabre con lo que dejó el usuario en ese complejo", async () => {
    const { rerender } = render(<MoldexPage />);
    await abrirMolstar();
    await waitFor(() => expect(state.montajes.at(-1)?.proteina).toBe("PDB-run-A"));

    state.activo = false;
    rerender(<MoldexPage />);
    expect(screen.queryByTestId("visor-molstar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("visor-3dmol")).not.toBeInTheDocument();
    expect(state.desmontajes).toBe(1);

    state.activo = true;
    rerender(<MoldexPage />);
    await screen.findByTestId("visor-molstar");
    const ultimo = state.montajes.at(-1)!;
    expect(ultimo.instancia).toBe("desechable");
    expect(ultimo.leido).toEqual({ camara: { marca: "vista-1" }, lienzo: { fondo: "oscuro" }, seleccion: false, capas: { bolsillo: false, interacciones: true } });
  });

  it("otro complejo es otro Mol*: hereda ajustes y capas, no la cámara; volver al primero recupera su cámara", async () => {
    render(<MoldexPage />);
    await abrirMolstar();
    const montajesAntes = state.montajes.length;

    await act(async () => { fireEvent.click(screen.getByTestId("ficha-run-B")); });
    await waitFor(() => expect(state.montajes.length).toBe(montajesAntes + 1));
    expect(state.desmontajes).toBe(1);
    expect(state.montajes.at(-1)!.leido).toEqual({ camara: null, lienzo: { fondo: "oscuro" }, seleccion: false, capas: { bolsillo: false, interacciones: true } });

    await act(async () => { fireEvent.click(screen.getByTestId("ficha-run-A")); });
    await waitFor(() => expect(state.montajes.length).toBe(montajesAntes + 2));
    expect((state.montajes.at(-1)!.leido as { camara: unknown }).camara).toEqual({ marca: `vista-${montajesAntes}` });
  });

  it("si Mol* no puede abrirse, vuelve a 3Dmol y lo dice", async () => {
    render(<MoldexPage />);
    await abrirMolstar();
    fireEvent.click(screen.getByRole("button", { name: "simular fallo" }));
    expect(screen.getByTestId("visor-3dmol")).toBeInTheDocument();
    expect(screen.getByText(/Mol\* no pudo abrirse en este equipo/)).toBeInTheDocument();
  });

  it("la ficha activa está en la cabecera (nombre, SMILES e índice) y no tapa el visor; 3Dmol lleva sus controles al pie", async () => {
    render(<MoldexPage />);
    const visor = await screen.findByTestId("visor-3dmol");
    await waitFor(() => expect(visor).toHaveAttribute("data-con-ranura", "1"));
    expect(visor).toHaveAttribute("data-sin-leyenda", "1");
    const ficha = document.querySelector("[data-ficha-activa]") as HTMLElement;
    expect(within(ficha).getByText("mol-1")).toBeInTheDocument();
    expect(within(ficha).getByText("CCO")).toBeInTheDocument();
    expect(screen.getByText("40.0")).toBeInTheDocument();
    // En escritorio ya no hay etiqueta flotante sobre el lienzo.
    expect(screen.queryByText("Sitio del receptor")).not.toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "Controles del visor" })).toBeInTheDocument();
  });

  it("Mol* recibe las interacciones ProLIF de la pose 1 de la corrida, pedidas sólo al elegir Mol*", async () => {
    render(<MoldexPage />);
    await screen.findByTestId("visor-3dmol");
    expect(getInteractions).not.toHaveBeenCalled();
    await abrirMolstar();
    expect(getInteractions).toHaveBeenCalledWith("mol-1", 1, "run-A");
    await waitFor(() => expect(screen.getByTestId("visor-molstar")).toHaveAttribute("data-interacciones", "1"));
    expect(screen.getByTestId("visor-molstar")).toHaveAttribute("data-pose", "1");
  });

  it("3Dmol queda como lo dejaste: al volver de Mol* repone su vista, y otro complejo hereda los controles pero no la cámara", async () => {
    render(<MoldexPage />);
    await waitFor(() => expect(state.vistas3d).toEqual([{ clave: "mol-1|run-A", leido: null }]));
    await abrirMolstar();
    fireEvent.click(within(screen.getByRole("group", { name: "Visor" })).getByRole("button", { name: "3Dmol" }));
    await waitFor(() => expect(state.vistas3d).toHaveLength(2));
    expect(state.vistas3d[1]).toEqual({ clave: "mol-1|run-A", leido: expect.objectContaining({ vista: [7, 7, 7, -40, 0, 0, 0, 1], modo: "surface" }) });

    fireEvent.click(screen.getByTestId("ficha-run-B"));
    await waitFor(() => expect(state.vistas3d).toHaveLength(3));
    expect(state.vistas3d[2]).toEqual({ clave: "mol-2|run-B", leido: expect.objectContaining({ vista: null, modo: "surface" }) });
  });
});

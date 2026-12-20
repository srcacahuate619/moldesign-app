import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Moldex abre el comparador de poses en cuanto hay dos fichas marcadas. Antes hacían falta tres clics: marcar dos fichas
// y después «Abrir comparación». El botón sigue, para volver a abrirlo después de cerrarlo.

const state = vi.hoisted(() => ({ locale: "es" as "es" | "en" }));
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
vi.mock("../../context/KeepAliveContext", () => ({ useKeepAliveActive: () => true }));
vi.mock("../../hooks/useApiUrl", () => ({ useApiUrl: () => "http://qa.local" }));
vi.mock("../../hooks/useDownload", () => ({
  useDownload: () => ({ initialized: true, engine: { state: "ready" }, retryEngine: vi.fn() }),
}));
vi.mock("../../lib/tauri", () => ({ isDesktopRuntime: () => false }));
vi.mock("../../lib/api", () => ({
  getMoldex: vi.fn(),
  checkBlockchainHealth: vi.fn(async () => ({ available: false })),
  getProteinFile: vi.fn(async () => "PDB"),
  getPoseFile: vi.fn(async () => "SDF"),
  downloadCertificate: vi.fn(async () => undefined),
  downloadComplexFile: vi.fn(async () => undefined),
}));
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent }: { data: unknown[]; itemContent: (i: number, d: unknown) => React.ReactNode }) => (
    <div>{data.map((d, i) => <div key={i}>{itemContent(i, d)}</div>)}</div>
  ),
}));
vi.mock("../MoleculeViewer3D", () => ({ MoleculeViewer3D: () => null }));
vi.mock("../interfaces/pro/PoseComparisonDialog", () => ({
  PoseComparisonDialog: ({ taskId, rightSource, onClose }: {
    taskId: string | null;
    rightSource: { taskId: string };
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="comparador">
      <span>{`${taskId} vs ${rightSource.taskId}`}</span>
      <button type="button" onClick={onClose}>cerrar comparador</button>
    </div>
  ),
}));
vi.mock("../PDFReportViewer", () => ({ PDFReportViewer: () => null }));
vi.mock("../CertificationModal", () => ({ CertificationModal: () => null }));
vi.mock("../MoldexCard", () => ({
  default: ({ molecule, onCompareToggle, isComparing }: {
    molecule: { entry_id: string; provenance: { task_id: string | null } };
    onCompareToggle: (id: string) => void;
    isComparing: boolean;
  }) => (
    <button
      type="button"
      data-testid={`comparar-${molecule.provenance.task_id}`}
      aria-pressed={isComparing}
      onClick={() => onCompareToggle(molecule.entry_id)}
    />
  ),
}));

import { getMoldex } from "../../lib/api";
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
    metrics: {
      affinity: -6, log_p: null, mw: null, tpsa: null, score: 40, gnn_score: null,
      lipinski_pass: null, veber_pass: null,
    },
    provenance: { task_id: taskId, receptor_sha256: null, engine_version: null, random_seed: null, docking_protocol: null },
    scientific_warnings: [],
    hotspots_hit: [],
    blockchain: { certified: false, tx_signature: null, certified_task_id: null, certified_total_score: null, matches_current_run: null },
  };
}

describe("Moldex: el comparador se abre al marcar la segunda ficha", () => {
  beforeEach(() => {
    vi.mocked(getMoldex).mockReset();
    vi.mocked(getMoldex).mockResolvedValue({
      count: 3, total: 3, limit: 100, offset: 0, has_next: false,
      results: [ficha("mol-1", "run-A"), ficha("mol-2", "run-B"), ficha("mol-3", "run-C")],
    });
  });

  it("una ficha marcada no abre nada; la segunda abre el comparador sin más clics", async () => {
    render(<MoldexPage />);
    fireEvent.click(await screen.findByTestId("comparar-run-A"));
    expect(screen.queryByRole("dialog", { name: "comparador" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("comparar-run-B"));
    expect(screen.getByRole("dialog", { name: "comparador" })).toHaveTextContent("run-A vs run-B");
  });

  it("al cerrarlo, la selección se queda y «Abrir comparación» lo reabre", async () => {
    render(<MoldexPage />);
    fireEvent.click(await screen.findByTestId("comparar-run-A"));
    fireEvent.click(screen.getByTestId("comparar-run-B"));
    fireEvent.click(screen.getByRole("button", { name: "cerrar comparador" }));
    expect(screen.queryByRole("dialog", { name: "comparador" })).not.toBeInTheDocument();
    expect(screen.getByText("2 de 2 seleccionadas")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Abrir comparación" }));
    expect(screen.getByRole("dialog", { name: "comparador" })).toBeInTheDocument();
  });

  it("una tercera ficha sustituye a la más antigua y abre el par nuevo; desmarcar una no abre nada", async () => {
    render(<MoldexPage />);
    fireEvent.click(await screen.findByTestId("comparar-run-A"));
    fireEvent.click(screen.getByTestId("comparar-run-B"));
    fireEvent.click(screen.getByRole("button", { name: "cerrar comparador" }));
    fireEvent.click(screen.getByTestId("comparar-run-C"));
    expect(screen.getByRole("dialog", { name: "comparador" })).toHaveTextContent("run-B vs run-C");
    fireEvent.click(screen.getByRole("button", { name: "cerrar comparador" }));
    fireEvent.click(screen.getByTestId("comparar-run-C"));
    expect(screen.queryByRole("dialog", { name: "comparador" })).not.toBeInTheDocument();
    expect(screen.getByText("1 de 2 seleccionadas")).toBeInTheDocument();
  });
});

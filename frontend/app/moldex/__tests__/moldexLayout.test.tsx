import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

vi.mock("../../../context/LanguageContext", async load => {
  const real = await load<typeof import("../../../context/LanguageContext")>();
  const t = (key: string, values?: Readonly<Record<string, string | number>>) =>
    real.interpolar(real.TRANSLATIONS.es[key] ?? key, values);
  return { ...real, useLanguage: () => ({ t, locale: "es" as const }) };
});

vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { id: "u1", username: "qa" }, token: "tok", isAuthenticated: true, isLoading: false }),
}));

vi.mock("../../../hooks/useApiUrl", () => ({
  useApiUrl: () => ({ apiUrl: "http://127.0.0.1:8000", isReady: true }),
}));

vi.mock("../../../context/DownloadProvider", () => ({
  useDownload: () => ({ initialized: true, engine: { state: "ready" }, modules: {}, openManager: vi.fn() }),
}));

vi.mock("../../../hooks/useDownload", () => ({
  useDownload: () => ({ initialized: true, engine: { state: "ready" }, modules: {}, openManager: vi.fn() }),
}));

vi.mock("../../../context/KeepAliveContext", () => ({
  useKeepAliveActive: () => true,
}));

vi.mock("../../../components/MoleculeViewer3D", () => ({
  MoleculeViewer3D: () => <div data-testid="mock-3dmol" />,
}));

vi.mock("next/dynamic", () => ({
  default: () => function MockDynamic() { return <div data-testid="mock-dynamic" />; },
}));

vi.mock("../../../lib/api", () => ({
  getMoldex: vi.fn().mockResolvedValue({
    results: [
      {
        entry_id: "entry-1",
        id: "mol-1",
        task_id: "task-1",
        name: "Tetrabenazina",
        smiles: "COc1cc2c(cc1OC)C1CC(=O)C(CC(C)C)CN1CC2",
        target_pdb: "8T69",
        target_name: "VMAT2",
        binding_affinity: -9.58,
        metrics: { score: 82.1, mw: 317.4, logp: 3.1, tpsa: 38.8, hbd: 0, hba: 4 },
        docking_protocol: { exhaustiveness: 8, num_poses: 9, seed: 42 },
      },
    ],
    total: 1,
    offset: 0,
    has_next: false,
  }),
  getProteinFile: vi.fn().mockResolvedValue(""),
  getPoseFile: vi.fn().mockResolvedValue(""),
  getInteractions: vi.fn().mockResolvedValue({ interactions: [] }),
  downloadCertificate: vi.fn(),
  downloadComplexFile: vi.fn(),
  checkBlockchainHealth: vi.fn().mockResolvedValue({ status: "offline" }),
}));

import MoldexPage from "../page";

describe("MoldexPage layout root (BUG-01)", () => {
  afterEach(() => cleanup());

  it("declara right mediante estilo inline y no usa la utilidad Tailwind var(--x,fallback) omitida", async () => {
    const { container } = render(<MoldexPage />);
    await waitFor(() => {
      expect(container.querySelector("[data-moldex-root]")).toBeTruthy();
    });
    const root = container.querySelector("[data-moldex-root]") as HTMLElement;
    expect(root.style.right).toBe("var(--molchat-dock-width, 0px)");
    expect(root.style.top).toBe("56px");
    expect(root.className).not.toContain("right-[var(");
  });
});

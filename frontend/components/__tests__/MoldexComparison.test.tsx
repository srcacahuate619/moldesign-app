import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, cleanup, waitFor } from "@testing-library/react";
import type { MoldexMolecule } from "../../lib/moldex";

const idioma = vi.hoisted(() => ({ locale: "es" as "es" | "en" }));
const api = vi.hoisted(() => ({
  getPoseFile: vi.fn(async () => "pose\nAudit\n\nM  END\n$$$$\n"),
  getProteinFile: vi.fn(async () => "HEADER PROTEIN\nEND\n"),
  getEvaluationResult: vi.fn(async () => null),
}));
const proApi = vi.hoisted(() => ({
  getSameRunPoseComparison: vi.fn(),
  getRunPoseComparison: vi.fn(async () => ({
    frame: "different",
    a: { rank: 1, found: true, vina_affinity_kcal_mol: -8 },
    b: { rank: 1, found: true, vina_affinity_kcal_mol: -8 },
    difference: {
      b_minus_a_vina_kcal_mol: 0,
      pose_rmsd_between_runs: { available: false, reason_code: "DIFFERENT_RECEPTOR", rmsd_angstrom: null, heavy_atoms: null },
    },
    protocol_differences: [],
  })),
  getAnalogPoseComparison: vi.fn(async () => ({
    frame: "different",
    a: { rank: 1, found: true, vina_affinity_kcal_mol: -8 },
    b: { rank: 1, found: true, vina_affinity_kcal_mol: -8 },
    difference: {
      b_minus_a_vina_kcal_mol: 0,
      affinity_delta_comparable: false,
      core_rmsd: { available: false, reason_code: "DIFFERENT_RECEPTOR", rmsd_angstrom: null, core_heavy_atoms: null, core_fraction_of_smaller: null },
    },
    protocol_differences: [],
  })),
}));

vi.mock("@/context/LanguageContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../context/LanguageContext")>();
  const t = (key: string, values?: Record<string, string | number>) => actual.interpolar(actual.TRANSLATIONS[idioma.locale][key] ?? key, values);
  return { ...actual, useLanguage: () => ({ t, locale: idioma.locale }), Translated: ({ id }: { id: string }) => <>{t(id)}</> };
});
vi.mock("../MoleculeViewer3D", () => ({ MoleculeViewer3D: () => null }));
vi.mock("../../lib/api", () => api);
vi.mock("../../lib/proApi", () => proApi);

import { MoldexComparisonSummary, etiquetaDeFichaParaComparador } from "../MoldexComparisonSummary";
import { PoseComparisonDialog } from "../interfaces/pro/PoseComparisonDialog";

function ficha(score: number, cal?: string): MoldexMolecule {
  return {
    id: String(score),
    entry_id: String(score),
    name: "Ligando",
    smiles: "CCO",
    smiles_hash: "hash",
    created_at: "2026-10-20",
    evaluated_at: null,
    target: { pdb_id: "NET", name: null, family: null, hotspots: [], spearman_rho: null },
    metrics: { affinity: -8, score, log_p: 2, mw: 300, tpsa: 60, gnn_score: null, lipinski_pass: null, veber_pass: null },
    provenance: {
      task_id: "t",
      receptor_sha256: "hash",
      engine_version: "1.2.7",
      random_seed: 42,
      docking_protocol: { engine: "vina", seed: 42 },
      protocolo: { calibracion_ranking: cal ?? null } as NonNullable<MoldexMolecule["provenance"]["protocolo"]>,
    },
    scientific_warnings: [],
    hotspots_hit: [],
    blockchain: { certified: false, tx_signature: null, certified_task_id: null, certified_total_score: null, matches_current_run: null },
  };
}

function renderComparadorUnificado(molA: MoldexMolecule, molB: MoldexMolecule) {
  const misma = molA.id === molB.id;
  const labelA = etiquetaDeFichaParaComparador(molA, misma).mostrado;
  const labelB = etiquetaDeFichaParaComparador(molB, misma).mostrado;
  return render(
    <PoseComparisonDialog
      moleculeId={molA.id}
      taskId={molA.provenance.task_id}
      leftLabel={labelA}
      leftRank={1}
      rightRank={1}
      rightSource={{ moleculeId: molB.id, taskId: molB.provenance.task_id ?? "", etiqueta: labelB }}
      ficha={<MoldexComparisonSummary molA={molA} molB={molB} />}
      onClose={() => {}}
    />,
  );
}

// La fila se rotula «heredado» en el idioma de la interfaz (SUP-02-TOTAL-SCORE).
const filaIndice = () => screen.getByRole("row", {
  name: idioma.locale === "es" ? /ÍNDICE COMPUESTO HEREDADO \(0-100\)/ : /LEGACY COMPOSITE INDEX \(0-100\)/,
});

beforeEach(() => {
  api.getPoseFile.mockClear();
  api.getProteinFile.mockClear();
  api.getEvaluationResult.mockClear();
  proApi.getSameRunPoseComparison.mockClear();
  proApi.getRunPoseComparison.mockClear();
  proApi.getAnalogPoseComparison.mockClear();
});

describe("SCI-A-013: resta del índice en el comparador unificado de Moldex", () => {
  it.each(["es", "en"] as const)("conserva valores y explica los tres faltantes en %s", (locale) => {
    idioma.locale = locale;
    for (const [a, b] of [[undefined, "M4"], ["M4", undefined], [undefined, undefined]]) {
      render(<MoldexComparisonSummary molA={ficha(80, a)} molB={ficha(86, b)} />);
      const cells = within(filaIndice()).getAllByRole("cell");
      expect(cells[0]).toHaveTextContent("80.00");
      expect(cells[2]).toHaveTextContent("86.00");
      expect(cells[1]).toHaveTextContent("—");
      expect(cells[1]).not.toHaveTextContent("+6.00");
      expect(cells[1].querySelector("span")).not.toHaveAttribute(
        "title",
        locale === "es"
          ? "Falta el valor en al menos una de las dos moléculas"
          : "The value in at least one of the two molecules is missing",
      );
      expect(cells[1]).toHaveTextContent(
        locale === "es"
          ? "No consta la calibración del ranking de al menos una corrida."
          : "The ranking calibration is not recorded for at least one run.",
      );
      cleanup();
    }
  });
});

describe("SCI-A-012: descriptores independientes del docking en Moldex", () => {
  it.each(["es", "en"] as const)("compara descriptores y abstiene índice con receptor o protocolo distinto (%s)", (locale) => {
    idioma.locale = locale;
    for (const incompatibilidad of ["receptor", "protocolo", "calibracion"] as const) {
      const a = ficha(80, "M4");
      const b = ficha(86, "M4");
      b.metrics = { ...b.metrics, log_p: 3, mw: 310, tpsa: 65 };
      if (incompatibilidad === "receptor") b.provenance.receptor_sha256 = "otro";
      if (incompatibilidad === "protocolo") b.provenance.docking_protocol = { engine: "vina", seed: 43 };
      if (incompatibilidad === "calibracion") b.provenance.protocolo!.calibracion_ranking = "M5";
      render(<MoldexComparisonSummary molA={a} molB={b} />);
      for (const [nombre, delta] of [[/LOG P/, "+1.00"], [/PESO MOL|MOL. WEIGHT/, "+10.00"], [/TPSA/, "+5.00"]] as const) {
        const cells = within(screen.getByRole("row", { name: nombre })).getAllByRole("cell");
        expect(cells[1]).toHaveTextContent(delta);
        expect(cells[1].querySelector("span")).toHaveClass("text-[var(--text)]");
      }
      const cells = within(filaIndice()).getAllByRole("cell");
      expect(cells[0]).toHaveTextContent("80.00");
      expect(cells[2]).toHaveTextContent("86.00");
      expect(cells[1]).toHaveTextContent("—");
      expect(screen.getByRole("alert")).toHaveTextContent(
        locale === "es" ? "Comparación del docking limitada" : "Docking comparison is limited",
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        locale === "es" ? "Los descriptores fisicoquímicos sí se comparan" : "Physicochemical descriptors can be compared",
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        locale === "es" ? "el índice y las afinidades" : "the index and affinities",
      );
      cleanup();
    }
  });

  it.each(["es", "en"] as const)("muestra las métricas, faltantes reales y diferencias neutras (%s)", (locale) => {
    idioma.locale = locale;
    const a = ficha(80, "M4");
    const b = ficha(86, "M4");
    a.metrics.log_p = null;
    b.metrics.mw = 290;
    b.metrics.tpsa = 70;
    render(<MoldexComparisonSummary molA={a} molB={b} />);
    expect(screen.getAllByRole("row")).toHaveLength(6);
    expect(screen.getAllByRole("row", { name: /afinidad reportada|reported affinity/i })).toHaveLength(1);
    expect(within(screen.getByRole("row", { name: /LOG P/ })).getAllByRole("cell")[1]).toHaveTextContent("—");
    expect(within(filaIndice()).getAllByRole("cell")[1]).toHaveTextContent("+6.00");
    for (const name of [/PESO MOL|MOL. WEIGHT/, /TPSA/]) {
      expect(within(screen.getByRole("row", { name })).getAllByRole("cell")[1].querySelector("span")).toHaveClass("text-[var(--text)]");
    }
  });
});

describe("identidad de recursos del comparador unificado en Moldex", () => {
  it("pide pose y receptor por corrida aunque ambas fichas sean de la misma molécula", async () => {
    idioma.locale = "es";
    const a = ficha(80, "M4");
    const b = ficha(86, "M4");
    a.id = b.id = "misma-mol";
    a.provenance.task_id = "run-A";
    b.provenance.task_id = "run-B";
    renderComparadorUnificado(a, b);
    await waitFor(() => expect(api.getProteinFile).toHaveBeenCalledWith("misma-mol", "run-B"));
    expect(api.getPoseFile).toHaveBeenCalledWith("misma-mol", "run-A");
    expect(api.getProteinFile).toHaveBeenCalledWith("misma-mol", "run-A");
    expect(api.getPoseFile).toHaveBeenCalledWith("misma-mol", "run-B");
  });

  it("sin identidad de corrida declara ausencia y no pide la proyección actual", async () => {
    idioma.locale = "es";
    const a = ficha(80);
    const b = ficha(86);
    a.provenance.task_id = b.provenance.task_id = null;
    renderComparadorUnificado(a, b);
    await waitFor(() => expect(screen.getAllByText(/La ficha no identifica una corrida/)).toHaveLength(2));
    expect(api.getPoseFile).not.toHaveBeenCalled();
    expect(api.getProteinFile).not.toHaveBeenCalled();
    expect(proApi.getSameRunPoseComparison).not.toHaveBeenCalled();
    expect(proApi.getRunPoseComparison).not.toHaveBeenCalled();
    expect(proApi.getAnalogPoseComparison).not.toHaveBeenCalled();
  });
});

it.each(["es", "en"] as const)("conserva nombres del investigador aunque empiecen con Ligando (%s)", async (locale) => {
  idioma.locale = locale;
  const a = ficha(80, "M4");
  const b = ficha(86, "M4");
  a.name = "Ligando de mi ensayo";
  b.name = "My sample";
  const before = JSON.stringify([a, b]);
  render(<MoldexComparisonSummary molA={a} molB={b} />);
  await waitFor(() => expect(screen.getByText(a.name, { exact: true })).toBeVisible());
  await waitFor(() => expect(screen.getByText(b.name, { exact: true })).toBeVisible());
  expect(JSON.stringify([a, b])).toBe(before);
});

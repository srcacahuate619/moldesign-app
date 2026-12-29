import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { molcy } from "@/context/traducciones/molcy";
import { evaluacion } from "@/context/traducciones/evaluacion";
import { porAfinidad } from "../moldex";
import { describeRunBlock } from "../preflight";
import { resultFieldPresentation } from "../resultFieldPresentation";
import { CpuControls } from "@/components/molcy/CpuControls";
import { ResultPropertiesPanel } from "@/components/interfaces/pro/ResultPropertiesPanel";

const esMap: Record<string, string> = {
  ...(molcy.es as Record<string, string>),
  ...(evaluacion.es as Record<string, string>),
};

function translateEs(key: string, values?: Record<string, string | number>): string {
  let text = esMap[key] ?? key;
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return text;
}

vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({
    locale: "es",
    t: translateEs,
  }),
}));

afterEach(cleanup);

describe("Regresiones QA 1.0.4 (Doc 22 + maratón MolChat)", () => {
  it("ResultPropertiesPanel no explota con React #31 cuando pains_matches trae objetos {name, description, atom_indices}", () => {
    const result = {
      is_pains: true,
      pains_matches: [
        { name: "catechol_A(92)", description: "Grupo catecol reactivo", atom_indices: [3, 4, 5, 6] },
      ],
    } as unknown as Parameters<typeof ResultPropertiesPanel>[0]["result"];

    render(
      <ResultPropertiesPanel
        result={result}
        physicochemical={[]}
        drugRules={[]}
        admetAbsent={true}
      />,
    );
    expect(screen.getByText(/catechol_A\(92\) — Grupo catecol reactivo/)).toBeInTheDocument();
  });

  it("porAfinidad ordena kcal/mol más negativo primero y deja nulos al final", () => {
    const list = [
      { id: "none", metrics: { affinity: null } },
      { id: "weak", metrics: { affinity: -5.85 } },
      { id: "strong", metrics: { affinity: -9.58 } },
    ] as unknown as Array<{ id: string; metrics: Parameters<ReturnType<typeof porAfinidad>>[0]["metrics"] }>;

    const sorted = [...list].sort(porAfinidad("asc"));
    expect(sorted.map((x) => x.id)).toEqual(["strong", "weak", "none"]);
  });

  it("describeRunBlock traduce LIGANDO_SMILES_VALIDO a mensaje legible", () => {
    const msg = describeRunBlock(
      {
        receptor: { pdbId: "8T69" },
        ligand: { inputSmiles: "C1CC(" },
      } as Parameters<typeof describeRunBlock>[0],
      {
        blockers: ["LIGANDO_SMILES_VALIDO"],
      } as unknown as Parameters<typeof describeRunBlock>[1],
      translateEs,
    );
    expect(msg).not.toContain("LIGANDO_SMILES_VALIDO");
    expect(msg).toContain("el SMILES del ligando no es válido");
  });

  it("engine_used ya no se presenta como 'Motor utilizado' en procedencia (DOC 71 A6)", () => {
    const info = resultFieldPresentation("engine_used");
    expect(info.group).toBe("models");
    expect(info.es).not.toBe("Motor utilizado");
  });

  it("CpuControls usa singular '1 hilo' en todas las etiquetas cuando el límite es 1", () => {
    render(
      <CpuControls
        renderer={{
          disponible: true,
          motivo: null,
          cpu_hilos_disponibles: 1,
          cpu_hilos_maximos: 1,
          cpu_hilos: 1,
          cpu_uso_actual_pct: 12,
        } as Parameters<typeof CpuControls>[0]["renderer"]}
        threads={1}
        onThreads={() => {}}
        busy={false}
      />,
    );
    expect(screen.getByText(/1 hilo de CPU para Molcy/)).toBeInTheDocument();
    expect(screen.getByText(/Máximo con margen para otras aplicaciones: 1 hilo\./)).toBeInTheDocument();
    expect(screen.getByText(/Usar 1 hilo · recomendado/)).toBeInTheDocument();
    expect(screen.queryByText(/1 hilos/)).not.toBeInTheDocument();
  });
});

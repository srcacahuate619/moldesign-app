import { beforeAll, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ProParametersTab, type EvaluationProperties } from "../ProParametersTab";
import { ResultReadingPresentation } from "../ResultReadingPresentation";

beforeAll(() => {
  if (!("IntersectionObserver" in globalThis)) {
    Object.assign(globalThis, { IntersectionObserver: class {
      observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
    } });
  }
});

const base: EvaluationProperties = {
  molecular_weight: 180.16, log_p: 1.19, qed: 0.55, sa_score: 1.9,
  blood_viability_score: null, blood_solubility_logs: null, blood_ppb_category: null,
  blood_hia_permeable: null, blood_bbb_permeable: null,
};

function montar(result: EvaluationProperties) {
  return render(
    <ResultReadingPresentation>
      <ProParametersTab result={result} />
    </ResultReadingPresentation>,
  );
}

function row(label: string) { return screen.getByText(label).parentElement!; }

describe("el contrato de propiedades conserva valores y ausencias", () => {
  it.each([2.3, 0])("lee la clave canónica de LLE: %s", (value) => {
    montar({ ...base, ligand_lipophilicity_efficiency: value });
    // La LLE se define con pKi/pIC50 medidos; aquí sale de la afinidad de Vina (auditoría 1.0.4, S1-3.4).
    expect(row("LLE aparente (proxy de Vina)")).toHaveTextContent(value.toFixed(2));
  });

  it("LE se muestra con dos decimales, unidad explícita y ayuda sobre su origen Vina", () => {
    montar({ ...base, ligand_efficiency: -0.321 });
    expect(row("LE")).toHaveTextContent("-0.32 kcal/mol por átomo pesado");
    const ayuda = within(row("LE")).getByRole("button", { name: /Qué significa: LE/ });
    expect(ayuda).toBeInTheDocument();
  });

  it("el umbral de afinidad se formatea con dos decimales, no con la interpolación cruda", () => {
    montar({ ...base, affinity_threshold: -7.000000000000001 });
    expect(row("Umbral de afinidad")).toHaveTextContent("-7.00 kcal/mol");
  });

  it("null en filtros y PAINS no se representa como fallo ni aprobado", () => {
    montar({ ...base,
      lipinski_pass: null, veber_pass: null, ghose_pass: null, egan_pass: null,
      muegge_pass: null, muegge_score: null, is_pains: null,
    });
    for (const label of ["Lipinski", "Veber", "Ghose", "Egan", "Muegge", "PAINS"]) {
      expect(within(row(label)).getByText("No registrado")).toBeInTheDocument();
      expect(row(label)).not.toHaveTextContent("✓");
      expect(row(label)).not.toHaveTextContent("✗");
      expect(row(label)).not.toHaveTextContent("Cumple la regla");
    }
  });

  it("conserva los veredictos registrados true y false", () => {
    montar({ ...base, lipinski_pass: true, veber_pass: false, is_pains: false });
    expect(row("Lipinski")).toHaveTextContent("Cumple la regla");
    expect(row("Veber")).toHaveTextContent("No cumple la regla");
    expect(row("Veber")).not.toHaveTextContent("Cumple la regla");
    expect(within(row("PAINS")).getByText("no")).toBeInTheDocument();
  });
});

import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ProParametersTab, type EvaluationProperties } from "../ProParametersTab";
import { ResultReadingPresentation } from "../ResultReadingPresentation";

beforeAll(() => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
  });
});

const missing: EvaluationProperties = {
  sa_score: 2.4,
  blood_viability_score: null, blood_solubility_logs: null,
  blood_ppb_category: null, blood_hia_permeable: null, blood_bbb_permeable: null,
  blood_cns_mpo: null, blood_bbb_motivo: null,
  blood_systemic_reactivity: [], blood_tabpfn_estado: "no_evaluado",
};
const populated: EvaluationProperties = {
  ...missing, blood_viability_score: 76, blood_solubility_logs: -2.75,
  blood_ppb_category: "high", blood_hia_permeable: true, blood_bbb_permeable: false,
  blood_cns_mpo: 3.21, blood_bbb_motivo: "Decisión registrada: polaridad elevada.",
  blood_systemic_reactivity: ["Inhibidor CYP2C9", "Sustrato CYP3A4"],
};
function view(result: EvaluationProperties) {
  return <ResultReadingPresentation><ProParametersTab result={result}/></ResultReadingPresentation>;
}
function openAdmet() {
  const disclosure = screen.getByText("Predicciones ADMET · experimental").closest("details")!;
  expect(disclosure.open).toBe(false);
  fireEvent.click(disclosure.querySelector("summary")!);
  expect(disclosure.open).toBe(true);
  return within(disclosure);
}

describe("ADMET · petición «ver resultados» desde el panel de Análisis", () => {
  const seccion = () => screen.getByText("Predicciones ADMET · experimental").closest("details")!;
  const conPeticion = (n?: number) => <ResultReadingPresentation><ProParametersTab result={populated} abrirAdmet={n}/></ResultReadingPresentation>;

  it("V01 sin petición la sección sigue cerrada", () => {
    render(conPeticion());
    expect(seccion().open).toBe(false);
  });

  it("V02 con petición se abre sola y lleva la vista hasta ella; Reglas y alertas sigue cerrada", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(conPeticion(1));
    expect(seccion().open).toBe(true);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(seccion());
    const reglas = screen.getByText("Reglas de cribado y alertas").closest("details")!;
    expect(reglas.open).toBe(false);
    const descriptores = screen.getByText("Descriptores de la molécula").closest("details")!;
    expect(descriptores.open).toBe(true);
  });

  it("V03 una segunda petición con la sección cerrada a mano la vuelve a abrir", () => {
    Element.prototype.scrollIntoView = vi.fn();
    const { rerender } = render(conPeticion(1));
    seccion().open = false;
    rerender(conPeticion(2));
    expect(seccion().open).toBe(true);
  });
});

describe("ADMET en la presentación equilibrada · contrato anterior y procedencia", () => {
  it("conserva todos los valores, fuentes, motivo BBB y alertas guardadas sin duplicar SA Score", () => {
    render(view(populated));
    const panel = openAdmet();
    for (const text of ["76 / 100", "-2.75 logS", "Alta (>90 %)", "✓ Alta", "✗ No permeable", "3.21 / 6", populated.blood_bbb_motivo!, ...populated.blood_systemic_reactivity!]) {
      expect(panel.getByText(text)).toBeVisible();
    }
    expect(panel.queryByText("2.4 / 10")).not.toBeInTheDocument();
    expect(screen.getByText("2.40")).toBeVisible();
    expect(panel.getByText("ADMET-AI · heurístico")).toBeVisible();
    expect(panel.getByText("ADMET-AI", { exact: true })).toBeVisible();
    expect(panel.getByText(/no equivalen a toxicidad clínica/)).toBeVisible();
    expect(panel.queryByText("TabPFN · estado histórico")).not.toBeInTheDocument();
  });

  it("mantiene cero y false como resultados en lugar de tratarlos como ausencia", () => {
    render(view({ ...populated, sa_score: 0, blood_viability_score: 0,
      blood_solubility_logs: 0, blood_cns_mpo: 0, blood_hia_permeable: false }));
    const panel = openAdmet();
    for (const text of ["0 / 100", "0.00 logS", "0.00 / 6", "✗ Baja", "✗ No permeable"]) {
      expect(panel.getByText(text)).toBeVisible();
    }
    expect(screen.getByText("0.00")).toBeVisible();
    expect(panel.queryByRole("status")).not.toBeInTheDocument();
  });

  it("explica la ausencia sin convertir los nulos en negativos ni ocultar descriptores", () => {
    render(view(missing));
    const panel = openAdmet();
    expect(panel.getByText("ADMET-AI no disponible")).toBeVisible();
    expect(panel.getByRole("status")).toHaveTextContent(/desactivado/);
    expect(panel.getByRole("status")).toHaveTextContent(/cargar el modelo/);
    expect(panel.getByRole("status")).toHaveTextContent(/no es un resultado desfavorable/);
    expect(screen.getByText("2.40")).toBeVisible();
    expect(panel.getAllByText("ADMET-AI no se ejecutó en esta corrida")).toHaveLength(2);
    expect(panel.queryByText("✗ Baja")).not.toBeInTheDocument();
    expect(panel.queryByText("✗ No permeable")).not.toBeInTheDocument();
    expect(panel.getAllByText("No registrado").length).toBeGreaterThanOrEqual(3);
  });

  it("distingue un registro parcial de la disponibilidad de ADMET-AI", () => {
    render(view({ ...missing, blood_cns_mpo: 2.75, blood_bbb_motivo: "Motivo conservado de una corrida anterior." }));
    const panel = openAdmet();
    expect(panel.getByText("Resultados parciales")).toBeVisible();
    expect(panel.getByText("ADMET-AI no disponible")).toBeVisible();
    expect(panel.getByText("2.75 / 6")).toBeVisible();
    expect(panel.getByText("Motivo conservado de una corrida anterior.")).toBeVisible();
    expect(panel.queryByText("Con resultado", { exact: true })).not.toBeInTheDocument();
  });

  it("un parámetro ausente no implica que ADMET-AI no se ejecutara si hay otras predicciones", () => {
    render(view({ ...populated, blood_viability_score: null, blood_hia_permeable: null }));
    const panel = openAdmet();
    expect(panel.getByText("Resultados parciales")).toBeVisible();
    expect(panel.getByText("Este parámetro no tiene un valor guardado.")).toBeVisible();
    expect(panel.getByText("-2.75 logS")).toBeVisible();
    expect(panel.queryByText("ADMET-AI no se ejecutó en esta corrida")).not.toBeInTheDocument();
    expect(panel.queryByText("ADMET-AI no disponible")).not.toBeInTheDocument();
  });

  it("explica una lista vacía sin mostrar el estado del clasificador histórico", () => {
    render(view({ ...populated, blood_systemic_reactivity: [] }));
    const panel = openAdmet();
    expect(panel.getByText(/No hay señales de reactividad guardadas/)).toBeVisible();
    expect(panel.queryByText("TabPFN · estado histórico")).not.toBeInTheDocument();
    expect(panel.queryByText(/Sin señales CYP identificadas/)).not.toBeInTheDocument();
  });

  it("distingue una lista sin registrar y conserva las señales históricas guardadas", () => {
    const { rerender } = render(view({ ...missing, blood_systemic_reactivity: null, blood_tabpfn_estado: "fallo" }));
    const panel = openAdmet();
    expect(panel.getByText(/No se guardó el detalle de reactividad sistémica/)).toBeVisible();
    expect(panel.queryByText("TabPFN · estado histórico")).not.toBeInTheDocument();
    rerender(view({ ...populated, blood_tabpfn_estado: "evaluado" }));
    expect(panel.getByText("Inhibidor CYP2C9")).toBeVisible();
    expect(panel.queryByText("TabPFN · estado histórico")).not.toBeInTheDocument();
  });

  it("actualiza la vista al recibir un perfil sin volver a cerrar el desplegable", () => {
    const { rerender } = render(view(missing));
    const panel = openAdmet();
    rerender(view(populated));
    expect(panel.getByText("76 / 100")).toBeVisible();
    expect(panel.getByText("-2.75 logS")).toBeVisible();
    expect(panel.queryByText("ADMET-AI no disponible")).not.toBeInTheDocument();
    expect(panel.queryByRole("status")).not.toBeInTheDocument();
  });
});

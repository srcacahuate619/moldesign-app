/**
 * ADMET-AI se puede pedir DESPUÉS de acoplar, directamente en «Propiedades y estado químico».
 *
 * Antes existía una subpestaña «ADMET» en «Análisis» que calculaba el perfil y luego
 * obligaba a saltar a «Propiedades» para leerlo. Ahora cálculo y lectura viven juntos en
 * la sección «Predicciones ADMET · experimental» dentro de Área 2 (EV-10).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../ProAlertsTab", () => ({ ProAlertsTab: () => <div>alertas reales</div> }));
vi.mock("../ProXaiTab", () => ({ ProXaiTab: () => <div>explicabilidad real</div> }));
vi.mock("../ProSelectivityPanel", () => ({ ProSelectivityPanel: () => <div>selectividad real</div> }));
vi.mock("../ProSarTab", () => ({ ProSarTab: () => <div>SAR existente</div>, cohorteDelProtocolo: () => null }));
vi.mock("../ProDockingTab", () => ({ ProDockingTab: () => <div>poses y hotspots</div> }));
vi.mock("../StructuralEvidencePanel", () => ({
  PosePhysicalDetails: () => <div>detalle físico</div>,
  StructuralEvidencePanel: () => <div>expediente estructural</div>,
}));

import { ProAnalysisTabs } from "../ProAnalysisTabs";
import { ResultReadingPresentation } from "../ResultReadingPresentation";

beforeAll(() => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
  });
});

afterEach(cleanup);

const RESULT_SIN_ADMET = {
  docking_poses: [{ rank: 1, affinity: -8.3, rmsd_lb: 0, rmsd_ub: 0 }],
  blood_viability_score: null,
};

function abrirPostDocking(props: Record<string, unknown> = {}) {
  render(
    <ResultReadingPresentation>
      <ProAnalysisTabs
        status={{ result: RESULT_SIN_ADMET } as never}
        selectivityResult={null}
        moleculeId="mol-1"
        {...props}
      />
    </ResultReadingPresentation>,
  );
  fireEvent.click(screen.getByRole("tab", { name: /Propiedades y estado químico/i }));
  const admetDetails = screen.getByText("Predicciones ADMET · experimental").closest("details")!;
  if (!admetDetails.open) {
    fireEvent.click(admetDetails.querySelector("summary")!);
  }
  return admetDetails;
}

describe("ADMET post-docking unificado en Propiedades", () => {
  it("Área 3 (Análisis) conserva 4 métodos (Selectividad, SAR, Modelos, Explicabilidad) sin ADMET ni MM-GBSA", () => {
    render(
      <ProAnalysisTabs
        status={{ result: RESULT_SIN_ADMET } as never}
        selectivityResult={null}
        moleculeId="mol-1"
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /^Análisis$/ }));

    const etiquetas = screen
      .getAllByRole("tab")
      .map((t) => t.textContent ?? "")
      .filter((t) => /Selectividad|MM-GBSA|ADMET|SAR|Modelos|Explicabilidad/.test(t));
    expect(etiquetas.some((t) => t.includes("Selectividad"))).toBe(true);
    expect(etiquetas.some((t) => t.includes("SAR"))).toBe(true);
    expect(etiquetas.some((t) => t.includes("Modelos"))).toBe(true);
    expect(etiquetas.some((t) => t.includes("Explicabilidad"))).toBe(true);
    expect(etiquetas.some((t) => t.includes("ADMET"))).toBe(false);
    expect(etiquetas.some((t) => t.includes("MM-GBSA"))).toBe(false);
  });

  it("pide el cálculo desde Propiedades y dice que sólo depende del SMILES", () => {
    const onRequestAdmet = vi.fn();
    abrirPostDocking({ onRequestAdmet });

    expect(screen.getByText(/sólo del SMILES/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Calcular ADMET/i }));
    expect(onRequestAdmet).toHaveBeenCalledTimes(1);
  });

  it("advierte que son predicciones, no mediciones", () => {
    abrirPostDocking({ onRequestAdmet: vi.fn() });
    expect(screen.getByText(/predicciones de un modelo, no mediciones/i)).toBeInTheDocument();
  });

  it("sin molécula identificable no se puede pedir, y lo explica", () => {
    const onRequestAdmet = vi.fn();
    abrirPostDocking({ moleculeId: null, onRequestAdmet });

    expect(screen.getByRole("button", { name: /Calcular ADMET/i })).toBeDisabled();
    expect(screen.getByText(/Requiere una corrida terminada/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Calcular ADMET/i }));
    expect(onRequestAdmet).not.toHaveBeenCalled();
  });

  it("mientras calcula abre el desplegable automáticamente y no acepta otra petición", () => {
    const onRequestAdmet = vi.fn();
    render(
      <ResultReadingPresentation>
        <ProAnalysisTabs
          status={{ result: RESULT_SIN_ADMET } as never}
          selectivityResult={null}
          moleculeId="mol-1"
          onRequestAdmet={onRequestAdmet}
          admetRunning
        />
      </ResultReadingPresentation>,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Propiedades y estado químico/i }));
    const admetDetails = screen.getByText("Predicciones ADMET · experimental").closest("details")!;
    expect(admetDetails.open).toBe(true);

    const boton = screen.getByRole("button", { name: /Calculando/i });
    expect(boton).toBeDisabled();
    fireEvent.click(boton);
    expect(onRequestAdmet).not.toHaveBeenCalled();
  });

  it("con perfil ya calculado no invita a repetir un cálculo caro", () => {
    abrirPostDocking({ onRequestAdmet: vi.fn(), admetDone: true });

    expect(screen.getByRole("button", { name: /ADMET disponible/i })).toBeDisabled();
    expect(screen.getByText(/aparece en/i)).toBeInTheDocument();
  });

  it("un perfil del PIPELINE ya cuenta como calculado en la insignia de Propiedades", () => {
    render(
      <ResultReadingPresentation>
        <ProAnalysisTabs
          status={{ result: { ...RESULT_SIN_ADMET, blood_viability_score: 82.4 } } as never}
          selectivityResult={null}
          moleculeId="mol-1"
          onRequestAdmet={vi.fn()}
        />
      </ResultReadingPresentation>,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Propiedades y estado químico/i }));
    const badge = document.querySelector("[data-admet-status]");
    expect(badge).toHaveAttribute("data-admet-status", "available");
  });

  it("SI SE CALCULÓ PERO NO SE GUARDÓ, se dice con alerta y sin prometer el dossier", () => {
    abrirPostDocking({
      onRequestAdmet: vi.fn(),
      admetDone: true,
      admetError: "El perfil se calculó pero NO se pudo guardar: el dossier de esta corrida no lo incluirá.",
    });

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(/NO se pudo guardar/i);
    expect(screen.queryByText(/viaja en el dossier/i)).not.toBeInTheDocument();
  });
});

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
vi.mock("../../../../lib/api", () => ({ getEvaluationResult: vi.fn(async () => null) }));
vi.mock("../../../../lib/proApi", () => ({ dockSingleAntiTarget: vi.fn(), saveSelectivityResults: vi.fn() }));
import { ProSelectivityPanel } from "../ProSelectivityPanel";

const idioma = vi.hoisted(() => ({ locale: "es" as "es" | "en" }));
vi.mock("../../../../context/LanguageContext", async load => {
  const real = await load<typeof import("../../../../context/LanguageContext")>();
  const t = (key: string, values?: Readonly<Record<string, string | number>>) =>
    real.interpolar(real.TRANSLATIONS[idioma.locale][key] ?? key, values);
  return { ...real, useLanguage: () => ({ t, locale: idioma.locale }) };
});

it("traduce la descripción oficial y conserva textos propios incluso con el mismo identificador", async () => {
  idioma.locale = "en";
  try {
    render(<ProSelectivityPanel moleculeId={null} initialResult={{ off_targets: [
      { pdb_id: "5VA1", name: "hERG", threshold: -7, affinity: -8, status: "ok",
        risk: "Arritmia cardiaca (QT prolongation). Retiro de Terfenadina, Cisaprida, Grepafloxacino." },
      { pdb_id: "7SRQ", name: "5-HT2B", threshold: -7, affinity: -8, status: "ok",
        risk: "Texto original de una corrida de prueba." },
    ] }} />);
    expect(await screen.findByText(/^\s*•\s*ALERT hERG:/))
      .toHaveTextContent("Cardiac arrhythmia (QT prolongation). Terfenadine, cisapride, and grepafloxacin withdrawn.");
    expect(screen.getByText(/^\s*•\s*ALERT 5-HT2B:/)).toHaveTextContent("Texto original de una corrida de prueba.");
  } finally {
    idioma.locale = "es";
  }
});

// D-09 de la investigación de 1.0.4: la alerta sale igual, y si el panel declara el sitio sin adjudicar, se dice que
// mide sólo la afinidad a esa caja. Un resultado sin el campo (anterior, o de una anti-diana propia) no se afirma.
const VINETA = /^\s*•\s*ALERTA /;
const alertas = () => screen.getAllByText(VINETA).map((nodo) => nodo.textContent ?? "");

describe("alertas de anti-dianas y sitio adjudicado", () => {
  it("añade el aviso sólo a la alerta cuyo sitio no está adjudicado", async () => {
    render(<ProSelectivityPanel moleculeId={null} initialResult={{ off_targets: [
      { pdb_id: "5VA1", name: "hERG", threshold: -7, affinity: -8, status: "ok", sitio_adjudicado: true },
      { pdb_id: "7UL2", name: "OPRK1", category: "GPCR", threshold: -7, affinity: -8, status: "ok", sitio_adjudicado: false },
      { pdb_id: "PROPIA", name: "Propia", category: "Custom", threshold: -7, affinity: -8, status: "ok" },
    ] }} />);
    await screen.findAllByText(VINETA);

    const textos = alertas();
    expect(textos).toHaveLength(3);
    const de = (nombre: string) => textos.find((t) => t.includes(`ALERTA ${nombre}:`)) ?? "";
    expect(de("OPRK1")).toContain("Sitio no adjudicado: no se ha comprobado que la caja corresponda al sitio del mecanismo");
    expect(de("OPRK1")).toContain("refleja sólo el score de Vina en esa caja");
    expect(de("hERG")).not.toContain("Sitio no adjudicado");
    expect(de("Propia")).not.toContain("Sitio no adjudicado");
  });

  it("el empate exacto con el umbral no alerta, como en el backend y el PDF", async () => {
    render(<ProSelectivityPanel moleculeId={null} initialResult={{ off_targets: [
      { pdb_id: "7UL2", name: "OPRK1", category: "GPCR", threshold: -7, affinity: -7, status: "ok", sitio_adjudicado: false },
      { pdb_id: "5VA1", name: "hERG", threshold: -7, affinity: -7.01, status: "ok", sitio_adjudicado: true },
    ] }} />);
    await screen.findAllByText(VINETA);
    const textos = alertas();
    expect(textos).toHaveLength(1);
    expect(textos[0]).toContain("ALERTA hERG:");
  });

  it("sin rebasar el umbral no hay alerta ni aviso", async () => {
    render(<ProSelectivityPanel moleculeId={null} initialResult={{ off_targets: [
      { pdb_id: "7UL2", name: "OPRK1", category: "GPCR", threshold: -7, affinity: -6, status: "ok", sitio_adjudicado: false },
    ] }} />);
    await screen.findAllByText("OPRK1");
    expect(screen.queryByText(VINETA)).toBeNull();
    expect(screen.queryByText(/Sitio no adjudicado/)).toBeNull();
  });
});

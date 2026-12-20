import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { remate } from "@/context/traducciones/remate";

vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => remate.es[key] ?? key }),
}));

import { PipelineTimeline } from "../PipelineTimeline";

describe("ER-10 la línea de etapas", () => {
  it("la etapa en curso conserva su nombre y dice aparte que está calculando", () => {
    render(<PipelineTimeline stageStates={{ validation: "done", properties: "done", conformer: "done", vina: "running" }} />);
    // Antes el rótulo «calculando…» sustituía al nombre: no se sabía qué etapa era.
    expect(screen.getByText("Vina")).toBeInTheDocument();
    const calculando = screen.getByText(remate.es.auto_bbaf37d0b894);
    expect(calculando).not.toHaveTextContent("Vina");
    expect(screen.getAllByText(remate.es.auto_bbaf37d0b894)).toHaveLength(1);
  });

  it("la línea puede envolver en una ventana estrecha", () => {
    const { container } = render(<PipelineTimeline />);
    expect(container.querySelector(".flex-wrap")).not.toBeNull();
  });
});

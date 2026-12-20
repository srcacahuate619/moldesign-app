import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider } from "../../../../context/LanguageContext";
import { AuthProvider } from "../../../../lib/auth";
import type { Target } from "../../../../lib/api";
import TargetSelectorModal from "../TargetSelectorModal";

beforeEach(() => {
  vi.spyOn(window.navigator, "language", "get").mockReturnValue("es-ES");
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function receptor(pdb: string, extra: Partial<Target> = {}): Target {
  return {
    id: `id-${pdb}`,
    pdb_id: pdb,
    name: `Receptor ${pdb}`,
    organism: "Homo sapiens",
    chain: "A",
    structural_family: "protease",
    therapeutic_family: null,
    calibration_status: "listo",
    hotspot_count: 15,
    is_prepared: true,
    resolution: 2.0,
    disponible: true,
    motivo_no_disponible: null,
    ...extra,
  } as unknown as Target;
}

function montar(targets: Target[], onSelect = vi.fn()) {
  render(
    <AuthProvider>
      <LanguageProvider>
        <TargetSelectorModal isOpen onClose={() => {}} targets={targets} onSelect={onSelect} selectedTargetId={null} />
      </LanguageProvider>
    </AuthProvider>,
  );
  return onSelect;
}

function tarjeta(pdb: string): HTMLElement {
  const card = [...document.querySelectorAll<HTMLElement>(".target-card")].find((c) => c.textContent?.includes(pdb));
  if (!card) throw new Error(`no hay tarjeta de ${pdb}`);
  return card;
}

describe("vistas previas en el catálogo de Evaluación", () => {
  it("cada receptor del catálogo lleva su escenario; uno sin vista previa queda como antes", () => {
    montar([receptor("1AJ6"), receptor("9ZZZ")]);
    const conPrevia = tarjeta("1AJ6");
    expect(conPrevia).toHaveAttribute("data-previa-tarjeta");
    expect(conPrevia.querySelector("[data-previa='1AJ6'] img")).toHaveAttribute("src", "/receptores/previas/1AJ6.webp");
    // El escenario es lo primero de la tarjeta, sin texto que leer: el nombre y el PDB siguen en su sitio.
    expect(conPrevia.firstElementChild).toHaveAttribute("data-previa", "1AJ6");
    expect(conPrevia.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Receptor 1AJ6")).toBeVisible();
    expect(tarjeta("9ZZZ").querySelector("[data-previa]")).toBeNull();
    expect(tarjeta("9ZZZ").querySelector("img")).toBeNull();
  });

  it("gira al pasar el cursor por la tarjeta y la tarjeta sigue eligiendo el receptor", () => {
    const onSelect = montar([receptor("1AJ6")]);
    const card = tarjeta("1AJ6");
    expect(card.querySelector("video")).toBeNull();
    fireEvent.pointerEnter(card);
    expect(card.querySelector("video")).toHaveAttribute("src", "/receptores/previas/1AJ6.webm");
    fireEvent.pointerLeave(card);
    expect(card.querySelector("video")).toBeNull();
    fireEvent.click(card.querySelector("[data-previa]")!);
    expect(onSelect).toHaveBeenCalledWith("1AJ6");
  });

  it("un receptor propio o una variante no enseña la vista previa del catálogo", () => {
    montar([
      receptor("1AJ6", { is_private: true, name: "Mi copia de 1AJ6" }),
      receptor("1BN1", { preparation_parent_id: "1BN1", is_private: true, name: "Variante de 1BN1" }),
    ]);
    fireEvent.click(screen.getByRole("tab", { name: /(Tus|Mis) receptores/i }));
    expect(tarjeta("1AJ6").querySelector("[data-previa]")).toBeNull();
    expect(tarjeta("1BN1").querySelector("[data-previa]")).toBeNull();
  });

  it("un receptor que no se puede elegir enseña su vista previa en gris y no la anima", () => {
    montar([receptor("1AJ6", { disponible: false, motivo_no_disponible: "Sin estructura" })]);
    const card = tarjeta("1AJ6");
    expect(card.querySelector("[data-previa]")).toHaveClass("grayscale");
    fireEvent.pointerEnter(card);
    expect(card.querySelector("video")).toBeNull();
  });
});

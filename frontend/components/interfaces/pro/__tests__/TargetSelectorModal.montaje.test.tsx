import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider } from "../../../../context/LanguageContext";
import { AuthProvider } from "../../../../lib/auth";
import type { Target } from "../../../../lib/api";
import TargetSelectorModal from "../TargetSelectorModal";

// jsdom no tiene `IntersectionObserver`: sin él el catálogo se monta entero (es lo que ven las demás pruebas). Aquí se
// pone uno que obedece a la prueba, para decidir qué tarjetas «se acercan».
let observadores: { root: Element | null; vigiladas: Set<Element>; avisar: (piezas: Element[]) => void }[];

beforeEach(() => {
  observadores = [];
  vi.spyOn(window.navigator, "language", "get").mockReturnValue("es-ES");
  vi.stubGlobal("IntersectionObserver", class {
    private readonly yo;
    constructor(alCruzar: IntersectionObserverCallback, opciones?: IntersectionObserverInit) {
      this.yo = {
        root: (opciones?.root as Element | undefined) ?? null,
        vigiladas: new Set<Element>(),
        avisar: (piezas: Element[]) => alCruzar(
          piezas.map((target) => ({ target, isIntersecting: true }) as unknown as IntersectionObserverEntry),
          this as unknown as IntersectionObserver,
        ),
      };
      observadores.push(this.yo);
    }
    observe(e: Element) { this.yo.vigiladas.add(e); }
    unobserve(e: Element) { this.yo.vigiladas.delete(e); }
    disconnect() { this.yo.vigiladas.clear(); }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const catalogo = (n: number): Target[] => Array.from({ length: n }, (_, i) => ({
  id: `id-${i}`, pdb_id: `9Z${String(i).padStart(2, "0")}`, name: `Receptor número ${i}`, organism: "Homo sapiens", chain: "A",
  structural_family: i % 2 ? "protease" : "kinase", therapeutic_family: null, calibration_status: "listo", hotspot_count: 15,
  is_prepared: true, resolution: 2, disponible: true, motivo_no_disponible: null,
}) as unknown as Target);

const abrir = (targets: Target[], onSelect = vi.fn()) => {
  render(<AuthProvider><LanguageProvider>
    <TargetSelectorModal isOpen onClose={() => {}} targets={targets} onSelect={onSelect} selectedTargetId={null} />
  </LanguageProvider></AuthProvider>);
  return onSelect;
};
const tarjetas = () => document.querySelectorAll(".target-card");
const huecos = () => [...document.querySelectorAll("[data-montaje-pendiente]")];

describe("abrir el selector monta lo que se ve, no el catálogo entero", () => {
  it("empieza con las primeras y reserva el sitio de las demás", () => {
    abrir(catalogo(60));
    expect(tarjetas()).toHaveLength(9);
    expect(huecos()).toHaveLength(51);
    expect(huecos()[0]).toHaveStyle({ minHeight: "566px" });
    // Un solo observador para todas, sobre el panel que se desplaza: con `root` nulo el margen no adelantaría nada.
    const deHuecos = observadores.filter((o) => o.vigiladas.has(huecos()[0]));
    expect(deHuecos).toHaveLength(1);
    expect(deHuecos[0].vigiladas.size).toBe(51);
    expect(deHuecos[0].root).toBe(screen.getByRole("tabpanel"));
    // La cuenta de la pestaña es la del catálogo, no la de lo montado.
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("60");
  });

  it("al acercarse se monta, se queda y sirve para elegir", () => {
    const onSelect = abrir(catalogo(60));
    const [primero, segundo] = huecos();
    act(() => observadores.find((o) => o.vigiladas.has(primero))!.avisar([primero, segundo]));
    expect(tarjetas()).toHaveLength(11);
    expect(huecos()).toHaveLength(49);
    expect(observadores.some((o) => o.vigiladas.has(primero))).toBe(false);
    fireEvent.click(tarjetas()[10]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("la búsqueda encuentra un receptor que aún no se había montado", () => {
    abrir(catalogo(60));
    expect(screen.queryByText("Receptor número 59")).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "9Z59" } });
    expect(screen.getByText("Receptor número 59")).toBeVisible();
    expect(huecos()).toHaveLength(0);
  });
});

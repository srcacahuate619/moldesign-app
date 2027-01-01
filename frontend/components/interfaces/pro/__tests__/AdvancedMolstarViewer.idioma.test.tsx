import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

import { olvidarResidente } from "../../../../lib/molstarResidente";
import { reiniciarComprobacionWebGL } from "../../../../lib/webgl";

const idioma = vi.hoisted(() => ({ actual: "es" as "es" | "en" }));
vi.mock("@/context/LanguageContext", async (load) => {
  const real = await load<typeof import("@/context/LanguageContext")>();
  // Un traductor estable por idioma, como el de verdad: cambia sólo cuando cambia el idioma.
  const traductores = { es: (k: string) => `es:${k}`, en: (k: string) => `en:${k}` };
  return { ...real, useLanguage: () => ({ locale: idioma.actual, t: traductores[idioma.actual] }) };
});

import AdvancedMolstarViewer from "../AdvancedMolstarViewer";

const getContextOriginal = HTMLCanvasElement.prototype.getContext;
const PROTEINA = "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C\n";

function visorFalso() {
  const visor = {
    plugin: {
      canvas3d: {},
      layout: { events: { updated: { subscribe: () => ({ unsubscribe: () => {} }) } }, state: { isExpanded: false } },
      clear: async () => {},
      managers: { structure: { hierarchy: { current: { structures: [] } } }, camera: { reset: () => {} } },
    },
    loadStructureFromData: vi.fn(async () => {}),
    dispose: vi.fn(),
  };
  (window as { molstar?: unknown }).molstar = {
    Viewer: { create: vi.fn(async (contenedor: HTMLElement) => { contenedor.appendChild(document.createElement("canvas")); return visor; }) },
  };
  return visor;
}

beforeEach(() => {
  idioma.actual = "es";
  reiniciarComprobacionWebGL();
  for (const id of ["molstar-css", "molstar-js"]) {
    const marca = document.createElement("meta");
    marca.id = id;
    document.head.appendChild(marca);
  }
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    getExtension: (nombre: string) => (nombre === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 1 } : nombre === "WEBGL_lose_context" ? { loseContext: () => {} } : null),
    getParameter: () => "ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)",
  })) as never;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.getElementById("molstar-css")?.remove();
  document.getElementById("molstar-js")?.remove();
  delete (window as { molstar?: unknown }).molstar;
  HTMLCanvasElement.prototype.getContext = getContextOriginal;
  reiniciarComprobacionWebGL();
});

describe("ER-03 el visor Mol* de Evaluación", () => {
  it("cambiar de idioma no vuelve a cargar las estructuras", async () => {
    const visor = visorFalso();
    const { rerender } = render(<AdvancedMolstarViewer proteinData={PROTEINA} />);
    await waitFor(() => expect(visor.loadStructureFromData).toHaveBeenCalled(), { timeout: 8000 });
    await new Promise((fin) => setTimeout(fin, 50));
    const cargas = visor.loadStructureFromData.mock.calls.length;
    idioma.actual = "en";
    rerender(<AdvancedMolstarViewer proteinData={PROTEINA} />);
    await new Promise((fin) => setTimeout(fin, 300));
    expect(visor.loadStructureFromData).toHaveBeenCalledTimes(cargas);
  });

  it("con la pestaña oculta deja de dibujar y al volver sigue", async () => {
    olvidarResidente(); // el visor es uno por sesión: el de la prueba anterior sigue vivo
    const visor = visorFalso();
    const bucle = { isAnimating: true, start: vi.fn(() => { bucle.isAnimating = true; }), stop: vi.fn(() => { bucle.isAnimating = false; }) };
    Object.assign(visor.plugin, { animationLoop: bucle });
    const { rerender } = render(<AdvancedMolstarViewer proteinData={PROTEINA} isActive />);
    await waitFor(() => expect(visor.loadStructureFromData).toHaveBeenCalled(), { timeout: 8000 });
    expect(bucle.isAnimating).toBe(true);
    rerender(<AdvancedMolstarViewer proteinData={PROTEINA} isActive={false} />);
    expect(bucle.isAnimating).toBe(false);
    rerender(<AdvancedMolstarViewer proteinData={PROTEINA} isActive />);
    expect(bucle.isAnimating).toBe(true);
    expect(bucle.start).toHaveBeenCalledTimes(1);
  });

  it("ocupa el alto que le da el panel tal cual, sin añadirle unidades", () => {
    visorFalso();
    const { container } = render(<AdvancedMolstarViewer proteinData={PROTEINA} height="512px" />);
    // Evaluación le pasa «calc(var(--alto-visor) - 2px)»; jsdom no interpreta var(), así que se prueba con un valor que sí.
    expect((container.firstElementChild as HTMLElement).style.height).toBe("512px");
    // El lienzo de Mol* va dentro: antes le añadía «px» y un alto en CSS quedaba inválido.
    const lienzo = Array.from(container.querySelectorAll<HTMLElement>("div")).find((div) => div.style.minHeight);
    expect(lienzo?.style.minHeight).toBe("512px");
  });
});

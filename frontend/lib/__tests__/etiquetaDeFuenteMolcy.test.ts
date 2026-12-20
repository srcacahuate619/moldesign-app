import { describe, expect, it } from "vitest";
import { etiquetaDeFuente, LARGO_DE_OPCION } from "../etiquetaDeFuenteMolcy";

describe("etiqueta de una fuente en el desplegable de Molcy", () => {
  it("recorta el nombre largo y conserva receptor e identificador", () => {
    const { corta, completa } = etiquetaDeFuente({
      caso: { nombre: "VMAT2 — comparación de doce ligandos" }, nombre: "Ketanserina",
      receptor: "8T69", task_id: "fa26cc45-6e40-4000-8000-000000000000",
    });
    expect(completa).toBe("VMAT2 — comparación de doce ligandos · Ketanserina · 8T69 · fa26cc45");
    expect(corta.length).toBeLessThanOrEqual(LARGO_DE_OPCION);
    expect(corta).toMatch(/…\s·\s8T69 · fa26cc45$/);
  });

  it("control: una etiqueta corta queda igual", () => {
    const { corta, completa } = etiquetaDeFuente({ nombre: "MOL-4f40d4c3", receptor: "1ITO", task_id: "2d5c53d7-aaaa" });
    expect(corta).toBe("MOL-4f40d4c3 · 1ITO · 2d5c53d7");
    expect(corta).toBe(completa);
  });
});

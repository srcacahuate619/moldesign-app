import { expect, it } from "vitest";
import { TRADUCCIONES_POR_SUPERFICIE } from "@/context/traducciones";

// MolDesign se publica con PolyForm Noncommercial 1.0.0: es source-available, no software
// libre ni de código abierto (AGENTS.md, «Licencia»). El panel de Soporte decía lo contrario.
const AFIRMA_LIBRE = /software libre|free software|(?<!no |not )(?:es |is )?open[- ]source|(?<!no es de )código abierto/i;

it("ningún texto de la interfaz dice que MolDesign sea software libre o de código abierto", () => {
  const culpables = Object.entries(TRADUCCIONES_POR_SUPERFICIE).flatMap(([idioma, diccionario]) =>
    Object.entries(diccionario).filter(([, texto]) => AFIRMA_LIBRE.test(texto)).map(([clave]) => `${idioma}:${clave}`));
  expect(culpables).toEqual([]);
});

it("el detector ve la afirmación y deja pasar la negación de Legal", () => {
  expect(AFIRMA_LIBRE.test("MolDesign es software libre.")).toBe(true);
  expect(AFIRMA_LIBRE.test("MolDesign is free software.")).toBe(true);
  expect(AFIRMA_LIBRE.test("source-available, no open source según OSI.")).toBe(false);
  expect(AFIRMA_LIBRE.test("source-available, not open source under the OSI definition.")).toBe(false);
});

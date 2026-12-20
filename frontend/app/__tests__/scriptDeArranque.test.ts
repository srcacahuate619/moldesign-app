import { expect, it } from "vitest";
import { TRADUCCIONES_POR_SUPERFICIE } from "@/context/traducciones";

it("los scripts de arranque del tema y del visor quedan fuera del diccionario", () => {
  for (const dictionary of Object.values(TRADUCCIONES_POR_SUPERFICIE)) {
    const scripts = Object.values(dictionary).filter(value =>
      value.startsWith("(function(") && /moldesign_theme|3Dmol-min\.js/.test(value),
    );
    expect(scripts).toHaveLength(0);
  }
});

/**
 * Dónde tiene Ketcher cada átomo en pantalla, para que el visor 2.5D levante la molécula
 * desde ahí. Sólo lee la escena ya pintada: no pasa por el worker de Indigo.
 */

import { CoordinateTransformation, type Ketcher } from "ketcher-core";
import type { DibujoDeKetcher } from "./elevacionEscena";

/** `Bond.PATTERN.TYPE.AROMATIC` de Ketcher: el enlace que se dibuja con círculo. */
const AROMATICO = 4;

/** Posiciones en px relativos al interior de `caja`, o `null` si Ketcher no está en condiciones de decirlas. */
export function dibujoEnPantalla(ketcher: Ketcher, caja: HTMLElement): DibujoDeKetcher | null {
  try {
    const render = ketcher.editor.render;
    const estructura = render.ctab.molecule;
    const area = render.clientArea.getBoundingClientRect();
    if (!area.width || !area.height) return null;
    const marco = caja.getBoundingClientRect();
    const ox = area.left - marco.left - caja.clientLeft, oy = area.top - marco.top - caja.clientTop;
    const indice = new Map<number, number>();
    const atomos: DibujoDeKetcher["atomos"] = [];
    estructura.atoms.forEach((atomo, id) => {
      const p = CoordinateTransformation.modelToView(atomo.pp, render);
      indice.set(id, atomos.length);
      atomos.push({ elemento: atomo.label, x: ox + p.x, y: oy + p.y });
    });
    const aromaticos: DibujoDeKetcher["aromaticos"] = [];
    estructura.bonds.forEach((enlace) => {
      const a = indice.get(enlace.begin), b = indice.get(enlace.end);
      if (enlace.type === AROMATICO && a !== undefined && b !== undefined) aromaticos.push([a, b]);
    });
    return atomos.length ? { atomos, aromaticos } : null;
  } catch {
    return null; // Instancia ya destruida o a medio arrancar: el visor centra la molécula.
  }
}

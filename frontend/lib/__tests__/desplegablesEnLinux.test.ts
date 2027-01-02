/**
 * Los `<select>` se leen en Linux (`app/globals.css`, «Desplegables en Linux»).
 *
 * WebKitGTK pinta su propio control claro e ignora el fondo de cada pantalla: en el tema oscuro, letra casi blanca sobre
 * blanco en los 20 desplegables de la aplicación (2026-12-29). La CI no tiene WebKitGTK, así que esto no ve el dibujo:
 * impide que la regla se pierda o pase a tocar Windows. El dibujo se midió aparte, en los dos motores.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Lo que le falta a la hoja de estilos para que los desplegables se lean en WebKitGTK sin cambiar en Chromium. */
function loQueFalta(css: string): string[] {
  const limpio = css.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const inicio = limpio.indexOf("@supports (-webkit-nbsp-mode: space)");
  const falta: string[] = [];
  if (inicio < 0) return ["la condición que sólo cumple WebKit"];
  const bloque = limpio.slice(inicio, limpio.indexOf("\n}", inicio));
  if (!/select:not\(\[multiple\], \[size\]\) \{[^}]*appearance: none;/.test(bloque)) falta.push("quitar el aspecto nativo");
  // Los módulos usan `background:`, que borraría una flecha sin `!important`.
  if (!/background-image: url\([^)]*\)[^;]*!important;/.test(bloque.replace(/%3[CE]|'[^']*'/g, ""))) falta.push("la flecha");
  if (/\bselect\b[^{}]*\{[^}]*appearance:/.test(limpio.replace(bloque, ""))) falta.push("no tocar Windows: hay `appearance` fuera de la condición");
  return falta;
}

describe("los desplegables en Linux", () => {
  const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

  it("la hoja de estilos lleva la regla, y sólo para WebKit", () => {
    expect(loQueFalta(css)).toEqual([]);
    expect(loQueFalta(css.replace(/\r?\n/g, "\r\n"))).toEqual([]);
  });

  it("el guardián ve si se pierde", () => {
    const crlf = css.replace(/\r?\n/g, "\r\n");
    expect(loQueFalta("select { color: red; }")).toHaveLength(1);
    expect(loQueFalta(css.replace(/ {4}appearance: none;\r?\n/, ""))).toEqual(["quitar el aspecto nativo"]);
    expect(loQueFalta(crlf.replace(/ {4}appearance: none;\r?\n/, ""))).toEqual(["quitar el aspecto nativo"]);
    expect(loQueFalta(css.replace(/background-image: url\(.*\) !important;/, ""))).toEqual(["la flecha"]);
    expect(loQueFalta(`${css}\nselect { appearance: none; }`)).toHaveLength(1);
  });
});

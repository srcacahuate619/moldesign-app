/**
 * Un formato no pasa por otro al leer el dibujo (`lib/lecturasDeKetcher.ts`), y nadie lee a Ketcher por otra vía.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { esMolfile, esTextoDeSmiles, leerMolfile, leerSmiles, LecturaDeOtroFormato, ocupaVariasLineas } from "../lecturasDeKetcher";

const V2000 = "\n  -INDIGO-12292606292D\n\n 13 13  0  0  0  0  0  0  0  0999 V2000\n    3.1045   -5.4187    0.0000 C   0  0\nM  END\n";
const V3000 = "\n  -INDIGO-12292606292D\n\n  0  0  0  0  0  0  0  0  0  0999 V3000\nM  V30 BEGIN CTAB\nM  END\n";

describe("qué puede ser un SMILES", () => {
  it.each([
    "", "CCO", "CC(=O)Oc1ccccc1C(=O)O", "[NH4+].[Cl-]", "C/C=C\\C", "N[C@@H](C)C(=O)O", "CCO.CCN>>CCOCCN",
    "CC1C=CC=CC=1 |c:2,4,t:0|", "C1CCCC", " CCO\n",
  ])("deja pasar %j, también a medio escribir", (smiles) => expect(esTextoDeSmiles(smiles)).toBe(true));

  it.each([
    ["molfile V2000", V2000], ["molfile V3000", V3000], ["molfile sin saltos de línea", V2000.replace(/\n/g, " ")],
    ["KET", '{"root":{"nodes":[]}}'], ["InChI", "InChI=1S/C2H6O/c1-2-3/h3H,2H2,1H3"], ["CML", "<cml></cml>"], ["RXN", "$RXN V2000"],
    ["dos líneas", "CCO\nCCN"],
  ])("rechaza %s", (_que, estructura) => expect(esTextoDeSmiles(estructura)).toBe(false));

  it("reconoce un molfile y no toma por tal un SMILES", () => {
    expect([V2000, V3000].map(esMolfile)).toEqual([true, true]);
    expect(["CCO", "", '{"root":{}}'].map(esMolfile)).toEqual([false, false, false]);
  });
});

describe("lo que rechaza quien guarda el caso", () => {
  it.each([[V2000, true], ["CCO\nCCN", true], [" CCO\n", false], ["esto no es química V2000", false], ["", false], [null, false], [undefined, false]])(
    "%j → %s", (texto, esperado) => expect(ocupaVariasLineas(texto)).toBe(esperado));
});

describe("las lecturas", () => {
  it("devuelven lo pedido, y un lienzo vacío es una respuesta válida", async () => {
    await expect(leerSmiles({ getSmiles: async () => "CCO" })).resolves.toBe("CCO");
    await expect(leerSmiles({ getSmiles: async () => "" })).resolves.toBe("");
    await expect(leerMolfile({ getMolfile: async () => V2000 })).resolves.toBe(V2000);
  });

  it("fallan si Ketcher contesta con el otro formato", async () => {
    await expect(leerSmiles({ getSmiles: async () => V2000 })).rejects.toBeInstanceOf(LecturaDeOtroFormato);
    await expect(leerMolfile({ getMolfile: async () => "CCO" })).rejects.toBeInstanceOf(LecturaDeOtroFormato);
  });
});

describe("nadie se salta las dos barreras", () => {
  const RAIZ = process.cwd();
  const LECTURA = /\.\s*get(Smiles|Molfile|ExtendedSmiles|Ket|Smarts|Inchi|InChIKey|Cml|Rxn|Sdf|Cdx|Cdxml|Rdf)\s*\(/;
  const DE_LAS_BARRERAS = new Set(["lib/lecturasDeKetcher.ts", "lib/indigoEnFila.ts"]);
  const sinComentarios = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const saltos = (archivo: string, codigo: string): string[] => {
    const t = sinComentarios(codigo);
    const malos: string[] = [];
    if (!DE_LAS_BARRERAS.has(archivo) && LECTURA.test(t)) malos.push(`${archivo}: usa leerSmiles o leerMolfile`);
    const creados = (t.match(/new\s+StandaloneStructService(Provider)?\b/g) ?? []).length;
    const envueltos = (t.match(/conIndigoEnFila\(\s*new\s+StandaloneStructServiceProvider\b/g) ?? []).length;
    if (creados !== envueltos) malos.push(`${archivo}: envuélvelo en conIndigoEnFila`);
    return malos;
  };
  const fuentes = (dir: string): string[] => readdirSync(join(RAIZ, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (/^(__tests__|node_modules|vendor)$/.test(e.name) ? [] : fuentes(join(dir, e.name)))
      : /\.(ts|tsx)$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);

  it("el guardián ve lo que tiene que ver", () => {
    expect(saltos("components/X.tsx", "const s = await ketcher.getSmiles();")).toHaveLength(1);
    expect(saltos("components/X.tsx", "const m = await ref.current\n  .getMolfile();")).toHaveLength(1);
    expect(saltos("components/X.tsx", "p = new StandaloneStructServiceProvider();")).toHaveLength(1);
    expect(saltos("components/X.tsx", "p = conIndigoEnFila(new StandaloneStructServiceProvider()); q = new StandaloneStructServiceProvider();")).toHaveLength(1);
    expect(saltos("components/X.tsx", "// antes: ketcher.getSmiles()\n/* new StandaloneStructServiceProvider() */\np = conIndigoEnFila(new StandaloneStructServiceProvider());")).toEqual([]);
  });

  it("ningún archivo lee a Ketcher ni crea su servicio por su cuenta", () => {
    const archivos = ["app", "components", "context", "lib"].flatMap(fuentes).map((f) => relative(RAIZ, join(RAIZ, f)).replaceAll("\\", "/"));
    expect(archivos).toContain("components/KetcherEditorInner.tsx");
    expect(archivos.flatMap((f) => saltos(f, readFileSync(join(RAIZ, f), "utf8")))).toEqual([]);
  });
});

import { describe, expect, it, vi } from "vitest";

vi.mock("@react-three/fiber", () => ({
  Canvas: () => null,
  useFrame: () => {},
  useThree: () => ({}),
}));
vi.mock("@react-three/drei", () => ({ OrbitControls: () => null }));

import { parseAtomRecord, residueKeyOf } from "../parse";
import { extractPocketPdb } from "../../molstarBolsillo";
import { pdbDelBolsillo } from "../../visor3d";
import { parsePdbAtoms, parsePdbHotspots } from "../../../components/interfaces/pro/Web3DViewer";

/** Línea PDB con las columnas en su sitio, incluido el código de inserción (columna 27). */
function lineaAtom(
  serial: number,
  name: string,
  resName: string,
  chain: string,
  resSeq: number,
  x: number,
  y: number,
  z: number,
  element: string,
  extra: { iCode?: string; altLoc?: string; record?: "ATOM" | "HETATM" } = {},
): string {
  const record = extra.record ?? "ATOM";
  const altLoc = extra.altLoc ?? " ";
  const iCode = extra.iCode ?? " ";
  return (
    record.padEnd(6) +
    String(serial).padStart(5) +
    " " +
    name.padEnd(4).slice(0, 4) +
    altLoc +
    resName.padStart(3) +
    " " +
    chain +
    String(resSeq).padStart(4) +
    iCode +
    "   " +
    x.toFixed(3).padStart(8) +
    y.toFixed(3).padStart(8) +
    z.toFixed(3).padStart(8) +
    "  1.00" +
    " 20.00" +
    "          " +
    element.padStart(2)
  );
}

const PDB_KABAT = [
  lineaAtom(1, " CA ", "ASP", "A", 100, 20.0, 0.0, 0.0, "C"),
  lineaAtom(2, " CA ", "ASP", "A", 100, 0.8, 0.0, 0.0, "C", { iCode: "A" }),
  lineaAtom(3, " CA ", "ASP", "A", 100, 30.0, 0.0, 0.0, "C", { iCode: "B" }),
].join("\n");

const POSE_SDF = [
  "",
  "     RDKit          3D",
  "",
  "  1  0  0  0  0  0  0  0  0  0999 V2000",
  "    0.8000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "M  END",
  "$$$$",
  "",
].join("\n");

describe("lector PDB unificado · código de inserción (columna 27)", () => {
  it("parseAtomRecord lee las columnas de la especificación PDB", () => {
    const line = lineaAtom(7, " CA ", "ASP", "A", 100, 12.5, -3.25, 4.0, "C", {
      iCode: "A",
      altLoc: "B",
    });
    expect(parseAtomRecord(line)).toEqual({
      recordType: "ATOM",
      serial: 7,
      name: "CA",
      altLoc: "B",
      resName: "ASP",
      chain: "A",
      resSeq: 100,
      resSeqRaw: "100",
      iCode: "A",
      residueKey: "A:100:A",
      x: 12.5,
      y: -3.25,
      z: 4,
      element: "C",
    });
    expect(parseAtomRecord("HETATM")).toBeNull();
    expect(parseAtomRecord("END")).toBeNull();
    expect(parseAtomRecord(lineaAtom(8, " ZN ", "ZN", "A", 301, 1, 2, 3, "ZN", { record: "HETATM" }))).toMatchObject({
      recordType: "HETATM",
      element: "ZN",
      residueKey: "A:301",
    });
    // Complejos grandes (>99 999 átomos) usan serial hybrid-36 (`A0000`): no se descartan.
    const hybrid36 = lineaAtom(1, " CA ", "ALA", "A", 10, 1, 2, 3, "C").replace("    1", "A0000");
    expect(parseAtomRecord(hybrid36)).toMatchObject({
      recordType: "ATOM",
      serial: 0,
      residueKey: "A:10",
    });
  });

  it("residueKeyOf distingue 100, 100A y 100B en la misma cadena", () => {
    expect(residueKeyOf("A", 100)).toBe("A:100");
    expect(residueKeyOf("A", 100, "A")).toBe("A:100:A");
    expect(residueKeyOf("A", "100", "B")).toBe("A:100:B");
    expect(new Set([
      residueKeyOf("A", 100),
      residueKeyOf("A", 100, "A"),
      residueKeyOf("A", 100, "B"),
    ]).size).toBe(3);
  });

  it("extractPocketPdb sólo conserva el residuo insertado que está a 5 Å del ligando", () => {
    const pocket = extractPocketPdb(PDB_KABAT, POSE_SDF, 5.0);
    expect(pocket).not.toBeNull();
    const lineas = pocket!.split("\n").filter((linea) => linea.startsWith("ATOM"));
    expect(lineas).toHaveLength(1);
    expect(lineas[0]).toContain("ASP A 100A");
  });

  it("pdbDelBolsillo usa claves con iCode y no colapsa los residuos homónimos", () => {
    const soloA = pdbDelBolsillo(PDB_KABAT, new Set([residueKeyOf("A", 100, "A")]));
    expect(soloA.split("\n").filter((linea) => linea.startsWith("ATOM"))).toHaveLength(1);
    expect(soloA).toContain("ASP A 100A");
    expect(soloA).not.toContain("ASP A 100B");

    const soloB = pdbDelBolsillo(PDB_KABAT, new Set([residueKeyOf("A", 100, "B")]));
    expect(soloB.split("\n").filter((linea) => linea.startsWith("ATOM"))).toHaveLength(1);
    expect(soloB).toContain("ASP A 100B");
    expect(soloB).not.toContain("ASP A 100A");
  });

  it("parsePdbAtoms devuelve identidades distintas para 100, 100A y 100B", () => {
    const atomos = parsePdbAtoms(PDB_KABAT, new Map());
    expect(atomos.map((a) => a.resId)).toEqual(["ASP100", "ASP100A", "ASP100B"]);
    const lookup = new Map([["A", new Set(["ASP100A"])]]);
    expect(parsePdbAtoms(PDB_KABAT, lookup).map((a) => [a.resId, a.isHotspot])).toEqual([
      ["ASP100", false],
      ["ASP100A", true],
      ["ASP100B", false],
    ]);
    expect(parsePdbHotspots(PDB_KABAT, [{ name: "A:ASP100B", importance: 0.9 }]).map((h) => h.name)).toEqual(["A:ASP100B"]);
  });

  it("conserva mayúsculas/minúsculas en el identificador de cadena (a != A) e infiere iones HETATM sin cols 77-78", () => {
    const chainUpper = parseAtomRecord(lineaAtom(1, " CA ", "ALA", "A", 10, 1, 2, 3, "C"));
    const chainLower = parseAtomRecord(lineaAtom(2, " CA ", "ALA", "a", 10, 4, 5, 6, "C"));
    expect(chainUpper?.chain).toBe("A");
    expect(chainLower?.chain).toBe("a");
    expect(chainUpper?.residueKey).toBe("A:10");
    expect(chainLower?.residueKey).toBe("a:10");
    expect(residueKeyOf("a", 10)).not.toBe(residueKeyOf("A", 10));

    // Sin columnas 77-78: ATOM aplica convención PDB de columnas 13-14; HETATM infiere iones de 2 letras.
    const atomCaSinElem = lineaAtom(3, " CA ", "GLY", "A", 11, 1, 2, 3, "  ");
    const atom1HbSinElem = lineaAtom(4, "1HB ", "ALA", "A", 11, 1, 2, 3, "  ");
    const atomHg11SinElem = lineaAtom(5, "HG11", "VAL", "A", 11, 1, 2, 3, "  ");
    const atomFeSinElem = lineaAtom(6, "FE  ", "HEM", "A", 12, 1, 2, 3, "  ");
    const col77Manda = lineaAtom(7, " CA ", "CA ", "A", 12, 1, 2, 3, "CA");
    const ionCaSinElem = lineaAtom(8, "CA  ", "CA ", "A", 301, 1, 2, 3, "  ", { record: "HETATM" });
    const ionNaSinElem = lineaAtom(9, "NA  ", "NA ", "A", 302, 1, 2, 3, "  ", { record: "HETATM" });
    const ionZnSinElem = lineaAtom(10, "ZN  ", "ZN ", "A", 303, 1, 2, 3, "  ", { record: "HETATM" });
    expect(parseAtomRecord(atomCaSinElem)?.element).toBe("C");
    expect(parseAtomRecord(atom1HbSinElem)?.element).toBe("H");
    expect(parseAtomRecord(atomHg11SinElem)?.element).toBe("H");
    expect(parseAtomRecord(atomFeSinElem)?.element).toBe("FE");
    expect(parseAtomRecord(col77Manda)?.element).toBe("CA");
    expect(parseAtomRecord(ionCaSinElem)?.element).toBe("CA");
    expect(parseAtomRecord(ionNaSinElem)?.element).toBe("NA");
    expect(parseAtomRecord(ionZnSinElem)?.element).toBe("ZN");
  });
});

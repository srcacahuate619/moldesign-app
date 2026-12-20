import { describe, expect, it } from "vitest";

import {
  buildInteractionDashSdfs,
  extractLigandCoords,
  extractPocketPdb,
  normalizarTipoInteraccion,
} from "../molstarBolsillo";
import type { InteractionDatum } from "../types";

const RD_KIT_POSE = [
  "",
  "     RDKit          3D",
  "",
  "  2  1  0  0  0  0  0  0  0  0999 V2000",
  "   10.0000   10.0000   10.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "   11.4000   10.0000   10.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0  0  0  0",
  "M  END",
  ">  <meeko>",
  '{"free_energy": -6.3}',
  "$$$$",
  "",
].join("\n");

const SAMPLE_PDB = [
  "ATOM      1  N   ASP A 101      12.000  10.000  10.000  1.00 20.00           N",
  "ATOM      2  CA  ASP A 101      13.100  10.000  10.000  1.00 20.00           C",
  "ATOM      3  CA  LEU A 250      35.000  35.000  35.000  1.00 20.00           C",
  "END",
].join("\n");

describe("molstarBolsillo", () => {
  it("extrae coordenadas del ligando respetando la línea 1 en blanco de RDKit/Meeko", () => {
    expect(extractLigandCoords(RD_KIT_POSE)).toEqual([
      { x: 10, y: 10, z: 10 },
      { x: 11.4, y: 10, z: 10 },
    ]);
  });

  it("extrae únicamente los residuos de proteína dentro de 5 Å del ligando", () => {
    const pocket = extractPocketPdb(SAMPLE_PDB, RD_KIT_POSE, 5.0);
    expect(pocket).not.toBeNull();
    expect(pocket).toContain("ASP A 101");
    expect(pocket).not.toContain("LEU A 250");
    expect(pocket).toContain("END");
  });

  it("normaliza variantes de nombres de tipo de interacción de ProLIF", () => {
    expect(normalizarTipoInteraccion("pi_stacking").tipo).toBe("pistacking");
    expect(normalizarTipoInteraccion("salt_bridge").tipo).toBe("saltbridge");
    expect(normalizarTipoInteraccion("cation_pi").tipo).toBe("cationpi");
    expect(normalizarTipoInteraccion("hbond").colorHex).toBe("#facc15");
  });

  it("construye SDF V2000 de guiones explícitos agrupados por tipo de interacción ProLIF", () => {
    const items: InteractionDatum[] = [
      {
        type: "hbond",
        residue: "ASP101A",
        residue_name: "ASP",
        residue_number: 101,
        residue_chain: "A",
        distance: 2.9,
        angle: null,
        strength: null,
        ligand_coords: { x: 10, y: 10, z: 10 },
        protein_coords: { x: 12.9, y: 10, z: 10 },
      },
      {
        type: "pi_stacking",
        residue: "PHE205A",
        residue_name: "PHE",
        residue_number: 205,
        residue_chain: "A",
        distance: 3.8,
        angle: null,
        strength: null,
        ligand_coords: { x: 10, y: 10, z: 10 },
        protein_coords: { x: 10, y: 13.8, z: 10 },
      },
    ];
    const groups = buildInteractionDashSdfs(items, (k) => (k === "pr_interaction_hbond" ? "Puente de H" : "Apilamiento π"));
    expect(groups.map((g) => g.tipo)).toEqual(["hbond", "pistacking"]);
    expect(groups[0].sdf.split("\n")[0]).toBe("Puente de H");
    expect(groups[0].sdf).toContain("V2000");
    expect(groups[0].sdf).toContain("M  END");
    expect(groups[0].sdf).toContain("$$$$");
    // Cada guión enlaza únicamente su propio par (1-2, 3-4, ...), dejando huecos sin enlace entre guiones.
    expect(groups[0].sdf).toContain("  1  2  1  0  0  0  0");
    expect(groups[0].sdf).toContain("  3  4  1  0  0  0  0");
    expect(groups[0].sdf).not.toContain("  2  3  1");
    expect(groups[1].sdf.split("\n")[0]).toBe("Apilamiento π");
  });
});

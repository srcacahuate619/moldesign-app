import type { InteractionDatum } from "./types";

export interface InteraccionNormalizada {
  readonly tipo: string;
  readonly colorHex: string;
  readonly colorInt: number;
  readonly claveEtiqueta: string;
  readonly codigoResiduo: string;
}

const ESPECIFICACION_INTERACCION: Record<string, InteraccionNormalizada> = {
  hbond: {
    tipo: "hbond",
    colorHex: "#facc15",
    colorInt: 0xfacc15,
    claveEtiqueta: "pr_interaction_hbond",
    codigoResiduo: "HBN",
  },
  hydrophobic: {
    tipo: "hydrophobic",
    colorHex: "#cbd5e1",
    colorInt: 0xcbd5e1,
    claveEtiqueta: "pr_aa_type_hydrophobic",
    codigoResiduo: "HYD",
  },
  pistacking: {
    tipo: "pistacking",
    colorHex: "#e879f9",
    colorInt: 0xe879f9,
    claveEtiqueta: "pr_interaction_pistacking",
    codigoResiduo: "PIS",
  },
  saltbridge: {
    tipo: "saltbridge",
    colorHex: "#f87171",
    colorInt: 0xf87171,
    claveEtiqueta: "pr_interaction_salt",
    codigoResiduo: "SLT",
  },
  cationpi: {
    tipo: "cationpi",
    colorHex: "#fb923c",
    colorInt: 0xfb923c,
    claveEtiqueta: "pr_interaction_cation_pi",
    codigoResiduo: "CPI",
  },
  halogen: {
    tipo: "halogen",
    colorHex: "#34d399",
    colorInt: 0x34d399,
    claveEtiqueta: "pr_interaction_halogen",
    codigoResiduo: "HAL",
  },
  polarcontact: {
    tipo: "polarcontact",
    colorHex: "#38bdf8",
    colorInt: 0x38bdf8,
    claveEtiqueta: "pr_interaction_polar",
    codigoResiduo: "POL",
  },
};

const INTERACCION_POR_DEFECTO: InteraccionNormalizada = {
  tipo: "other",
  colorHex: "#94a3b8",
  colorInt: 0x94a3b8,
  claveEtiqueta: "pr_contact_label",
  codigoResiduo: "INT",
};

export function normalizarTipoInteraccion(rawType: string): InteraccionNormalizada {
  const key = rawType.toLowerCase().replace(/[^a-z]/g, "");
  return ESPECIFICACION_INTERACCION[key] ?? INTERACCION_POR_DEFECTO;
}

/**
 * Extrae las coordenadas 3D (Å) del primer registro de un SDF V2000, respetando las cabeceras
 * con línea 1 en blanco que generan RDKit y Meeko.
 */
export function extractLigandCoords(sdfStr: string): Array<{ x: number; y: number; z: number }> {
  const firstBlock = sdfStr.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split(/^\$\$\$\$[ \t]*(?:\n|$)/m)[0] ?? "";
  const lines = firstBlock.split("\n");
  if (lines.length < 4) return [];

  const v2000Idx = lines.findIndex((line, idx) => idx <= 6 && line.includes("V2000"));
  const countsIdx = v2000Idx >= 0 ? v2000Idx : 3;
  const countsLine = lines[countsIdx] ?? "";
  const nAtoms = parseInt(countsLine.slice(0, 3).trim(), 10) || 0;
  if (nAtoms <= 0) return [];

  const coords: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < nAtoms; i++) {
    const line = lines[countsIdx + 1 + i] ?? "";
    const x = parseFloat(line.slice(0, 10));
    const y = parseFloat(line.slice(10, 20));
    const z = parseFloat(line.slice(20, 30));
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      coords.push({ x, y, z });
    }
  }
  return coords;
}

/**
 * Construye un PDB ligero con únicamente los residuos de proteína (`ATOM`) que tienen al menos un átomo
 * a `radiusA` Å o menos del ligando acoplado. Se dibuja en Mol* como `ball-and-stick` sin recargar el receptor.
 */
export function extractPocketPdb(proteinPdb: string, poseSdf: string, radiusA = 5.0): string | null {
  const ligCoords = extractLigandCoords(poseSdf);
  if (ligCoords.length === 0) return null;

  const cellSize = Math.max(1, radiusA);
  const cell = (v: number) => Math.floor(v / cellSize);
  const key = (cx: number, cy: number, cz: number) => `${cx}:${cy}:${cz}`;
  const grid = new Map<string, Array<{ x: number; y: number; z: number }>>();
  for (const pt of ligCoords) {
    const k = key(cell(pt.x), cell(pt.y), cell(pt.z));
    const bucket = grid.get(k);
    if (bucket) bucket.push(pt);
    else grid.set(k, [pt]);
  }

  const r2 = radiusA * radiusA;
  const pocketResidues = new Set<string>();
  const atomLines: Array<{ residueKey: string; line: string }> = [];

  for (const rawLine of proteinPdb.replace(/\r\n/g, "\n").split("\n")) {
    if (!rawLine.startsWith("ATOM  ")) continue;
    const chain = rawLine[21] ?? " ";
    const resSeq = rawLine.slice(22, 26).trim();
    const residueKey = `${chain}:${resSeq}`;
    atomLines.push({ residueKey, line: rawLine });

    if (pocketResidues.has(residueKey)) continue;
    const x = parseFloat(rawLine.slice(30, 38));
    const y = parseFloat(rawLine.slice(38, 46));
    const z = parseFloat(rawLine.slice(46, 54));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    const cx = cell(x);
    const cy = cell(y);
    const cz = cell(z);
    let hit = false;
    for (let dx = -1; dx <= 1 && !hit; dx++) {
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        for (let dz = -1; dz <= 1 && !hit; dz++) {
          const bucket = grid.get(key(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const l of bucket) {
            const ddx = x - l.x;
            const ddy = y - l.y;
            const ddz = z - l.z;
            if (ddx * ddx + ddy * ddy + ddz * ddz <= r2) {
              pocketResidues.add(residueKey);
              hit = true;
              break;
            }
          }
        }
      }
    }
  }

  if (pocketResidues.size === 0) return null;
  const selected = atomLines.filter((entry) => pocketResidues.has(entry.residueKey)).map((entry) => entry.line);
  return selected.length > 0 ? `${selected.join("\n")}\nEND\n` : null;
}

export interface GrupoInteraccionMolstar {
  readonly tipo: string;
  readonly colorHex: string;
  readonly colorInt: number;
  readonly claveEtiqueta: string;
  readonly count: number;
  readonly sdf: string;
}

const fmtSdfCoord = (n: number) => n.toFixed(4).padStart(10);
const MAX_DASHES_PER_V2000 = 490;

/**
 * Convierte las interacciones reales de ProLIF (pares `ligand_coords` → `protein_coords`) en archivos
 * MOL V2000 / SDF de guiones separados, agrupados por tipo de interacción.
 *
 * Usar SDF en lugar de PDB es deliberado: Mol* lee los enlaces explícitos (`IndexPairBonds`) del bloque
 * de enlaces V2000 y NO autocalcula enlaces covalentes por distancia, así que los huecos entre guiones
 * permanecen abiertos y nunca se sueldan en un cilindro continuo.
 */
export function buildInteractionDashSdfs(
  interactions: readonly InteractionDatum[] | undefined,
  labelResolver?: (claveEtiqueta: string) => string,
): GrupoInteraccionMolstar[] {
  if (!interactions || interactions.length === 0) return [];

  const buckets = new Map<
    string,
    { spec: InteraccionNormalizada; items: InteractionDatum[] }
  >();

  for (const item of interactions) {
    const a = item.ligand_coords;
    const b = item.protein_coords;
    if (
      !a || !b ||
      !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z) ||
      !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.z)
    ) {
      continue;
    }
    const spec = normalizarTipoInteraccion(item.type ?? "");
    const existing = buckets.get(spec.tipo);
    if (existing) existing.items.push(item);
    else buckets.set(spec.tipo, { spec, items: [item] });
  }

  const dashLen = 0.22;
  const gapLen = 0.26;
  const inset = 0.22;
  const groups: GrupoInteraccionMolstar[] = [];

  for (const { spec, items } of buckets.values()) {
    const atomRows: string[] = [];
    const bondRows: string[] = [];
    let dashCount = 0;

    for (const item of items) {
      if (dashCount >= MAX_DASHES_PER_V2000) break;
      const a = item.ligand_coords!;
      const b = item.protein_coords!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dy, dz);
      if (len < 0.1) continue;

      const ux = dx / len;
      const uy = dy / len;
      const uz = dz / len;

      const margin = Math.min(inset, len * 0.16);
      const startT = margin;
      const endT = Math.max(startT + 0.08, len - margin);
      const step = dashLen + gapLen;

      for (let t0 = startT; t0 < endT - 0.05; t0 += step) {
        if (dashCount >= MAX_DASHES_PER_V2000) break;
        const t1 = Math.min(endT, t0 + dashLen);
        if (t1 - t0 < 0.05) break;
        const idxA = atomRows.length + 1;
        const idxB = idxA + 1;
        const ax = a.x + ux * t0;
        const ay = a.y + uy * t0;
        const az = a.z + uz * t0;
        const bx = a.x + ux * t1;
        const by = a.y + uy * t1;
        const bz = a.z + uz * t1;
        atomRows.push(
          `${fmtSdfCoord(ax)}${fmtSdfCoord(ay)}${fmtSdfCoord(az)} C   0  0  0  0  0  0  0  0  0  0  0  0`,
        );
        atomRows.push(
          `${fmtSdfCoord(bx)}${fmtSdfCoord(by)}${fmtSdfCoord(bz)} C   0  0  0  0  0  0  0  0  0  0  0  0`,
        );
        bondRows.push(`${String(idxA).padStart(3)}${String(idxB).padStart(3)}  1  0  0  0  0`);
        dashCount++;
      }
    }

    if (atomRows.length > 0) {
      const title = (labelResolver?.(spec.claveEtiqueta) ?? spec.tipo).replace(/[\r\n]+/g, " ").trim() || "ProLIF";
      const countsLine = `${String(atomRows.length).padStart(3)}${String(bondRows.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`;
      const sdf = [
        title,
        "  MolDesign ProLIF",
        "",
        countsLine,
        ...atomRows,
        ...bondRows,
        "M  END",
        "$$$$",
        "",
      ].join("\n");
      groups.push({
        tipo: spec.tipo,
        colorHex: spec.colorHex,
        colorInt: spec.colorInt,
        claveEtiqueta: spec.claveEtiqueta,
        count: items.length,
        sdf,
      });
    }
  }

  return groups;
}

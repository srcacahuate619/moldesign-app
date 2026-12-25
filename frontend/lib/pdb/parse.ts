// =====================================================================
// Lector PDB por columnas, con el código de inserción incluido
// =====================================================================
//
// Los tres consumidores del PDB (Web3DViewer, el bolsillo de Mol* y el de
// 3Dmol) leían el número de residuo con cortes distintos: uno incluía la
// columna 27 (código de inserción) y los otros dos la descartaban con
// `slice(22,26)` / `parseInt`. En una cadena con 100, 100A y 100B, los dos
// últimos colapsaban en el mismo residuo `A:100` y el bolsillo podía llevarse
// el residuo equivocado.
//
// Aquí vive una sola lectura por columnas (especificación PDB):
//   1-6   recordType   (ATOM/HETATM)
//   7-11  serial
//   13-16 name
//   17    altLoc
//   18-20 resName
//   22    chain
//   23-26 resSeq / resSeqRaw
//   27    iCode
//   31-38 x · 39-46 y · 47-54 z
//   77-78 element

export interface ParsedAtomRecord {
  readonly recordType: "ATOM" | "HETATM";
  readonly serial: number;
  readonly name: string;
  readonly altLoc: string;
  readonly resName: string;
  readonly chain: string;
  readonly resSeq: number;
  readonly resSeqRaw: string;
  readonly iCode: string;
  readonly residueKey: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly element: string;
}

/**
 * Clave canónica de un residuo.
 *
 * Sin código de inserción es `cadena:resSeq` (`A:100`). Con código de
 * inserción es `cadena:resSeq:iCode` (`A:100:A`), que distingue `A:100:A` de
 * `A:100:B` y de `A:100` en la misma cadena Kabat. El identificador de cadena
 * conserva mayúsculas/minúsculas (en PDB `a` y `A` son cadenas distintas).
 */
export function residueKeyOf(chain: string, resSeq: number | string, iCode = ""): string {
  const chainNorm = chain.trim();
  const resSeqNorm = String(resSeq).trim();
  const iCodeNorm = iCode.trim().toUpperCase();
  return iCodeNorm ? `${chainNorm}:${resSeqNorm}:${iCodeNorm}` : `${chainNorm}:${resSeqNorm}`;
}

// Elementos biatómicos frecuentes en registros HETATM (iones, halógenos,
// cofactores metálicos) cuando faltan las columnas 77-78 del PDB.
const ELEMENTOS_HETATM_DOS_LETRAS = new Set([
  "CA", "NA", "MG", "ZN", "FE", "CL", "BR", "MN", "CU", "CO", "NI",
  "SI", "SE", "AL", "BA", "HG", "PT", "AU", "AG", "LI", "BE", "SR",
  "CS", "CD", "PB", "CR", "TI", "GA", "AS", "RB", "MO", "RU", "RH",
  "PD", "SN", "SB", "TE", "TL", "BI", "OS", "IR", "RE",
]);

function inferirElementoDesdeNombre(
  recordType: "ATOM" | "HETATM",
  rawAtomField: string,
  name: string,
  resName: string,
): string {
  const letras = name.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (recordType === "HETATM") {
    const prefijo2 = letras.slice(0, 2);
    if (prefijo2.length === 2 && ELEMENTOS_HETATM_DOS_LETRAS.has(prefijo2)) {
      return prefijo2;
    }
    if (resName.length === 2 && ELEMENTOS_HETATM_DOS_LETRAS.has(resName)) {
      return resName;
    }
    return letras.slice(0, 1) || "C";
  }
  // Convención PDB para ATOM cuando faltan columnas 77-78:
  // el símbolo del elemento se alinea a la derecha en columnas 13-14 (rawAtomField[0..2]).
  // Ej.: " CA " -> col 13 es espacio, col 14 es 'C' (carbono alfa); "1HB " -> 'H';
  // "FE  " (dos letras desde col 13, no hidrógeno de 4 caracteres) -> "FE".
  const col13 = rawAtomField[0] ?? " ";
  const col14 = rawAtomField[1] ?? " ";
  if (col13 === " " || /[0-9]/.test(col13)) {
    const c14 = col14.toUpperCase();
    if (/[A-Z]/.test(c14)) return c14;
    return letras.slice(0, 1) || "C";
  }
  const par1314 = `${col13}${col14}`.toUpperCase();
  if (par1314[0] === "H") return "H";
  if (/^[A-Z]{2}$/.test(par1314) && ELEMENTOS_HETATM_DOS_LETRAS.has(par1314)) {
    return par1314;
  }
  return letras.slice(0, 1) || "C";
}

/** Lee una línea ATOM/HETATM por columnas fijas. Devuelve `null` si no es un registro válido. */
export function parseAtomRecord(line: string): ParsedAtomRecord | null {
  if (typeof line !== "string" || line.length < 6) return null;
  const recordType = line.slice(0, 6).trim().toUpperCase();
  if (recordType !== "ATOM" && recordType !== "HETATM") return null;

  const serialParsed = Number.parseInt(line.slice(6, 11).trim(), 10);
  const serial = Number.isFinite(serialParsed) ? serialParsed : 0;
  const rawAtomField = line.slice(12, 16);
  const name = rawAtomField.trim();
  const altLoc = (line[16] ?? "").trim();
  const resName = line.slice(17, 20).trim().toUpperCase();
  const chain = (line[21] ?? "").trim();
  const resSeqRaw = line.slice(22, 26).trim();
  const resSeq = Number.parseInt(resSeqRaw, 10);
  const iCode = (line[26] ?? "").trim().toUpperCase();
  const x = Number.parseFloat(line.slice(30, 38));
  const y = Number.parseFloat(line.slice(38, 46));
  const z = Number.parseFloat(line.slice(46, 54));

  if (
    !Number.isFinite(resSeq) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }

  const declarado = line.slice(76, 78).trim().toUpperCase();
  const element = declarado || inferirElementoDesdeNombre(recordType, rawAtomField, name, resName);

  return {
    recordType,
    serial,
    name,
    altLoc,
    resName,
    chain,
    resSeq,
    resSeqRaw,
    iCode,
    residueKey: residueKeyOf(chain, resSeq, iCode),
    x,
    y,
    z,
    element,
  };
}

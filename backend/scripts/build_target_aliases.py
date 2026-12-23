"""
scripts/build_target_aliases.py

Genera `backend/data/target_aliases.json` — aliases de nombres comunes para
los 381 targets curados de `curated_targets.json`, para resolver búsquedas
por nombre común en español/inglés hacia su PDB ID.

Fuentes (en orden de calidad):
  1. curated_targets.csv  → nombres comunes limpios (80 targets, verificados contra PDB)
  2. curated_targets.json → campo `name` (corto/útil) + structural_family
  3. Headers PDB COMPND SYNONYM de data/targets/ y data/target_library/**
     (.pdb y .pdb.gz; nombres biológicos reales: "PROTEIN KINASE B", "PKB", ...)
  4. Aliases curados en español/INN para targets de uso frecuente (curados
     manualmente abajo, ver TARGET_ALIASES_ES).

Salida (por pdb_id):
  {
    "pdb_id": "7E2Y",
    "name": "5-HT1A",                      # nombre corto preferido
    "family": "gpcr",
    "has_structure": true,                 # PDB local encontrado
    "aliases": ["5-HT1A Serotonin Receptor", "receptor de serotonina", ...]
  }

Reejecutable: python -m scripts.build_target_aliases
"""
from __future__ import annotations

import csv
import gzip
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CSV_PATH = ROOT / "curated_targets.csv"
JSON_PATH = ROOT / "curated_targets.json"
TARGETS_DIR = ROOT / "data" / "targets"
LIBRARY_DIR = ROOT / "data" / "target_library"
OUT_PATH = ROOT / "backend" / "data" / "target_aliases.json"


def _norm(s: str) -> str:
    """Lowercase, strip accents, collapse whitespace (for matching keys)."""
    if not s:
        return ""
    nf = unicodedata.normalize("NFKD", s)
    stripped = "".join(ch for ch in nf if not unicodedata.combining(ch))
    return " ".join(stripped.lower().split())


def _clean_alias(raw: str) -> str | None:
    """Clean a raw synonym/title token into a usable alias.

    Drops: empty, too short (<3), too long (>90), pure noise ("2 RPR208815"),
    continuation artifacts ("3 80'S LOOP."), tokens that are mostly numbers,
    and expression-construct tags (lysozyme chimera, etc.).
    Returns None when the token is unusable.
    """
    if not raw:
        return None
    s = raw.strip().strip(";.,")
    if len(s) < 3 or len(s) > 90:
        return None
    # Drop tokens that are mostly numbers / fragments like "2 RPR208815"
    alpha = sum(c.isalpha() for c in s)
    if alpha < 3:
        return None
    # Drop obvious continuation noise: starts with a bare digit + short tail
    if re.match(r"^\d{1,2}\s+[A-Z0-9'\"]+$", s):
        return None
    # Drop "1 ... 2 ..." continuation artifact lines from folded TITLE records
    if re.match(r"^\d{1,2}\s", s) and len(s) < 20:
        return None
    # Drop expression-construct / fusion tags that are NOT the biological
    # target (seen in GPCR structures using a lysozyme/BRIL chimera tag).
    if any(tag in s.upper() for tag in (
        "LYSIS PROTEIN", "LYSOZYME", "MURAMIDASE", "ENDOLYSIN",
        "CYTOCHROME B-562", "BRIL", "BACTERIOPHAGE T4", "T4 LYSOZYME",
        "FLAVODOXIN", "APOCYTOCHROME", "HEME TAG",
    )):
        return None
    return s


# Aliases curados en español / INN para targets de uso frecuente.
# Clave: pdb_id. Valor: lista de nombres alternativos (español, INN, común).
TARGET_ALIASES_ES: dict[str, list[str]] = {
    "7E2Y": ["receptor de serotonina", "receptor 5-ht1a", "5ht1a", "serotonina",
             "receptor serotoninergico 5-ht1a", "5-ht1a"],
    "6PS2": ["receptor beta-adrenergico", "receptor beta 2 adrenergico",
             "beta-2 adrenergico", "adrenoreceptor beta-2", "beta2", "b2ar"],
    "6CM4": ["receptor de dopamina d2", "dopamina d2", "drd2",
             "receptor dopaminergico d2"],
    "5TGZ": ["receptor canabinoide cb1", "receptor cannabinoid cb1", "cb1",
             "canabinoide cb1", "cannabinoide"],
    "4BVN": ["receptor beta-1 adrenergico", "beta-1 adrenergico",
             "adrenoreceptor beta-1", "adrb1"],
    "7DFL": ["receptor de histamina h1", "histamina h1", "receptor h1", "h1"],
    "6WHA": ["receptor de serotonina 5-ht2a", "5-ht2a", "htr2a", "serotonina 2a"],
    "6X1A": ["receptor glp-1", "glp-1", "glp1", "receptor del peptido glucagon-like",
             "glp-1r"],
    "4NC3": ["receptor 5-ht2b", "5-ht2b", "serotonina 2b", "htr2b"],
    "7SRQ": ["receptor 5-ht2b", "5-ht2b", "serotonina 2b", "htr2b"],
    "5NDD": ["receptor par2", "par2", "receptor activado por proteasa 2", "f2rl1"],
    "6MEO": ["gp160 vih-1", "complejo gp160 cd4 ccr5", "envoltura vih-1", "ccr5"],
    "7BVQ": ["receptor beta-1 adrenergico humano", "beta-1 adrenergico", "adrb1"],
    "5ZBH": ["receptor del neuropeptido y y1", "npy1r", "receptor y1"],
    "1M17": ["receptor egfr", "egfr", "receptor del factor de crecimiento epidermico",
             "erbb1", "her1"],
    "4FK3": ["braf", "braf v600e", "kinasa braf", "v600e"],
    "3PP0": ["her2", "erbb2", "receptor del factor de crecimiento epidermico 2"],
    "4ZZZ": ["parp1", "parp", "poli-adp ribosa polimerasa 1"],
    "3WZE": ["vegfr2", "kdr", "receptor de vegf", "kinasa kdr", "receptor vegfr-2"],
    "3G0E": ["c-kit", "quinasa kit", "receptor kit", "cd117"],
    "2HZI": ["abl1", "kinasa abl", "bcr-abl", "imatinib"],
    "4BCF": ["cdk9", "quinasa dependiente de ciclina 9", "cdk9 ciclina t1"],
    "3GEN": ["btk", "tirosina quinasa de bruton", "quinasa btk"],
    "5QTS": ["nudt5", "pirofosfatasa nudt5", "adp-azucar pirofosfatasa"],
    "4AUA": ["cdk6", "quinasa dependiente de ciclina 6", "kinasa cdk6"],
    "5L2I": ["cdk6", "quinasa dependiente de ciclina 6", "palbociclib"],
    "4JPS": ["pi3k alfa", "pi3k-alpha", "fosfoinositido 3-quinasa alfa", "pik3ca"],
    "3O96": ["akt1", "proteina kinasa b", "pkb", "kinasa akt1"],
    "3ERT": ["receptor de estrogeno alfa", "er-alpha", "er alfa", "receptor estrogenico alfa"],
    "2AM9": ["receptor de androgenos", "receptor androgenico", "ar", "androgenos"],
    "1X7R": ["receptor de estrogeno alfa", "er-alpha", "er alfa", "esr1"],
    "3DZY": ["ppar-gamma", "pparg", "rxr-alfa", "complejo ppar-gamma rxr-alfa"],
    "4OIV": ["fxr", "receptor farnesoide x", "receptor de acidos biliares fxr", "nr1h4"],
    "6FBQ": ["rxr-alfa", "receptor x retinoide alfa", "rxra"],
    "3KJF": ["caspasa 3", "caspasa-3", "casp3", "proteasa caspasa 3"],
    "2JDI": ["atp sintasa f1", "f1-atpasa", "atp sintasa mitocondrial"],
    "4Y79": ["factor xa", "factor xa coagulacion", "fx"],
    "4DQC": ["proteasa hiv-1", "hiv-1 proteasa", "proteasa del vih-1", "darunavir"],
    "5TY1": ["anhidrasa carbonica 2", "anhidrasa carbonica ii", "ca2", "cah2"],
    "5I3T": ["linalool deshidratasa isomerasa", "ldi", "isomerasa de linalool"],
    "5EPN": ["ns3/4a", "proteasa ns3", "hcv ns3", "proteasa del vhc"],
    "4CVL": ["murf", "pamurf", "ligasa murf", "pseudomonas aeruginosa murf"],
    "6LU7": ["mpro", "proteasa principal sars-cov-2", "3cl-pro", "sars-cov-2 mpro",
             "covid-19 proteasa", "coronavirus mpro"],
    "5RFY": ["mpro", "proteasa principal sars-cov-2", "3cl-pro", "sars-cov-2 mpro"],
    "1NHY": ["factor de elongacion 1-gamma", "ef1-gamma", "eef1g"],
    "5J89": ["pd-l1", "cd274", "ligando de muerte programada 1"],
    "6U26": ["pcsk9", "proproteina convertasa subtilisina/kexina tipo 9"],
    "1HWK": ["hmg-coa reductasa", "hmgcr", "reductasa de hmg-coa"],
    "5NN5": ["alfa-glucosidasa acida lisosomal", "gaa", "maltasa acida"],
    "6HL1": ["fxr", "receptor farsenoide x", "receptor biliar fxr"],
    "5HYK": ["ppar-alfa", "ppar-alpha", "ppara",
             "receptor alfa activado por proliferador de peroxisomas"],
    "6BOS": ["ape1", "apex1", "endonucleasa apurinica 1", "dna liasa ape1"],
    "5TBO": ["dhodh", "dihidroorotato deshidrogenasa", "plasmodium falciparum dhodh"],
    "5LSH": ["lisozima c", "lisozima humana", "lyz"],
    "6G2O": ["nsd3", "nsd3-pwwp1", "dominio pwwp1 de nsd3", "whsc1l1"],
    "4NY4": ["cyp3a4", "citocromo p450 3a4", "p450 3a4"],
    "5TFT": ["cyp2d6", "citocromo p450 2d6", "p450 2d6"],
    "4EJJ": ["cyp2a6", "citocromo p450 2a6", "p450 2a6"],
    "3QXX": ["biod", "detiobiotina sintetasa", "helicobacter pylori biod"],
    "2NNJ": ["cyp2c8", "citocromo p450 2c8", "p450 2c8"],
    "6MVW": ["navab", "canal de sodio bacteriano navab",
             "canal de sodio dependiente de voltaje bacteriano"],
    "1SO2": ["pde3b", "fosfodiesterasa 3b", "fosfodiesterasa humana 3b"],
    "4W1V": ["bioa", "aminotransferasa bioa", "mycobacterium tuberculosis bioa"],
    "6N7B": ["jak1", "quinasa jak1", "janus quinasa 1"],
    "6Y5E": ["cgas", "nucleosoma cgas", "complejo cgas-nucleosoma"],
    "4I5H": ["erk2", "mapk1", "quinasa erk2", "map quinasa 1"],
    "1HVY": ["timidilato sintasa", "tyms", "thymidylate synthase"],
    "6P3D": ["braf", "braf v600e", "kinasa braf"],
    "4PXZ": ["p2y12", "receptor p2y12", "receptor purinergico p2y12"],
    "5F4W": ["tagatosa-1,6-bisfosfato aldolasa", "aldolasa lacd2",
             "streptococcus pyogenes aldolasa"],
    "2XAB": ["hsp90", "proteina de choque termico 90", "hsp90 chaperona"],
    "6NTW": ["ycbb", "transpeptidasa ycbb", "escherichia coli ycbb"],
    "3SRW": ["dhfr", "dihidrofolato reductasa", "staphylococcus aureus dhfr"],
    "4ZUD": ["at1", "receptor de angiotensina ii tipo 1", "agtr1", "receptor at1"],
    "3L54": ["pi3k gamma", "pi3k-gamma", "fosfoinositido 3-quinasa gamma", "pik3cg"],
    "5WIU": ["receptor de dopamina d4", "dopamina d4", "drd4",
             "receptor dopaminergico d4"],
    "6B3J": ["receptor glp-1", "glp-1", "glp1", "glp-1r",
             "receptor del peptido similar al glucagon 1"],
    "5VA1": ["herg", "canal de potasio herg", "kcnh2"],
    "1GPK": ["acetilcolinesterasa", "ache", "colinesterasa"],
    "1HSG": ["proteasa hiv-1", "hiv-1 proteasa"],
    "1BN1": ["anhidrasa carbonica ii", "ca2", "anhidrasa carbonica 2"],
    "1XP0": ["pde5a", "fosfodiesterasa 5", "pde5"],
    "2P4E": ["pcsk9", "proproteina convertasa"],
    "6GUE": ["cdk2", "quinasa dependiente de ciclina 2"],
    "5Z2R": ["mend", "ecmend", "sintasa sephchc", "escherichia coli mend"],
    "4E4N": ["jak1", "quinasa jak1", "janus quinasa 1"],
}


def _read_csv_aliases() -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    if not CSV_PATH.exists():
        return out
    with open(CSV_PATH, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            pid = (row.get("pdb_id") or "").strip().upper()
            name = (row.get("name") or "").strip()
            if pid and name:
                out.setdefault(pid, []).append(name)
    return out


def _read_json_names() -> dict[str, dict]:
    out: dict[str, dict] = {}
    if not JSON_PATH.exists():
        return out
    with open(JSON_PATH, encoding="utf-8") as f:
        for t in json.load(f):
            pid = (t.get("pdb_id") or "").strip().upper()
            if not pid:
                continue
            name = (t.get("name") or "").strip()
            fam = (t.get("structural_family") or "").strip()
            out[pid] = {"name": name, "family": fam}
    return out


def _pdb_files_for(pid: str) -> list[Path]:
    hits: list[Path] = []
    seen: set[Path] = set()
    for base in (TARGETS_DIR, LIBRARY_DIR):
        if not base.is_dir():
            continue
        for variant in (pid, pid.lower(), pid.upper()):
            for ext in (".pdb", ".pdb.gz"):
                for hit in base.glob(f"**/{variant}{ext}"):
                    resolved = hit.resolve()
                    if resolved not in seen:
                        seen.add(resolved)
                        hits.append(hit)
    return hits


def _open_pdb_text(path: Path):
    if path.suffix.lower() == ".gz":
        return gzip.open(path, "rt", encoding="utf-8", errors="ignore")
    return open(path, encoding="utf-8", errors="ignore")


def _read_pdb_synonyms(pid: str) -> list[str]:
    """Extract ONLY COMPND SYNONYM records (biological aliases)."""
    out: list[str] = []
    for f in _pdb_files_for(pid):
        try:
            with _open_pdb_text(f) as pf:
                for line in pf:
                    if line.startswith("ATOM"):
                        break
                    if line.startswith("COMPND"):
                        m = re.search(r"SYNONYM:\s*(.+)", line, re.IGNORECASE)
                        if m:
                            for tok in m.group(1).split(","):
                                tok = tok.strip().strip(";")
                                cleaned = _clean_alias(tok)
                                if cleaned:
                                    out.append(cleaned)
        except OSError:
            continue
    return out


def main() -> int:
    csv_aliases = _read_csv_aliases()
    json_info = _read_json_names()

    entries: dict[str, dict] = {}
    for pid, info in json_info.items():
        aliases: list[str] = []

        # 1. CSV clean names (highest quality)
        aliases.extend(csv_aliases.get(pid, []))

        # 2. JSON short names (skip the raw pdb_id echo and long crystal titles)
        json_name = info.get("name") or ""
        if json_name and json_name != pid and len(json_name) <= 60:
            aliases.append(json_name)

        # 3. PDB COMPND SYNONYM records (biological names)
        pdb_syns = _read_pdb_synonyms(pid)
        for s in pdb_syns:
            if s not in aliases and s.lower() not in [a.lower() for a in aliases]:
                aliases.append(s)

        # 4. Curated Spanish/INN aliases
        aliases.extend(TARGET_ALIASES_ES.get(pid, []))

        # Dedupe (case-insensitive), keep original case of first occurrence
        seen: set[str] = set()
        unique: list[str] = []
        for a in aliases:
            key = _norm(a)
            if key and key not in seen:
                seen.add(key)
                unique.append(a)

        entries[pid] = {
            "pdb_id": pid,
            "name": info.get("name") or (unique[0] if unique else pid),
            "family": info.get("family") or "",
            "has_structure": bool(_pdb_files_for(pid)),
            "aliases": unique,
        }

    # Sin las estructuras locales, reconstruir desde JSON incompleto borraría
    # aliases y marcaría todas las dianas como sin estructura. Nunca sobrescribir
    # el catálogo versionado con ese resultado degradado.
    n_structure = sum(1 for e in entries.values() if e["has_structure"])
    if n_structure == 0:
        print("No hay estructuras de dianas locales; catálogo intacto.", file=sys.stderr)
        return 1

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(list(entries.values()), f, ensure_ascii=False, indent=2)

    n_structure = sum(1 for e in entries.values() if e["has_structure"])
    n_with_alias = sum(1 for e in entries.values() if len(e["aliases"]) > 0)
    n_es = sum(1 for pid in entries if pid in TARGET_ALIASES_ES)
    print(f"Wrote {OUT_PATH}")
    print(f"Targets:        {len(entries)}")
    print(f"With structure: {n_structure}")
    print(f"With aliases:   {n_with_alias}")
    print(f"Curated es:     {n_es}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

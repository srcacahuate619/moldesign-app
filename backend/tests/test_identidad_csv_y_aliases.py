"""Guardianes de identidad y sincronía para `curated_targets.csv` y `target_aliases.json`.

Cierre de la auditoría del 2026-12-22:
  - 55/80 filas de `curated_targets.csv` llevaban el nombre de otra proteína
    (p. ej. 6CM4 figuraba como mu-Opioid Receptor siendo dopamina D2).
  - 12 cadenas, 39 familias y 12 cajas/centros estaban desfasados respecto a
    `curated_targets.json`.
  - 57 entradas de `backend/data/target_aliases.json` y 49 claves de
    `TARGET_ALIASES_ES` en `backend/scripts/build_target_aliases.py` contenían
    aliases de proteínas erróneas (incluidas 6B3J=GLP-1R como serotonina,
    6MVW=NavAb como nav1.5 y 1SO2=PDE3B como pde3a).

Incluye controles negativos explícitos (restricción 2 de AGENTS.md): cada
comprobador demuestra que falla si se reintroduce una identidad falsa o un
desfase de caja/cadena.
"""

from __future__ import annotations

import csv
import json
import math
from pathlib import Path

import pytest

from scripts import build_target_aliases as bta

ROOT = Path(__file__).resolve().parents[2]
CSV_PATH = ROOT / "curated_targets.csv"
JSON_PATH = ROOT / "curated_targets.json"
ALIASES_PATH = ROOT / "backend" / "data" / "target_aliases.json"

#: Pares históricos (pdb_id, token prohibido) que NUNCA deben reaparecer en
#: `curated_targets.csv`, `TARGET_ALIASES_ES` ni `target_aliases.json`.
ETIQUETAS_FALSAS_HISTORICAS: tuple[tuple[str, str], ...] = (
    ("6CM4", "opioid"),
    ("6CM4", "opioide"),
    ("4BVN", "adenosin"),
    ("4BVN", "a2a"),
    ("6WHA", "muscarin"),
    ("5NDD", "ccr5"),
    ("6MEO", "cxcr4"),
    ("7BVQ", "angiotensin"),
    ("5ZBH", "par2"),
    ("4ZZZ", "cdk4"),
    ("3WZE", "btk"),
    ("3G0E", "jak2"),
    ("4E4N", "alk"),
    ("5Z2R", "cdk6"),
    ("4BCF", "pi3k"),
    ("3GEN", "vegfr2"),
    ("6GUE", "fgfr1"),
    ("5QTS", "mek1"),
    ("4AUA", "akt1"),
    ("5L2I", "er-alpha"),
    ("4JPS", "er-alpha"),
    ("3O96", "er-alpha"),
    ("1X7R", "ppar"),
    ("3DZY", "glucocorticoid"),
    ("4OIV", "vitamina d"),
    ("4OIV", "vdr"),
    ("6FBQ", "ror-gamma"),
    ("3KJF", "dpp-4"),
    ("2JDI", "thrombin"),
    ("2JDI", "trombina"),
    ("4DQC", "bace-1"),
    ("5TY1", "mmp-9"),
    ("5I3T", "ace2"),
    ("5EPN", "renin"),
    ("4CVL", "furin"),
    ("5RFY", "hcv"),
    ("1NHY", "hiv-1"),
    ("5NN5", "sglt2"),
    ("5HYK", "fasn"),
    ("6BOS", "acetyl-coa"),
    ("5TBO", "hdac2"),
    ("5LSH", "brd4"),
    ("6G2O", "ezh2"),
    ("4EJJ", "2c9"),
    ("3QXX", "2c19"),
    ("2NNJ", "1a2"),
    ("6MVW", "nav1.5"),
    ("6MVW", "scn5a"),
    ("1SO2", "pde3a"),
    ("4W1V", "pde4b"),
    ("6N7B", "pde5a"),
    ("6Y5E", "gaba-a"),
    ("4I5H", "cftr"),
    ("1HVY", "parp1"),
    ("6P3D", "kras"),
    ("4PXZ", "bcl-2"),
    ("5F4W", "mdm2"),
    ("6NTW", "dhfr"),
    ("3SRW", "gyrase"),
    ("3SRW", "girasa"),
    ("4ZUD", "mao-b"),
    ("3L54", "ache"),
    ("5WIU", "sod1"),
    ("6B3J", "serotonina"),
    ("6B3J", "5-ht"),
)


def _cargar_csv() -> list[dict[str, str]]:
    with CSV_PATH.open("r", encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def _cargar_json() -> dict[str, dict]:
    rows = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    return {r["pdb_id"].upper(): r for r in rows}


def _cargar_aliases() -> dict[str, dict]:
    rows = json.loads(ALIASES_PATH.read_text(encoding="utf-8"))
    return {r["pdb_id"].upper(): r for r in rows}


def _detectar_desfases_csv_vs_json(
    csv_rows: list[dict[str, str]],
    json_by_pdb: dict[str, dict],
) -> list[str]:
    errores: list[str] = []
    for row in csv_rows:
        pid = row["pdb_id"].strip().upper()
        if pid not in json_by_pdb:
            errores.append(f"{pid}: ausente en curated_targets.json")
            continue
        j = json_by_pdb[pid]
        if row["chain"] != j["chain"]:
            errores.append(f"{pid}: chain CSV={row['chain']} != JSON={j['chain']}")
        if row["family"] != j["structural_family"]:
            errores.append(
                f"{pid}: family CSV={row['family']} != JSON={j['structural_family']}"
            )
        cx, cy, cz = float(row["grid_cx"]), float(row["grid_cy"]), float(row["grid_cz"])
        jx, jy, jz = (
            float(j["grid_center_x"]),
            float(j["grid_center_y"]),
            float(j["grid_center_z"]),
        )
        dist = math.dist((cx, cy, cz), (jx, jy, jz))
        if dist > 0.01:
            errores.append(f"{pid}: centro desplazado {dist:.3f} A")
        for axis in ("x", "y", "z"):
            if abs(float(row[f"grid_s{axis}"]) - float(j[f"grid_size_{axis}"])) > 0.05:
                errores.append(f"{pid}: grid_s{axis} difiere del JSON")
            if abs(float(row[f"grid_c{axis}"]) - float(row[f"grid_center_{axis}"])) > 0.005:
                errores.append(f"{pid}: grid_c{axis} != grid_center_{axis}")
        if int(row["hotspots"]) != len(j.get("hotspots") or []):
            errores.append(
                f"{pid}: hotspots CSV={row['hotspots']} != JSON={len(j.get('hotspots') or [])}"
            )
    return errores


def _detectar_etiquetas_falsas(
    por_pdb_textos: dict[str, str],
) -> list[tuple[str, str]]:
    hallazgos: list[tuple[str, str]] = []
    for pdb_id, token in ETIQUETAS_FALSAS_HISTORICAS:
        texto = por_pdb_textos.get(pdb_id, "").lower()
        if token in texto:
            hallazgos.append((pdb_id, token))
    return hallazgos


def test_csv_sincronizado_con_json_en_cadenas_familias_cajas_y_crlf():
    crudo = CSV_PATH.read_bytes()
    assert b"\r\n" in crudo
    assert crudo.replace(b"\r\n", b"").count(b"\n") == 0, (
        "curated_targets.csv debe conservar CRLF (.gitattributes)"
    )
    csv_rows = _cargar_csv()
    assert len(csv_rows) == 80
    errores = _detectar_desfases_csv_vs_json(csv_rows, _cargar_json())
    assert errores == [], f"Desfases CSV vs JSON: {errores}"


def test_csv_no_conserva_ninguno_de_los_55_nombres_erroneos():
    csv_by_pdb = {r["pdb_id"].upper(): r["name"] for r in _cargar_csv()}
    assert _detectar_etiquetas_falsas(csv_by_pdb) == []
    # Muestras clave de identidades reales verificadas
    assert "D2 Dopamine" in csv_by_pdb["6CM4"]
    assert "5-HT2A" in csv_by_pdb["6WHA"]
    assert "VEGFR2" in csv_by_pdb["3WZE"]
    assert "BTK" in csv_by_pdb["3GEN"]
    assert "AKT1" in csv_by_pdb["3O96"]
    assert "cGAS" in csv_by_pdb["6Y5E"]
    assert "AT1 Angiotensin" in csv_by_pdb["4ZUD"]
    assert "D4 Dopamine" in csv_by_pdb["5WIU"]


def test_target_aliases_json_y_es_estan_limpios_y_cubren_los_381_pdbs():
    json_by_pdb = _cargar_json()
    aliases_by_pdb = _cargar_aliases()
    assert set(aliases_by_pdb.keys()) == set(json_by_pdb.keys()), (
        "target_aliases.json debe cubrir exactamente los 381 PDBs de curated_targets.json"
    )
    sin_estructura = [p for p, a in aliases_by_pdb.items() if not a.get("has_structure")]
    assert sin_estructura == [], f"Entradas sin estructura local: {sin_estructura}"

    textos_aliases = {
        pid: " | ".join([a.get("name", ""), *(a.get("aliases") or [])])
        for pid, a in aliases_by_pdb.items()
    }
    assert _detectar_etiquetas_falsas(textos_aliases) == []

    textos_es = {pid.upper(): " | ".join(vals) for pid, vals in bta.TARGET_ALIASES_ES.items()}
    assert _detectar_etiquetas_falsas(textos_es) == []

    # Verificaciones positivas clave
    assert "dopamina d2" in textos_aliases["6CM4"].lower()
    assert "glp-1" in textos_aliases["6B3J"].lower()
    assert "navab" in textos_aliases["6MVW"].lower()
    assert "pde3b" in textos_aliases["1SO2"].lower()
    assert "5-ht2b" in textos_aliases["7SRQ"].lower()


def test_build_target_aliases_lee_pdb_gz_locales():
    archivos = bta._pdb_files_for("6CM4")
    assert archivos, "build_target_aliases debe encontrar 6CM4.pdb.gz en data/targets/"
    sinonimos = bta._read_pdb_synonyms("6CM4")
    assert any("DOPAMINE D2" in s.upper() for s in sinonimos)


def test_control_negativo_detecta_identidad_falsa_y_desfase_de_caja():
    """El guardián demuestra que ve una regresión real."""
    contaminado = {"6CM4": "mu-Opioid Receptor", "6B3J": "receptor de serotonina"}
    detectados = _detectar_etiquetas_falsas(contaminado)
    assert ("6CM4", "opioid") in detectados
    assert ("6B3J", "serotonina") in detectados

    csv_rows = _cargar_csv()
    json_by_pdb = _cargar_json()
    fila_rota = dict(csv_rows[0])
    fila_rota["grid_cx"] = str(float(fila_rota["grid_cx"]) + 2.5)
    fila_rota["chain"] = "Z"
    errores = _detectar_desfases_csv_vs_json([fila_rota], json_by_pdb)
    assert any("chain CSV=Z" in e for e in errores)
    assert any("centro desplazado" in e for e in errores)

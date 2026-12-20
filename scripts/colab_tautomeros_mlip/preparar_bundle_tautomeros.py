#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Empaqueta la cohorte de tautómeros de OpenFF (FEP-08 / FEP-01-DECL) en un ZIP verificado para Colab.

Replica el patrón de `preparar_bundle_catalogo.py` de Molcy:
- Lee el clon local de `openforcefield/protein-ligand-benchmark` (CC BY 4.0) y aplica
  `backend/chem/declaracion_tautomeros.py` (exactamente el mismo módulo del producto).
- Empaqueta los 302 ligandos `MULTIESTADO_REQUERIDO` (con sus 1 518 tautómeros candidatos,
  indicando cuál eligieron los curadores de OpenFF y cuál es el canónico de RDKit, así como
  los 62 casos discrepantes donde curador != canónico RDKit).
- Escribe `bundle_tautomeros.json` con commit de moldesign-build, commit de openff-plb,
  versión de RDKit y SHA-256 de cada artefacto empaquetado.
- Escritura atómica (.zip.parcial -> os.replace).

Uso:
    python-embed/python.exe scripts/colab_tautomeros_mlip/preparar_bundle_tautomeros.py
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import subprocess
import sys
import zipfile
from collections import Counter
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(RAIZ / "backend"))


def _git(repo: Path, *args: str) -> str | None:
    try:
        r = subprocess.run(["git", "-C", str(repo), *args], text=True, capture_output=True, check=False)
        return r.stdout.strip() if r.returncode == 0 else None
    except OSError:
        return None


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def construir_cohorte(plb_dir: Path) -> tuple[list[dict], dict]:
    import rdkit
    from rdkit import Chem, RDLogger
    from rdkit.Chem import rdMolDescriptors

    from chem.declaracion_tautomeros import MAX_TAUTOMEROS, VERSION, declarar_tautomeros

    RDLogger.DisableLog("rdApp.*")
    data_dir = plb_dir / "data"
    assert data_dir.is_dir(), f"No existe el directorio data/ en {plb_dir}"

    registros: list[dict] = []
    totales = Counter()
    por_diana = Counter()
    discrepantes_por_diana = Counter()
    elementos = Counter()
    cargas = Counter()

    for diana_dir in sorted(data_dir.iterdir()):
        sdf_path = diana_dir / "02_ligands" / "ligands.sdf"
        if not sdf_path.is_file():
            continue
        diana = diana_dir.name
        suppl = Chem.SDMolSupplier(str(sdf_path), removeHs=False)
        for idx, mol_h in enumerate(suppl):
            if mol_h is None:
                totales["ilegibles"] += 1
                continue
            totales["ligandos_totales"] += 1
            nombre = mol_h.GetProp("_Name").strip() if mol_h.HasProp("_Name") and mol_h.GetProp("_Name").strip() else f"lig_{idx:03d}"
            lig_id = f"{diana}__{nombre}"
            mol = Chem.RemoveHs(mol_h)
            smiles_curador = Chem.MolToSmiles(mol)
            dec = declarar_tautomeros(smiles_curador)
            totales[f"estado_{dec['estado']}"] += 1
            if dec["estado"] != "MULTIESTADO_REQUERIDO":
                continue

            carga = int(Chem.GetFormalCharge(mol))
            n_pesados = int(mol.GetNumHeavyAtoms())
            n_rotables = int(rdMolDescriptors.CalcNumRotatableBonds(mol))
            cargas[str(carga)] += 1
            for atom in mol.GetAtoms():
                elementos[atom.GetSymbol()] += 1

            candidatos = dec["candidatos"]
            entrada_es_canonico = any(c["es_entrada"] and c["es_canonico"] for c in candidatos)
            curador_en_candidatos = any(c["es_entrada"] for c in candidatos)
            es_discrepante = not entrada_es_canonico

            por_diana[diana] += 1
            if es_discrepante:
                discrepantes_por_diana[diana] += 1
                totales["discrepantes_curador_vs_canonico"] += 1
            else:
                totales["coincidentes_curador_y_canonico"] += 1
            totales["candidatos_totales"] += len(candidatos)

            registros.append({
                "lig_id": lig_id,
                "diana": diana,
                "nombre_ligando": nombre,
                "indice_sdf": idx,
                "smiles_curador": smiles_curador,
                "smiles_canonico_rdkit": dec["smiles_canonico"],
                "carga_formal": carga,
                "n_pesados": n_pesados,
                "n_rotables": n_rotables,
                "n_candidatos": len(candidatos),
                "curador_en_candidatos": curador_en_candidatos,
                "entrada_es_canonico": entrada_es_canonico,
                "es_discrepante": es_discrepante,
                "atomos_tautomericos": dec["atomos_tautomericos"],
                "candidatos": candidatos,
            })

    meta = {
        "rdkit_version": rdkit.__version__,
        "declaracion_tautomeros_version": VERSION,
        "max_tautomeros": MAX_TAUTOMEROS,
        "totales": dict(totales),
        "por_diana": dict(sorted(por_diana.items())),
        "discrepantes_por_diana": dict(sorted(discrepantes_por_diana.items())),
        "cargas": dict(sorted(cargas.items())),
        "elementos": dict(sorted(elementos.items())),
    }
    return registros, meta


def elegir_piloto(registros: list[dict]) -> list[str]:
    """Elige 6 ligandos representativos para el piloto:
    4 discrepantes (uno por cada diana con discrepancias: cdk2, cdk8, syk, tnks2, incluyendo uno cargado si existe)
    + 2 coincidentes (uno neutro de tyk2 y uno cargado de pfkfb3 o thrombin).
    """
    elegidos: list[str] = []
    usados: set[str] = set()

    def _tomar(filtro):
        cands = [r for r in registros if r["lig_id"] not in usados and filtro(r)]
        if not cands:
            return
        # Tamaño moderado (4-10 candidatos) para que el piloto sea representativo y rápido
        cands.sort(key=lambda r: (abs(r["n_candidatos"] - 6), r["n_pesados"], r["lig_id"]))
        elegidos.append(cands[0]["lig_id"])
        usados.add(cands[0]["lig_id"])

    for diana in ("cdk2", "cdk8", "syk", "tnks2"):
        _tomar(lambda r, d=diana: r["diana"] == d and r["es_discrepante"])
    _tomar(lambda r: r["diana"] == "tyk2" and not r["es_discrepante"] and r["carga_formal"] == 0)
    _tomar(lambda r: r["carga_formal"] != 0 and not r["es_discrepante"])
    return elegidos


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--plb", type=Path, default=Path(os.environ.get("MOLDESIGN_OPENFF_PLB", "openff-plb")),
                    help="Clon local de openforcefield/protein-ligand-benchmark")
    ap.add_argument("--salida", type=Path, default=RAIZ / "dist" / "colab_fep" / "tautomeros_mlip_colab_bundle.zip")
    args = ap.parse_args()

    registros, meta = construir_cohorte(args.plb)
    assert registros, "No se encontraron ligandos MULTIESTADO_REQUERIDO"
    piloto_sugerido = elegir_piloto(registros)

    cohorte_jsonl = ("\n".join(json.dumps(r, ensure_ascii=False, sort_keys=True) for r in registros) + "\n").encode("utf-8")
    cohorte_sha256 = _sha256_bytes(cohorte_jsonl)

    mod_taut = RAIZ / "backend" / "chem" / "declaracion_tautomeros.py"
    mod_sha256 = _sha256_bytes(mod_taut.read_bytes())

    prerregistro = {
        "experimento_id": "FEP-01-TAUT-MLIP-01",
        "fecha_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "pregunta": (
            "¿Un modelo energético en GPU (AIMNet2 ωB97M-D3 en fase gas, xTB GFN2-ALPB en agua, "
            "y compuesto AIMNet2_gas + ΔG_solv_ALPB) recupera el tautómero elegido por los curadores "
            "de OpenFF en los 302 ligandos MULTIESTADO_REQUERIDO (y en especial en los 62 donde RDKit "
            "canónico discrepa), y permite podar candidatos fuera de 2–3 kcal/mol para elevar la "
            "resolución efectiva de FEP-01?"
        ),
        "modelos": [
            "mmff94s_gas",
            "aimnet2_wb97m_d3_gas",
            "xtb_gfn2_alpb_water",
            "aimnet2_plus_xtb_alpb_water",
        ],
        "metricas_primarias": [
            "top1_recupera_curador_en_discrepantes_62",
            "top1_recupera_curador_en_coincidentes_240",
            "recall_curador_en_ventana_2kcal_y_3kcal",
            "tasa_colapso_a_unico_superviviente_en_2kcal_y_3kcal",
            "tasa_transferencia_protonica_durante_optimizacion",
        ],
        "criterios_decision": {
            "GO": (
                "Algún modelo alcanza recall >= 0.90 del tautómero curado dentro de ΔE <= 3.0 kcal/mol "
                "en el conjunto completo (n=302) Y mejora la precisión Top-1 sobre RDKit canónico en los "
                "62 discrepantes sin degradar por debajo de 0.85 la recuperación en los 240 coincidentes, "
                "reduciendo la mediana de candidatos supervivientes a <= 2."
            ),
            "NO_GO": (
                "Ningún modelo supera 0.80 de recall del tautómero curado a 3.0 kcal/mol en n=302, o el "
                "coste de falsos descartes (>15 % de tautómeros curados descartados a 3.0 kcal/mol) "
                "impide usar la poda con seguridad."
            ),
            "INCONCLUSIVE": "Casos intermedios o >5 % de fallos técnicos no resueltos.",
        },
        "desviacion_plataforma": (
            "Los cálculos MLIP (PyTorch CUDA) y xTB se ejecutan en Google Colab Linux GPU; la enumeración "
            "de candidatos se congela localmente con backend/chem/declaracion_tautomeros.py bajo python-embed."
        ),
    }
    prerregistro_bytes = (json.dumps(prerregistro, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    bundle_info = {
        "schema": "moldesign.bundle_tautomeros_mlip/1",
        "creado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "moldesign_commit": _git(RAIZ, "rev-parse", "HEAD") or "desconocido",
        "moldesign_dirty": bool(_git(RAIZ, "status", "--porcelain")),
        "openff_plb_commit": _git(args.plb, "rev-parse", "HEAD") or "desconocido",
        "openff_plb_licencia": "CC BY 4.0 (datos) / MIT (código)",
        "declaracion_tautomeros_sha256": mod_sha256,
        "n_ligandos": len(registros),
        "n_discrepantes": sum(1 for r in registros if r["es_discrepante"]),
        "n_candidatos_totales": sum(r["n_candidatos"] for r in registros),
        "piloto_sugerido": piloto_sugerido,
        "meta": meta,
        "archivos_sha256": {
            "cohorte_tautomeros.jsonl": cohorte_sha256,
            "prerregistro.json": _sha256_bytes(prerregistro_bytes),
        },
    }
    bundle_bytes = (json.dumps(bundle_info, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    args.salida.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.salida.with_suffix(".zip.parcial")
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.writestr("cohorte_tautomeros.jsonl", cohorte_jsonl)
        zf.writestr("prerregistro.json", prerregistro_bytes)
        zf.writestr("bundle_tautomeros.json", bundle_bytes)
    os.replace(tmp, args.salida)

    print(f"Bundle listo: {args.salida}")
    print(f"  Tamaño: {args.salida.stat().st_size / 1024:.1f} KB | SHA-256: {_sha256_bytes(args.salida.read_bytes())[:16]}...")
    print(f"  Ligandos MULTIESTADO: {bundle_info['n_ligandos']} ({bundle_info['n_discrepantes']} discrepantes) | "
          f"Tautómeros totales: {bundle_info['n_candidatos_totales']}")
    print(f"  Piloto sugerido ({len(piloto_sugerido)}): {', '.join(piloto_sugerido)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

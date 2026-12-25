"""Puertas de referencia científica sellada (Ola 4B.1 · cierres de Auditoría 03).

Conecta al gate de pruebas dos artefactos científicos sellados que ya existían
en `scripts/artifacts_science/` pero no estaban fijados por ninguna prueba:

1. Selector de poses (`RS-01A` + `RS-04-OOF`): verifica que el checkpoint
   congelado de referencia conserva ``top1_rate >= 0.65`` (medido 0.6724) y
   ``rmsd_mediana_ganador <= 1.5`` Å (medido 1.425 Å) sobre los 116 complejos
   de PDBBind, y que `RS-04-OOF` permanece sellado `NO_GO` (sin promover strain).
2. Solvatación FreeSolv (`MMGBSA-H3-FREESOLV-RADIOS`): fija la decisión
   sellada `NO_GO` sobre las 642 moléculas experimentales de FreeSolv v0.52 y
   su trazabilidad con el registro científico.

Incluye controles negativos explícitos para demostrar que cada validador falla
si se corrompe una métrica o la decisión.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
ARTIFACTS = ROOT / "scripts" / "artifacts_science"


def validar_referencia_selector_poses(
    metrics_rs01a: dict,
    manifest_rs01a: dict,
    manifest_rs04: dict,
    *,
    min_top1_rate: float = 0.65,
    max_median_rmsd: float = 1.5,
) -> None:
    """Valida métricas y sellado del selector de poses contra los artefactos sellados."""
    if manifest_rs01a.get("status") != "finished" or manifest_rs01a.get("decision") != "GO":
        raise AssertionError(
            f"RS-01A debe permanecer finished/GO; encontrado: "
            f"{manifest_rs01a.get('status')}/{manifest_rs01a.get('decision')}"
        )
    a0 = metrics_rs01a.get("a0")
    if not isinstance(a0, dict):
        raise AssertionError("RS-01A metrics.json no contiene el bloque 'a0'")
    n_complejos = int(a0.get("n_complejos", 0))
    top1_rate = float(a0.get("top1_rate", 0.0))
    median_rmsd = float(a0.get("rmsd_mediana_ganador", 999.0))
    if n_complejos < 100:
        raise AssertionError(f"Cobertura insuficiente en RS-01A: n_complejos={n_complejos}")
    if top1_rate < min_top1_rate:
        raise AssertionError(
            f"Regresión en selector de poses: top1_rate={top1_rate:.4f} < {min_top1_rate:.2f}"
        )
    if median_rmsd > max_median_rmsd:
        raise AssertionError(
            f"Regresión en RMSD del selector: mediana={median_rmsd:.3f} Å > {max_median_rmsd:.2f} Å"
        )
    if manifest_rs04.get("decision") != "NO_GO":
        raise AssertionError(
            f"RS-04-OOF debe permanecer sellado NO_GO; encontrado: {manifest_rs04.get('decision')}"
        )


def validar_referencia_freesolv_h3(metrics_h3: dict, manifest_h3: dict) -> None:
    """Valida que la referencia experimental FreeSolv H3 (642 moléculas) siga íntegra."""
    if manifest_h3.get("status") != "finished" or manifest_h3.get("decision") != "NO_GO":
        raise AssertionError(
            f"MMGBSA-H3-FREESOLV-RADIOS debe permanecer finished/NO_GO; encontrado: "
            f"{manifest_h3.get('status')}/{manifest_h3.get('decision')}"
        )
    if not metrics_h3.get("seleccion_sha256"):
        raise AssertionError("Falta seleccion_sha256 en MMGBSA-H3-FREESOLV-RADIOS/metrics.json")
    if "FreeSolv v0.52" not in str(metrics_h3.get("atribucion", "")):
        raise AssertionError("Atribución de FreeSolv v0.52 ausente en metrics.json")


def test_artefacto_sellado_selector_de_poses_cumple_umbrales():
    metrics_rs01a = json.loads((ARTIFACTS / "RS-01A" / "metrics.json").read_text(encoding="utf-8"))
    manifest_rs01a = json.loads((ARTIFACTS / "RS-01A" / "manifest.json").read_text(encoding="utf-8"))
    manifest_rs04 = json.loads((ARTIFACTS / "RS-04-OOF" / "manifest.json").read_text(encoding="utf-8"))

    validar_referencia_selector_poses(metrics_rs01a, manifest_rs01a, manifest_rs04)
    assert metrics_rs01a["a0"]["top1_rate"] == pytest.approx(0.6724, abs=1e-4)
    assert metrics_rs01a["a0"]["rmsd_mediana_ganador"] == pytest.approx(1.425, abs=1e-3)
    assert metrics_rs01a["a0"]["n_complejos"] == 116


def test_control_negativo_selector_poses_detecta_regresion():
    metrics_rs01a = json.loads((ARTIFACTS / "RS-01A" / "metrics.json").read_text(encoding="utf-8"))
    manifest_rs01a = json.loads((ARTIFACTS / "RS-01A" / "manifest.json").read_text(encoding="utf-8"))
    manifest_rs04 = json.loads((ARTIFACTS / "RS-04-OOF" / "manifest.json").read_text(encoding="utf-8"))

    degradado = json.loads(json.dumps(metrics_rs01a))
    degradado["a0"]["top1_rate"] = 0.50
    with pytest.raises(AssertionError, match="top1_rate"):
        validar_referencia_selector_poses(degradado, manifest_rs01a, manifest_rs04)

    rmsd_malo = json.loads(json.dumps(metrics_rs01a))
    rmsd_malo["a0"]["rmsd_mediana_ganador"] = 2.40
    with pytest.raises(AssertionError, match="RMSD"):
        validar_referencia_selector_poses(rmsd_malo, manifest_rs01a, manifest_rs04)


def test_artefacto_sellado_freesolv_h3_permanece_no_go_con_atribucion():
    metrics_h3 = json.loads(
        (ARTIFACTS / "MMGBSA-H3-FREESOLV-RADIOS" / "metrics.json").read_text(encoding="utf-8")
    )
    manifest_h3 = json.loads(
        (ARTIFACTS / "MMGBSA-H3-FREESOLV-RADIOS" / "manifest.json").read_text(encoding="utf-8")
    )
    validar_referencia_freesolv_h3(metrics_h3, manifest_h3)

    # Control negativo: voltear la decisión a GO falla el guardián.
    alterado = dict(manifest_h3, decision="GO")
    with pytest.raises(AssertionError, match="NO_GO"):
        validar_referencia_freesolv_h3(metrics_h3, alterado)

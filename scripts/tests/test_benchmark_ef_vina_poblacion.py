"""Pruebas de la rectificación C1 del benchmark EF (auditoría 1.0.4).

Contrato: la población es completa; toda molécula sin score o fallida queda en
el denominador con ``-inf``. Los niveles con escalas distintas no se mezclan en
crudo: se normalizan por rango dentro de cada nivel antes de combinar.
"""

from __future__ import annotations

import math

import pytest

from benchmark_ef_vina import (
    auc_roc,
    compute_population_ef_metrics,
    ef_fraccional,
    sample_screening_dataset,
)


def _poblacion_con_fallos():
    """100 moléculas: 10 activos (9 fallidos) y 90 señuelos evaluados."""
    activos = [
        {"smiles": "activo-bueno", "is_active": True, "vina_score": -10.0},
    ]
    activos += [
        {
            "smiles": f"activo-fallido-{i}",
            "is_active": True,
            "vina_score": None,
            "quantum_skipped": True,
        }
        for i in range(9)
    ]
    señuelos = [
        {"smiles": f"señuelo-{i}", "is_active": False, "vina_score": -5.0 - i * 0.01}
        for i in range(90)
    ]
    return activos + señuelos


def test_molecula_fallida_permanece_en_el_denominador_con_neg_inf():
    valid = _poblacion_con_fallos()
    resultado = compute_population_ef_metrics(valid)

    # 1 activo evaluado + 90 señuelos evaluados; 9 activos fallidos siguen dentro.
    assert resultado["n_total"] == len(valid) == 100
    assert resultado["n_evaluated"] == 91
    assert resultado["n_unscored_as_neg_inf"] == 9
    assert resultado["coverage_n0"] == 9
    assert resultado["unified"]["n_total"] == 100
    assert resultado["unified"]["n_unscored_as_neg_inf"] == 9

    # k = ceil(0.01 * 100) = 1, 10 activos en población: EF = 1 / (10 * 1 / 100).
    assert resultado["EF_1pct"] == pytest.approx(10.0)
    assert sum(1 for s in resultado["unified_scores"] if s == float("-inf")) == 9

    # Control negativo: el filtro viejo (`continue`) retira los 9 fallidos y
    # dispara el mismo EF de 10x a 91x.
    filtrada = [r for r in valid if r.get("vina_score") is not None and r["vina_score"] < 0]
    assert len(filtrada) == 91
    inflado = compute_population_ef_metrics(filtrada)
    assert inflado["n_total"] == 91
    assert inflado["n_unscored_as_neg_inf"] == 0
    assert inflado["EF_1pct"] == pytest.approx(91.0)
    assert inflado["EF_1pct"] > resultado["EF_1pct"]


def test_vina_only_incluye_none_y_scores_no_negativos_como_neg_inf():
    valid = [
        {"smiles": "activo-valido", "is_active": True, "vina_score": -9.0},
        {"smiles": "activo-vina-cero", "is_active": True, "vina_score": 0.0},
        {"smiles": "señuelo-sin-score", "is_active": False, "vina_score": None},
        {"smiles": "señuelo-positivo", "is_active": False, "vina_score": 2.5},
    ]
    valid += [
        {"smiles": f"señuelo-{i}", "is_active": False, "vina_score": -5.2 - i * 0.01}
        for i in range(96)
    ]

    resultado = compute_population_ef_metrics(valid)
    vina = resultado["vina_only"]
    assert resultado["n_total"] == len(valid) == 100
    assert vina["n_total"] == 100
    assert vina["n_evaluated"] == 97  # activo válido + 96 señuelos válidos
    assert vina["n_unscored_as_neg_inf"] == 3
    assert sum(1 for s in resultado["vina_only_scores"] if s == float("-inf")) == 3
    # Si se filtraran las 3 fallidas, el denominador sería 97 y el activo único
    # daría EF=97; con población completa son 2 activos y EF=50.
    assert vina["EF_1pct"] == pytest.approx(50.0)


def test_auc_roc_maneja_neg_inf_sin_error_y_por_rango_medio():
    scores = [float("-inf"), float("-inf"), 0.9, 0.1]
    labels = [True, True, True, False]
    # Activo 0.9 gana al negativo 0.1 (1); los otros dos activos con -inf
    # quedan por debajo del negativo (0 cada uno): 1/3.
    assert auc_roc(scores, labels) == pytest.approx(1.0 / 3.0)

    # Control de empate total en -inf: rango medio da 0.5.
    assert auc_roc([float("-inf")] * 4, [True, False, True, False]) == pytest.approx(0.5)

    valid = [
        {"is_active": True, "vina_score": None, "quantum_skipped": True},
        {"is_active": True, "vina_score": -8.0},
        {"is_active": False, "vina_score": -6.0},
    ]
    resultado = compute_population_ef_metrics(valid)
    assert math.isfinite(resultado["ROC_AUC"])
    assert 0.0 <= resultado["ROC_AUC"] <= 1.0
    assert resultado["vina_only"]["ROC_AUC"] == pytest.approx(0.5)
    assert resultado["n_unscored_as_neg_inf"] == 1


def test_sample_screening_dataset_es_determinista_sin_sesgo_y_ratio_1_30():
    actives = [
        {"smiles": f"activo-{i}", "is_active": True, "pki": 7.0}
        for i in range(120)
    ]
    decoys = [
        {"smiles": f"señuelo-{i}", "is_active": False, "pki": None}
        for i in range(5000)
    ]

    muestra_a = sample_screening_dataset(actives, decoys, seed=42)
    muestra_b = sample_screening_dataset(actives, decoys, seed=42)
    muestra_otra = sample_screening_dataset(actives, decoys, seed=7)
    assert muestra_a == muestra_b
    assert muestra_a != muestra_otra

    elegidos_activos = [m for m in muestra_a if m["is_active"]]
    elegidos_decoys = [m for m in muestra_a if not m["is_active"]]
    assert len(elegidos_activos) == 50
    assert len(elegidos_decoys) == 30 * 50 == 1500
    assert len(muestra_a) == 1550
    assert len({m["smiles"] for m in muestra_a}) == len(muestra_a)

    # Control negativo: no es `actives[:50]` sesgado por el orden del archivo.
    primeros_50 = {m["smiles"] for m in actives[:50]}
    assert {m["smiles"] for m in elegidos_activos} != primeros_50

    # n_mols > 0 conserva la semántica de limitar señuelos.
    limitada = sample_screening_dataset(actives, decoys, n_mols=200, seed=42)
    assert sum(1 for m in limitada if m["is_active"]) == 50
    assert sum(1 for m in limitada if not m["is_active"]) == 200

    # Con menos de 50 activos el ratio 1:30 se deriva de los activos usados.
    pocos = sample_screening_dataset(actives[:10], decoys, seed=42)
    assert sum(1 for m in pocos if m["is_active"]) == 10
    assert sum(1 for m in pocos if not m["is_active"]) == 300


def test_escalas_distintas_no_se_mezclan_en_crudo():
    valid = [
        {
            "is_active": True,
            "vina_score": -8.0,
            "composite_calibrated": 0.95 - 0.05 * i,
        }
        for i in range(5)
    ] + [
        {
            "is_active": False,
            "vina_score": -8.0,
            "composite": 5.0 - 0.01 * i,
        }
        for i in range(95)
    ]

    resultado = compute_population_ef_metrics(valid)
    activos = [s for s, r in zip(resultado["unified_scores"], valid) if r["is_active"]]
    decoys = [s for s, r in zip(resultado["unified_scores"], valid) if not r["is_active"]]

    # Si se mezclara composite=5.0 con calibrated=0.95 en crudo, todos los
    # señuelos de nivel 2 quedarían por encima de los activos de nivel 3.
    crudos = [
        r["composite_calibrated"] if "composite_calibrated" in r else r["composite"]
        for r in valid
    ]
    etiquetas = [r["is_active"] for r in valid]
    ef_crudo, _, _ = ef_fraccional(crudos, etiquetas, 0.01)
    assert ef_crudo == pytest.approx(0.0)

    # Tras normalizar por rango dentro de cada nivel, el activo de nivel 3 no
    # queda aplastado mecánicamente por la escala 5.0 del nivel 2.
    assert max(activos) >= max(decoys)
    assert resultado["EF_1pct"] > ef_crudo
    assert resultado["EF_1pct"] == pytest.approx(10.0)
    assert resultado["per_tier"][3]["n_total"] == 100
    assert resultado["per_tier"][3]["n_evaluated"] == 5
    assert resultado["per_tier"][2]["n_total"] == 100
    assert resultado["per_tier"][2]["n_evaluated"] == 95


def test_declaracion_cobertura_poblacion_completa_en_todos_los_niveles():
    valid = [
        {"is_active": True, "vina_score": -9.0, "composite_calibrated": 0.8},
        {"is_active": False, "vina_score": -7.0, "composite_calibrated": 0.2},
        {"is_active": True, "vina_score": -8.0, "composite": 0.4},
        {"is_active": False, "vina_score": -6.0, "composite": 0.1},
        {"is_active": False, "vina_score": -5.0},
        {"is_active": True, "vina_score": None, "quantum_skipped": True},
        {"is_active": False, "vina_score": 1.0},
    ]
    resultado = compute_population_ef_metrics(valid)

    assert resultado["n_total"] == len(valid) == 7
    assert (
        resultado["coverage_n3"]
        + resultado["coverage_n2"]
        + resultado["coverage_n1"]
        + resultado["coverage_n0"]
        == len(valid)
    )
    assert resultado["coverage_n3"] == 2
    assert resultado["coverage_n2"] == 2
    assert resultado["coverage_n1"] == 1
    assert resultado["coverage_n0"] == 2
    assert (
        resultado["n_evaluated"] + resultado["n_unscored_as_neg_inf"]
        == len(valid)
    )
    assert resultado["n_unscored_as_neg_inf"] == 2
    assert resultado["vina_only"]["n_total"] == len(valid)
    assert resultado["vina_only"]["n_evaluated"] == 5
    assert resultado["vina_only"]["n_unscored_as_neg_inf"] == 2
    for tier in (3, 2, 1):
        assert resultado["per_tier"][tier]["n_total"] == len(valid)

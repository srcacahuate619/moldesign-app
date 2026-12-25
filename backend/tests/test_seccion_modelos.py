"""Pruebas del registro de modelos, contrato seguro BYOM y protección de pesos (Ola 4A)."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from scoring.engine import _resolve_stacking_weights
from services.blockchain.evidence_summary import build_evidence_summary
from services.rescoring import seccion_modelos as sm


def _entrada_modelo_valida(**overrides) -> dict:
    sha = "a" * 64
    schema_sha = sm.huella_contrato_features(["f1", "f2", "f3"], escala="raw")
    base = {
        "model_id": "byom_serie_vmat2_v1",
        "model_sha256": sha,
        "experimento_id": "CAL-BYOM-01",
        "decision": "GO",
        "familia_modelo": "xgboost",
        "formato": "json",
        "condiciones": ["serie congenérica VMAT2", "poses Vina exhaustiveness 8"],
        "contrato_features": {
            "n_features": 3,
            "nombres": ["f1", "f2", "f3"],
            "escala": "raw",
            "schema_sha256": schema_sha,
        },
        "calibracion": {
            "n": 64,
            "panel": "SERIE_INTERNA_01",
            "endpoint": "Ki",
            "rho": 0.58,
            "ic95": [0.34, 0.75],
        },
    }
    base.update(overrides)
    return base


def test_modelos_verificados_de_fabrica_vacio_y_todos_incluidos_en_demostracion():
    sm.limpiar_cache()
    datos = json.loads(sm.RUTA_MODELOS_VERIFICADOS.read_text(encoding="utf-8"))
    assert datos["verificados"] == {}
    incluidos = sm.procedencia_modelos_incluidos()
    assert set(incluidos) >= {"regresor", "clasificador", "clgnn", "selector_de_poses"}
    for rol, info in incluidos.items():
        assert info["seccion"] == "demostracion", f"{rol} no debe estar verificado de fábrica"
        assert len(info["model_sha256"]) == 64


def test_supera_protocolo_modelo_acepta_go_y_rechaza_controles_negativos():
    valida = _entrada_modelo_valida()
    assert sm.supera_el_protocolo_modelo(valida) is True

    # Controles negativos: NO_GO, n=True (bool), IC cruzando 0, pickle prohibido, SHA corto.
    assert sm.supera_el_protocolo_modelo(_entrada_modelo_valida(decision="NO_GO")) is False
    assert sm.supera_el_protocolo_modelo(_entrada_modelo_valida(formato="joblib")) is False
    assert sm.supera_el_protocolo_modelo(_entrada_modelo_valida(model_sha256="abc123")) is False

    cal_bool = dict(valida["calibracion"], n=True)
    assert sm.supera_el_protocolo_modelo(_entrada_modelo_valida(calibracion=cal_bool)) is False

    cal_ic_cero = dict(valida["calibracion"], ic95=[-0.05, 0.45])
    assert sm.supera_el_protocolo_modelo(_entrada_modelo_valida(calibracion=cal_ic_cero)) is False

    cal_ic_fuera = dict(valida["calibracion"], ic95=[0.5, 1.2])
    assert sm.supera_el_protocolo_modelo(_entrada_modelo_valida(calibracion=cal_ic_fuera)) is False


def test_verificacion_exige_sha256_coincidente(tmp_path):
    sm.limpiar_cache()
    reg = tmp_path / "modelos_verificados.json"
    entrada = _entrada_modelo_valida()
    reg.write_text(json.dumps({"schema_version": 1, "verificados": {entrada["model_id"]: entrada}}), encoding="utf-8")

    assert sm.seccion_del_modelo(entrada["model_id"], model_sha256=entrada["model_sha256"], ruta=reg) == "verificado"
    # Otro SHA-256 no hereda el sello de verificación.
    assert sm.seccion_del_modelo(entrada["model_id"], model_sha256="b" * 64, ruta=reg) == "demostracion"
    assert sm.seccion_del_modelo(entrada["model_id"], model_sha256="b" * 64, es_usuario=True, ruta=reg) == "tus_modelos"


def test_contrato_byom_prohibe_pickle_joblib_y_exige_arquitectura_o_aislamiento(tmp_path):
    sm.limpiar_cache()
    reg_vacio = tmp_path / "modelos_verificados.json"
    reg_vacio.write_text(json.dumps({"schema_version": 1, "verificados": {}}), encoding="utf-8")

    nombres = ["vina_best_score", "ecif_1", "shell_1"]
    schema_sha = sm.huella_contrato_features(nombres, escala="raw")
    base = {
        "model_id": "mi_xgb_v1",
        "model_sha256": "c" * 64,
        "familia_modelo": "xgboost",
        "formato": "json",
        "contrato_features": {
            "nombres": nombres,
            "escala": "raw",
            "schema_sha256": schema_sha,
        },
        "peso_en_score": 0.0,
    }
    assert sm.validar_contrato_modelo_usuario(base, ruta_verificados=reg_vacio) == []

    # Pickle / joblib prohibidos siempre (incluso del propio usuario).
    for mal_fmt in ("pickle", "pkl", "joblib", "pt"):
        errs = sm.validar_contrato_modelo_usuario({**base, "formato": mal_fmt}, ruta_verificados=reg_vacio)
        assert any("prohibido" in e.lower() for e in errs), mal_fmt

    # safetensors exige arquitectura cerrada registrada.
    errs_st = sm.validar_contrato_modelo_usuario(
        {**base, "familia_modelo": "gnn", "formato": "safetensors", "arquitectura": "custom_desconocida"},
        ruta_verificados=reg_vacio,
    )
    assert any("arquitectura" in e.lower() for e in errs_st)
    assert sm.validar_contrato_modelo_usuario(
        {**base, "familia_modelo": "gnn", "formato": "safetensors", "arquitectura": "gnn_v2_cl_v1"},
        ruta_verificados=reg_vacio,
    ) == []

    # ONNX exige opset + ejecución aislada en subproceso.
    errs_onnx = sm.validar_contrato_modelo_usuario(
        {**base, "familia_modelo": "gnn", "formato": "onnx"},
        ruta_verificados=reg_vacio,
    )
    assert any("onnx_opset_version" in e for e in errs_onnx)
    assert any("subproceso" in e.lower() for e in errs_onnx)
    assert sm.validar_contrato_modelo_usuario(
        {**base, "familia_modelo": "gnn", "formato": "onnx", "onnx_opset_version": 17, "ejecucion_aislada": True},
        ruta_verificados=reg_vacio,
    ) == []

    # Hash de contrato de características manipulado se rechaza.
    errs_feat = sm.validar_contrato_modelo_usuario(
        {**base, "contrato_features": {**base["contrato_features"], "schema_sha256": "f" * 64}},
        ruta_verificados=reg_vacio,
    )
    assert any("schema_sha256" in e for e in errs_feat)

    # Sin calibración GO sellada, peso_en_score > 0 se rechaza (sin puerta trasera).
    errs_peso = sm.validar_contrato_modelo_usuario({**base, "peso_en_score": 0.3}, ruta_verificados=reg_vacio)
    assert any("peso > 0" in e for e in errs_peso)


def test_engine_rechaza_pesos_de_demostracion_con_ml_distinto_de_cero():
    """Segunda opinión 2026-12-24, §2.3: un bloque marcado `demostracion` no puede
    mover el score compuesto aunque traiga xgb/clgnn > 0."""
    resueltos = _resolve_stacking_weights({
        "vina": 0.2,
        "xgb": 0.5,
        "gnn": 0.0,
        "clgnn": 0.3,
        "seccion": "demostracion",
    })
    assert resueltos["vina"] == pytest.approx(1.0)
    assert resueltos["xgb"] == pytest.approx(0.0)
    assert resueltos["gnn"] == pytest.approx(0.0)
    assert resueltos["clgnn"] == pytest.approx(0.0)


def test_evidence_summary_rotula_senales_ml_como_demostracion():
    eval_result = SimpleNamespace(
        affinity_kcal=-8.1,
        xgb_score=0.42,
        classifier_prob=0.42,
        clgnn_score=0.61,
        gnn_score=None,
        model_used="model_a_universal",
        shap_model_id="d2041777857586065aa29dcc8b876a9c1e89394dacbf517e9c071e5cba27f0b2",
        stacking_vina_weight=1.0,
        stacking_xgb_weight=0.0,
        stacking_gnn_weight=0.0,
        stacking_clgnn_weight=0.0,
        stacking_effective_weights={"vina": 1.0, "xgb": 0.0, "gnn": 0.0, "clgnn": 0.0},
        docking_poses=[{"rank": 1, "affinity": -8.1, "rmsd_lb": 0.0, "rmsd_ub": 0.0}],
        vina_version="1.2.7",
        vina_random_seed=42,
        parsing_source="sdf",
        scientific_warnings=[],
    )
    resumen = build_evidence_summary(eval_result)
    ml = resumen["ml_signals"]
    assert ml["xgboost"]["seccion"] == "demostracion"
    assert ml["xgboost"]["model_id"] == "model_a_universal"
    assert ml["cl_gnn"]["seccion"] == "demostracion"
    assert ml["gnn_geometrico"]["seccion"] == "demostracion"
    assert "Conserva peso" not in ml["gnn_geometrico"]["nota"]

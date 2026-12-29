"""Pruebas de regresión de la tanda QA 1.0.4 (Doc 22 + auditoría end-to-end):
- P0-1: canonización LF de PDBQT y equivalencia de sello Verificado (8T69) en Windows/Linux.
- P0-3 / P0-4: /molchat-host/properties devuelve QED y umbrales estándar de Lipinski.
- P1-3: cpu.ajustar_hilos recorta por carga dinámica sin HTTP 422 y rechaza valores imposibles.
"""
from __future__ import annotations

import hashlib
from types import SimpleNamespace

import pytest

from services.molcy import cpu
from services.targets import seccion_catalogo as sc
from services.targets.pdbqt_propio import canonizar_pdbqt, coincide_sha_pdbqt, sha256_de


def test_canonizar_pdbqt_iguala_hash_crlf_y_lf():
    lf = b"ATOM      1  N   MET A   1       1.000   2.000   3.000  1.00  0.00    -0.300 N \nEND\n"
    crlf = lf.replace(b"\n", b"\r\n")
    assert canonizar_pdbqt(crlf) == lf
    assert canonizar_pdbqt(lf) == lf
    assert sha256_de(canonizar_pdbqt(crlf)) == sha256_de(canonizar_pdbqt(lf))
    # Compatibilidad con perfiles previos guardados con hash CRLF o LF
    assert coincide_sha_pdbqt(crlf, sha256_de(crlf)) is True
    assert coincide_sha_pdbqt(crlf, sha256_de(lf)) is True
    assert coincide_sha_pdbqt(lf, sha256_de(lf)) is True
    assert coincide_sha_pdbqt(lf, "0" * 64) is False


def test_8t69_sello_verificado_acepta_hash_crlf_y_hash_lf():
    sc._leer.cache_clear()
    verif = sc.verificacion_del_receptor("8T69")
    assert verif is not None
    assert verif["receptor_sha256"].startswith("8fc027ca")
    assert verif["receptor_sha256_lf"].startswith("0e7380d4")

    target = SimpleNamespace(pdb_id="8T69", is_private=False, is_community=False)
    base_proto = {"exhaustiveness": 8, "num_poses": 9, "seed": 42}

    for sha in (verif["receptor_sha256"], verif["receptor_sha256_lf"]):
        res = sc.catalogo_de_la_corrida(
            target, {**base_proto, "execution_provenance": {"receptor_sha256": sha}},
        )
        assert res["seccion"] == "verificado"
        assert res["aplica_a_esta_corrida"] is True
        assert res["difiere_en"] == []
        assert res["sin_declarar"] == []

    otro = sc.catalogo_de_la_corrida(
        target, {**base_proto, "execution_provenance": {"receptor_sha256": "f" * 64}},
    )
    assert otro["aplica_a_esta_corrida"] is False
    assert otro["difiere_en"] == ["receptor"]


def test_molcy_ajustar_hilos_recorta_por_carga_y_rechaza_imposibles():
    info = {
        "cpu_hilos": 1,
        "cpu_hilos_disponibles": 4,
        "cpu_hilos_maximos": 1,
        "cpu_logicos": 4,
        "cpu_equipo_sha256": "e",
    }
    # 2 hilos es válido en un equipo de 4, pero la carga bajó el tope a 1 → recorta con aviso
    assert cpu.ajustar_hilos(2, info) == (1, 2)
    assert cpu.ajustar_hilos(1, info) == (1, None)
    assert cpu.ajustar_hilos(None, info) == (1, None)
    for bad in (0, -1, 5, 99, True, 1.5, "2"):
        with pytest.raises(ValueError):
            cpu.ajustar_hilos(bad, info)


@pytest.mark.asyncio
async def test_molchat_host_properties_devuelve_qed_y_umbrales_lipinski():
    from api.routers.molchat_host import PropiedadesSolicitud, propiedades

    user = SimpleNamespace(id="u-test")
    resp = await propiedades(
        PropiedadesSolicitud(smiles="COc1cc2c(cc1OC)C1CC(=O)C(CC(C)C)CN1CC2"),
        user=user,
    )
    assert resp["contract"] == "properties/1"
    assert resp["properties"]["qed"] == pytest.approx(0.8544, abs=1e-3)
    assert "qed" in resp["methods"]
    assert resp["lipinski_thresholds"] == {"mw_max": 500, "logp_max": 5, "hbd_max": 5, "hba_max": 10}
    assert resp["lipinski_pass"] is True


def test_respaldo_de_calibracion_expone_hashes_validos_crlf_y_lf():
    from services.targets.calibracion import respaldo_de_calibracion

    sc._leer.cache_clear()
    target = SimpleNamespace(pdb_id="8T69", is_private=False, is_community=False)
    respaldo = respaldo_de_calibracion(target)
    assert respaldo is not None
    assert respaldo["receptor_sha256"].startswith("8fc027ca")
    assert respaldo["receptor_sha256_lf"].startswith("0e7380d4")
    assert respaldo["receptor_sha256"] in respaldo["receptor_sha256_validos"]
    assert respaldo["receptor_sha256_lf"] in respaldo["receptor_sha256_validos"]


def test_pains_dopamina_no_duplica_catechol():
    from chem.pains import check_pains

    res = check_pains("NCCc1ccc(O)c(O)c1")
    assert res["is_pains"] is True
    assert res["total_matches"] == 1
    assert [m["name"] for m in res["matches"]] == ["catechol_A(92)"]


@pytest.mark.asyncio
async def test_protein_preparation_error_no_filtra_salida_cruda_de_meeko():
    from api.main import handle_moldesign_error
    from core.exceptions import ProteinPreparationError

    req = SimpleNamespace(url=SimpleNamespace(path="/targets/prepare"))
    exc = ProteinPreparationError(
        pdb_id="1IEP",
        step="mk_prepare_receptor",
        detail="Command '/tmp/meeko/mk_prepare_receptor.py --read_pdb /home/secret/1IEP.pdb' failed: Traceback RuntimeError",
    )
    resp = await handle_moldesign_error(req, exc)
    body = resp.body.decode("utf-8")
    assert resp.status_code == 500
    assert "/home/secret" not in body
    assert "Traceback" not in body
    assert "mk_prepare_receptor.py" not in body


def test_molcy_cpu_singular_cuando_maximo_es_uno():
    info_uno = {
        "cpu_hilos": 1,
        "cpu_hilos_disponibles": 1,
        "cpu_hilos_maximos": 1,
        "cpu_logicos": 1,
        "cpu_equipo_sha256": "e",
    }
    with pytest.raises(ValueError) as exc_v:
        cpu.validar_hilos(2, info_uno)
    assert "entre 1 y 1" not in str(exc_v.value)
    assert "1 hilo" in str(exc_v.value)

    with pytest.raises(ValueError) as exc_a:
        cpu.ajustar_hilos(2, info_uno)
    assert "entre 1 y 1" not in str(exc_a.value)
    assert "1 hilo" in str(exc_a.value)


def test_register_request_rechaza_espacios_en_username_con_mensaje_legible():
    from pydantic import ValidationError
    from api.routers.auth import RegisterRequest

    with pytest.raises(ValidationError) as exc:
        RegisterRequest(email="qa@example.org", username="Usuario Nuevo QA", password="PasswordSeguro123!")
    msg = str(exc.value)
    assert "String should match pattern" not in msg
    assert "sin espacios" in msg

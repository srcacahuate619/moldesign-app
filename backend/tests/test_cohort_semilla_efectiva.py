"""QA-S04: semilla fija, elegible y exportada; no repara resultados históricos."""
import csv
import io
import json
import uuid
from types import SimpleNamespace

import pytest
import base64
import re
import zlib

from core.models import CohortRunORM
from services.cohort import execution as ex
from services.cohort.fingerprint import FingerprintRow, cohort_fingerprint
from tests.test_cohort_preflight import estudio, preflight, csv_bytes, ASPIRINA
from tests.test_cohort_execution import entorno, evaluador, _congelar, _abrir_y_esperar, STUDY
from tests.test_cohort_dossier_api import _abrir_zip

def _pdf_text(data):
    """Inspecciona los streams ASCII85/Flate de estos PDF de ReportLab."""
    streams=[]
    for raw in re.findall(rb"stream\r?\n(.*?)endstream", data, re.S):
        try:
            decoded=zlib.decompress(base64.a85decode(raw.strip(), adobe=True))
        except (ValueError, zlib.error):
            continue
        streams.append(decoded.decode("latin-1"))
    assert streams, "PDF sin streams legibles del productor ReportLab"
    return "\n".join(streams)


@pytest.mark.parametrize("requested, effective, origin", [(0,42,"default"), (None,42,"default"), (73,73,"explicit")])
def test_preflight_congela_semilla_antes_de_firmar(requested, effective, origin):
    result = preflight(csv_bytes("smiles", ASPIRINA), study=estudio(config={"seed":requested}))
    assert result.normalized_study.config.seed == effective
    assert result.seed_resolution == {"requested":requested, "effective":effective, "origin":origin}
    rows = [FingerprintRow(r.canonical_smiles or r.input_smiles, r.active_label, r.control_role) for r in result.rows]
    assert cohort_fingerprint(result.normalized_study, rows) == result.cohort_fingerprint
    repeat = preflight(csv_bytes("smiles", ASPIRINA), study=estudio(config={"seed":requested}))
    assert repeat.cohort_fingerprint == result.cohort_fingerprint


def test_cero_y_predeterminada_identifican_la_misma_ciencia():
    content = csv_bytes("smiles", ASPIRINA)
    assert preflight(content, study=estudio(config={"seed":0})).cohort_fingerprint == preflight(content).cohort_fingerprint


def test_no_se_inicia_cohorte_historica_con_cero():
    with pytest.raises(ex.ExecutionBlocked):
        ex.resolve_effective_config({**STUDY, "config":{**STUDY["config"], "seed":0}}, None)


@pytest.mark.asyncio
async def test_cero_se_persiste_por_fila_antes_de_ejecutar(entorno, evaluador):
    await entorno.crear_target()
    entorno.preparar_receptor()
    client=entorno.app()
    cohort=_congelar(client, study={**STUDY, "config":{**STUDY["config"], "seed":0}})
    queued=client.post(f"/evaluation/cohorts/{cohort['id']}/runs")
    assert queued.status_code == 202, queued.text
    run=await entorno.corrida(queued.json()["run_id"])
    rows=await entorno.filas(queued.json()["run_id"])
    assert run.effective_config_json["seed"] == 42
    assert run.effective_config_json["seed_origin"] == "default"
    assert run.effective_config_json["row_seeds"] == {str(r.source_row_index):42 for r in rows}


@pytest.mark.asyncio
@pytest.mark.parametrize("lang, expected", [("es","predeterminada"),("en","default")])
async def test_paquete_semilla_por_fila_en_csv_pdf_readme(entorno, evaluador, lang, expected):
    await entorno.crear_target()
    entorno.preparar_receptor()
    client=entorno.app(localization_middleware=True)
    cohort=_congelar(client, study={**STUDY, "config":{**STUDY["config"], "seed":0}})
    _,run_id=await _abrir_y_esperar(entorno,client,cohort["id"])
    response=client.post(f"/evaluation/cohort-runs/{run_id}/dossier/package", headers={"Accept-Language":lang})
    assert response.status_code == 200, response.text
    _,_,files=_abrir_zip(response.content)
    rows=list(csv.DictReader(io.StringIO(files["rows.csv"].decode("utf-8"))))
    assert rows and all(r["effective_vina_seed"] == "42" and r["seed_origin"] == "default" for r in rows)
    readme=files["README.md"].decode("utf-8")
    pdf=_pdf_text(files["dossier.pdf"])
    assert expected in readme and expected in pdf
    n_rows = len(rows)
    assert (f"All rows ({n_rows}/{n_rows})" if lang == "en" else f"Todas las filas ({n_rows}/{n_rows})") in readme
    assert "42" in readme and "rows.csv" in readme
    assert "Audited cohort evidence package" in readme if lang == "en" else "Paquete de evidencia auditada de cohorte" in readme


@pytest.mark.asyncio
async def test_semilla_historica_no_reconstruible_sin_modificar(entorno, evaluador):
    await entorno.crear_target()
    entorno.preparar_receptor()
    client=entorno.app(localization_middleware=True)
    cohort=_congelar(client)
    _,run_id=await _abrir_y_esperar(entorno,client,cohort["id"])
    async with entorno.factory() as db:
        run=await db.get(CohortRunORM,uuid.UUID(run_id))
        historical={**run.effective_config_json,"seed":0}
        historical.pop("row_seeds",None)
        historical.pop("seed_origin",None)
        run.effective_config_json=historical
        await db.commit()
    response=client.post(f"/evaluation/cohort-runs/{run_id}/dossier/package",headers={"Accept-Language":"en"})
    _,_,files=_abrir_zip(response.content)
    evidence=json.loads(files["evidence.json"])
    assert all(r["effective_vina_seed"] is None and r["seed_status"] == "not_reconstructible" for r in evidence["molecules"])
    assert "seed cannot be reconstructed" in files["README.md"].decode("utf-8")
    pdf=_pdf_text(files["dossier.pdf"])
    assert "seed cannot be reconstructed" in pdf
    assert (await entorno.corrida(run_id)).effective_config_json == historical


def test_exporta_semilla_observada_del_resultado_exactamente():
    from services.cohort.evidence import build_molecule_evidence
    from core.models import CohortRunRowORM
    rid=uuid.uuid4()
    row=CohortRunRowORM(source_row_index=0,canonical_smiles=ASPIRINA,status="completed",result_id=rid,control_role="none")
    result=SimpleNamespace(vina_random_seed=73,affinity_kcal=-5.0)
    evidence=build_molecule_evidence([row],{rid:result},effective_config={"seed":73,"seed_origin":"explicit","row_seeds":{"0":73}})
    assert evidence[0]["observed_vina_seed"] == 73
    assert evidence[0]["effective_vina_seed"] == 73


def _evidencia_semillas(molecules):
    return {
        "contract": "cohort_evidence/v1",
        "run_id": str(uuid.uuid4()),
        "cohort_id": str(uuid.uuid4()),
        "cohort_name": "Cohorte semillas",
        "run_status": "completed",
        "sorted_by": "afinidad_vina_observada",
        "cohort_fingerprint": "sha256:" + "a" * 64,
        "run_fingerprint": "sha256:" + "b" * 64,
        "effective_config": {
            "grid_center": [0, 0, 0], "grid_size": [20, 20, 20], "grid_origin": "catalogo",
            "docking_engine": "vina", "engine_version": "AutoDock Vina v1.2.7",
            "exhaustiveness": 8, "num_poses": 9, "seed": 42, "seed_origin": "explicit",
        },
        "receptor": {"pdb_id": "7E2Y", "chain": "A"},
        "coverage": {
            "source_rows": len(molecules), "eligible_rows": len(molecules), "not_eligible_rows": 0,
            "unique_molecules_executed": len(molecules), "completed_rows": len(molecules),
            "duplicate_reused_rows": 0, "failed_rows": 0, "not_evaluated_rows": 0,
            "interrupted_rows": 0, "cancelled_rows": 0,
        },
        "molecules": molecules,
        "labeled_metrics": {"status": "not_evaluated", "reason_code": "SIN_ETIQUETAS", "reason": "Sin etiquetas."},
        "provenance": {"cohort": {}, "execution_contract": "cohort_execution/v1", "evidence_contract": "cohort_evidence/v1", "stages": ["docking"]},
        "limits": ["Completar un acoplamiento no demuestra actividad."],
    }


def _capturar_pdf(evidencia, idioma="es"):
    from reportlab.platypus import Paragraph, Table
    from core.i18n import reset_request_locale, set_request_locale
    from services.cohort import dossier as cohort_dossier

    tablas = []
    textos = []
    orig = cohort_dossier.SimpleDocTemplate

    class _Cap(orig):
        def build(self, flowables, *a, **kw):
            def visit(f):
                if isinstance(f, str):
                    textos.append(f)
                elif isinstance(f, Paragraph):
                    textos.append(f.getPlainText())
                elif isinstance(f, Table):
                    filas = [[c.getPlainText() if isinstance(c, Paragraph) else str(c) for c in r] for r in f._cellvalues]
                    tablas.append(filas)
                    for r in filas:
                        textos.extend(r)
                else:
                    for ch in getattr(f, "_content", ()):
                        visit(ch)
            for f in flowables:
                visit(f)
            return super().build(flowables, *a, **kw)

    cohort_dossier.SimpleDocTemplate = _Cap
    token = set_request_locale(idioma)
    try:
        pdf_bytes = cohort_dossier.render_cohort_dossier_pdf(evidencia).getvalue()
    finally:
        reset_request_locale(token)
        cohort_dossier.SimpleDocTemplate = orig
    return pdf_bytes, textos, tablas


@pytest.mark.parametrize("idioma, esperado", [
    ("es", "Todas las filas (5/5): semilla efectiva: 42 · semilla observada: 42 · origen: elegida por el usuario."),
    ("en", "All rows (5/5): effective seed: 42 · observed seed: 42 · origin: chosen by the user."),
])
def test_semillas_uniformes_se_colapsan_en_una_linea(idioma, esperado):
    # Orden por afinidad (no por índice de fila), todas con la misma semilla/origen.
    molecules = [
        {
            "source_row_index": idx, "source_name": f"mol-{idx}", "status": "completed",
            "observed_vina_affinity_kcal_mol": -9.0 + pos * 0.5, "active_label": None,
            "control_role": "none", "effective_vina_seed": 42, "observed_vina_seed": 42,
            "seed_origin": "explicit",
        }
        for pos, idx in enumerate([3, 0, 4, 1, 2])
    ]
    _, textos, tablas = _capturar_pdf(_evidencia_semillas(molecules), idioma=idioma)

    assert any(esperado in t for t in textos)
    # No se imprime tabla fila a fila de semillas cuando todas coinciden.
    cabeceras = [t[0] for t in tablas if t]
    assert not any(c[0] in ("Fila", "Row") for c in cabeceras)


def test_semillas_heterogeneas_se_expanden_ordenadas_por_fila_1_a_n():
    # Orden de entrada mezclado (como al ordenar por afinidad); la fila 1 (idx 0) difiere en semilla observada.
    molecules = [
        {
            "source_row_index": 2, "source_name": "mol-c", "status": "completed",
            "observed_vina_affinity_kcal_mol": -9.5, "active_label": None, "control_role": "none",
            "effective_vina_seed": 42, "observed_vina_seed": 42, "seed_origin": "explicit",
        },
        {
            "source_row_index": 0, "source_name": "mol-a", "status": "completed",
            "observed_vina_affinity_kcal_mol": -8.5, "active_label": None, "control_role": "none",
            "effective_vina_seed": 42, "observed_vina_seed": 99, "seed_origin": "explicit",
        },
        {
            "source_row_index": 1, "source_name": "mol-b", "status": "completed",
            "observed_vina_affinity_kcal_mol": -7.5, "active_label": None, "control_role": "none",
            "effective_vina_seed": 73, "observed_vina_seed": 73, "seed_origin": "default",
        },
    ]
    _, textos, tablas = _capturar_pdf(_evidencia_semillas(molecules), idioma="es")

    assert not any("Todas las filas (" in t for t in textos)
    tabla_semillas = next(t for t in tablas if t and t[0][0] == "Fila")
    assert [fila[0] for fila in tabla_semillas[1:]] == ["1", "2", "3"]
    assert tabla_semillas[1] == ["1", "42", "99", "elegida por el usuario"]
    assert tabla_semillas[2] == ["2", "73", "73", "predeterminada"]
    assert tabla_semillas[3] == ["3", "42", "42", "elegida por el usuario"]

"""Controles de regresión de los hallazgos C2, C9, C10, 02#10 y 02#11 (1.0.4).

C2: el informe no imprime una correlación de Spearman sin respaldo de calibración.
C9: los filtros PAINS distinguen «no evaluado» de «sin alertas», y las alertas CYP
    no se ocultan detrás de PAINS ni se llaman toxicóforos.
C10: el reporte narrativo describe salidas computadas sin afirmar actividad,
    eficacia, seguridad ni unión confirmada; al cerrarse lleva un descargo.
02#10: un 0.0 serializado no se convierte en «N/A» ni en otro valor.
02#11: sin `evaluated_at` el informe rotula la fecha como de emisión, no de evaluación.
"""

from __future__ import annotations

import datetime
import json
import uuid
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest

from core.models import EvaluationResultORM, MoleculeORM, TargetORM


def _target(**overrides):
    datos = dict(
        pdb_id="7E2Y",
        name="Receptor de prueba",
        chain="R",
        grid_center_x=103.03,
        grid_center_y=114.79,
        grid_center_z=108.36,
        description="Receptor de prueba para el contrato del informe.",
        requires_cns=True,
        is_private=False,
        spearman_rho=None,
    )
    datos.update(overrides)
    return TargetORM(**datos)


def _resultado(**overrides):
    datos = dict(
        molecule_id=uuid.uuid4(),
        affinity_kcal=-5.78,
        docking_poses=[
            {"rank": 1, "affinity": -5.8, "rmsd_lb": 0.0, "rmsd_ub": 0.0},
        ],
        parsing_source="sdf",
        vina_version="1.2.7",
        vina_random_seed=42,
        scientific_warnings=[],
        molecular_weight=180.16,
        log_p=1.4,
        tpsa=63.6,
        hbd=1,
        hba=4,
        rotatable_bonds=3,
        heavy_atom_count=13,
        ring_count=2,
        lipinski_pass=True,
        veber_pass=True,
        qed=0.93,
        sa_score=1.9,
        sa_reasons=[],
        is_pains=False,
        pains_matches=[],
        blood_systemic_reactivity=[],
        evaluated_at=datetime.datetime(2026, 8, 13, 10, 0, tzinfo=datetime.timezone.utc),
    )
    datos.update(overrides)
    return EvaluationResultORM(**datos)


def _texto_pdf(monkeypatch, target, result, *, idioma="es"):
    pytest.importorskip("reportlab")
    from reportlab.platypus import KeepTogether, Paragraph as ReportLabParagraph, Table as ReportLabTable
    from core.i18n import reset_request_locale, set_request_locale
    from services.blockchain import pdf_generator

    textos: list[str] = []
    original_build = pdf_generator.SimpleDocTemplate.build

    def recoger(elemento) -> None:
        if isinstance(elemento, ReportLabParagraph):
            textos.append(elemento.getPlainText())
        elif isinstance(elemento, ReportLabTable):
            for fila in elemento._cellvalues:
                if isinstance(fila, (list, tuple)):
                    for celda in fila:
                        recoger(celda)
                else:
                    recoger(fila)
        elif isinstance(elemento, KeepTogether):
            for hijo in elemento._content:
                recoger(hijo)
        elif isinstance(elemento, str):
            textos.append(elemento)

    def observar_build(documento, historia, *args, **kwargs):
        for elemento in historia:
            recoger(elemento)
        return original_build(documento, historia, *args, **kwargs)

    monkeypatch.setattr(pdf_generator.SimpleDocTemplate, "build", observar_build)

    mol = MoleculeORM(
        smiles="CC(=O)Oc1ccccc1C(=O)O",
        name="Aspirina",
        smiles_hash="d" * 64,
    )
    mol.target = target

    token = set_request_locale(idioma)
    try:
        pdf_generator.generate_certificate_pdf(mol, result, target.name)
    finally:
        reset_request_locale(token)
    return " ".join(" ".join(textos).split())


# ── C2 — Spearman ρ sólo con respaldo de calibración ──────────────────────


def test_c2_rho_sin_respaldo_omitida(monkeypatch):
    """Un 0.0 o una ρ escrita en la fila sin verificación no se imprimen y se muestra la advertencia."""
    from services.targets.calibracion import estado_de_calibracion

    for rho in (0.0, 0.512):
        target = _target(pdb_id="7E2Y", spearman_rho=rho)
        cal = estado_de_calibracion(target)
        texto = _texto_pdf(monkeypatch, target, _resultado())
        assert "Spearman ρ:" not in texto
        assert f"{rho:.3f}" not in texto
        assert cal.advertencia
        assert cal.advertencia in texto

        texto_en = _texto_pdf(monkeypatch, target, _resultado(), idioma="en")
        assert "Spearman ρ:" not in texto_en
        assert f"{rho:.3f}" not in texto_en
        assert "Receptor calibration" in texto_en


def test_c2_rho_con_respaldo_imprime_ic_n_panel_y_protocolo(monkeypatch):
    pytest.importorskip("reportlab")
    from services.blockchain import pdf_generator

    cal = SimpleNamespace(
        spearman_rho=0.62,
        respaldo={
            "rho": 0.62,
            "ic95": [0.31, 0.80],
            "n": 48,
            "panel": "CHEMBL0",
            "endpoint": "Ki",
            "protocolo": {"exhaustiveness": 8, "num_poses": 9, "semilla": 42},
        },
    )
    monkeypatch.setattr(pdf_generator, "estado_de_calibracion", lambda _target: cal)

    texto = _texto_pdf(monkeypatch, _target(spearman_rho=None), _resultado())

    assert "Spearman ρ" in texto
    assert "0.62" in texto
    assert "IC 95 % [0.31; 0.80]" in texto
    assert "n = 48" in texto
    assert "panel CHEMBL0" in texto
    assert "exhaustividad 8" in texto
    assert "9 poses" in texto
    assert "semilla 42" in texto

    texto_en = _texto_pdf(monkeypatch, _target(spearman_rho=None), _resultado(), idioma="en")
    assert "Spearman ρ" in texto_en
    assert "95% CI [0.31; 0.80]" in texto_en
    assert "exhaustiveness 8" in texto_en
    assert "seed 42" in texto_en
    assert "exhaustividad" not in texto_en
    assert "semilla" not in texto_en


# ── C9 — PAINS no evaluado / alerta / sin alertas, y CYP independiente ────


def test_c9_pains_none_dice_no_evaluado(monkeypatch):
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(is_pains=None, pains_matches=[]),
    )

    assert "Filtros PAINS" in texto
    assert "no fueron evaluados en esta corrida" in texto
    assert "ausencia de evaluación no equivale a ausencia de alertas" in texto
    assert "no se detectaron subestructuras de la biblioteca usada" not in texto


def test_c9_pains_false_conserva_sin_alertas(monkeypatch):
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(is_pains=False, pains_matches=[]),
    )

    assert "no se detectaron subestructuras de la biblioteca usada" in texto
    assert "no fueron evaluados en esta corrida" not in texto


def test_c9_pains_true_alerta_aunque_no_haya_matches(monkeypatch):
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(is_pains=True, pains_matches=[]),
    )

    assert "ALERTA PAINS" in texto
    assert "sin detalle de patrones" in texto


def test_c9_pains_y_cyp_simultaneos_no_se_ocultan_ni_son_toxicoforos(monkeypatch):
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(
            is_pains=True,
            pains_matches=[{"name": "quinone_A"}],
            blood_systemic_reactivity=["Inhibidor CYP3A4"],
        ),
    )

    assert "ALERTA PAINS" in texto
    assert "quinone_A" in texto
    assert "Inhibidor CYP3A4" in texto
    assert "responsabilidad metabólica" in texto
    assert "Toxicoforos" not in texto
    assert "Toxicóforos" not in texto


def test_c9_smiles_invalido_no_evalua_pains():
    from chem.pains import check_pains, is_pains

    resultado = check_pains("esto no es un smiles")
    assert resultado["is_pains"] is None
    assert resultado["matches"] == []
    assert resultado["error"] == "Invalid SMILES"
    assert is_pains("esto no es un smiles") is None


# ── C10 — prompt sin sobreafirmación y descargo al cerrar el reporte ──────


def _peticion_reporte(score_breakdown=None):
    if score_breakdown is None:
        score_breakdown = SimpleNamespace(
            total_score=61.0,
            ligand_efficiency=0.41,
            lipophilic_efficiency=2.1,
        )
    return SimpleNamespace(
        user_id=None,
        molecule_smiles="CC(=O)Oc1ccccc1C(=O)O",
        target_name="3F75",
        affinity_kcal=-5.665,
        score_breakdown=score_breakdown,
        properties=SimpleNamespace(sa_score=1.23),
        hotspots_hit=[],
    )


def test_c10_prompt_describe_salidas_y_prohibe_afirmaciones_clinicas():
    from services.evaluation import interpreter

    sistema = interpreter.build_ai_messages(_peticion_reporte())[0]["content"].lower()

    assert "potencial de la molecula como farmaco" not in sistema
    assert "analizando el potencial" not in sistema
    assert "qué muestran y qué no muestran" in sistema
    assert "prohibido" in sistema
    assert "actividad biológica" in sistema
    assert "eficacia terapéutica" in sistema
    assert "unión confirmada" in sistema
    assert "seguro" in sistema
    assert "candidato a fármaco" in sistema


def _instalar_repositorio_de_reporte(monkeypatch, *, resultado, guardados):
    from api.routers import evaluation_reports
    from core import database
    from core.models import MoleculeORM, TargetORM
    from services.evaluation import interpreter, report_context

    molecula_id = uuid.uuid4()
    dueno = uuid.uuid4()
    molecula = SimpleNamespace(
        user_id=dueno,
        smiles="CCO",
        target_id=uuid.uuid4(),
        mutation_type=None,
    )
    target = SimpleNamespace(name="Diana", hotspots=[])

    class Repositorio:
        def __init__(self, *args, **kwargs):
            pass

        async def get_evaluation_result(self, _molecule_id):
            return resultado

        async def get_or_create_test_user(self):
            return SimpleNamespace(id=dueno)

        async def save_ai_report_for_run(self, mol_id, task_id, report):
            guardados.append((mol_id, task_id, report))

    class Base:
        async def get(self, modelo, _id):
            return molecula if modelo is MoleculeORM else target

    class Sesion:
        async def __aenter__(self):
            return SimpleNamespace()

        async def __aexit__(self, *args):
            return False

    monkeypatch.setattr(evaluation_reports, "Repository", Repositorio)
    monkeypatch.setattr(
        report_context,
        "build_evaluation_report_request",
        lambda **kwargs: _peticion_reporte(),
    )

    def get_db_session():
        return Sesion()

    monkeypatch.setattr(database, "get_db_session", get_db_session)
    return molecula_id, SimpleNamespace(id=dueno), Base(), interpreter


@pytest.mark.asyncio
async def test_c10_stream_agrega_descargo_y_lo_persiste(monkeypatch):
    from api.routers import evaluation_reports

    guardados: list[tuple] = []
    resultado = SimpleNamespace(ai_report=None, task_id=None)
    molecula_id, usuario, db, interpreter = _instalar_repositorio_de_reporte(
        monkeypatch,
        resultado=resultado,
        guardados=guardados,
    )

    async def chunks(_request):
        yield "La corrida muestra un contacto."
        yield " No muestra energía libre experimental."

    monkeypatch.setattr(interpreter, "stream_ollama_report", chunks)

    respuesta = await evaluation_reports.generate_ai_report_stream_endpoint(
        molecula_id,
        current_user=usuario,
        db=db,
    )
    crudos = [chunk async for chunk in respuesta.body_iterator]
    partes = [json.loads(chunk.split("data: ", 1)[1].strip()) for chunk in crudos]
    combinado = "".join(partes)

    assert "La corrida muestra un contacto." in combinado
    assert "No muestra energía libre experimental." in combinado
    assert combinado.lower().count("interpretación computacional exploratoria") == 1
    assert combinado.lower().count("no afirma actividad experimental") == 1
    assert len(guardados) == 1
    assert guardados[0][2] == combinado


@pytest.mark.asyncio
async def test_c10_stream_no_duplica_descargo_si_ya_viene(monkeypatch):
    from api.routers import evaluation_reports

    guardados: list[tuple] = []
    resultado = SimpleNamespace(ai_report=None, task_id=None)
    molecula_id, usuario, db, interpreter = _instalar_repositorio_de_reporte(
        monkeypatch,
        resultado=resultado,
        guardados=guardados,
    )

    async def chunks(_request):
        yield "Interpretación computacional exploratoria: ya incluida en el texto."

    monkeypatch.setattr(interpreter, "stream_ollama_report", chunks)

    respuesta = await evaluation_reports.generate_ai_report_stream_endpoint(
        molecula_id,
        current_user=usuario,
        db=db,
    )
    crudos = [chunk async for chunk in respuesta.body_iterator]
    combinado = "".join(json.loads(chunk.split("data: ", 1)[1].strip()) for chunk in crudos)

    assert combinado.lower().count("interpretación computacional exploratoria") == 1
    assert "no afirma actividad experimental" not in combinado
    assert guardados[0][2] == combinado


@pytest.mark.asyncio
async def test_c10_sincrono_agrega_descargo_y_lo_persiste(monkeypatch):
    from api.routers import evaluation_reports

    guardados: list[tuple] = []
    resultado = SimpleNamespace(ai_report=None, task_id=None)
    molecula_id, usuario, db, interpreter = _instalar_repositorio_de_reporte(
        monkeypatch,
        resultado=resultado,
        guardados=guardados,
    )

    async def genera(_request):
        return "Párrafo computado."

    monkeypatch.setattr(interpreter, "safe_generate_ai_report", genera)

    respuesta = await evaluation_reports.generate_ai_report_endpoint.__wrapped__(
        molecula_id,
        request=SimpleNamespace(),
        current_user=usuario,
        db=db,
    )

    assert respuesta.ai_report.startswith("Párrafo computado.")
    assert respuesta.ai_report.lower().count("interpretación computacional exploratoria") == 1
    assert guardados[0][2] == respuesta.ai_report


# ── 02#10 — 0.0 no se convierte en N/A ni en 0.5 ─────────────────────────


def test_02_10_qed_cero_se_conserva_en_el_pdf(monkeypatch):
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(qed=0.0, sa_score=2.0, fsp3=0.25),
    )

    assert "0.000" in texto
    assert "QED" in texto


def test_02_10_qed_none_sigue_siendo_na(monkeypatch):
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(qed=None, sa_score=2.0, fsp3=0.25),
    )

    assert "0.000" not in texto
    assert "QED (heurístico)" in texto


def test_02_10_ligand_efficiency_cero_se_conserva_en_el_prompt():
    from services.evaluation import interpreter

    peticion = _peticion_reporte(
        score_breakdown=SimpleNamespace(
            total_score=0.0,
            ligand_efficiency=0.0,
            lipophilic_efficiency=0.0,
        )
    )
    mensajes = interpreter.build_ai_messages(peticion)
    datos = json.loads(
        mensajes[1]["content"].split("```json\n", 1)[1].rsplit("\n```", 1)[0]
    )

    assert datos["indice_compuesto_heredado_0_100"] == 0.0
    assert datos["eficiencia_ligando_LE"] == 0.0
    assert datos["LLE_aparente_proxy_de_Vina"] == 0.0


def test_02_10_ligand_efficiency_none_sigue_siendo_na():
    from services.evaluation import interpreter

    peticion = _peticion_reporte(
        score_breakdown=SimpleNamespace(
            total_score=61.0,
            ligand_efficiency=None,
            lipophilic_efficiency=None,
        )
    )
    datos = json.loads(
        interpreter.build_ai_messages(peticion)[1]["content"]
        .split("```json\n", 1)[1]
        .rsplit("\n```", 1)[0]
    )

    assert datos["eficiencia_ligando_LE"] == "N/A"
    assert datos["LLE_aparente_proxy_de_Vina"] == "N/A"


@pytest.mark.asyncio
async def test_02_10_analog_generator_conserva_composite_cero(monkeypatch):
    from services.chemistry import analog_generator as ag
    import services.rescoring_service as rescoring_service

    candidato_cero = ag.AnalogCandidate(
        smiles="CCO", parent_smiles="CCOc1ccccc1", strategy=ag.AnalogStrategy.DIVERSITY,
        morgan_similarity=0.9, qed=0.5, sa_score=3.0, mw=200.0, logp=1.0,
        hbd=1, hba=2, tpsa=20.0, rot_bonds=1,
    )
    candidato_mayor = ag.AnalogCandidate(
        smiles="CCCO", parent_smiles="CCOc1ccccc1", strategy=ag.AnalogStrategy.DIVERSITY,
        morgan_similarity=0.9, qed=0.5, sa_score=3.0, mw=200.0, logp=1.0,
        hbd=1, hba=2, tpsa=20.0, rot_bonds=1,
    )
    generador = ag.AnalogGenerator()
    generador.set_scorer(lambda _smiles: {})

    def genera(*_args, **_kwargs):
        return [candidato_cero, candidato_mayor]

    monkeypatch.setattr(generador, "generate", genera)
    monkeypatch.setattr(
        rescoring_service,
        "predict_batch_rescore",
        lambda _mols: [{"score_a": 0.0}, {"score_a": 0.25}],
    )

    ordenados = await generador.generate_with_scoring("CCOc1ccccc1")

    assert [c.smiles for c in ordenados] == ["CCCO", "CCO"]
    assert candidato_cero.composite_score == 0.0


# ── 02#11 — rótulo de fecha de emisión cuando falta evaluated_at ──────────


def test_02_11_sin_evaluated_at_rotula_fecha_de_emision(monkeypatch):
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(evaluated_at=None),
    )

    assert "Fecha de emisión del informe (sin sello temporal de evaluación):" in texto
    assert "Registro temporal de la evaluación:" not in texto


def test_02_11_con_evaluated_at_conserva_registro_de_evaluacion(monkeypatch):
    fecha = datetime.datetime(2026, 8, 13, 10, 0, tzinfo=datetime.timezone.utc)
    texto = _texto_pdf(
        monkeypatch,
        _target(),
        _resultado(evaluated_at=fecha),
    )

    assert "Registro temporal de la evaluación:" in texto
    assert "2026-08-13 10:00:00 UTC" in texto
    assert "Fecha de emisión del informe (sin sello temporal de evaluación):" not in texto

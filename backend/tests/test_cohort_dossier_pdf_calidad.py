"""Calidad editorial, procedencia y localización del dossier PDF de cohorte.

Cubre:
1. Numeración 1-based en tablas humanas del PDF (`5 · Evidencia por molécula` y
   `6 · Controles declarados`), manteniendo `rows.csv` estrictamente 0-based.
2. Columna `Física` / `Physical` en `5 · Evidencia por molécula` y orden declarado.
3. Metadatos de identidad (`ID de corrida`, `Fecha de ejecución`) y estado del
   receptor en catálogo (`Verificado`, `Verificado · no describe esta corrida`,
   `Demostración`, `Receptor propio`) sin exagerar el sello cuando difiere o no
   declara parámetros.
4. `KeepTogether` y `keepWithNext` para evitar encabezados huérfanos.
5. Formato entero en `EF@k%` (`2/2`, conservando decimales sólo en empates) y
   prosa PDF sin comillas inversas ni códigos internos crudos, en `es` y `en`.
"""

from __future__ import annotations

import csv
import io
import re
import uuid
from types import SimpleNamespace

import pytest
from reportlab.platypus import KeepTogether, Paragraph, Table

from core.i18n import reset_request_locale, set_request_locale
from services.cohort import dossier as cohort_dossier
from services.cohort import evidence as cohort_ev


_SHA_8T69 = "8fc027cae876631f30518b27823ce175e844bbe9e7bc10554653a7766e21468d"
_CASTELLANO = re.compile(r"[áéíóúñ¿¡]|\b(?:el|los|las|del|que|con|sin|una|por|para)\b", re.IGNORECASE)


def _evidencia_completa(
    *,
    pdb_id: str = "8T69",
    prepared_sha256: str | None = f"sha256:{_SHA_8T69}",
    exhaustiveness: int = 2,
    num_poses: int = 3,
    seed: int = 42,
    n_actives_selected: float = 2.0,
    sorted_by: str = "afinidad_vina_observada",
    finished_at: str | None = "2026-12-06T19:37:22.216902+00:00",
    receptor_catalog: dict | None = None,
) -> dict:
    molecules = [
        {
            "source_row_index": 4,
            "source_name": "mol_best",
            "canonical_smiles": "CCO",
            "status": "completed",
            "observed_vina_affinity_kcal_mol": -9.50,
            "active_label": True,
            "control_role": "reference",
            "effective_vina_seed": seed,
            "observed_vina_seed": seed,
            "seed_origin": "explicit",
            "structural_evidence": {"stage_status": "passed"},
        },
        {
            "source_row_index": 0,
            "source_name": "mol_fail",
            "canonical_smiles": "CCC",
            "status": "completed",
            "observed_vina_affinity_kcal_mol": -8.10,
            "active_label": True,
            "control_role": "none",
            "effective_vina_seed": seed,
            "observed_vina_seed": seed,
            "seed_origin": "explicit",
            "structural_evidence": {"stage_status": "failed"},
        },
        {
            "source_row_index": 2,
            "source_name": "mol_review",
            "canonical_smiles": "CCCC",
            "status": "completed",
            "observed_vina_affinity_kcal_mol": -7.25,
            "active_label": False,
            "control_role": "none",
            "effective_vina_seed": seed,
            "observed_vina_seed": seed,
            "seed_origin": "explicit",
            "structural_evidence": {"stage_status": "review"},
        },
        {
            "source_row_index": 1,
            "source_name": "mol_ne",
            "canonical_smiles": "CCCCC",
            "status": "completed",
            "observed_vina_affinity_kcal_mol": -6.00,
            "active_label": False,
            "control_role": "negative",
            "effective_vina_seed": seed,
            "observed_vina_seed": seed,
            "seed_origin": "explicit",
            "structural_evidence": {"stage_status": "not_evaluated"},
        },
        {
            "source_row_index": 3,
            "source_name": "mol_none",
            "canonical_smiles": "CCCCCC",
            "status": "failed",
            "observed_vina_affinity_kcal_mol": None,
            "active_label": None,
            "control_role": "none",
            "effective_vina_seed": seed,
            "observed_vina_seed": seed,
            "seed_origin": "explicit",
            "structural_evidence": None,
        },
    ]
    receptor: dict = {
        "pdb_id": pdb_id,
        "chain": "A",
        "prepared_size_bytes": 278640,
        "prepared_object": f"targets/{pdb_id}/prepared.pdbqt",
    }
    if prepared_sha256 is not None:
        receptor["prepared_sha256"] = prepared_sha256
    data = {
        "contract": "cohort_evidence/v1",
        "run_id": "37b1e6f8-3bba-4e34-a17a-b7e5079c1e28",
        "cohort_id": str(uuid.uuid4()),
        "cohort_name": "VMAT2 Benchmark",
        "run_status": "completed",
        "created_at": "2026-12-06T19:36:00+00:00",
        "started_at": "2026-12-06T19:36:01+00:00",
        "finished_at": finished_at,
        "sorted_by": sorted_by,
        "cohort_fingerprint": "sha256:" + "a" * 64,
        "run_fingerprint": "sha256:" + "b" * 64,
        "effective_config": {
            "grid_center": [127.862, 123.474, 104.225],
            "grid_size": [30.0, 30.0, 30.0],
            "grid_origin": "catalogo",
            "docking_engine": "vina",
            "engine_version": "AutoDock Vina v1.2.7",
            "exhaustiveness": exhaustiveness,
            "num_poses": num_poses,
            "seed": seed,
            "seed_origin": "explicit",
            "tautomero": "entrada",
        },
        "receptor": receptor,
        "coverage": {
            "source_rows": 6,
            "eligible_rows": 5,
            "not_eligible_rows": 1,
            "unique_molecules_executed": 4,
            "completed_rows": 4,
            "duplicate_reused_rows": 0,
            "failed_rows": 1,
            "not_evaluated_rows": 0,
            "interrupted_rows": 0,
            "cancelled_rows": 0,
            "structural_funnel": {
                "input_rows": 6,
                "eligible_rows": 5,
                "executed_rows": 4,
                "rows_with_poses": 4,
                "selectable_rows": 4,
                "physically_evaluated_rows": 3,
                "physical_verdicts": {"passed": 1, "failed": 1, "review": 1, "not_evaluated": 1},
                "selector_states": {"selected": 3, "abstained": 1, "unavailable": 0, "error": 0},
                "note": (
                    "Cada escalón se cuenta sobre el archivo COMPLETO, no sobre el escalón "
                    "anterior. Un veredicto físico sólo cuenta como evaluado si la etapa emitió "
                    "uno: `not_evaluated` describe al validador, nunca a la molécula, y no es "
                    "evidencia negativa."
                ),
            },
            "exclusions": {"total": 2, "by_cause": {"DOCKING_TIMEOUT": 1, "no_elegible_en_preflight": 1}},
        },
        "molecules": molecules,
        "labeled_metrics": {
            "status": "evaluated",
            "reason_code": None,
            "reason": None,
            "roc_auc": 0.75,
            "enrichment_factors": [
                {"fraction": 0.10, "n_selected": 2, "n_actives_selected": n_actives_selected, "value": 1.875}
            ],
            "n_total": 15,
            "n_positive": 8,
            "n_negative": 7,
            "coverage": 1.0,
            "interpretation_limit": (
                "Mide si el acoplamiento ordenó las etiquetas que ya venían en el archivo. "
                "Es un diagnóstico retrospectivo del protocolo sobre ESTA cohorte; no es "
                "validación prospectiva ni evidencia de que el método encuentre fármacos."
            ),
            "controls": [
                {
                    "source_row_index": 4,
                    "source_name": "mol_best",
                    "control_role": "reference",
                    "active_label": True,
                    "observed_vina_affinity_kcal_mol": -9.50,
                },
                {
                    "source_row_index": 1,
                    "source_name": "mol_ne",
                    "control_role": "negative",
                    "active_label": False,
                    "observed_vina_affinity_kcal_mol": -6.00,
                },
            ],
        },
        "provenance": {
            "cohort": {
                "preflight_contract_version": 1,
                "fingerprint_contract": "cohort_preflight/v1",
                "moldesign_version": "1.0.4",
                "rdkit_version": "2025.09.6",
            },
            "execution_contract": "cohort_execution/v1",
            "evidence_contract": "cohort_evidence/v1",
            "stages": ["validation", "properties", "sa_filter", "conformer", "docking"],
        },
        "limits": cohort_ev.limites_de_la_evidencia({"passed": 1, "failed": 1, "review": 1}),
    }
    if receptor_catalog is not None:
        data["receptor_catalog"] = receptor_catalog
    return data


def _capturar_render(evidencia: dict, idioma: str = "es"):
    textos: list[str] = []
    tablas: list[list[list[str]]] = []
    bloques_keep: list[list[str]] = []
    secciones_keep_with_next: list[bool] = []
    orig_doc = cohort_dossier.SimpleDocTemplate

    def extraer_texto(flowable) -> list[str]:
        out: list[str] = []
        if isinstance(flowable, str):
            out.append(flowable)
        elif isinstance(flowable, Paragraph):
            out.append(flowable.getPlainText())
            if getattr(flowable.style, "name", "") == "DossierSeccion":
                secciones_keep_with_next.append(bool(getattr(flowable.style, "keepWithNext", False)))
        elif isinstance(flowable, Table):
            filas = [[c.getPlainText() if isinstance(c, Paragraph) else str(c) for c in r] for r in flowable._cellvalues]
            tablas.append(filas)
            for r in filas:
                out.extend(r)
        else:
            for ch in getattr(flowable, "_content", ()):
                out.extend(extraer_texto(ch))
        return out

    class _Cap(orig_doc):
        def build(self, flowables, *a, **kw):
            for f in flowables:
                extraido = extraer_texto(f)
                textos.extend(extraido)
                if isinstance(f, KeepTogether):
                    bloques_keep.append(extraido)
            return super().build(flowables, *a, **kw)

    cohort_dossier.SimpleDocTemplate = _Cap
    token = set_request_locale(idioma)
    try:
        pdf_bytes = cohort_dossier.render_cohort_dossier_pdf(evidencia).getvalue()
    finally:
        reset_request_locale(token)
        cohort_dossier.SimpleDocTemplate = orig_doc
    return pdf_bytes, textos, tablas, bloques_keep, secciones_keep_with_next


def test_tablas_pdf_son_1_based_y_rows_csv_sigue_0_based():
    ev = _evidencia_completa()
    _, _, tablas, _, _ = _capturar_render(ev, idioma="es")

    tabla_mol = next(t for t in tablas if t and t[0] == ["#", "Nombre", "Estado", "Afinidad Vina obs. (kcal/mol)", "Etiq.", "Control", "Física"])
    assert [fila[0] for fila in tabla_mol[1:]] == ["5", "1", "3", "2", "4"]
    assert [fila[6] for fila in tabla_mol[1:]] == ["Superados", "Fallidos", "Revisión", "No evaluada", "—"]

    tabla_ctrl = next(t for t in tablas if t and t[0][:3] == ["#", "Nombre", "Papel"])
    assert [fila[0] for fila in tabla_ctrl[1:]] == ["5", "2"]

    filas_csv = list(csv.DictReader(io.StringIO(cohort_dossier._rows_csv(ev["molecules"]).decode("utf-8"))))
    assert [r["source_row_index"] for r in filas_csv] == ["4", "0", "2", "1", "3"]


def test_identidad_fecha_orden_y_formato_ef_en_pdf():
    ev = _evidencia_completa(n_actives_selected=2.0)
    _, textos, tablas, _, _ = _capturar_render(ev, idioma="es")

    tabla_id = dict(tablas[0][1:])
    assert tabla_id["ID de corrida"] == "37b1e6f8-3bba-4e34-a17a-b7e5079c1e28"
    assert tabla_id["Fecha de ejecución"] == "2026-12-06T19:37:22Z"

    assert any("Ordenada por afinidad Vina observada (de más negativa a menos negativa)." in t for t in textos)

    tabla_met = next(t for t in tablas if t and t[0] == ["Métrica", "Valor", "n"])
    ef_row = next(r for r in tabla_met[1:] if r[0] == "EF@10%")
    assert ef_row[2] == "2/2"

    # Empates fraccionarios conservan decimales.
    ev_frac = _evidencia_completa(n_actives_selected=1.5)
    _, _, tablas_frac, _, _ = _capturar_render(ev_frac, idioma="es")
    tabla_met_frac = next(t for t in tablas_frac if t and t[0] == ["Métrica", "Valor", "n"])
    assert next(r for r in tabla_met_frac[1:] if r[0] == "EF@10%")[2] == "1.5/2"


@pytest.mark.parametrize("plataforma, kwargs, esperado_es, esperado_en", [
    (
        "windows",
        {"pdb_id": "8T69", "exhaustiveness": 8, "num_poses": 9, "seed": 42},
        "Verificado",
        "Verified",
    ),
    (
        "linux",
        {"pdb_id": "8T69", "exhaustiveness": 8, "num_poses": 9, "seed": 42},
        "Verificado (medido en Windows; no reproducido en Linux)",
        "Verified (measured on Windows; not reproduced on Linux)",
    ),
    (
        "windows",
        {"pdb_id": "8T69", "exhaustiveness": 2, "num_poses": 3, "seed": 42},
        "Verificado · no describe esta corrida (difiere en: exhaustividad, poses)",
        "Verified · does not describe this run (differs in: exhaustiveness, poses)",
    ),
    (
        "linux",
        {"pdb_id": "8T69", "exhaustiveness": 2, "num_poses": 3, "seed": 42},
        "Verificado · no describe esta corrida (difiere en: exhaustividad, poses; medido en Windows, no reproducido en Linux)",
        "Verified · does not describe this run (differs in: exhaustiveness, poses; measured on Windows, not reproduced on Linux)",
    ),
    (
        "windows",
        {"pdb_id": "8T69", "prepared_sha256": None, "exhaustiveness": 8, "num_poses": 9, "seed": 42},
        "Verificado · no describe esta corrida (sin declarar: receptor)",
        "Verified · does not describe this run (not declared: receptor)",
    ),
    (
        "windows",
        {"pdb_id": "7E2Y"},
        "Demostración",
        "Demo",
    ),
    (
        "windows",
        {"pdb_id": "USR_CUSTOM1"},
        "Receptor propio",
        "User receptor",
    ),
])
def test_estado_en_catalogo_no_exagera_verificacion(monkeypatch, plataforma, kwargs, esperado_es, esperado_en):
    from services.targets import seccion_catalogo as sc

    monkeypatch.setattr(sc, "plataforma_actual", lambda: plataforma)
    ev = _evidencia_completa(**kwargs)
    _, _, tablas_es, _, _ = _capturar_render(ev, idioma="es")
    _, _, tablas_en, _, _ = _capturar_render(ev, idioma="en")

    rec_es = dict(tablas_es[1][1:])
    rec_en = dict(tablas_en[1][1:])
    assert rec_es["Estado en catálogo"] == esperado_es
    assert rec_en["Catalog status"] == esperado_en


def test_secciones_cortas_y_procedencia_van_en_keep_together_y_con_keep_with_next():
    ev = _evidencia_completa()
    _, _, _, bloques_keep, keep_with_next = _capturar_render(ev, idioma="es")

    assert keep_with_next and all(keep_with_next)
    titulos_protegidos = {bloque[0] for bloque in bloques_keep if bloque}
    for requerido in (
        "2 · Receptor",
        "3 · Configuración efectiva",
        "4 · Cobertura y excepciones",
        "Embudo estructural",
        "6 · Controles declarados",
        "7 · Métricas etiquetadas",
        "10 · Procedencia",
    ):
        assert requerido in titulos_protegidos, f"falta KeepTogether para {requerido}"


@pytest.mark.parametrize("idioma", ["es", "en"])
def test_prosa_pdf_sin_backticks_ni_codigos_crudos_y_ingles_sin_castellano(idioma):
    ev = _evidencia_completa()
    _, textos, _, _, _ = _capturar_render(ev, idioma=idioma)

    for t in textos:
        assert "`" not in t, f"backtick literal en PDF ({idioma}): {t!r}"
        assert "&lt;b&gt;" not in t and "&lt;/b&gt;" not in t
    if idioma == "es":
        assert any("«No evaluada» describe al validador" in t for t in textos)
        assert any("Las filas «Fallida» y «No evaluada»" in t for t in textos)
    else:
        assert any("“Not evaluated” describes the validator" in t for t in textos)
        assert any("Rows marked “Failed” and “Not evaluated”" in t for t in textos)
        # Cero fugas de castellano en todo el PDF inglés (excluyendo códigos técnicos de exclusión).
        sobrantes = [t for t in textos if _CASTELLANO.search(t)]
        assert not sobrantes, f"castellano en el PDF inglés: {sobrantes}"


def test_build_receptor_catalog_status_respeta_target_privado_de_bd():
    privado = SimpleNamespace(pdb_id="8T69", is_private=True, is_community=False)
    res = cohort_ev.build_receptor_catalog_status(
        {"pdb_id": "8T69", "prepared_sha256": f"sha256:{_SHA_8T69}"},
        {"exhaustiveness": 8, "num_poses": 9, "seed": 42, "docking_engine": "vina"},
        target=privado,
    )
    assert res["seccion"] is None
    assert res["aplica_a_esta_corrida"] is False


def test_tablas_largas_exigen_al_menos_cinco_renglones_o_pasan_de_pagina():
    from reportlab.lib.units import cm
    from reportlab.platypus import CondPageBreak

    alturas_salto: list[float] = []
    orig_doc = cohort_dossier.SimpleDocTemplate

    class _CapSaltos(orig_doc):
        def build(self, flowables, *a, **kw):
            for f in flowables:
                if isinstance(f, CondPageBreak):
                    alturas_salto.append(float(f.height))
            return super().build(flowables, *a, **kw)

    cohort_dossier.SimpleDocTemplate = _CapSaltos
    try:
        cohort_dossier.render_cohort_dossier_pdf(_evidencia_completa())
    finally:
        cohort_dossier.SimpleDocTemplate = orig_doc

    assert alturas_salto, "Se esperaba CondPageBreak antes de la tabla de evidencia"
    assert max(alturas_salto) >= 5.8 * cm

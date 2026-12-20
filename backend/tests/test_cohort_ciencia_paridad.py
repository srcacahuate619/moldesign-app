"""Paridad científica y escalado de evidencia y dossier de cohortes.

Cubre:
- BATCH-AUD-02 / 03: `collect_rows` con >1 000 filas (chunking de `IN` en bloques
  de 500 + filtrado O(N) por pares `(result_id, molecule_id)`).
- BATCH-AUD-10: `build_molecule_evidence` con resolución O(1) de duplicados y
  fallback limpio de semilla cuando `effective_config` omite `row_seeds`.
- BATCH-AUD-09: `_readme_cohorte` colapsado en 1 línea para semillas uniformes y
  truncado a `MAX_PDF_ROWS` ordenado 1-based para semillas heterogéneas.
- BATCH-AUD-15 (2): especie acoplada y `motivos_de_revision` por fila en
  `evidence.json`, `rows.csv` y PDF (`es` + `en`), con abstención honesta cuando
  no existe `ligand_state`.
- BATCH-AUD-15 (3): estado de preparación del receptor congelado en
  `evidence.json` y `2 · Receptor` del PDF (`es` + `en`), exigiendo coincidencia
  exacta de `prepared_sha256` (control negativo de hash distinto).
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import time
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from core.i18n import reset_request_locale, set_request_locale
from core.models import (
    Base,
    CohortORM,
    CohortRunORM,
    CohortRunRowORM,
    EvaluationRunORM,
    MoleculeORM,
    TargetORM,
    UserORM,
)
from services.cohort import dossier as cohort_dossier
from services.cohort import evidence as cohort_ev
from services.cohort import execution as ex
from tests.conftest import rdkit_available
from tests.test_cohort_dossier_pdf_calidad import _capturar_render, _evidencia_completa


_CASTELLANO = re.compile(
    r"[áéíóúñ¿¡]|\b(?:el|los|las|del|que|con|sin|una|por|para)\b",
    re.IGNORECASE,
)


def _assert_pdf_en_limpio(textos: list[str]) -> None:
    for t in textos:
        assert "`" not in t, f"backtick literal en PDF inglés: {t!r}"
    sobrantes = [t for t in textos if _CASTELLANO.search(t)]
    assert not sobrantes, f"fuga de castellano en PDF inglés: {sobrantes}"


# ── 1. BATCH-AUD-02 / 03 / 10: Escalado en collect_rows y build_molecule_evidence ──


@pytest.mark.asyncio
async def test_collect_rows_chunking_in_y_filtro_o_n_mas_de_mil_filas(tmp_path):
    """Con 1 250 filas (>2 bloques de 500), `collect_rows` trocea `IN` y filtra
    en O(N), excluyendo snapshots cuyo `molecule_id` no coincide con la fila."""
    db_path = tmp_path / "cohort_scale.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    n_rows = 1250
    user_id = uuid.uuid4()
    target_id = uuid.uuid4()
    cohort_id = uuid.uuid4()
    run_id = uuid.uuid4()
    mismatched_row_idx = 777

    async with factory() as db:
        db.add(UserORM(id=user_id, email="scale@local", username="scale", hashed_password="x", is_active=True))
        db.add(
            TargetORM(
                id=target_id,
                pdb_id="7E2Y",
                name="Scale target",
                chain="A",
                grid_center_x=0.0,
                grid_center_y=0.0,
                grid_center_z=0.0,
            )
        )
        db.add(
            CohortORM(
                id=cohort_id,
                user_id=user_id,
                name="Cohorte 1250",
                status="frozen",
                schema_version=1,
                cohort_fingerprint="sha256:" + "1" * 64,
                source_filename="scale.csv",
                source_content_type="text/csv",
                source_sha256="sha256:" + "2" * 64,
                source_size_bytes=100,
                source_bytes=b"smiles\nCCO\n",
                normalized_study_json={},
                preflight_snapshot_json={"summary": {"total_rows": n_rows}},
                provenance_json={},
            )
        )
        db.add(
            CohortRunORM(
                id=run_id,
                cohort_id=cohort_id,
                user_id=user_id,
                status=ex.RUN_COMPLETED,
                cohort_fingerprint="sha256:" + "1" * 64,
                run_fingerprint="sha256:" + "3" * 64,
                effective_config_json={"seed": 42, "seed_origin": "explicit"},
                receptor_provenance_json={"pdb_id": "7E2Y", "chain": "A", "prepared_sha256": "sha256:" + "4" * 64},
                total_rows=n_rows,
                eligible_rows=n_rows,
                completed_rows=n_rows,
                failed_rows=0,
                not_evaluated_rows=0,
            )
        )

        # Molécula extra para provocar un desacople deliberado en `mismatched_row_idx`.
        mol_ajena_id = uuid.uuid4()
        db.add(MoleculeORM(id=mol_ajena_id, user_id=user_id, target_id=target_id, smiles="CCCC", smiles_hash="ajena"))

        mols = []
        eval_runs = []
        cohort_rows = []
        for idx in range(n_rows):
            mol_id = uuid.uuid4()
            res_id = uuid.uuid4()
            smiles = f"C{'C' * (idx % 12)}O"
            mols.append(
                MoleculeORM(
                    id=mol_id,
                    user_id=user_id,
                    target_id=target_id,
                    smiles=smiles,
                    smiles_hash=f"h-{idx}",
                )
            )
            snapshot_mol_id = mol_ajena_id if idx == mismatched_row_idx else mol_id
            eval_runs.append(
                EvaluationRunORM(
                    id=res_id,
                    molecule_id=snapshot_mol_id,
                    task_id=f"task-{idx}",
                    snapshot_json={
                        "affinity_kcal": -5.0 - (idx % 50) * 0.1,
                        "vina_random_seed": 42,
                    },
                )
            )
            cohort_rows.append(
                CohortRunRowORM(
                    id=uuid.uuid4(),
                    run_id=run_id,
                    source_row_index=idx,
                    canonical_smiles=smiles,
                    source_name=f"mol-{idx}",
                    control_role="none",
                    status=ex.ROW_COMPLETED,
                    molecule_id=mol_id,
                    result_id=res_id,
                )
            )
        db.add_all(mols)
        db.add_all(eval_runs)
        db.add_all(cohort_rows)
        await db.commit()

    async with factory() as db:
        t0 = time.perf_counter()
        filas, resultados = await cohort_ev.collect_rows(db, run_id)
        elapsed = time.perf_counter() - t0

    await engine.dispose()

    assert len(filas) == n_rows
    # La fila con `molecule_id` distinto en `EvaluationRunORM` se descarta.
    assert len(resultados) == n_rows - 1
    bad_rid = filas[mismatched_row_idx].result_id
    assert bad_rid not in resultados
    assert elapsed < 5.0


def test_build_molecule_evidence_duplicados_o1_y_semilla_sin_row_seeds():
    """2 000 filas (1 000 únicas + 1 000 duplicadas) resuelven por índice en O(N)
    y heredan semilla desde `effective_config['seed']` sin necesitar `row_seeds`."""
    filas: list[CohortRunRowORM] = []
    resultados: dict[uuid.UUID, SimpleNamespace] = {}

    for i in range(1000):
        mol_id = uuid.uuid4()
        rid = uuid.uuid4()
        filas.append(
            CohortRunRowORM(
                source_row_index=i,
                canonical_smiles=f"C{i}",
                source_name=f"u-{i}",
                control_role="none",
                status=ex.ROW_COMPLETED,
                molecule_id=mol_id,
                result_id=rid,
            )
        )
        resultados[rid] = SimpleNamespace(
            molecule_id=mol_id,
            affinity_kcal=-7.5,
            vina_random_seed=73,
            task_id=f"t-{i}",
            ligand_state={
                "smiles_acoplado": "CC(=O)Oc1ccccc1C(=O)O",
                "carga_formal_neta": 0,
                "protonacion": {"aplicada": True, "ph": 7.4, "seleccion": {"quimica_resuelta": True}},
            },
        )
        # Fila duplicada sin `result_id` propio que reutiliza la fila `i`.
        filas.append(
            CohortRunRowORM(
                source_row_index=1000 + i,
                canonical_smiles=f"C{i}",
                source_name=f"dup-{i}",
                control_role="none",
                status=ex.ROW_DUPLICATE_REUSED,
                molecule_id=mol_id,
                result_id=None,
                duplicate_of_row=i,
                reused_from_row=i,
            )
        )

    t0 = time.perf_counter()
    # Sin `row_seeds` en `effective_config`: debe usar `seed` directamente.
    ev = cohort_ev.build_molecule_evidence(
        filas,
        resultados,
        effective_config={"seed": 73, "seed_origin": "explicit"},
    )
    elapsed = time.perf_counter() - t0

    assert len(ev) == 2000
    assert elapsed < 3.0
    # Todas heredaron la semilla efectiva sin `row_seeds`.
    assert all(row["effective_vina_seed"] == 73 and row["seed_status"] == "frozen" for row in ev)
    # Todas las duplicadas heredaron afinidad y especie acoplada de su fila original.
    dups = [row for row in ev if row["reused_from_row"] is not None]
    assert len(dups) == 1000
    assert all(d["observed_vina_affinity_kcal_mol"] == -7.5 for d in dups)
    assert all(d["docked_species"] and d["docked_species"]["status"] == "recorded" for d in dups)


# ── 2. BATCH-AUD-09: _readme_cohorte colapsado y truncado ──────────────────────


@pytest.mark.parametrize(
    "idioma, esperado",
    [
        ("es", "Todas las filas (250/250): semilla efectiva: 42 · semilla observada: 42 · origen: elegida por el usuario."),
        ("en", "All rows (250/250): effective seed: 42 · observed seed: 42 · origin: chosen by the user."),
    ],
)
def test_readme_cohorte_colapsa_semillas_uniformes(idioma, esperado):
    ev = _evidencia_completa()
    ev["molecules"] = [
        {
            "source_row_index": i,
            "source_name": f"mol-{i}",
            "canonical_smiles": "CCO",
            "status": "completed",
            "observed_vina_affinity_kcal_mol": -7.0,
            "active_label": None,
            "control_role": "none",
            "effective_vina_seed": 42,
            "observed_vina_seed": 42,
            "seed_origin": "explicit",
        }
        for i in range(250)
    ]
    token = set_request_locale(idioma)
    try:
        readme = cohort_dossier._readme_cohorte(ev, "raiz_test").decode("utf-8")
    finally:
        reset_request_locale(token)

    assert esperado in readme
    assert "rows.csv" in readme
    # No escribe 250 líneas de semillas individuales.
    assert "- 1: 42" not in readme
    assert "- 250: 42" not in readme


@pytest.mark.parametrize("idioma", ["es", "en"])
def test_readme_cohorte_trunca_semillas_heterogeneas_a_max_pdf_rows(idioma):
    ev = _evidencia_completa()
    # 80 filas desordenadas (como cuando la evidencia está ordenada por afinidad).
    ev["molecules"] = [
        {
            "source_row_index": idx,
            "source_name": f"mol-{idx}",
            "canonical_smiles": "CCO",
            "status": "completed",
            "observed_vina_affinity_kcal_mol": -10.0 + pos * 0.05,
            "active_label": None,
            "control_role": "none",
            "effective_vina_seed": 42 if idx % 2 == 0 else 73,
            "observed_vina_seed": 42 if idx % 2 == 0 else 73,
            "seed_origin": "explicit" if idx % 2 == 0 else "default",
        }
        for pos, idx in enumerate(reversed(range(80)))
    ]
    token = set_request_locale(idioma)
    try:
        readme = cohort_dossier._readme_cohorte(ev, "raiz_test").decode("utf-8")
    finally:
        reset_request_locale(token)

    # Ordenado 1-based hasta MAX_PDF_ROWS (60) y truncado después.
    assert "- 1: 42" in readme
    assert f"- {cohort_dossier.MAX_PDF_ROWS}: 73" in readme
    assert f"- {cohort_dossier.MAX_PDF_ROWS + 1}:" not in readme
    assert "rows.csv" in readme
    assert (f"Showing the first {cohort_dossier.MAX_PDF_ROWS} (80 total)" in readme) if idioma == "en" else (
        f"Se muestran las primeras {cohort_dossier.MAX_PDF_ROWS} (80 en total)" in readme
    )


# ── 3. BATCH-AUD-15 (2): Especie acoplada y motivos_de_revision por fila ───────


@rdkit_available
def test_especie_acoplada_por_fila_evidencia_csv_y_pdf_es_en():
    """Extrae especie acoplada + `motivos_de_revision` por fila sin fabricar
    ausencias, los exporta en `rows.csv` y los imprime en el PDF en `es` y `en`."""
    # 1) N-metilmorfolina protonada -> dispara `n_alquilmorfolina` (D-04).
    # 2) Éster etílico de glicina protonado -> dispara `alfa_aminoester` (D-04).
    # 3) Aspirina neutra -> limpia (`recorded`).
    # 4) Fila histórica sin `ligand_state` -> `None` (no se fabrica).
    r_morf, r_ester, r_asp, r_hist = (uuid.uuid4() for _ in range(4))
    m_morf, m_ester, m_asp, m_hist = (uuid.uuid4() for _ in range(4))

    filas = [
        CohortRunRowORM(
            source_row_index=0, canonical_smiles="CN1CCOCC1", source_name="morfolina",
            control_role="none", status=ex.ROW_COMPLETED, molecule_id=m_morf, result_id=r_morf,
        ),
        CohortRunRowORM(
            source_row_index=1, canonical_smiles="NCC(=O)OCC", source_name="glicina_ester",
            control_role="none", status=ex.ROW_COMPLETED, molecule_id=m_ester, result_id=r_ester,
        ),
        CohortRunRowORM(
            source_row_index=2, canonical_smiles="CC(=O)Oc1ccccc1C(=O)O", source_name="aspirina",
            control_role="none", status=ex.ROW_COMPLETED, molecule_id=m_asp, result_id=r_asp,
        ),
        CohortRunRowORM(
            source_row_index=3, canonical_smiles="CCO", source_name="historica",
            control_role="none", status=ex.ROW_COMPLETED, molecule_id=m_hist, result_id=r_hist,
        ),
    ]
    resultados = {
        r_morf: SimpleNamespace(
            molecule_id=m_morf,
            affinity_kcal=-6.2,
            vina_random_seed=42,
            ligand_state={
                "smiles_acoplado": "C[NH+]1CCOCC1",
                "carga_formal_neta": 1,
                "protonacion": {"aplicada": True, "ph": 7.4, "seleccion": {"quimica_resuelta": True}},
                "tautomeria": {"modo": "entrada"},
            },
        ),
        r_ester: SimpleNamespace(
            molecule_id=m_ester,
            affinity_kcal=-5.8,
            vina_random_seed=42,
            ligand_state={
                "smiles_acoplado": "[NH3+]CC(=O)OCC",
                "carga_formal_neta": 1,
                "protonacion": {"aplicada": True, "ph": 7.4, "seleccion": {"quimica_resuelta": True}},
                "tautomeria": {"modo": "entrada"},
            },
        ),
        r_asp: SimpleNamespace(
            molecule_id=m_asp,
            affinity_kcal=-7.1,
            vina_random_seed=42,
            ligand_state={
                "smiles_acoplado": "CC(=O)Oc1ccccc1C(=O)[O-]",
                "carga_formal_neta": -1,
                "protonacion": {"aplicada": True, "ph": 7.4, "seleccion": {"quimica_resuelta": True}},
                "tautomeria": {"modo": "entrada"},
            },
        ),
        r_hist: SimpleNamespace(
            molecule_id=m_hist,
            affinity_kcal=-4.9,
            vina_random_seed=42,
            ligand_state=None,
        ),
    }

    moleculas = cohort_ev.build_molecule_evidence(
        filas, resultados, effective_config={"seed": 42, "seed_origin": "explicit"}
    )
    resumen = cohort_ev.build_docked_species_summary(moleculas)

    assert moleculas[0]["docked_species"]["status"] == "review"
    assert [r["code"] for r in moleculas[0]["docked_species"]["review_reasons"]] == ["n_alquilmorfolina"]
    assert moleculas[1]["docked_species"]["status"] == "review"
    assert [r["code"] for r in moleculas[1]["docked_species"]["review_reasons"]] == ["alfa_aminoester"]
    assert moleculas[2]["docked_species"]["status"] == "recorded"
    assert moleculas[2]["docked_species"]["review_reasons"] == []
    # Fila histórica: ausente, nunca fabricada.
    assert moleculas[3]["docked_species"] is None

    assert resumen["total_rows"] == 4
    assert resumen["evaluated_rows"] == 3
    assert resumen["recorded_rows"] == 1
    assert resumen["review_rows"] == 2
    assert resumen["unavailable_rows"] == 1
    assert resumen["review_by_code"] == {"alfa_aminoester": 1, "n_alquilmorfolina": 1}

    # `rows.csv` incluye `docked_smiles` y `species_review` sin romper el orden previo.
    filas_csv = list(csv.DictReader(io.StringIO(cohort_dossier._rows_csv(moleculas).decode("utf-8"))))
    assert filas_csv[0]["docked_smiles"] == "C[NH+]1CCOCC1"
    assert filas_csv[0]["species_review"] == "review:n_alquilmorfolina"
    assert filas_csv[1]["species_review"] == "review:alfa_aminoester"
    assert filas_csv[2]["species_review"] == "recorded"
    assert filas_csv[3]["docked_smiles"] == ""
    assert filas_csv[3]["species_review"] == "not_available"

    # Render PDF en español e inglés.
    ev = _evidencia_completa()
    ev["molecules"] = moleculas
    ev["docked_species_summary"] = resumen

    _, textos_es, tablas_es, _, _ = _capturar_render(ev, idioma="es")
    assert any("2/3 con especie en revisión (3/4 filas con especie registrada; 1 sin datos de especie)." in t for t in textos_es)
    tabla_esp_es = next(t for t in tablas_es if t and t[0] == ["#", "Nombre", "pH", "Carga", "Motivo de revisión"])
    assert [fila[0] for fila in tabla_esp_es[1:]] == ["1", "2"]
    assert "N-alquilmorfolina" in tabla_esp_es[1][4]
    assert "α-aminoéster" in tabla_esp_es[2][4]

    _, textos_en, tablas_en, _, _ = _capturar_render(ev, idioma="en")
    _assert_pdf_en_limpio(textos_en)
    assert any("2/3 with species under review (3/4 rows with recorded species; 1 without species data)." in t for t in textos_en)
    tabla_esp_en = next(t for t in tablas_en if t and t[0] == ["#", "Name", "pH", "Charge", "Review reason"])
    assert [fila[0] for fila in tabla_esp_en[1:]] == ["1", "2"]
    assert "N-alkylmorpholine" in tabla_esp_en[1][4]
    assert "α-amino ester" in tabla_esp_en[2][4]


def test_especie_acoplada_cero_alertas_y_ausente_en_pdf_es_en():
    # Caso A: todas evaluadas y 0 alertas.
    ev_clean = _evidencia_completa()
    for m in ev_clean["molecules"]:
        m["docked_species"] = {
            "status": "recorded",
            "docked_smiles": m["canonical_smiles"],
            "ph": 7.4,
            "charge": 0,
            "tautomer_mode": "entrada",
            "review_reasons": [],
        }
    ev_clean["docked_species_summary"] = cohort_ev.build_docked_species_summary(ev_clean["molecules"])

    _, textos_es, _, _, _ = _capturar_render(ev_clean, idioma="es")
    _, textos_en, _, _, _ = _capturar_render(ev_clean, idioma="en")
    assert any("0/5 con especie en revisión (5/5 filas con especie registrada)." in t for t in textos_es)
    assert any("0/5 with species under review (5/5 rows with recorded species)." in t for t in textos_en)
    _assert_pdf_en_limpio(textos_en)

    # Caso B: ninguna fila tiene `docked_species` (corrida histórica).
    ev_hist = _evidencia_completa()
    _, textos_hist_es, _, _, _ = _capturar_render(ev_hist, idioma="es")
    _, textos_hist_en, _, _, _ = _capturar_render(ev_hist, idioma="en")
    assert any("NO DISPONIBLE: esta corrida no registró la especie acoplada por fila." in t for t in textos_hist_es)
    assert any("NOT AVAILABLE: this run did not record the docked species per row." in t for t in textos_hist_en)
    _assert_pdf_en_limpio(textos_hist_en)


# ── 4. BATCH-AUD-15 (3): Estado de Preparación del receptor congelado ──────────


def _escribir_sidecar(monkeypatch, tmp_path, objeto: str, report: dict) -> None:
    from utils import local_storage

    monkeypatch.setattr(local_storage.settings, "local_data_dir", str(tmp_path))
    report_path = tmp_path / (objeto[:-6] + ".report.json")
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report), encoding="utf-8")


def test_receptor_preparation_rechaza_sidecar_de_otro_hash(monkeypatch, tmp_path):
    """Control negativo estricto: si `.report.json` en disco tiene un SHA-256
    distinto al congelado, NUNCA se adjunta."""
    sha_congelado = hashlib.sha256(b"receptor_v1").hexdigest()
    sha_otro = hashlib.sha256(b"receptor_v2_repreparado").hexdigest()
    objeto = "targets/7E2Y/prepared-abc.pdbqt"
    _escribir_sidecar(
        monkeypatch,
        tmp_path,
        objeto,
        {
            "receptor_sha256": sha_otro,
            "backbone_gaps": [],
            "species_diff": {"state": "evaluado", "near_site": {"removed": [], "preserved": [], "protein_residues_removed": {}}},
        },
    )

    prep = cohort_ev.build_receptor_preparation_status(
        {"pdb_id": "7E2Y", "prepared_sha256": f"sha256:{sha_congelado}", "prepared_object": objeto}
    )
    assert prep["status"] == "no_disponible"
    assert prep["source"] == "hash_mismatch"
    assert prep["receptor_sha256_verified"] is False
    assert prep["flags"] == []

    ev = _evidencia_completa(pdb_id="7E2Y", prepared_sha256=f"sha256:{sha_congelado}")
    ev["receptor_preparation"] = prep
    _, textos_es, tablas_es, _, _ = _capturar_render(ev, idioma="es")
    _, textos_en, tablas_en, _, _ = _capturar_render(ev, idioma="en")
    assert dict(tablas_es[1][1:])["Preparación del receptor"] == "No disponible (el informe en disco corresponde a otro hash)"
    assert dict(tablas_en[1][1:])["Receptor preparation"] == "Not available (report on disk belongs to a different hash)"
    _assert_pdf_en_limpio(textos_en)


def test_receptor_preparation_lista_bloqueada_y_revision_en_pdf_es_en(monkeypatch, tmp_path):
    sha = hashlib.sha256(b"receptor_congelado").hexdigest()
    objeto = "targets/USR_PRED1/prepared-r7.pdbqt"
    rec = {"pdb_id": "USR_PRED1", "prepared_sha256": f"sha256:{sha}", "prepared_object": objeto}

    # 1) Lista (limpio).
    _escribir_sidecar(
        monkeypatch,
        tmp_path,
        objeto,
        {
            "receptor_sha256": sha,
            "recipe_hash": "r7-clean",
            "backbone_gaps": [],
            "truncated_sidechains": [],
            "species_diff": {
                "state": "evaluado",
                "near_site": {"margin_A": 6.0, "removed": [], "preserved": [], "protein_residues_removed": {}},
            },
        },
    )
    prep_ok = cohort_ev.build_receptor_preparation_status(rec)
    assert prep_ok["status"] == "lista"
    assert prep_ok["receptor_sha256_verified"] is True
    assert prep_ok["flags"] == []

    ev_ok = _evidencia_completa(pdb_id="USR_PRED1", prepared_sha256=f"sha256:{sha}")
    ev_ok["receptor_preparation"] = prep_ok
    _, _, tablas_es, _, _ = _capturar_render(ev_ok, idioma="es")
    _, textos_en, tablas_en, _, _ = _capturar_render(ev_ok, idioma="en")
    assert dict(tablas_es[1][1:])["Preparación del receptor"] == "Lista"
    assert dict(tablas_en[1][1:])["Receptor preparation"] == "Ready"
    _assert_pdf_en_limpio(textos_en)

    # 2) Bloqueada (hueco junto al sitio + metal ZN retirado junto al sitio).
    _escribir_sidecar(
        monkeypatch,
        tmp_path,
        objeto,
        {
            "receptor_sha256": sha,
            "backbone_gaps": [{"chain": "A", "after": "VAL100", "before": "GLU110", "site_critical": True}],
            "species_diff": {
                "state": "evaluado",
                "near_site": {
                    "margin_A": 6.0,
                    "removed": [{"category": "metal", "name": "ZN", "chain": "A", "residue_number": "401"}],
                    "preserved": [],
                    "protein_residues_removed": {},
                },
            },
        },
    )
    prep_blk = cohort_ev.build_receptor_preparation_status(rec)
    assert prep_blk["status"] == "bloqueada"
    assert {f["code"] for f in prep_blk["flags"]} == {"backbone_gaps_near_site", "metals_removed_near_site"}

    ev_blk = _evidencia_completa(pdb_id="USR_PRED1", prepared_sha256=f"sha256:{sha}")
    ev_blk["receptor_preparation"] = prep_blk
    _, _, tablas_es, _, _ = _capturar_render(ev_blk, idioma="es")
    _, textos_en, tablas_en, _, _ = _capturar_render(ev_blk, idioma="en")
    val_es = dict(tablas_es[1][1:])["Preparación del receptor"]
    val_en = dict(tablas_en[1][1:])["Receptor preparation"]
    assert val_es.startswith("Bloqueada (")
    assert "1 hueco(s) junto al sitio" in val_es and "metales retirados junto al sitio: ZN" in val_es
    assert val_en.startswith("Blocked (")
    assert "1 gap(s) near site" in val_en and "metals removed near site: ZN" in val_en
    _assert_pdf_en_limpio(textos_en)

    # 3) Requiere revisión (aguas retiradas, pLDDT < 70 en sitio, Boltz-2 declarado, modo respetar).
    _escribir_sidecar(
        monkeypatch,
        tmp_path,
        objeto,
        {
            "receptor_sha256": sha,
            "modo_de_preparacion": "respetar",
            "backbone_gaps": [],
            "species_diff": {
                "state": "evaluado",
                "near_site": {
                    "margin_A": 6.0,
                    "removed": [{"category": "water", "name": "HOH", "chain": "A", "residue_number": "501"}],
                    "preserved": [{"category": "metal", "name": "MG", "chain": "A", "residue_number": "502"}],
                    "protein_residues_removed": {},
                },
            },
            "prediccion": {
                "es_predicha": True,
                "fuente": "boltz2",
                "declaracion": {"usada": True, "fuente": "boltz2"},
                "sitio": {"con_plddt": 12, "minimo": 58.2, "media": 76.4, "n_bajo_70": 3},
            },
        },
    )
    prep_rev = cohort_ev.build_receptor_preparation_status(rec)
    assert prep_rev["status"] == "requiere_revision"
    assert prep_rev["preparation_mode"] == "respetar"
    assert {f["code"] for f in prep_rev["flags"]} == {
        "metals_preserved_near_site",
        "waters_removed_near_site",
        "low_plddt_near_site",
    }

    ev_rev = _evidencia_completa(pdb_id="USR_PRED1", prepared_sha256=f"sha256:{sha}")
    ev_rev["receptor_preparation"] = prep_rev
    _, _, tablas_es, _, _ = _capturar_render(ev_rev, idioma="es")
    _, textos_en, tablas_en, _, _ = _capturar_render(ev_rev, idioma="en")
    rev_es = dict(tablas_es[1][1:])["Preparación del receptor"]
    rev_en = dict(tablas_en[1][1:])["Receptor preparation"]
    assert rev_es.startswith("Requiere revisión (")
    assert "3 residuo(s) del sitio con pLDDT < 70" in rev_es
    assert "fuente declarada: Boltz-2" in rev_es
    assert rev_en.startswith("Requires review (")
    assert "3 site residue(s) with pLDDT < 70" in rev_en
    assert "declared source: Boltz-2" in rev_en
    _assert_pdf_en_limpio(textos_en)

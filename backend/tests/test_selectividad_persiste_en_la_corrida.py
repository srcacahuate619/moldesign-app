"""La selectividad calculada tras el docking sobrevive al reabrir la corrida.

Defecto que fija (EV-01, 2026-12-21): `merge_selectivity_for_task`, `run_selectivity`
y `run_selectivity_stream` actualizaban sólo la proyección `evaluation_results` y
nunca anexaban un addendum `"selectivity"` a `EvaluationRunAddendumORM`. Como
`GET /evaluation/result/{id}?task_id=` materializa el snapshot congelado más sus
addenda, las anti-dianas acopladas y guardadas desaparecían al recargar el caso.
"""

import pytest
from sqlalchemy import select

from core.models import EvaluationResultORM, EvaluationRunAddendumORM
from db.repository import Repository
from tests import test_sqlite_roundtrip as fixtures
from tests.test_sqlite_roundtrip import _seed_user_target_molecule

engine = fixtures.engine
session_factory = fixtures.session_factory


async def _corrida_sin_selectividad(db, task_id="run-sel-1"):
    _, _, molecule = await _seed_user_target_molecule(db)
    db.add(EvaluationResultORM(molecule_id=molecule.id, task_id=task_id))
    await db.flush()
    repo = Repository(db)
    run = await repo.snapshot_evaluation_run(molecule.id, task_id)
    return repo, molecule.id, run


@pytest.mark.asyncio
async def test_s01_merge_selectivity_persiste_en_el_snapshot_al_reabrir(session_factory):
    async with session_factory() as db:
        repo, molecule_id, run = await _corrida_sin_selectividad(db)
        assert not (await repo.materialize_run_snapshot(run)).get("selectivity_ran")

        fusionados = await repo.merge_selectivity_for_task(
            molecule_id,
            "run-sel-1",
            [{"pdb_id": "5VA1", "name": "hERG", "affinity": -6.2, "status": "ok"}],
            selectivity_ratio=None,
            selectivity_delta_delta_g=3.5,
            selectivity_ran=True,
            selectivity_verdict="Margen amplio en este panel",
        )

        assert fusionados is not None
        assert len(fusionados) == 1

        reabierta = await repo.materialize_run_snapshot(run)
        assert reabierta["selectivity_ran"] is True
        assert reabierta["selectivity_delta_delta_g"] == 3.5
        assert reabierta["selectivity_verdict"] == "Margen amplio en este panel"
        assert len(reabierta["anti_target_results"]) == 1
        assert reabierta["anti_target_results"][0]["pdb_id"] == "5VA1"
        assert reabierta["anti_target_results"][0]["affinity"] == -6.2


@pytest.mark.asyncio
async def test_s02_fusion_incremental_de_varias_antidianas_sobrevive_en_snapshot(session_factory):
    async with session_factory() as db:
        repo, molecule_id, run = await _corrida_sin_selectividad(db)

        await repo.merge_selectivity_for_task(
            molecule_id,
            "run-sel-1",
            [{"pdb_id": "5VA1", "affinity": -6.2, "status": "ok"}],
            selectivity_ran=True,
        )
        await repo.merge_selectivity_for_task(
            molecule_id,
            "run-sel-1",
            [{"pdb_id": "4NY4", "affinity": -7.8, "status": "ok"}],
            selectivity_delta_delta_g=1.9,
            selectivity_ran=True,
            selectivity_verdict="Revisar margen",
        )
        # Varias escrituras consecutivas dentro del mismo segundo no pueden reordenarse por UUID.
        for idx in range(1, 6):
            await repo.merge_selectivity_for_task(
                molecule_id,
                "run-sel-1",
                [{"pdb_id": f"T{idx:03d}", "affinity": -5.0 - idx * 0.1, "status": "ok"}],
                selectivity_delta_delta_g=1.9,
                selectivity_ran=True,
                selectivity_verdict="Revisar margen",
            )

        reabierta = await repo.materialize_run_snapshot(run)
        pdbs = {entry["pdb_id"]: entry["affinity"] for entry in reabierta["anti_target_results"]}
        assert pdbs["5VA1"] == -6.2
        assert pdbs["4NY4"] == -7.8
        assert len(pdbs) == 7
        assert reabierta["selectivity_delta_delta_g"] == 1.9
        assert reabierta["selectivity_verdict"] == "Revisar margen"


@pytest.mark.asyncio
async def test_s03_el_snapshot_base_sigue_inmutable_y_otra_corrida_no_hereda(session_factory):
    from services.docking.projection_lifecycle import begin_evaluation_projection

    async with session_factory() as db:
        repo, molecule_id, run = await _corrida_sin_selectividad(db, "run-sel-1")
        base = dict(run.snapshot_json)

        await repo.guardar_selectividad_de_la_corrida(
            molecule_id,
            "run-sel-1",
            anti_target_results=[{"pdb_id": "5VA1", "affinity": -6.2, "status": "ok"}],
            selectivity_delta_delta_g=3.5,
            selectivity_ran=True,
            selectivity_verdict="Sin alerta",
        )

        assert run.snapshot_json == base
        addenda = (await db.execute(select(EvaluationRunAddendumORM).where(
            EvaluationRunAddendumORM.kind == "selectivity",
        ))).scalars().all()
        assert len(addenda) == 1

        await begin_evaluation_projection(repo, molecule_id, "run-sel-2")
        otra = await repo.snapshot_evaluation_run(molecule_id, "run-sel-2")
        assert not (await repo.materialize_run_snapshot(otra)).get("selectivity_ran")
        assert (await repo.materialize_run_snapshot(run))["selectivity_ran"] is True

"""
Fase 1 de estabilización y escalado de Batch (Cohortes).

Pruebas de aceptación para:
- Task 1.1 (`BATCH-AUD-01`, `BATCH-AUD-07`): pool fijo de consumidores con 5,000
  filas simuladas, concurrencia acotada por `workers`, inserción y cierre de
  duplicados/cancelaciones por lotes, omisión de `row_seeds` redundante.
- Task 1.2 (`BATCH-AUD-02` + migración v31): migración aditiva v30→v31 sobre DB
  existente; `GET /cohort-runs/{id}` sin leer `snapshot_json` en v31+ y con
  respaldo ligero de 3 columnas en filas históricas v30 (`task_id=None`).
- Task 1.4 (`BATCH-AUD-04`, `BATCH-AUD-14`): `run_auxiliary_scoring=False` en
  Cohortes (0 llamadas a `compute_quantum_score`/UMS/M5/`calculate_score_breakdown`),
  `compute_quantum_score` en `asyncio.to_thread` y aviso preservado en
  `docking.scientific_warnings` para Evaluación individual; cortocircuito de
  `_find_xtb()` antes de `AllChem.EmbedMolecule` y caché del resultado `None`.
- Task 1.5 (`BATCH-AUD-08`): `POST /preflight` no bloquea el event loop;
  `GET /cohorts` lee `summary_json` en v31+ sin tocar `preflight_snapshot_json`
  y cae al snapshot en cohortes históricas v30.
"""

from __future__ import annotations

import asyncio
import importlib
import json
import sqlite3
import sys
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import event as sa_event
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import core.database as db_mod
from api.dependencies import get_current_user_optional
from api.routers import evaluation_cohort_runs as runs_router_mod
from api.routers import evaluation_cohorts as cohorts_router_mod
from core.database import SCHEMA_VERSION, get_db
from core.models import (
    Base,
    CohortORM,
    CohortRunORM,
    CohortRunRowORM,
    DockingPose,
    DockingResult,
    EvaluationResultORM,
    EvaluationRunORM,
    MoleculeORM,
    PhysicochemicalProperties,
    TargetORM,
    UserORM,
)
from services.cohort import execution as ex
from services.cohort import repository as cohort_repo
from services.cohort import runs as run_repo
from tests.conftest import rdkit_available


def _install_wal_pragmas(engine) -> None:
    @sa_event.listens_for(engine.sync_engine, "connect")
    def _pragmas(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=60000")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()


@pytest_asyncio.fixture
async def sqlite_env(tmp_path: Path):
    """Engine SQLite real en disco con WAL y singleton de core.database inyectado."""
    await db_mod.reset_engine()
    db_path = tmp_path / "fase1.db"
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{db_path}",
        connect_args={"check_same_thread": False, "timeout": 60},
    )
    _install_wal_pragmas(engine)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    db_mod.set_engine(engine)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        yield SimpleNamespace(db_path=db_path, engine=engine, factory=factory)
    finally:
        await db_mod.reset_engine()
        await engine.dispose()


async def _seed_user_and_cohort(factory) -> tuple[UserORM, CohortORM]:
    async with factory() as db:
        user = UserORM(
            id=uuid.uuid4(),
            email=f"fase1-{uuid.uuid4().hex[:8]}@moldesign.local",
            username=f"fase1_{uuid.uuid4().hex[:8]}",
            hashed_password="x",
            is_active=True,
        )
        db.add(user)
        await db.flush()
        normalized_study = {
            "schema_version": 1,
            "name": "Cohorte Fase 1",
            "receptor": {"pdb_id": "7E2Y", "chain": "A"},
            "config": {
                "docking_engine": "vina",
                "exhaustiveness": 8,
                "num_poses": 5,
                "grid_center": [10.0, 11.0, 12.0],
                "grid_size": [20.0, 20.0, 20.0],
                "seed": 42,
            },
        }
        valid_summary = {
            "total_rows": 1,
            "eligible_rows": 1,
            "invalid_rows": 0,
            "unique_canonical_ligands": 1,
            "duplicate_rows": 0,
            "explicit_reference_controls": 0,
            "explicit_positive_controls": 0,
            "explicit_negative_controls": 0,
            "input_coverage": 1.0,
            "input_coverage_denominator": 1,
        }
        cohort = CohortORM(
            id=uuid.uuid4(),
            schema_version=1,
            name="Cohorte Fase 1",
            status="ready",
            cohort_fingerprint="sha256:" + "a" * 64,
            source_filename="lote.csv",
            source_content_type="text/csv",
            source_sha256="b" * 64,
            source_bytes=b"smiles\nCCO\n",
            source_size_bytes=11,
            normalized_study_json=normalized_study,
            preflight_snapshot_json={
                "schema_version": 1,
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "cohort_fingerprint": "sha256:" + "a" * 64,
                "normalized_study": normalized_study,
                "decision": "ready",
                "blockers": [],
                "warnings": [],
                "summary": valid_summary,
                "rows": [],
            },
            summary_json=valid_summary,
            provenance_json={
                "preflight_contract_version": 1,
                "fingerprint_contract": "cohort_preflight/v1",
                "created_at": datetime.now(timezone.utc).isoformat(),
            },
            user_id=user.id,
        )
        db.add(cohort)
        await db.commit()
        return user, cohort


def _dummy_config() -> ex.EffectiveConfig:
    return ex.EffectiveConfig(
        grid_center=(10.0, 11.0, 12.0),
        grid_size=(20.0, 20.0, 20.0),
        grid_origin="cohorte",
        docking_engine="vina",
        engine_version="AutoDock Vina v1.2.7",
        exhaustiveness=8,
        num_poses=5,
        seed=42,
        seed_origin="explicit",
        tautomero="canonico",
    )


def _dummy_receptor() -> ex.ReceptorProvenance:
    return ex.ReceptorProvenance(
        pdb_id="7E2Y",
        chain="A",
        prepared_sha256="sha256:" + "c" * 64,
        prepared_size_bytes=16,
        prepared_object="targets/7E2Y/prepared.pdbqt",
        source_sha256=None,
        catalog_target_id=None,
        prepared_bytes=b"ATOM      1  C  \n",
    )


# ── 1. Task 1.1: Pool fijo de consumidores con 5,000 filas ───────────


@pytest.mark.asyncio
async def test_execute_run_5000_filas_pool_fijo_sin_bloqueos(sqlite_env, monkeypatch):
    """BATCH-AUD-01 / 07: 5,000 filas (2,000 únicas + 3,000 duplicadas) con workers=4."""
    user, cohort = await _seed_user_and_cohort(sqlite_env.factory)
    n_unique = 2000
    n_dups = 3000
    total = n_unique + n_dups

    planned = [
        ex.PlannedRow(
            source_row_index=i,
            canonical_smiles=f"C{'C' * (i % 8)}O",
            source_name=f"mol-{i}",
            control_role="none",
            active_label=None,
            duplicate_of_row=None,
            reused_from_row=None,
        )
        for i in range(n_unique)
    ] + [
        ex.PlannedRow(
            source_row_index=n_unique + j,
            canonical_smiles=f"C{'C' * (j % 8)}O",
            source_name=f"dup-{j}",
            control_role="none",
            active_label=None,
            duplicate_of_row=j % n_unique,
            reused_from_row=j % n_unique,
        )
        for j in range(n_dups)
    ]

    async with sqlite_env.factory() as db:
        corrida = await run_repo.create_run(
            db,
            cohort=cohort,
            owner_id=user.id,
            config=_dummy_config(),
            receptor=_dummy_receptor(),
            planned=planned,
            snapshot_total_rows=total,
            fingerprint="sha256:" + "d" * 64,
        )
        await db.commit()
        run_id = corrida.id

    # En corridas grandes (>50 filas uniformes), `row_seeds` redundante se omite.
    assert "row_seeds" not in corrida.effective_config_json
    assert corrida.effective_config_json["seed"] == 42

    workers = 4
    cancel_in_flight = 0
    max_cancel_in_flight = 0
    eval_in_flight = 0
    max_eval_in_flight = 0
    orig_cancel = run_repo._cancel_requested

    async def _tracked_cancel(rid):
        nonlocal cancel_in_flight, max_cancel_in_flight
        cancel_in_flight += 1
        max_cancel_in_flight = max(max_cancel_in_flight, cancel_in_flight)
        try:
            await asyncio.sleep(0)
            return await orig_cancel(rid)
        finally:
            cancel_in_flight -= 1

    async def _fast_eval(*, canonical_smiles, molecule_name, receptor, config, user_id):
        nonlocal eval_in_flight, max_eval_in_flight
        eval_in_flight += 1
        max_eval_in_flight = max(max_eval_in_flight, eval_in_flight)
        try:
            await asyncio.sleep(0)
            return {
                "molecule_id": str(uuid.uuid4()),
                "evaluation_run_id": str(uuid.uuid4()),
                "task_id": f"task-{molecule_name}",
            }
        finally:
            eval_in_flight -= 1

    monkeypatch.setattr(run_repo, "_cancel_requested", _tracked_cancel)
    monkeypatch.setattr(ex, "_evaluate_one", _fast_eval)

    await run_repo.execute_run(run_id, workers=workers)

    assert max_cancel_in_flight <= workers
    assert max_eval_in_flight <= workers

    async with sqlite_env.factory() as db:
        final_run = await db.get(CohortRunORM, run_id)
        rows = await run_repo.list_rows(db, run_id)

    assert final_run.status == ex.RUN_COMPLETED
    assert final_run.completed_rows == total
    assert final_run.failed_rows == 0
    assert len(rows) == total

    executed = [r for r in rows if r.reused_from_row is None]
    reused = [r for r in rows if r.reused_from_row is not None]
    assert len(executed) == n_unique
    assert len(reused) == n_dups
    assert all(r.status == ex.ROW_COMPLETED and r.task_id == f"task-mol-{r.source_row_index}" for r in executed)
    assert all(
        r.status == ex.ROW_DUPLICATE_REUSED
        and r.task_id == f"task-mol-{r.reused_from_row}"
        for r in reused
    )


@pytest.mark.asyncio
async def test_execute_run_cancelacion_en_lote_no_inicia_filas_restantes(sqlite_env, monkeypatch):
    """Cancelar a mitad de una corrida marca las filas restantes en lotes sin ejecutarlas."""
    user, cohort = await _seed_user_and_cohort(sqlite_env.factory)
    planned = [
        ex.PlannedRow(
            source_row_index=i,
            canonical_smiles="CCO",
            source_name=f"mol-{i}",
            control_role="none",
            active_label=None,
            duplicate_of_row=None,
            reused_from_row=None,
        )
        for i in range(60)
    ]
    async with sqlite_env.factory() as db:
        corrida = await run_repo.create_run(
            db,
            cohort=cohort,
            owner_id=user.id,
            config=_dummy_config(),
            receptor=_dummy_receptor(),
            planned=planned,
            snapshot_total_rows=60,
            fingerprint="sha256:" + "e" * 64,
        )
        await db.commit()
        run_id = corrida.id

    evaluated_count = 0

    async def _eval_then_cancel(**kwargs):
        nonlocal evaluated_count
        evaluated_count += 1
        if evaluated_count == 2:
            await run_repo._set_run(run_id, cancel_requested=True)
        await asyncio.sleep(0.005)
        return {
            "molecule_id": str(uuid.uuid4()),
            "evaluation_run_id": str(uuid.uuid4()),
            "task_id": f"task-{evaluated_count}",
        }

    monkeypatch.setattr(ex, "_evaluate_one", _eval_then_cancel)
    await run_repo.execute_run(run_id, workers=2)

    async with sqlite_env.factory() as db:
        final_run = await db.get(CohortRunORM, run_id)
        rows = await run_repo.list_rows(db, run_id)

    assert final_run.status == ex.RUN_CANCELLED
    assert evaluated_count < 10
    cancelled = [r for r in rows if r.status == ex.ROW_CANCELLED]
    completed = [r for r in rows if r.status == ex.ROW_COMPLETED]
    assert len(completed) == evaluated_count
    assert len(completed) + len(cancelled) == 60
    assert all(r.error_code == ex.ERROR_CANCELADA for r in cancelled)


# ── 2. Task 1.2: Sondeo ligero sin snapshot_json + fallback v30 ──────


@pytest.mark.asyncio
async def test_get_cohort_run_no_lee_snapshot_json_en_v31_ni_en_fallback_v30(sqlite_env):
    """BATCH-AUD-02: GET /cohort-runs/{id} jamás selecciona `snapshot_json`."""
    user, cohort = await _seed_user_and_cohort(sqlite_env.factory)
    mol_id = uuid.uuid4()
    run_snap_id = uuid.uuid4()
    legacy_res_id = uuid.uuid4()

    async with sqlite_env.factory() as db:
        target = TargetORM(
            id=uuid.uuid4(),
            pdb_id="7E2Y",
            name="5-HT1A",
            chain="A",
            grid_center_x=10.0,
            grid_center_y=11.0,
            grid_center_z=12.0,
            grid_size_x=20.0,
            grid_size_y=20.0,
            grid_size_z=20.0,
        )
        db.add(target)
        await db.flush()
        db.add(
            MoleculeORM(
                id=mol_id,
                user_id=user.id,
                target_id=target.id,
                smiles="CCO",
                smiles_hash="f" * 64,
            )
        )
        await db.flush()
        db.add(
            EvaluationRunORM(
                id=run_snap_id,
                molecule_id=mol_id,
                task_id="task-v30-run",
                snapshot_json={"affinity_kcal": -7.2, "huge_blob": "X" * 50_000},
            )
        )
        db.add(
            EvaluationResultORM(
                id=legacy_res_id,
                molecule_id=mol_id,
                task_id="task-v10-res",
                affinity_kcal=-6.5,
            )
        )
        corrida = CohortRunORM(
            id=uuid.uuid4(),
            cohort_id=cohort.id,
            user_id=user.id,
            status=ex.RUN_COMPLETED,
            cohort_fingerprint=cohort.cohort_fingerprint,
            run_fingerprint="sha256:" + "1" * 64,
            effective_config_json=_dummy_config().as_dict(),
            receptor_provenance_json=_dummy_receptor().as_dict(),
            receptor_prepared_bytes=b"ATOM\n",
            total_rows=2,
            eligible_rows=2,
            completed_rows=2,
            failed_rows=0,
            not_evaluated_rows=0,
            cancel_requested=False,
        )
        db.add(corrida)
        await db.flush()
        row0 = CohortRunRowORM(
            id=uuid.uuid4(),
            run_id=corrida.id,
            source_row_index=0,
            canonical_smiles="CCO",
            control_role="none",
            status=ex.ROW_COMPLETED,
            molecule_id=mol_id,
            result_id=run_snap_id,
            task_id="task-v31-direct",
        )
        row1 = CohortRunRowORM(
            id=uuid.uuid4(),
            run_id=corrida.id,
            source_row_index=1,
            canonical_smiles="CCO",
            control_role="none",
            status=ex.ROW_DUPLICATE_REUSED,
            molecule_id=mol_id,
            result_id=run_snap_id,
            task_id="task-v31-direct",
            reused_from_row=0,
        )
        db.add_all([row0, row1])
        await db.commit()
        run_id = corrida.id
        row0_id, row1_id = row0.id, row1.id

    app = FastAPI()
    app.include_router(runs_router_mod.router, prefix="/evaluation")
    app.include_router(cohorts_router_mod.router, prefix="/evaluation")

    async def _db():
        async with sqlite_env.factory() as s:
            yield s

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user_optional] = lambda: user

    executed_sql: list[str] = []

    def _capture_sql(_conn, _cursor, statement, _params, _ctx, _many):
        executed_sql.append(statement)

    sa_event.listen(sqlite_env.engine.sync_engine, "before_cursor_execute", _capture_sql)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            # 1) Corrida v31: cero lecturas a evaluation_runs ni snapshot_json.
            executed_sql.clear()
            resp_v31 = await client.get(f"/evaluation/cohort-runs/{run_id}")
            assert resp_v31.status_code == 200, resp_v31.text
            body_v31 = resp_v31.json()
            assert [r["task_id"] for r in body_v31["rows"]] == [
                "task-v31-direct",
                "task-v31-direct",
            ]
            assert not any("snapshot_json" in sql for sql in executed_sql)
            assert not any("evaluation_runs" in sql for sql in executed_sql)

            # 2) Respaldo v30 (`task_id=None`): resuelve EvaluationRunORM y
            #    EvaluationResultORM en 3 columnas, SIN seleccionar `snapshot_json`.
            async with sqlite_env.factory() as db:
                r0 = await db.get(CohortRunRowORM, row0_id)
                r1 = await db.get(CohortRunRowORM, row1_id)
                r0.task_id = None
                r1.task_id = None
                r1.result_id = legacy_res_id
                await db.commit()

            executed_sql.clear()
            resp_v30 = await client.get(f"/evaluation/cohort-runs/{run_id}")
            assert resp_v30.status_code == 200, resp_v30.text
            body_v30 = resp_v30.json()
            assert [r["task_id"] for r in body_v30["rows"]] == [
                "task-v30-run",
                "task-v10-res",
            ]
            assert not any("snapshot_json" in sql for sql in executed_sql)

            # 3) Listado GET /evaluation/cohorts en v31: no selecciona preflight_snapshot_json.
            executed_sql.clear()
            resp_list = await client.get("/evaluation/cohorts")
            assert resp_list.status_code == 200, resp_list.text
            assert len(resp_list.json()) == 1
            assert resp_list.json()[0]["summary"]["total_rows"] == 1
            assert not any("preflight_snapshot_json" in sql for sql in executed_sql)

            # 4) Listado GET /evaluation/cohorts con cohorte histórica v30 (`summary_json=None`):
            #    resuelve el resumen desde `preflight_snapshot_json` sin fallar.
            async with sqlite_env.factory() as db:
                c_orm = await db.get(CohortORM, cohort.id)
                c_orm.summary_json = None
                await db.commit()

            resp_list_v30 = await client.get("/evaluation/cohorts")
            assert resp_list_v30.status_code == 200, resp_list_v30.text
            assert len(resp_list_v30.json()) == 1
            assert resp_list_v30.json()[0]["summary"]["total_rows"] == 1
    finally:
        sa_event.remove(sqlite_env.engine.sync_engine, "before_cursor_execute", _capture_sql)


# ── 3. Migración aditiva v30 → v31 sobre DB existente ────────────────


@pytest.mark.asyncio
async def test_migracion_v30_a_v31_es_aditiva_e_idempotente(tmp_path: Path, monkeypatch):
    """Una DB SQLite v30 sin `summary_json` ni `task_id` migra al esquema vigente sin perder datos."""
    assert SCHEMA_VERSION >= 31
    await db_mod.reset_engine()
    monkeypatch.setenv("LOCAL_DATA_DIR", str(tmp_path))
    from core.config import get_settings
    get_settings.cache_clear()

    db_path = tmp_path / "moldesign_local.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "CREATE TABLE schema_meta (schema_version INTEGER NOT NULL, applied_at TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO schema_meta (schema_version, applied_at) VALUES (30, '2026-11-01T00:00:00Z')"
        )
        conn.execute("CREATE TABLE users (id TEXT PRIMARY KEY)")
        conn.execute(
            "CREATE TABLE cohorts ("
            "id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, name TEXT NOT NULL, "
            "status TEXT NOT NULL, cohort_fingerprint TEXT NOT NULL, "
            "source_filename TEXT NOT NULL, source_content_type TEXT, "
            "source_sha256 TEXT NOT NULL, source_bytes BLOB NOT NULL, "
            "source_size_bytes INTEGER NOT NULL, normalized_study_json TEXT NOT NULL, "
            "preflight_snapshot_json TEXT NOT NULL, provenance_json TEXT NOT NULL, "
            "user_id TEXT NOT NULL, created_at TEXT)"
        )
        conn.execute(
            "CREATE TABLE cohort_runs ("
            "id TEXT PRIMARY KEY, cohort_id TEXT NOT NULL, user_id TEXT NOT NULL, "
            "status TEXT NOT NULL, cohort_fingerprint TEXT NOT NULL, "
            "run_fingerprint TEXT NOT NULL, effective_config_json TEXT NOT NULL, "
            "receptor_provenance_json TEXT NOT NULL, receptor_prepared_bytes BLOB, "
            "total_rows INTEGER NOT NULL, eligible_rows INTEGER NOT NULL, "
            "completed_rows INTEGER NOT NULL, failed_rows INTEGER NOT NULL, "
            "not_evaluated_rows INTEGER NOT NULL, cancel_requested INTEGER NOT NULL, "
            "created_at TEXT, started_at TEXT, finished_at TEXT, last_error TEXT)"
        )
        conn.execute(
            "CREATE TABLE cohort_run_rows ("
            "id TEXT PRIMARY KEY, run_id TEXT NOT NULL, source_row_index INTEGER NOT NULL, "
            "canonical_smiles TEXT NOT NULL, source_name TEXT, control_role TEXT NOT NULL, "
            "active_label INTEGER, duplicate_of_row INTEGER, status TEXT NOT NULL, "
            "molecule_id TEXT, result_id TEXT, reused_from_row INTEGER, "
            "error_code TEXT, error_detail TEXT, started_at TEXT, finished_at TEXT)"
        )
        conn.execute("INSERT INTO users (id) VALUES ('u-v30')")
        conn.execute(
            "INSERT INTO cohorts VALUES ("
            "'c-v30', 1, 'Cohorte v30', 'ready', 'sha256:aaa', 'f.csv', 'text/csv', "
            "'bbb', X'41', 1, '{}', '{}', '{}', 'u-v30', '2026-11-01T00:00:00Z')"
        )
        conn.execute(
            "INSERT INTO cohort_runs VALUES ("
            "'r-v30', 'c-v30', 'u-v30', 'completed', 'sha256:aaa', 'sha256:bbb', "
            "'{}', '{}', X'41', 1, 1, 1, 0, 0, 0, '2026-11-01T00:00:00Z', NULL, NULL, NULL)"
        )
        conn.execute(
            "INSERT INTO cohort_run_rows VALUES ("
            "'row-v30', 'r-v30', 0, 'CCO', 'etanol', 'none', NULL, NULL, 'completed', "
            "'m-1', 'res-1', NULL, NULL, NULL, NULL, NULL)"
        )

    try:
        await db_mod.create_all_tables()
        # Idempotencia: segunda llamada sin errores ni pérdida de datos.
        await db_mod.create_all_tables()
    finally:
        await db_mod.reset_engine()
        get_settings.cache_clear()

    with sqlite3.connect(db_path) as conn:
        cohort_cols = {r[1] for r in conn.execute("PRAGMA table_info(cohorts)")}
        row_cols = {r[1] for r in conn.execute("PRAGMA table_info(cohort_run_rows)")}
        version = conn.execute("SELECT schema_version FROM schema_meta LIMIT 1").fetchone()[0]
        cohort_rec = conn.execute("SELECT name, summary_json FROM cohorts WHERE id='c-v30'").fetchone()
        row_rec = conn.execute("SELECT canonical_smiles, task_id FROM cohort_run_rows WHERE id='row-v30'").fetchone()

    assert "summary_json" in cohort_cols
    assert "task_id" in row_cols
    assert version == SCHEMA_VERSION
    assert cohort_rec == ("Cohorte v30", None)
    assert row_rec == ("CCO", None)


# ── 4. Task 1.5: POST /preflight no bloquea el event loop ────────────


@rdkit_available
@pytest.mark.asyncio
async def test_post_preflight_no_bloquea_el_event_loop(sqlite_env, monkeypatch):
    """BATCH-AUD-08: `read_cohort_file` y `build_cohort_preflight` corren en `asyncio.to_thread`."""
    user, _ = await _seed_user_and_cohort(sqlite_env.factory)
    orig_preflight = cohorts_router_mod.build_cohort_preflight

    def _slow_preflight(*args, **kwargs):
        time.sleep(0.18)
        return orig_preflight(*args, **kwargs)

    monkeypatch.setattr(cohorts_router_mod, "build_cohort_preflight", _slow_preflight)

    app = FastAPI()
    app.include_router(cohorts_router_mod.router, prefix="/evaluation")

    async def _db():
        async with sqlite_env.factory() as s:
            yield s

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user_optional] = lambda: user

    study = {
        "schema_version": 1,
        "name": "No bloqueante",
        "receptor": {"pdb_id": "7E2Y", "chain": "A"},
        "config": {
            "docking_engine": "vina",
            "exhaustiveness": 8,
            "num_poses": 5,
            "grid_center": [10.0, 11.0, 12.0],
            "grid_size": [20.0, 20.0, 20.0],
            "seed": 42,
        },
    }
    csv_payload = b"name,smiles\naspirina,CC(=O)Oc1ccccc1C(=O)O\n"

    ticks = 0
    stop_event = asyncio.Event()

    async def _heartbeat():
        nonlocal ticks
        while not stop_event.is_set():
            await asyncio.sleep(0.015)
            ticks += 1

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        hb = asyncio.create_task(_heartbeat())
        try:
            resp = await client.post(
                "/evaluation/cohorts/preflight",
                files={"file": ("lote.csv", csv_payload, "text/csv")},
                data={"study": json.dumps(study)},
            )
        finally:
            stop_event.set()
            await hb

    assert resp.status_code == 200, resp.text
    assert resp.json()["decision"] == "ready"
    # Si el endpoint hubiera bloqueado el event loop 180 ms, `ticks` sería 0 o 1.
    assert ticks >= 5, f"Event loop bloqueado durante POST /preflight (solo {ticks} ticks)"


# ── 5. Task 1.4 & BATCH-AUD-14: Quantum short-circuit & runner flag ──


def test_compute_quantum_features_cortocircuita_antes_de_embed_y_cachea_none(monkeypatch):
    """BATCH-AUD-04: sin xTB, cero llamadas a `AllChem.EmbedMolecule` y caché de `None`."""
    scripts_dir = str(Path(__file__).resolve().parents[2] / "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    quantum = importlib.import_module("compute_quantum_features")

    # Reset caches to test None caching cleanly
    monkeypatch.setattr(quantum, "_XTB_BINARY", quantum._UNCHECKED)
    monkeypatch.setattr(quantum, "_XTB_HOME_BY_BIN", {})
    monkeypatch.setattr(quantum, "PROJECT_ROOT", Path("/ruta-inexistente-fase1"))

    import shutil
    which_calls = 0

    def _no_which(_name):
        nonlocal which_calls
        which_calls += 1
        return None

    monkeypatch.setattr(shutil, "which", _no_which)

    # Verificar que _find_xtb cachea el None (una sola consulta a shutil.which).
    assert quantum._find_xtb() is None
    assert quantum._find_xtb() is None
    assert which_calls == 1

    embed_calls = 0

    def _forbidden_embed(*_a, **_k):
        nonlocal embed_calls
        embed_calls += 1
        raise AssertionError("AllChem.EmbedMolecule no debe ejecutarse sin xTB")

    monkeypatch.setattr(quantum.AllChem, "EmbedMolecule", _forbidden_embed)

    assert quantum.compute_xtb_features("c1ccccc1") == {}
    assert quantum._compute_quantum_score_original("c1ccccc1") is None
    assert embed_calls == 0


@pytest.mark.asyncio
async def test_cohort_evaluate_one_pasa_run_auxiliary_scoring_false(monkeypatch):
    """Cohortes siempre invocan `run_pipeline(..., run_auxiliary_scoring=False)`."""
    captured = {}

    async def _fake_pipeline(**kwargs):
        captured.update(kwargs)
        return {"molecule_id": str(uuid.uuid4()), "task_id": kwargs["task_id"]}

    monkeypatch.setattr("services.pipeline.runner.run_pipeline", _fake_pipeline)
    await ex._evaluate_one(
        canonical_smiles="CCO",
        molecule_name="etanol",
        receptor=_dummy_receptor(),
        config=_dummy_config(),
        user_id=str(uuid.uuid4()),
    )
    assert captured["run_auxiliary_scoring"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("run_auxiliary_scoring", [False, True])
async def test_runner_auxiliary_scoring_flag_y_batch_aud_14(monkeypatch, run_auxiliary_scoring):
    """
    - `run_auxiliary_scoring=False`: no llama a quantum, UMS, M5 ni breakdown.
    - `run_auxiliary_scoring=True`: llama a quantum en thread y preserva el aviso
      de BATCH-AUD-14 dentro de `docking.scientific_warnings`.
    """
    from services.docking import queue_handler
    from services.pipeline import runner

    scripts_dir = str(Path(__file__).resolve().parents[2] / "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    quantum = importlib.import_module("compute_quantum_features")

    mol_id = uuid.uuid4()
    eval_res_id = uuid.uuid4()
    eval_run_id = uuid.uuid4()

    diana = SimpleNamespace(
        id=uuid.uuid4(),
        pdb_id="7E2Y",
        name="5-HT1A",
        chain="A",
        structural_family="GPCR",
        is_hot=False,
        grid_center_x=10.0,
        grid_center_y=11.0,
        grid_center_z=12.0,
        grid_size_x=20.0,
        grid_size_y=20.0,
        grid_size_z=20.0,
        hotspots=[],
        hotspots_source=None,
        cofactors_whitelist=[],
        site_chains=None,
        affinity_threshold=-7.0,
        specificity_floor=0.5,
        spearman_rho=None,
    )

    props = PhysicochemicalProperties(
        molecular_weight=46.07,
        log_p=-0.1,
        tpsa=20.23,
        hbd=1,
        hba=1,
        rotatable_bonds=0,
        heavy_atom_count=3,
        ring_count=0,
        qed=0.41,
        sa_score=1.0,
        lipinski_pass=True,
        veber_pass=True,
    )
    docking = DockingResult(
        best_affinity=-5.5,
        poses=[DockingPose(rank=1, affinity=-5.5, rmsd_lb=0.0, rmsd_ub=0.0)],
        engine_efectivo="vina",
        exhaustiveness_efectiva=8,
        num_poses_solicitadas=5,
        vina_random_seed=42,
    )

    @asynccontextmanager
    async def _fake_session():
        yield object()

    async def _fake_target(_repo, _db, _pdb_id):
        return diana

    async def _fake_mol(**kwargs):
        return mol_id, kwargs["smiles"], "a" * 64

    async def _noop(*_a, **_k):
        return None

    def _fake_props(_smiles, **_kw):
        return props

    async def _fake_conf(_smiles, _params):
        return {
            "smiles_hash": "a" * 64,
            "sdf_path": "fake.sdf",
            "pdbqt": "ATOM\n",
            "estado_del_ligando": None,
        }

    async def _fake_vina(**_kw):
        return docking

    persisted: dict = {}

    async def _fake_upsert(*_a, **kwargs):
        persisted.update(kwargs)
        return eval_run_id

    async def _fake_get_res(_mol_id):
        return SimpleNamespace(id=eval_res_id)

    async def _fake_struct_ev(**_kw):
        return {"stage_status": "not_evaluated"}

    def _fake_pose_sel(**_kw):
        return {"status": "unavailable"}

    calls = {"quantum": 0, "breakdown": 0, "m5": 0}
    quantum_threads: list[str] = []

    def _spy_quantum(_smiles):
        import threading
        calls["quantum"] += 1
        quantum_threads.append(threading.current_thread().name)
        return None

    orig_breakdown = runner.calculate_score_breakdown

    def _spy_breakdown(*args, **kwargs):
        calls["breakdown"] += 1
        return orig_breakdown(*args, **kwargs)

    from services.pipeline.protocols.m5 import ejecucion as m5_mod

    def _spy_m5(*_a, **_k):
        calls["m5"] += 1
        return None

    monkeypatch.setattr(runner, "get_db_session", _fake_session)
    monkeypatch.setattr(runner, "Repository", lambda _db: object())
    monkeypatch.setattr(runner, "resolve_execution_target", _fake_target)
    monkeypatch.setattr(runner, "_quick_get_or_create_molecule", _fake_mol)
    monkeypatch.setattr(runner, "commit_with_retry", _noop)
    monkeypatch.setattr(runner, "_run_mini_tx", _noop)
    monkeypatch.setattr(runner, "_quick_set_molecule_status", _noop)
    monkeypatch.setattr(runner, "_quick_upsert_evaluation_result", _fake_upsert)
    monkeypatch.setattr(runner, "_quick_get_evaluation_result", _fake_get_res)
    monkeypatch.setattr(runner, "calculate_properties", _fake_props)
    monkeypatch.setattr(runner, "_generar_conformaciones", _fake_conf)
    monkeypatch.setattr(runner, "run_vina_docking", _fake_vina)
    monkeypatch.setattr(runner, "calculate_score_breakdown", _spy_breakdown)
    monkeypatch.setattr(m5_mod, "ejecutar", _spy_m5)
    monkeypatch.setattr(quantum, "compute_quantum_score", _spy_quantum)
    monkeypatch.setattr(queue_handler, "register_job_molecule", lambda *_a: None)
    monkeypatch.setattr(
        "services.chemistry.structural_evidence.construir_evidencia_aislada",
        _fake_struct_ev,
    )
    monkeypatch.setattr(
        "services.chemistry.pose_selection.build_pose_selection_for_run",
        _fake_pose_sel,
    )

    out = await runner.run_pipeline(
        task_id=f"task-aux-{run_auxiliary_scoring}",
        smiles="CCO",
        target_pdb_id="7E2Y",
        user_id=str(uuid.uuid4()),
        enabled_stages=list(ex.COHORT_RUN_STAGES),
        stage_params={
            "properties": {"run_admet_ai": False},
            "conformer": {"conformers": 1, "tautomero": "canonico"},
            "docking": {"exhaustiveness": 8, "num_poses": 5, "seed": 42},
        },
        stage_order=list(ex.COHORT_RUN_STAGES),
        required_stage_ids=set(ex.COHORT_RUN_STAGES),
        prepared_receptor_bytes=b"ATOM\n",
        run_auxiliary_scoring=run_auxiliary_scoring,
    )

    assert out["best_affinity"] == -5.5
    assert out["evaluation_run_id"] == str(eval_run_id)
    assert persisted["structural_evidence"] == {"stage_status": "not_evaluated"}
    assert persisted["pose_selection"] == {"status": "unavailable"}

    warning_text = "Índice cuántico y UMS histórico no evaluados: faltan descriptores xTB verificables."
    persisted_warnings = persisted["docking"].scientific_warnings

    if run_auxiliary_scoring:
        assert calls["quantum"] == 1
        assert calls["breakdown"] == 1
        assert calls["m5"] == 1
        assert out["total_score"] is not None
        # BATCH-AUD-04: corrió en hilo trabajador (`asyncio.to_thread`), no MainThread.
        assert quantum_threads and quantum_threads[0] != "MainThread"
        # BATCH-AUD-14: el aviso llega realmente a `docking.scientific_warnings`.
        assert warning_text in persisted_warnings
    else:
        assert calls["quantum"] == 0
        assert calls["breakdown"] == 0
        assert calls["m5"] == 0
        assert out["total_score"] is None
        assert warning_text not in persisted_warnings

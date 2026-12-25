"""Contrato del lifecycle SQLite para que las suites no hereden la DB desktop."""
from __future__ import annotations

from pathlib import Path
import json
import sqlite3
from types import SimpleNamespace

import pytest
from sqlalchemy.ext.asyncio import create_async_engine

import core.database as db_mod


@pytest.mark.asyncio
async def test_reset_engine_disposes_injected_engine_and_clears_singletons(tmp_path):
    await db_mod.reset_engine()
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'isolated.db'}")
    db_mod.set_engine(engine)

    assert db_mod.get_engine() is engine
    assert db_mod.get_session_factory().kw["bind"] is engine

    await db_mod.reset_engine()

    assert db_mod._engine is None
    assert db_mod._session_factory is None


def test_test_mode_rejects_persistent_desktop_database(monkeypatch):
    monkeypatch.setenv("MOLDESIGN_TESTING", "1")
    monkeypatch.setattr(
        db_mod,
        "get_settings",
        lambda: SimpleNamespace(
            local_data_dir=str(Path.home() / "MolDesign" / "data"),
            db_echo_sql=False,
        ),
    )

    with pytest.raises(RuntimeError, match="persistent desktop database"):
        db_mod._create_engine()


def test_schema_v3_backfills_legacy_dispatcher_task_id(tmp_path):
    """Una DB v2 conserva los jobs al migrar al nombre local ``task_id``."""
    db_path = tmp_path / "legacy-v2.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "CREATE TABLE evaluation_results (id TEXT, celery_task_id TEXT)"
        )
        conn.execute(
            "INSERT INTO evaluation_results (id, celery_task_id) VALUES (?, ?)",
            ("result-1", "desktop-job-1"),
        )

    db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        row = conn.execute(
            "SELECT task_id, celery_task_id FROM evaluation_results WHERE id = ?",
            ("result-1",),
        ).fetchone()

    assert row == ("desktop-job-1", "desktop-job-1")


def test_schema_v12_adds_terminal_state_and_backfills_old_run_snapshots(tmp_path):
    """Los snapshots v11 eran éxitos; v12 los conserva sin estado ambiguo."""
    db_path = tmp_path / "legacy-v11.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "CREATE TABLE evaluation_runs ("
            "id TEXT, task_id TEXT, molecule_id TEXT, "
            "projected_result_id TEXT, snapshot_json TEXT, created_at TEXT)"
        )
        conn.execute(
            "INSERT INTO evaluation_runs "
            "(id, task_id, molecule_id, projected_result_id, snapshot_json) "
            "VALUES (?, ?, ?, ?, ?)",
            ("run-1", "task-1", "mol-1", "result-1", "{}"),
        )

    db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        columns = {
            row[1] for row in conn.execute("PRAGMA table_info(evaluation_runs)")
        }
        terminal = conn.execute(
            "SELECT status, error_message FROM evaluation_runs WHERE id = ?",
            ("run-1",),
        ).fetchone()

    assert {"status", "error_message"}.issubset(columns)
    assert terminal == ("SUCCESS", None)


def test_schema_v13_adds_versioned_preparation_metadata_to_targets(tmp_path):
    db_path = tmp_path / "legacy-v12-targets.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE targets (id TEXT, pdb_id TEXT)")

    db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(targets)")}

    assert {
        "preparation_parent_id",
        "receptor_source_sha256",
        "prepared_receptor_sha256",
        "preparation_fingerprint",
        "preparation_recipe",
        "preparation_toolchain",
    }.issubset(columns)


def _create_legacy_target_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE TABLE targets ("
        "id TEXT, pdb_id TEXT, chain TEXT, "
        "grid_center_x REAL, grid_center_y REAL, grid_center_z REAL, "
        "grid_size_x REAL, grid_size_y REAL, grid_size_z REAL, hotspots TEXT)"
    )


def test_known_7e2y_legacy_signature_is_repaired(tmp_path):
    db_path = tmp_path / "legacy-7e2y.db"
    with sqlite3.connect(db_path) as conn:
        _create_legacy_target_table(conn)
        conn.execute(
            "INSERT INTO targets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("t1", "7E2Y", "A", 84.25, 106.49, 89.97, 45.0, 45.0, 45.0, "[]"),
        )

    db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        row = conn.execute(
            "SELECT chain, grid_center_x, grid_center_y, grid_center_z, "
            "grid_size_x, hotspots FROM targets WHERE pdb_id = '7E2Y'"
        ).fetchone()

    assert row[:5] == ("R", 103.03, 114.79, 108.36, 25.0)
    assert [item["name"] for item in json.loads(row[5])] == [
        "R:MET97", "R:ASP116", "R:VAL117", "R:SER190", "R:PHE361",
    ]


def test_7e2y_user_configuration_is_not_overwritten(tmp_path):
    db_path = tmp_path / "custom-7e2y.db"
    with sqlite3.connect(db_path) as conn:
        _create_legacy_target_table(conn)
        conn.execute(
            "INSERT INTO targets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("t1", "7E2Y", "A", 1.0, 2.0, 3.0, 20.0, 20.0, 20.0, "[]"),
        )

    db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        row = conn.execute(
            "SELECT chain, grid_center_x, grid_center_y, grid_center_z FROM targets"
        ).fetchone()

    assert row == ("A", 1.0, 2.0, 3.0)


def test_corrupt_sqlite_migration_fails_closed_without_replacing_the_file(tmp_path):
    db_path = tmp_path / "corrupt.db"
    original = b"this is not sqlite"
    db_path.write_bytes(original)

    with pytest.raises(RuntimeError, match="no se actualizará"):
        db_mod._migrate_sqlite_db(db_path)

    assert db_path.read_bytes() == original


@pytest.mark.asyncio
async def test_startup_never_stamps_schema_after_a_failed_migration(tmp_path, monkeypatch):
    db_path = tmp_path / "moldesign_local.db"
    db_path.touch()
    monkeypatch.setattr(
        db_mod,
        "get_settings",
        lambda: SimpleNamespace(local_data_dir=str(tmp_path), db_echo_sql=False),
    )
    monkeypatch.setattr(
        db_mod,
        "_migrate_sqlite_db",
        lambda _path: (_ for _ in ()).throw(RuntimeError("migration failed")),
    )
    engine_requested = False

    def _unexpected_engine():
        nonlocal engine_requested
        engine_requested = True
        raise AssertionError("no debe abrir el engine después de fallar la migración")

    monkeypatch.setattr(db_mod, "get_engine", _unexpected_engine)

    with pytest.raises(RuntimeError, match="migration failed"):
        await db_mod.create_all_tables()

    assert engine_requested is False


def test_migration_creates_readable_pre_migration_backup_and_rotates(tmp_path):
    """BD-1: antes de alterar el esquema se crea un respaldo SQLite íntegro y rotado."""
    db_path = tmp_path / "legacy-backup.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE evaluation_results (id TEXT, celery_task_id TEXT)")
        conn.execute("INSERT INTO evaluation_results VALUES ('r1', 'job-1')")

    # Pre-poblar 4 backups antiguos para comprobar rotación a máximo 3.
    for i in range(4):
        stale = tmp_path / f"{db_path.name}.pre-v0-to-v31-2026010{i}T000000Z.bak"
        stale.write_bytes(b"old")

    db_mod._migrate_sqlite_db(db_path)

    backups = sorted(tmp_path.glob(f"{db_path.name}.pre-*.bak"))
    assert len(backups) == db_mod._MIGRATION_BACKUP_KEEP
    newest = max(backups, key=lambda p: (p.stat().st_mtime, p.name))
    with sqlite3.connect(newest) as bconn:
        cols = {row[1] for row in bconn.execute("PRAGMA table_info(evaluation_results)")}
        rows = bconn.execute("SELECT id, celery_task_id FROM evaluation_results").fetchall()
    assert "task_id" not in cols
    assert rows == [("r1", "job-1")]


def test_migration_rolls_back_alter_table_atomically_on_mid_migration_failure(tmp_path):
    """BD-1: con isolation_level=None + BEGIN IMMEDIATE un fallo revierte también el ALTER TABLE."""
    db_path = tmp_path / "atomic-rollback.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE evaluation_results (id TEXT, celery_task_id TEXT)")
        conn.execute("INSERT INTO evaluation_results VALUES ('r1', 'job-1')")
        # Un trigger que dispara durante el backfill posterior al ALTER TABLE.
        conn.execute(
            "CREATE TRIGGER fail_backfill BEFORE UPDATE ON evaluation_results "
            "BEGIN SELECT RAISE(ABORT, 'fallo simulado en backfill'); END;"
        )

    with pytest.raises(RuntimeError, match="No se pudo migrar"):
        db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(evaluation_results)")}
        steps_table = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='migration_steps'"
        ).fetchone()
    # El ALTER TABLE de task_id también se revirtió por completo.
    assert "task_id" not in cols
    assert steps_table is None


def test_v29_recovers_if_column_existed_from_interrupted_v28_and_stays_idempotent(tmp_path):
    """BD-1: si v28 tenía `saved_at` sin `migration_steps`, el relleno se ejecuta y se sella."""
    from tests.test_moldex_guarda_corridas import _base_v28

    db_path = tmp_path / "interrupted-v28.db"
    _base_v28(db_path)
    # Simula un fallo previo al parche: ALTER TABLE dejó las columnas pero schema_version sigue en 28.
    with sqlite3.connect(db_path) as conn:
        conn.execute("ALTER TABLE evaluation_runs ADD COLUMN saved_at TEXT DEFAULT NULL")
        conn.execute("ALTER TABLE evaluation_runs ADD COLUMN saved_name TEXT DEFAULT NULL")
        conn.execute("CREATE TABLE schema_meta (schema_version INTEGER NOT NULL, applied_at TEXT NOT NULL)")
        conn.execute("INSERT INTO schema_meta VALUES (28, '2026-10-01T00:00:00+00:00')")
        conn.commit()

    db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        guardadas = dict(conn.execute(
            "SELECT task_id, saved_name FROM evaluation_runs WHERE saved_at IS NOT NULL"
        ).fetchall())
        steps = {row[0] for row in conn.execute("SELECT step_name FROM migration_steps")}
    assert guardadas == {"vigente-guardada": "guardada"}
    assert db_mod._STEP_V29_MOLDEX_FICHAS in steps

    # El usuario borra la ficha en Moldex; un segundo arranque NO debe resucitarla.
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE evaluation_runs SET saved_at = NULL, saved_name = NULL")
        conn.commit()
    db_mod._migrate_sqlite_db(db_path)
    with sqlite3.connect(db_path) as conn:
        restored = conn.execute(
            "SELECT COUNT(*) FROM evaluation_runs WHERE saved_at IS NOT NULL"
        ).fetchone()[0]
    assert restored == 0


def test_v29_already_migrated_db_without_migration_steps_does_not_resurrect(tmp_path):
    """Una base ya sellada en v29+ antes de existir migration_steps no resucita fichas borradas."""
    from tests.test_moldex_guarda_corridas import _base_v28

    db_path = tmp_path / "already-v31.db"
    _base_v28(db_path)
    with sqlite3.connect(db_path) as conn:
        conn.execute("ALTER TABLE evaluation_runs ADD COLUMN saved_at TEXT DEFAULT NULL")
        conn.execute("ALTER TABLE evaluation_runs ADD COLUMN saved_name TEXT DEFAULT NULL")
        conn.execute("CREATE TABLE schema_meta (schema_version INTEGER NOT NULL, applied_at TEXT NOT NULL)")
        conn.execute(
            "INSERT INTO schema_meta VALUES (?, '2026-12-01T00:00:00+00:00')",
            (db_mod.SCHEMA_VERSION,),
        )
        conn.commit()

    db_mod._migrate_sqlite_db(db_path)

    with sqlite3.connect(db_path) as conn:
        n = conn.execute(
            "SELECT COUNT(*) FROM evaluation_runs WHERE saved_at IS NOT NULL"
        ).fetchone()[0]
        steps = {row[0] for row in conn.execute("SELECT step_name FROM migration_steps")}
    assert n == 0
    assert db_mod._STEP_V29_MOLDEX_FICHAS in steps


def test_future_schema_version_refuses_to_open_or_migrate(tmp_path):
    """BD-1: una base más nueva que SCHEMA_VERSION falla cerrado sin crear backups ni migrar."""
    db_path = tmp_path / "future.db"
    future_version = db_mod.SCHEMA_VERSION + 5
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE schema_meta (schema_version INTEGER NOT NULL, applied_at TEXT NOT NULL)")
        conn.execute(
            "INSERT INTO schema_meta VALUES (?, '2027-01-01T00:00:00+00:00')",
            (future_version,),
        )
        conn.commit()

    with pytest.raises(RuntimeError, match="más nueva que la soportada"):
        db_mod._migrate_sqlite_db(db_path)

    assert list(tmp_path.glob(f"{db_path.name}.pre-*.bak")) == []


@pytest.mark.asyncio
async def test_stamp_schema_version_rejects_future_version(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'future_stamp.db'}")
    try:
        async with engine.begin() as conn:
            await conn.exec_driver_sql(
                "CREATE TABLE schema_meta (schema_version INTEGER NOT NULL, applied_at TEXT NOT NULL)"
            )
            await conn.exec_driver_sql(
                f"INSERT INTO schema_meta VALUES ({db_mod.SCHEMA_VERSION + 2}, '2027-01-01T00:00:00+00:00')"
            )
        with pytest.raises(RuntimeError, match="más nueva que la soportada"):
            async with engine.begin() as conn:
                await db_mod._stamp_schema_version(conn)
    finally:
        await engine.dispose()


def test_migration_waits_for_brief_concurrent_writer_with_busy_timeout(tmp_path, monkeypatch):
    """Revisión 2026-12-24, medio #3: la migración aplica busy_timeout y completa
    si otro escritor suelta el candado antes del plazo."""
    import threading
    import time

    db_path = tmp_path / "busy-wait.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE evaluation_results (id TEXT, celery_task_id TEXT)")
        conn.execute("INSERT INTO evaluation_results VALUES ('r1', 'job-1')")
        conn.commit()

    monkeypatch.setattr(db_mod, "_MIGRATION_BUSY_TIMEOUT_MS", 5_000)

    locked_ready = threading.Event()

    def _brief_writer():
        wconn = sqlite3.connect(str(db_path), isolation_level=None)
        try:
            wconn.execute("BEGIN IMMEDIATE")
            locked_ready.set()
            time.sleep(0.3)
            wconn.execute("COMMIT")
        finally:
            wconn.close()

    t = threading.Thread(target=_brief_writer)
    t.start()
    try:
        assert locked_ready.wait(timeout=2.0)
        db_mod._migrate_sqlite_db(db_path)
    finally:
        t.join(timeout=5.0)

    with sqlite3.connect(db_path) as conn:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(evaluation_results)")}
    assert "task_id" in cols


def test_migration_locked_db_raises_clear_error_without_orphan_backup(tmp_path, monkeypatch):
    """Revisión 2026-12-24, medio #3: si otra instancia sostiene el candado más allá
    de busy_timeout, falla cerrado con mensaje claro y no deja .bak huérfano."""
    db_path = tmp_path / "locked-db.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE evaluation_results (id TEXT, celery_task_id TEXT)")
        conn.execute("INSERT INTO evaluation_results VALUES ('r1', 'job-1')")
        conn.commit()

    monkeypatch.setattr(db_mod, "_MIGRATION_BUSY_TIMEOUT_MS", 150)

    locker = sqlite3.connect(str(db_path), isolation_level=None)
    try:
        locker.execute("BEGIN IMMEDIATE")
        with pytest.raises(RuntimeError, match="otra instancia"):
            db_mod._migrate_sqlite_db(db_path)
    finally:
        locker.execute("ROLLBACK")
        locker.close()

    assert list(tmp_path.glob(f"{db_path.name}.pre-*.bak")) == []


def test_migration_backup_permission_error_distingue_antivirus_y_limpia_tmp(tmp_path, monkeypatch):
    """Revisión 2026-12-24, segunda opinión §2.4: PermissionError en os.replace
    reintenta 3 veces cortas, limpia el .tmp y distingue antivirus de otra instancia."""
    db_path = tmp_path / "antivirus-lock.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE evaluation_results (id TEXT, celery_task_id TEXT)")
        conn.execute("INSERT INTO evaluation_results VALUES ('r1', 'job-1')")
        conn.commit()

    intentos = {"n": 0}

    def _replace_bloqueado(_src, _dst):
        intentos["n"] += 1
        raise PermissionError("WinError 32: file locked by antivirus")

    monkeypatch.setattr(db_mod.os, "replace", _replace_bloqueado)

    with pytest.raises(RuntimeError, match="antivirus"):
        db_mod._migrate_sqlite_db(db_path)

    assert intentos["n"] == 3
    assert list(tmp_path.glob(f".{db_path.name}.pre-*.tmp.*")) == []
    assert list(tmp_path.glob(f"{db_path.name}.pre-*.bak")) == []

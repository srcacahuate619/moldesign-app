"""Auditoría 1.0.4 · Lote 3.1: rendimiento backend sin cambiar contratos.

Cubre las optimizaciones S1/R1, S2/R2, S7, S10/S11 y S13 con pruebas que
miden el comportamiento observable (asincronía, índices, exclusión de árboles
de salida, caché incremental y proyección del historial).
"""
from __future__ import annotations

import sqlite3
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import core.database as db_mod
from core.database import get_db
from core.models import (
    Base,
    EvaluationResultORM,
    EvaluationRunORM,
    MoleculeORM,
    MoleculeStatus,
    TargetORM,
    UserORM,
)
from api.dependencies import get_current_user
from api.routers import history
from db.repository import Repository
from utils import local_storage as ls
from utils.file_handlers import StoragePath


# ── S2/R2 · local_storage: E/S fuera del bucle y data_dir re-asegurado ───────


@pytest.mark.asyncio
async def test_local_storage_lee_en_otro_hilo_y_conserva_excepciones(monkeypatch, tmp_path):
    monkeypatch.setattr(ls.settings, "local_data_dir", str(tmp_path / "datos"))
    object_name = StoragePath.target_raw("7E2Y")
    await ls.write_bytes(b"ATOM\n", object_name)

    hilo_actual = threading.get_ident()
    hilo_visto = {}
    original = ls._read_bytes_sync

    def spy(object_name_):
        hilo_visto["hilo"] = threading.get_ident()
        return original(object_name_)

    monkeypatch.setattr(ls, "_read_bytes_sync", spy)
    assert await ls.read_bytes(object_name) == b"ATOM\n"
    assert hilo_visto["hilo"] != hilo_actual

    with pytest.raises(ls.LocalFileNotFound):
        await ls.read_bytes(StoragePath.target_raw("NOEXISTE"))
    with pytest.raises(ValueError):
        await ls.read_text("../fuera.pdb")
    assert await ls.exists(object_name) is True
    assert await ls.delete(object_name) is True
    assert await ls.exists(object_name) is False


@pytest.mark.asyncio
async def test_data_dir_se_recrea_y_sigue_cambio_de_local_data_dir(monkeypatch, tmp_path):
    import shutil

    primero = tmp_path / "primero"
    segundo = tmp_path / "segundo"
    monkeypatch.setattr(ls.settings, "local_data_dir", str(primero))

    assert ls.data_dir() == primero
    assert primero.is_dir()
    shutil.rmtree(primero)
    # La caché no puede afirmar que existe una carpeta borrada por un test.
    assert ls.data_dir() == primero
    assert primero.is_dir()
    await ls.write_text(StoragePath.target_raw("1ABC"), "ATOM\n")
    assert (primero / "targets" / "1ABC" / "raw.pdb").is_file()

    monkeypatch.setattr(ls.settings, "local_data_dir", str(segundo))
    await ls.write_text(StoragePath.target_raw("2DEF"), "ATOM\n")
    assert (segundo / "targets" / "2DEF" / "raw.pdb").is_file()
    assert not (primero / "targets" / "2DEF" / "raw.pdb").exists()


# ── S4/R4/S10 · índices SQLite aditivos ──────────────────────────────────────


_INDICES_ESPERADOS = {
    "ix_molecules_user_id",
    "ix_molecules_target_id",
    "ix_evaluation_results_task_id",
    "ix_cohort_run_rows_task_id",
}


def _indices_de(db_path: Path) -> set[str]:
    with sqlite3.connect(db_path) as conn:
        return {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index'"
            )
        }


@pytest.mark.asyncio
async def test_create_all_tables_crea_los_cuatro_indices(monkeypatch, tmp_path):
    monkeypatch.setattr(
        db_mod,
        "get_settings",
        lambda: SimpleNamespace(local_data_dir=str(tmp_path), db_echo_sql=False),
    )
    await db_mod.reset_engine()
    try:
        await db_mod.create_all_tables()
        assert _INDICES_ESPERADOS <= _indices_de(tmp_path / "moldesign_local.db")
    finally:
        await db_mod.reset_engine()


def test_migracion_crea_indices_en_base_existente_e_es_idempotente(tmp_path):
    db_path = tmp_path / "legacy.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE molecules (id TEXT, user_id TEXT, target_id TEXT)")
        conn.execute("CREATE TABLE evaluation_results (id TEXT, task_id TEXT)")
        conn.execute("CREATE TABLE cohort_run_rows (id TEXT, task_id TEXT)")

    db_mod._migrate_sqlite_db(db_path)
    assert _INDICES_ESPERADOS <= _indices_de(db_path)

    # Repetir la migración no falla ni duplica índices.
    db_mod._migrate_sqlite_db(db_path)
    assert _INDICES_ESPERADOS <= _indices_de(db_path)


# ── S7 · preparer: no indexa runs/, molcy/ ni descargas/ ─────────────────────


def test_construir_indice_excluye_arboles_de_salida(tmp_path):
    from services.docking import preparer

    raiz = tmp_path / "datos"
    (raiz / "targets").mkdir(parents=True)
    (raiz / "targets" / "1ABC.pdb").write_text("ATOM\n", encoding="utf-8")
    (raiz / "otro" / "targets").mkdir(parents=True)
    (raiz / "otro" / "targets" / "6NEST.pdb").write_text("ATOM\n", encoding="utf-8")
    for excluido in ("runs", "molcy", "descargas"):
        sub = raiz / excluido / "corrida"
        sub.mkdir(parents=True)
        (sub / "2RUN.pdb").write_text("ATOM\n", encoding="utf-8")

    indice_targets = preparer._construir_indice(raiz, solo_bajo_targets=True)
    assert set(indice_targets) == {"1abc", "6nest"}
    assert all("runs" not in str(r) and "molcy" not in str(r) and "descargas" not in str(r)
               for r in indice_targets.values())

    indice_biblioteca = preparer._construir_indice(raiz, solo_bajo_targets=False)
    assert {"1abc", "6nest"} <= set(indice_biblioteca)
    assert not ({"2run", "molcy", "descargas"} & set(indice_biblioteca))
    assert preparer._TTL_INDICE == 300.0


# ── S13 · molgraph: actualización incremental de _fp_cache ───────────────────


def test_fp_cache_se_actualiza_sin_vaciarse_al_insertar_molecula(monkeypatch, tmp_path):
    from services import molgraph

    monkeypatch.setattr(molgraph, "_PUBLIC_DB", tmp_path / "molgraph.db")
    monkeypatch.setattr(molgraph, "_PRIVATE_DB", tmp_path / "molgraph_private.db")
    monkeypatch.setattr(molgraph, "_SEED_DB", tmp_path / "molgraph_seed.db")
    molgraph.invalidar_cache_de_huellas()
    try:
        alice = str(uuid.uuid4())
        bob = str(uuid.uuid4())
        aspirina = "CC(=O)Oc1ccccc1C(=O)O"
        cafeina = "CN1C=NC2=C1C(=O)N(C)C(=O)N2C"
        molgraph.add_molecule_node(aspirina, {"score": 50}, user_id=alice)

        cache_alice = molgraph._load_fingerprint_cache(alice, False)
        cache_alice_hereda = molgraph._load_fingerprint_cache(alice, True)
        cache_bob = molgraph._load_fingerprint_cache(bob, False)
        assert cache_alice and cache_bob == {}
        assert f"mol_{aspirina[:40]}" in cache_alice

        molgraph.add_molecule_node(cafeina, {"score": 70}, user_id=alice)
        nodo_cafeina = f"mol_{cafeina[:40]}"
        # La misma caché activa se actualiza en sitio; no se vacía ni se recarga.
        assert molgraph._fp_cache[(alice, False)] is cache_alice
        assert nodo_cafeina in cache_alice
        assert nodo_cafeina in cache_alice_hereda
        assert nodo_cafeina not in cache_bob
        assert f"mol_{aspirina[:40]}" in cache_alice

        # El reset destructivo conserva el vaciado completo.
        molgraph.invalidar_cache_de_huellas()
        assert molgraph._fp_cache == {}
    finally:
        molgraph.invalidar_cache_de_huellas()


# ── S10 · historial: COUNT ligero y certificado sin materializar snapshot ────


@pytest_asyncio.fixture
async def cliente_historial(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history.db'}")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    owner = UserORM(id=uuid.uuid4(), email="rend@local", username="rend", hashed_password="x")
    target = TargetORM(
        id=uuid.uuid4(), pdb_id="1HSG", name="HIV protease",
        grid_center_x=0, grid_center_y=0, grid_center_z=0,
    )
    mol = MoleculeORM(
        id=uuid.uuid4(), user_id=owner.id, target_id=target.id,
        smiles="CCO", smiles_hash="hash-rend", status=MoleculeStatus.EVALUATED,
    )
    async with factory() as db:
        db.add_all([owner, target, mol])
        await db.flush()
        db.add(EvaluationResultORM(molecule_id=mol.id, task_id="run-rend"))
        db.add(EvaluationRunORM(
            molecule_id=mol.id, task_id="run-rend", status="SUCCESS",
            created_at=datetime(2026, 12, 1, tzinfo=UTC),
            snapshot_json={
                "task_id": "run-rend", "blockchain_tx_id": "snap-tx",
                "affinity_kcal": -7.5, "total_score": 80,
                "evaluated_at": "2026-12-01T10:00:00+00:00",
            },
        ))
        await db.flush()
        repo = Repository(db)
        await repo.append_run_addendum(mol.id, "run-rend", "certificate", {
            "blockchain_tx_id": "addendum-tx",
            "blockchain_hash": "hash-tx",
            "certified_task_id": "run-rend",
            "certified_total_score": 80,
        })
        await db.commit()

    async def database():
        async with factory() as db:
            yield db

    app = FastAPI()
    app.include_router(history.router)
    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_current_user] = lambda: owner
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c
    await engine.dispose()


@pytest.mark.asyncio
async def test_historial_cuenta_con_proyeccion_ligera_y_lee_certificado_sin_snapshot(
    cliente_historial, monkeypatch
):
    from services import history as history_service

    llamadas = []
    original = history_service.history_rows

    def spy(user_id, *, columnas=None):
        llamadas.append(columnas)
        return original(user_id, columnas=columnas)

    async def no_materializar(self, run):
        raise AssertionError("el historial no debe materializar el snapshot entero")

    monkeypatch.setattr(history, "history_rows", spy)
    monkeypatch.setattr(Repository, "materialize_run_snapshot", no_materializar)

    data = (await cliente_historial.get(
        "/history/evaluations", params={"min_affinity": -7.0}
    )).json()
    assert data["total"] == 1
    assert data["items"][0]["task_id"] == "run-rend"
    assert data["items"][0]["affinity_kcal"] == -7.5
    assert data["items"][0]["blockchain_tx_id"] == "addendum-tx"
    # El COUNT pidió sólo la columna del filtro activo; la página pidió todo.
    assert {"affinity_kcal"} in llamadas
    assert None in llamadas

    stats = (await cliente_historial.get("/history/stats")).json()
    assert stats["total_evaluations"] == 1
    assert stats["completed_evaluations"] == 1

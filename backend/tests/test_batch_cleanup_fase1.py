"""Pruebas de Fase 1 (Batch Cleanup & Simple Fixes).

Verifica:
1. LocalRuntimeStore con OrderedDict O(1) LRU, expiración puntual en get/exists
   y barrido amortizado (30 s o 256 escrituras).
2. Caché de _source_commit() en vina_service para no lanzar git por molécula.
3. Omisión de escritura/fsync de receptor_snapshot_path cuando ya existe con
   el mismo tamaño y SHA-256.
4. Caché de PoseSelector por ruta + (mtime_ns, size), invalidación al cambiar
   artefactos y serialización thread-safe de seleccionar_pose.
5. Router legado /evaluation/batch marcado deprecated=True en OpenAPI.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import json
import os
import sys
import threading
import time
import types
from collections import OrderedDict
from types import SimpleNamespace

import pytest

from utils import cache as cache_mod
from utils.cache import LocalRuntimeStore


# ── 1. LocalRuntimeStore: OrderedDict O(1) LRU y barrido amortizado ──────────


@pytest.mark.asyncio
async def test_local_runtime_store_lru_eviction_and_touch_o1():
    store = LocalRuntimeStore()
    store._max_memory_items = 3
    assert isinstance(store._memory, OrderedDict)
    assert not hasattr(store, "_memory_order")

    await store.set("a", 1)
    await store.set("b", 2)
    await store.set("c", 3)
    # Tocar "a" lo mueve al final (más reciente), así "b" queda como LRU.
    assert await store.get("a") == 1

    await store.set("d", 4)

    assert await store.get("b") is None
    assert await store.get("a") == 1
    assert await store.get("c") == 3
    assert await store.get("d") == 4


@pytest.mark.asyncio
async def test_local_runtime_store_expiration_on_get_and_exists(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(cache_mod.time, "monotonic", lambda: now[0])

    store = LocalRuntimeStore()
    await store.set("k1", "valor", ttl=10)
    assert await store.get("k1") == "valor"
    assert await store.exists("k1") is True

    # Avanza más allá del TTL, pero MENOS que el intervalo de barrido (30 s):
    # get() y exists() siguen expirando la clave sin esperar el barrido global.
    now[0] += 11.0
    assert await store.get("k1") is None
    assert await store.exists("k1") is False

    await store.set("k2", "otro", ttl=5)
    now[0] += 6.0
    assert await store.exists("k2") is False
    assert await store.delete("k2") is False


@pytest.mark.asyncio
async def test_local_runtime_store_amortized_sweep(monkeypatch):
    now = [2000.0]
    monkeypatch.setattr(cache_mod.time, "monotonic", lambda: now[0])

    store = LocalRuntimeStore()
    clean_calls = 0
    orig_clean = store._clean_expired

    def tracked_clean():
        nonlocal clean_calls
        clean_calls += 1
        orig_clean()

    monkeypatch.setattr(store, "_clean_expired", tracked_clean)

    # 255 escrituras rápidas (< 30 s) NO disparan _clean_expired.
    for i in range(255):
        await store.set(f"key-{i}", i, ttl=60)
    assert clean_calls == 0

    # La escritura #256 sí dispara exactamente un barrido.
    await store.set("key-255", 255, ttl=60)
    assert clean_calls == 1

    # Lecturas seguidas dentro de 30 s tampoco disparan barridos.
    for i in range(50):
        await store.get(f"key-{i}")
    assert clean_calls == 1

    # Transcurridos >= 30 s, la siguiente operación dispara el barrido.
    now[0] += 30.5
    await store.get("key-0")
    assert clean_calls == 2


# ── 2. _source_commit() caching ──────────────────────────────────────────────


def test_source_commit_cached_across_calls(monkeypatch):
    from services.docking import vina_service

    monkeypatch.delenv("MOLDESIGN_BUILD_COMMIT", raising=False)
    calls = []

    def fake_run(command, **kwargs):
        calls.append(command)
        if command[1] == "status":
            return SimpleNamespace(returncode=0, stdout="")
        if command[1] == "rev-parse":
            return SimpleNamespace(returncode=0, stdout="a" * 40 + "\n")
        raise AssertionError(f"Comando inesperado: {command}")

    monkeypatch.setattr(vina_service.subprocess, "run", fake_run)
    vina_service._source_commit.cache_clear()

    first = vina_service._source_commit()
    second = vina_service._source_commit()
    third = vina_service._source_commit()

    assert first == "a" * 40
    assert second == first
    assert third == first
    # Solo una ronda de git (status + rev-parse) para las 3 llamadas.
    assert len(calls) == 2


# ── 3. receptor_snapshot_path skip when identical ────────────────────────────


@pytest.mark.asyncio
async def test_receptor_snapshot_skips_rewrite_when_matching(monkeypatch, tmp_path):
    from core.config import get_settings
    from services.docking import vina_service
    from utils import local_storage
    from utils.file_handlers import StoragePath

    # local_storage guarda su propia referencia a los ajustes: si otra prueba vació la caché de
    # get_settings(), cambiar sólo el objeto nuevo dejaría path_for() en la carpeta compartida.
    monkeypatch.setattr(get_settings(), "local_data_dir", str(tmp_path))
    monkeypatch.setattr(local_storage.settings, "local_data_dir", str(tmp_path))

    receptor_bytes = b"REMARK receptor de prueba\nATOM      1  N   ALA A   1       0.0   0.0   0.0\n"
    receptor_sha256 = hashlib.sha256(receptor_bytes).hexdigest()
    snapshot_rel = StoragePath.prepared_receptor_snapshot(receptor_sha256)

    write_calls = []
    orig_write_bytes = local_storage.write_bytes

    async def tracked_write_bytes(data: bytes, object_name: str) -> str:
        write_calls.append(object_name)
        return await orig_write_bytes(data, object_name)

    monkeypatch.setattr(vina_service, "write_bytes", tracked_write_bytes)

    # Primera vez: el archivo no existe -> se escribe.
    await vina_service._ensure_receptor_snapshot(
        receptor_content=receptor_bytes,
        receptor_sha256=receptor_sha256,
        receptor_snapshot_path=snapshot_rel,
    )
    assert len(write_calls) == 1
    assert local_storage.path_for(snapshot_rel).read_bytes() == receptor_bytes

    # Segunda vez: mismo tamaño y SHA-256 -> se omite write_bytes / fsync.
    await vina_service._ensure_receptor_snapshot(
        receptor_content=receptor_bytes,
        receptor_sha256=receptor_sha256,
        receptor_snapshot_path=snapshot_rel,
    )
    assert len(write_calls) == 1

    # Si el archivo en disco está corrupto (mismo tamaño pero distinto contenido), reescribe.
    corrupted = b"X" * len(receptor_bytes)
    local_storage.path_for(snapshot_rel).write_bytes(corrupted)
    await vina_service._ensure_receptor_snapshot(
        receptor_content=receptor_bytes,
        receptor_sha256=receptor_sha256,
        receptor_snapshot_path=snapshot_rel,
    )
    assert len(write_calls) == 2
    assert local_storage.path_for(snapshot_rel).read_bytes() == receptor_bytes


# ── 4. PoseSelector cache hit, invalidation, and thread-safety ───────────────


def test_pose_selector_cache_hit_invalidation_and_thread_safety(monkeypatch, tmp_path):
    from services.chemistry import pose_selection as ps

    ps._clear_selector_cache()

    artefactos = tmp_path / "artifacts"
    artefactos.mkdir()
    modelo = artefactos / "pose_selector_v06.xgb"
    meta = artefactos / "pose_selector_v06_meta.json"
    modelo.write_bytes(b"booster-v1")
    meta.write_text(json.dumps({"modelo": "v0.6-test-1"}), encoding="utf-8")

    receptor = tmp_path / "receptor.pdb"
    receptor.write_text(
        "ATOM      1  N   ALA A   1      11.104   6.134  -6.504  1.00  0.00           N\n",
        encoding="utf-8",
    )

    monkeypatch.setenv("RESCORING_POSE_SELECTOR_MODEL_PATH", str(modelo))
    monkeypatch.setenv("RESCORING_POSE_SELECTOR_META_PATH", str(meta))

    init_calls = []
    active_predictions = 0
    max_concurrent_predictions = 0
    counter_lock = threading.Lock()

    class _CachedFakeSelector:
        def __init__(self, model_path, meta_path, abstention_threshold=0.097663):
            init_calls.append((model_path, meta_path))
            self.abstention_threshold = abstention_threshold
            self.load_error = None
            self.nombre_modelo = "pose_selector_v06"
            with open(meta_path, encoding="utf-8") as fh:
                self.meta = json.load(fh)

        def seleccionar_pose(self, pose_blocks, vina_scores, target_pdb_path):
            nonlocal active_predictions, max_concurrent_predictions
            with counter_lock:
                active_predictions += 1
                if active_predictions > max_concurrent_predictions:
                    max_concurrent_predictions = active_predictions
            try:
                time.sleep(0.01)
                return {
                    "pose_scores": [0.1, 0.9, 0.2],
                    "selected_pose_rank": 1,
                    "pose_confidence": 0.7,
                    "pose_abstained": False,
                    "pose_selector_model": "pose_selector_v06",
                    "warnings": [],
                }, ""
            finally:
                with counter_lock:
                    active_predictions -= 1

    modulo = types.ModuleType("pose_selector.selector")
    modulo.PoseSelector = _CachedFakeSelector
    modulo.UMBRAL_ABSTENCION_DEFECTO = 0.097663
    paquete = types.ModuleType("pose_selector")
    monkeypatch.setitem(sys.modules, "pose_selector", paquete)
    monkeypatch.setitem(sys.modules, "pose_selector.selector", modulo)

    poses = [
        {"rank": 1, "affinity": -8.3, "pdbqt_block": "ATOM 1\n"},
        {"rank": 2, "affinity": -7.9, "pdbqt_block": "ATOM 2\n"},
        {"rank": 3, "affinity": -7.1, "pdbqt_block": "ATOM 3\n"},
    ]

    # Llamadas repetidas reutilizan la misma instancia cacheada.
    res1 = ps.build_pose_selection(poses=poses, receptor_pdb_path=receptor)
    res2 = ps.build_pose_selection(poses=poses, receptor_pdb_path=receptor)
    assert len(init_calls) == 1
    assert res1["selected_pose_rank"] == 2
    assert res2["selected_pose_rank"] == 2
    assert res1["model"]["version"] == "v0.6-test-1"
    assert res1["model"]["model_sha256"] == hashlib.sha256(b"booster-v1").hexdigest()

    # Concurrencia multi-hilo comparte el selector sin pisarse predict().
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = [
            pool.submit(ps.build_pose_selection, poses=poses, receptor_pdb_path=receptor)
            for _ in range(6)
        ]
        concurrent_results = [f.result() for f in futures]

    assert len(init_calls) == 1
    assert max_concurrent_predictions == 1
    for r in concurrent_results:
        assert r["pose_scores"] == res1["pose_scores"]
        assert r["selected_pose_rank"] == 2

    # Al cambiar el archivo en disco (tamaño / mtime_ns), la caché se invalida.
    modelo.write_bytes(b"booster-v2-nuevo-tamano")
    stat_actual = modelo.stat()
    os.utime(modelo, ns=(stat_actual.st_atime_ns, stat_actual.st_mtime_ns + 1_000_000))
    meta.write_text(json.dumps({"modelo": "v0.6-test-2"}), encoding="utf-8")
    meta_stat = meta.stat()
    os.utime(meta, ns=(meta_stat.st_atime_ns, meta_stat.st_mtime_ns + 1_000_000))

    res3 = ps.build_pose_selection(poses=poses, receptor_pdb_path=receptor)
    assert len(init_calls) == 2
    assert res3["model"]["version"] == "v0.6-test-2"
    assert res3["model"]["model_sha256"] == hashlib.sha256(b"booster-v2-nuevo-tamano").hexdigest()


# ── 5. /evaluation/batch router deprecated=True ──────────────────────────────


def test_legacy_batch_router_is_marked_deprecated():
    from api.main import app
    from api.routers import batch as batch_router

    assert batch_router.router.deprecated is True

    schema = app.openapi()
    batch_post = schema["paths"]["/evaluation/batch"]["post"]
    batch_get = schema["paths"]["/evaluation/batch/{batch_id}"]["get"]
    assert batch_post.get("deprecated") is True
    assert batch_get.get("deprecated") is True

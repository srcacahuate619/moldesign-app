"""Pruebas de la cola serializada de evaluaciones DESKTOP (revisión 2026-12-24, alto #2).

Verifica:
1. Una segunda evaluación lanzada mientras la primera sigue corriendo espera su
   turno (incluso más allá de ``EVAL_QUEUE_STUCK_TIMEOUT_S``) y completa en vez
   de morir con «Cola de evaluaciones saturada».
2. Cancelar la segunda evaluación mientras espera en cola la detiene de inmediato
   sin afectar a la primera ni robar el permiso del semáforo.
3. Si el semáforo queda retenido sin ninguna corrida activa dueña (bloqueo
   huérfano), la cola falla rápido tras ``EVAL_QUEUE_STUCK_TIMEOUT_S``.
"""

from __future__ import annotations

import asyncio
import threading

import pytest

from services.docking import queue_handler as qh


@pytest.fixture
def cola_aislada(monkeypatch):
    """Aísla estado global de la cola desktop y no toca SQLite ni caché real."""
    sem = threading.Semaphore(1)
    monkeypatch.setattr(qh, "_desktop_eval_semaphore", sem)
    monkeypatch.setattr(qh, "_desktop_jobs", {})
    monkeypatch.setattr(qh, "_molecule_job_owners", {})
    monkeypatch.setattr(qh, "_active_eval_holders", set())
    monkeypatch.setattr(qh, "_active_eval_heartbeats", {})
    monkeypatch.setattr(qh, "_queued_eval_order", [])

    eventos: dict[str, list[dict]] = {}

    async def _noop_set(*_args, **_kwargs):
        return None

    async def _push_event(task_id: str, payload: dict):
        eventos.setdefault(task_id, []).append(payload)

    async def _noop_terminal(*_args, **_kwargs):
        return None

    async def _noop_failed(*_args, **_kwargs):
        return False

    monkeypatch.setattr(qh.cache, "set", _noop_set)
    monkeypatch.setattr(qh.cache, "push_stage_event", _push_event)
    monkeypatch.setattr(qh, "_record_job_terminal", _noop_terminal)
    monkeypatch.setattr(qh, "_persist_molecule_failed", _noop_failed)
    return sem, eventos


def test_constantes_de_cola_coherentes_con_watchdog():
    assert qh.EVAL_QUEUE_WAIT_TIMEOUT_S >= qh.EVAL_WATCHDOG_TIMEOUT_S
    assert qh.EVAL_QUEUE_STUCK_TIMEOUT_S < qh.EVAL_QUEUE_WAIT_TIMEOUT_S


@pytest.mark.asyncio
async def test_segunda_evaluacion_simultanea_espera_turno_y_completa(monkeypatch, cola_aislada):
    _, eventos = cola_aislada
    monkeypatch.setattr(qh, "EVAL_QUEUE_STUCK_TIMEOUT_S", 0.15)
    monkeypatch.setattr(qh, "EVAL_QUEUE_WAIT_TIMEOUT_S", 5.0)
    monkeypatch.setattr(qh, "EVAL_WATCHDOG_TIMEOUT_S", 5.0)

    activos_simultaneos = 0
    max_simultaneos = 0
    orden: list[str] = []

    async def fake_eval(**kwargs):
        nonlocal activos_simultaneos, max_simultaneos
        tid = kwargs["task_id"]
        activos_simultaneos += 1
        max_simultaneos = max(max_simultaneos, activos_simultaneos)
        orden.append(f"start:{tid}")
        try:
            # La 1ª evaluación dura más que EVAL_QUEUE_STUCK_TIMEOUT_S (0.15s);
            # antes, la 2ª moría por «Cola de evaluaciones saturada».
            await asyncio.sleep(0.45 if tid == "job-1" else 0.05)
            return {"status": "ok", "task_id": tid}
        finally:
            orden.append(f"end:{tid}")
            activos_simultaneos -= 1

    monkeypatch.setattr(qh, "_run_full_evaluation_async", fake_eval)

    t1 = qh._submit_evaluation_desktop(smiles="CCO", target_pdb_id="8T69", task_id="job-1")
    await asyncio.sleep(0.05)
    t2 = qh._submit_evaluation_desktop(smiles="CCC", target_pdb_id="8T69", task_id="job-2")

    # Esperar hasta que ambas terminen.
    for _ in range(100):
        s1 = qh._desktop_jobs[t1.id]["status"]
        s2 = qh._desktop_jobs[t2.id]["status"]
        if s1 in ("SUCCESS", "FAILURE") and s2 in ("SUCCESS", "FAILURE"):
            break
        await asyncio.sleep(0.05)

    assert qh._desktop_jobs[t1.id]["status"] == "SUCCESS"
    assert qh._desktop_jobs[t2.id]["status"] == "SUCCESS"
    assert max_simultaneos == 1
    assert orden == ["start:job-1", "end:job-1", "start:job-2", "end:job-2"]
    queue_events = [ev for ev in eventos.get("job-2", []) if ev.get("stage") == "queue"]
    assert queue_events
    assert queue_events[0].get("queue_position") == 1
    assert "posición 1" in (queue_events[0].get("message") or "")
    assert len(qh._active_eval_holders) == 0


@pytest.mark.asyncio
async def test_segunda_evaluacion_cancelada_en_cola_aborta_inmediato(monkeypatch, cola_aislada):
    monkeypatch.setattr(qh, "EVAL_QUEUE_STUCK_TIMEOUT_S", 0.15)
    monkeypatch.setattr(qh, "EVAL_QUEUE_WAIT_TIMEOUT_S", 5.0)
    monkeypatch.setattr(qh, "EVAL_WATCHDOG_TIMEOUT_S", 5.0)

    liberar_job1 = asyncio.Event()
    ejecutados: list[str] = []

    async def fake_eval(**kwargs):
        tid = kwargs["task_id"]
        ejecutados.append(tid)
        if tid == "job-1":
            await liberar_job1.wait()
        return {"status": "ok", "task_id": tid}

    monkeypatch.setattr(qh, "_run_full_evaluation_async", fake_eval)

    qh._submit_evaluation_desktop(smiles="CCO", target_pdb_id="8T69", task_id="job-1")
    await asyncio.sleep(0.05)
    qh._submit_evaluation_desktop(smiles="CCC", target_pdb_id="8T69", task_id="job-2")
    await asyncio.sleep(0.08)

    assert qh.request_desktop_job_cancellation("job-2") is True
    await asyncio.sleep(0.1)

    assert qh._desktop_jobs["job-2"]["status"] == "FAILURE"
    assert "Cancelado" in (qh._desktop_jobs["job-2"]["error"] or "")

    liberar_job1.set()
    for _ in range(40):
        if qh._desktop_jobs["job-1"]["status"] in ("SUCCESS", "FAILURE"):
            break
        await asyncio.sleep(0.05)

    assert qh._desktop_jobs["job-1"]["status"] == "SUCCESS"
    assert ejecutados == ["job-1"]
    assert len(qh._active_eval_holders) == 0


@pytest.mark.asyncio
async def test_semaforo_huerfano_sin_holder_falla_rapido(monkeypatch, cola_aislada):
    sem, _ = cola_aislada
    monkeypatch.setattr(qh, "EVAL_QUEUE_STUCK_TIMEOUT_S", 0.15)
    monkeypatch.setattr(qh, "EVAL_QUEUE_WAIT_TIMEOUT_S", 10.0)

    # Semáforo retenido sin ningún holder registrado en _active_eval_holders.
    assert sem.acquire(blocking=False) is True
    try:
        qh._submit_evaluation_desktop(smiles="CCO", target_pdb_id="8T69", task_id="job-huerfano")
        for _ in range(40):
            if qh._desktop_jobs["job-huerfano"]["status"] in ("SUCCESS", "FAILURE"):
                break
            await asyncio.sleep(0.05)

        job = qh._desktop_jobs["job-huerfano"]
        assert job["status"] == "FAILURE"
        assert "Cola de evaluaciones saturada" in (job["error"] or "")
    finally:
        sem.release()


@pytest.mark.asyncio
async def test_corrida_muerta_sin_liberar_semaforo_permite_arrancar_la_segunda(monkeypatch, cola_aislada):
    """Revisión 2026-12-24, segunda opinión §2.1: si el holder muere o su heartbeat
    expira sin liberar el semáforo, la segunda evaluación reclama el turno y completa."""
    import time as _time

    sem, _ = cola_aislada
    monkeypatch.setattr(qh, "EVAL_QUEUE_STUCK_TIMEOUT_S", 0.15)
    monkeypatch.setattr(qh, "EVAL_QUEUE_HEARTBEAT_STALE_S", 0.2)
    monkeypatch.setattr(qh, "EVAL_QUEUE_WAIT_TIMEOUT_S", 10.0)
    monkeypatch.setattr(qh, "EVAL_WATCHDOG_TIMEOUT_S", 5.0)

    # Simular un holder anterior que adquirió el semáforo y cuyo heartbeat ya venció
    # (sin liberar el semáforo).
    assert sem.acquire(blocking=False) is True
    qh._desktop_jobs["job-muerto"] = {"status": "STARTED", "progress": 10}
    qh._active_eval_holders.add("job-muerto")
    qh._active_eval_heartbeats["job-muerto"] = _time.monotonic() - 10.0

    async def fake_eval(**kwargs):
        return {"status": "ok", "task_id": kwargs["task_id"]}

    monkeypatch.setattr(qh, "_run_full_evaluation_async", fake_eval)

    t2 = qh._submit_evaluation_desktop(smiles="CCO", target_pdb_id="8T69", task_id="job-2-recupera")
    for _ in range(40):
        if qh._desktop_jobs[t2.id]["status"] in ("SUCCESS", "FAILURE"):
            break
        await asyncio.sleep(0.05)

    assert qh._desktop_jobs[t2.id]["status"] == "SUCCESS"
    assert "job-muerto" not in qh._active_eval_holders
    assert len(qh._active_eval_holders) == 0

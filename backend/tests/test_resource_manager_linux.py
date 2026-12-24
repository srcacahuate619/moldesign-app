"""Pruebas de neutralidad de plataforma y estado no-CUDA de ResourceManager (A12-LLM)."""

from __future__ import annotations

from services.llm.resource_manager import ResourceManager


def test_mensaje_ram_insuficiente_no_asume_windows(monkeypatch):
    rm = ResourceManager()
    monkeypatch.setattr(rm, "_get_ram_free_gb", lambda: 1.5)
    ok, msg = rm.can_load()
    assert ok is False
    assert "Windows" not in msg
    assert "RAM insuficiente" in msg


def test_get_status_declara_estado_gpu_no_cuda(monkeypatch):
    rm = ResourceManager()
    monkeypatch.setattr(rm, "_get_ram_free_gb", lambda: 8.0)
    monkeypatch.setattr(rm, "_get_ram_total_gb", lambda: 16.0)
    monkeypatch.setattr(rm, "_get_vram_free_gb", lambda: -1.0)
    estado = rm.get_status()
    assert estado["vram_free_gb"] == -1
    assert estado["gpu_backend_estado"] == "sin_cuda_o_no_monitorizable"

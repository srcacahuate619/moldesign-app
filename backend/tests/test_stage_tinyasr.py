"""Verificación del staging de TinyASR (`scripts/stage_tinyasr.py`).

Cubre detección de biblioteca faltante o alterada, `.sha256` ausente, licencia
faltante, pesos alterados y comprobación sobre `tools/tinyasr/` cuando está
materializado en el árbol.
"""

from __future__ import annotations

import hashlib
import importlib.util
import sys
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[2]


def _cargar():
    spec = importlib.util.spec_from_file_location(
        "_stage_tinyasr", RAIZ / "scripts" / "stage_tinyasr.py"
    )
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = modulo
    assert spec.loader is not None
    spec.loader.exec_module(modulo)
    return modulo


stage = _cargar()


def test_nombre_biblioteca_por_plataforma():
    assert stage.nombre_biblioteca("win32") == "tinyasr.dll"
    assert stage.nombre_biblioteca("linux") == "libtinyasr.so"
    assert stage.nombre_biblioteca("darwin") == "libtinyasr.dylib"


def test_verificar_detecta_faltantes_y_hashes_alterados(tmp_path, monkeypatch):
    lib = stage.nombre_biblioteca("linux")
    assert any(lib in p for p in stage.verificar(tmp_path, plataforma="linux"))

    datos_lib = b"ELF-falso"
    sha_lib = hashlib.sha256(datos_lib).hexdigest()
    (tmp_path / lib).write_bytes(datos_lib)
    assert any(f"{lib}.sha256" in p for p in stage.verificar(tmp_path, plataforma="linux"))

    (tmp_path / f"{lib}.sha256").write_text(f"{'0' * 64}  {lib}\n", encoding="utf-8")
    assert any("SHA-256" in p for p in stage.verificar(tmp_path, plataforma="linux"))

    (tmp_path / f"{lib}.sha256").write_text(f"{sha_lib}  {lib}\n", encoding="utf-8")
    (tmp_path / "tinyasr.LICENSE").write_text("Apache-2.0\n", encoding="utf-8")

    pesos_falsos = {}
    for nombre in stage.PESOS_FIJADOS:
        contenido = f"peso-{nombre}".encode("utf-8")
        (tmp_path / nombre).write_bytes(contenido)
        pesos_falsos[nombre] = hashlib.sha256(contenido).hexdigest()

    # Con los hashes reales fijados, los pesos falsos fallan.
    assert len(stage.verificar(tmp_path, plataforma="linux")) == len(stage.PESOS_FIJADOS)

    # Con hashes coincidentes, pasa limpio.
    monkeypatch.setattr(stage, "PESOS_FIJADOS", pesos_falsos)
    assert stage.verificar(tmp_path, plataforma="linux") == []


@pytest.mark.skipif(
    not (RAIZ / "tools" / "tinyasr" / stage.nombre_biblioteca()).is_file(),
    reason="tools/tinyasr no está materializado en este árbol",
)
def test_tools_tinyasr_real_verifica():
    assert stage.verificar() == []

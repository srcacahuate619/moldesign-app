"""El bytecode que viaja sigue valiendo después de que Tauri copie los recursos y les cambie la fecha.

    python -m pytest scripts/tests/test_verify_bytecode.py -q

Se monta un runtime sintético con el `api.main` mínimo y se comprueba con el intérprete de la prueba. Lo que NO demuestra:
que el runtime real esté bien (eso lo hace `verify:desktop-runtime` sobre `resources/`).
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

import bundle_helper
import verify_desktop_bundle as vdb


@pytest.fixture
def recursos(tmp_path: Path, monkeypatch) -> Path:
    recursos = tmp_path / "resources"
    (recursos / "backend" / "api").mkdir(parents=True)
    (recursos / "backend" / "api" / "__init__.py").write_text("")
    (recursos / "backend" / "api" / "main.py").write_text("import ayudante\napp = object()\n")
    (recursos / "backend" / "ayudante.py").write_text("VALOR = 1\n")
    original = vdb.run_checked
    monkeypatch.setattr(vdb, "run_checked", lambda command, **kw: original([sys.executable, *command[1:]], **kw))
    # La biblioteca estándar de quien ejecuta la prueba no es la que viaja: sólo se miran los módulos de `recursos`.
    filtro = "    if not origen or not cache or not origen.endswith('.py'):\n"
    assert vdb._SONDA_DE_BYTECODE.count(filtro) == 1
    monkeypatch.setattr(vdb, "_SONDA_DE_BYTECODE", vdb._SONDA_DE_BYTECODE.replace(
        filtro, f"    if not origen or not cache or not origen.startswith({str(recursos)!r}):\n"))
    monkeypatch.setattr(vdb, "MODULOS_SIN_BYTECODE_TOLERADOS", 0)
    return recursos


def precompilar(recursos: Path, argumentos) -> None:
    subprocess.run([sys.executable, *argumentos, str(recursos / "backend")], check=True)


def copiar_como_tauri(recursos: Path) -> None:
    """`fs::copy` en Linux: mismos bytes, otra fecha."""
    for archivo in recursos.rglob("*.py"):
        os.utime(archivo, (1, 1))


def test_el_bytecode_sobrevive_al_cambio_de_fecha(recursos):
    precompilar(recursos, bundle_helper.ARGUMENTOS_DE_BYTECODE)
    copiar_como_tauri(recursos)
    vdb.validate_startup_bytecode(recursos)


def test_el_guardian_ve_el_fallo_que_llego_al_deb(recursos):
    """Control negativo: la orden de antes pasa por buena en `resources/` y caduca al copiar. Se rechaza en los dos momentos."""
    precompilar(recursos, ("-m", "compileall", "-q"))
    with pytest.raises(RuntimeError, match="3 de 3 modulos"):
        vdb.validate_startup_bytecode(recursos)
    copiar_como_tauri(recursos)
    with pytest.raises(RuntimeError, match="3 de 3 modulos"):
        vdb.validate_startup_bytecode(recursos)


def test_un_pyc_con_fecha_que_ya_estaba_se_rehace(recursos):
    """Sin `-f`, compileall daría por bueno el .pyc anterior y lo dejaría validado por fecha."""
    precompilar(recursos, ("-m", "compileall", "-q"))
    precompilar(recursos, bundle_helper.ARGUMENTOS_DE_BYTECODE)
    vdb.validate_startup_bytecode(recursos)


def test_ve_un_fuente_cambiado_despues_de_compilar_y_un_modulo_sin_bytecode(recursos):
    precompilar(recursos, bundle_helper.ARGUMENTOS_DE_BYTECODE)
    (recursos / "backend" / "ayudante.py").write_text("VALOR = 2\n")
    with pytest.raises(RuntimeError, match="ayudante"):
        vdb.validate_startup_bytecode(recursos)
    for pyc in (recursos / "backend" / "__pycache__").glob("ayudante.*"):
        pyc.unlink()
    with pytest.raises(RuntimeError, match="sin .pyc"):
        vdb.validate_startup_bytecode(recursos)

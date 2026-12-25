"""Pruebas de scripts/rutas_plataforma.py y scripts/openbabel_comun.py (auditoría 1.0.4 I8, D1)."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import openbabel_comun  # noqa: E402
import rutas_plataforma  # noqa: E402


def test_site_packages_detecta_version_dinamicamente(tmp_path, monkeypatch):
    monkeypatch.setattr(rutas_plataforma, "ES_WINDOWS", False)
    py_dir = tmp_path / "python-embed"
    sp_312 = py_dir / "lib" / "python3.12" / "site-packages"
    sp_312.mkdir(parents=True)

    assert rutas_plataforma.site_packages_de(py_dir) == sp_312


def test_site_packages_usa_sys_version_si_no_existe_lib(tmp_path, monkeypatch):
    monkeypatch.setattr(rutas_plataforma, "ES_WINDOWS", False)
    py_dir = tmp_path / "nuevo-python"
    esperado = py_dir / "lib" / f"python{sys.version_info.major}.{sys.version_info.minor}" / "site-packages"
    assert rutas_plataforma.site_packages_de(py_dir) == esperado


def test_site_packages_windows(tmp_path, monkeypatch):
    monkeypatch.setattr(rutas_plataforma, "ES_WINDOWS", True)
    py_dir = tmp_path / "python-embed"
    assert rutas_plataforma.site_packages_de(py_dir) == py_dir / "Lib" / "site-packages"


def test_constantes_relativas_coherentes_con_plataforma():
    assert rutas_plataforma.PYTHON_REL == Path("python") / rutas_plataforma.PYTHON_BIN
    assert rutas_plataforma.VINA_REL == Path("tools/vina") / rutas_plataforma.VINA_BIN
    assert rutas_plataforma.OBABEL_REL == Path("tools/openbabel/bin") / rutas_plataforma.OBABEL_BIN
    assert rutas_plataforma.python_de(Path("/x")) == Path("/x") / rutas_plataforma.PYTHON_BIN
    assert rutas_plataforma.vina_de(Path("/t")) == Path("/t/vina") / rutas_plataforma.VINA_BIN


def test_openbabel_g6_rechaza_version_incorrecta_en_cualquier_plataforma(tmp_path, monkeypatch):
    """Control negativo D1 multiplataforma (Windows y Linux): incluso si la conversión
    PDBQT→SDF produce un SDF válido, una versión distinta a 3.1.0 falla la puerta G6."""
    import subprocess as sp

    fake_exe = tmp_path / ("obabel.exe" if sys.platform == "win32" else "obabel")
    fake_exe.write_bytes(b"stub")

    def fake_run(cmd, **_kwargs):
        if "-V" in cmd:
            return sp.CompletedProcess(cmd, 0, stdout="Open Babel 2.4.1 -- falso\n", stderr="")
        out_path = Path(cmd[cmd.index("-O") + 1])
        out_path.write_text(
            "mol\n\n\n  0  0  0  0  0  0            999 V2000\nM  END\n$$$$\n",
            encoding="utf-8",
        )
        return sp.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(openbabel_comun.subprocess, "run", fake_run)
    with pytest.raises(SystemExit, match="3.1.0"):
        openbabel_comun.verificar_conversion_real(fake_exe)


def test_openbabel_g6_rechaza_version_incorrecta_binario_posix(tmp_path):
    """Control negativo D1 con subproceso POSIX real (ejecutado en Linux/macOS)."""
    if sys.platform == "win32":
        pytest.skip("subproceso POSIX cubierto por test_openbabel_g6_rechaza_version_incorrecta_en_cualquier_plataforma")
    falso = tmp_path / "obabel-falso"
    falso.write_text(
        "#!/bin/sh\n"
        'if [ "$1" = "-V" ]; then echo "Open Babel 2.4.1 -- falso"; exit 0; fi\n'
        'out=""\n'
        'while [ $# -gt 0 ]; do\n'
        '  if [ "$1" = "-O" ]; then out="$2"; shift 2; continue; fi\n'
        '  shift\n'
        'done\n'
        'printf \'mol\\n\\n\\n  0  0  0  0  0  0            999 V2000\\nM  END\\n$$$$\\n\' > "$out"\n',
        encoding="utf-8",
    )
    falso.chmod(0o755)
    with pytest.raises(SystemExit, match="3.1.0"):
        openbabel_comun.verificar_conversion_real(falso, env={"PATH": "/usr/bin:/bin"})

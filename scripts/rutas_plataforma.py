"""Nombres de los binarios del runtime según la plataforma. Una sola fuente.

El árbol y el bundle tienen la misma disposición en Windows y en Linux; sólo
cambian los nombres que aquí se fijan. Es el espejo en Python de las
constantes `PYTHON_BIN`, `VINA_BIN` y `OBABEL_BIN` de
`frontend/src-tauri/src/backend.rs`, y de `frontend/scripts/py-embebido.mjs`.

En Linux el intérprete es CPython de python-build-standalone y
`python-embed/python` es un lanzador POSIX que hace exec de `bin/python3.11`
(`scripts/provision_python_embed_linux.py`).
"""

from __future__ import annotations

import sys
from pathlib import Path

ES_WINDOWS = sys.platform == "win32"
ES_LINUX = sys.platform.startswith("linux")

PYTHON_BIN = "python.exe" if ES_WINDOWS else "python"
VINA_BIN = "vina.exe" if ES_WINDOWS else "vina"
OBABEL_BIN = "obabel.exe" if ES_WINDOWS else "obabel"
OBABEL_MANIFIESTO = "openbabel-manifest.json" if ES_WINDOWS else "openbabel-manifest.linux.json"

PYTHON_REL = Path("python") / PYTHON_BIN
VINA_REL = Path("tools/vina") / VINA_BIN
OBABEL_REL = Path("tools/openbabel/bin") / OBABEL_BIN


def python_de(carpeta_python: Path) -> Path:
    """`<carpeta>/python.exe` en Windows, `<carpeta>/python` en Linux."""
    return carpeta_python / PYTHON_BIN


def site_packages_de(carpeta_python: Path) -> Path:
    """Resuelve `site-packages` sin fijar una versión menor de Python en POSIX."""
    if ES_WINDOWS:
        return carpeta_python / "Lib" / "site-packages"
    lib_dir = carpeta_python / "lib"
    if lib_dir.is_dir():
        candidatas = sorted(lib_dir.glob("python3.*/site-packages"))
        if candidatas:
            return candidatas[0]
    ver = f"python{sys.version_info.major}.{sys.version_info.minor}"
    return lib_dir / ver / "site-packages"


def vina_de(carpeta_tools: Path) -> Path:
    return carpeta_tools / "vina" / VINA_BIN

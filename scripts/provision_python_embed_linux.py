#!/usr/bin/env python3
"""Reconstruye `python-embed/` en LINUX desde orígenes oficiales.

Es la contraparte Linux de `provision_python_embed.py`. La distribución
«embeddable» de python.org sólo existe para Windows; en Linux el intérprete es
**python-build-standalone** (CPython relocalizable, el mismo que usa `uv`), de
la MISMA versión que el runtime distribuido, 3.11.9.

# Qué instala

La lista exacta de `backend/requirements-embed.lock.txt`, con cuatro casos
declarados:

| Paquete | De dónde | Por qué |
|---|---|---|
| torch | índice CPU de pytorch.org | la rueda de PyPI para Linux arrastra ~3 GB de CUDA; la de Windows ya es CPU |
| pdbfixer | tag v1.12 de GitHub | no está en PyPI (igual que en Windows) |
| llama_cpp_python | índice CPU del proyecto | igual que en Windows |
| ProDy | — | el lockfile lo marca `sys_platform == "win32"` |

Y una dependencia **de construcción** que no viaja: `openbabel-wheel`, la
fuente de la que `stage_openbabel_tool_linux.py` saca el programa externo.
`bundle_helper` la excluye del runtime empaquetado.

# Uso

    python3 scripts/provision_python_embed_linux.py --fetch [--force]

Necesita `uv` en el PATH (https://docs.astral.sh/uv/). Escribe el recibo
`python-embed/.runtime-fuente.json`, que `bootstrap_dev_tree.py` reconoce como
procedencia DESDE_FUENTE.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
DESTINO = RAIZ / "python-embed"
LOCKFILE = RAIZ / "backend" / "requirements-embed.lock.txt"
NOMBRE_RECIBO_FUENTE = ".runtime-fuente.json"

VERSION_PYTHON = "3.11.9"
PBS = {
    "nombre": f"CPython {VERSION_PYTHON} python-build-standalone 20240814 (x86_64-unknown-linux-gnu, install_only)",
    "url": (
        "https://github.com/astral-sh/python-build-standalone/releases/download/20240814/"
        "cpython-3.11.9+20240814-x86_64-unknown-linux-gnu-install_only.tar.gz"
    ),
    # Medido descargando esta URL el 2026-12-22.
    "sha256": "9a332ba354f3b4e8a96a15db6b2805a7a31dcc1b6b9c1b7b93e5246949fbb50f",
    "bytes": 29712505,
    "procedencia": "astral-sh/python-build-standalone, publicación 20240814",
}
INDICE_TORCH_CPU = "https://download.pytorch.org/whl/cpu"
INDICE_LLAMA_CPU = "https://abetlen.github.io/llama-cpp-python/whl/cpu"
PDBFIXER = "pdbfixer @ https://github.com/openmm/pdbfixer/archive/refs/tags/v1.12.tar.gz"
OPENBABEL_CONSTRUCCION = "openbabel-wheel==3.1.1.23"

APARTE = {"torch", "pip", "pdbfixer", "llama_cpp_python", "prody"}


def sha256(ruta: Path) -> str:
    h = hashlib.sha256()
    with ruta.open("rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


def nombre(requisito: str) -> str:
    base = requisito.split(";")[0]
    for sep in ("==", ">=", "<=", "~=", "!=", ">", "<", " @"):
        base = base.split(sep)[0]
    return base.strip().lower().replace("-", "_")


def lineas_del_lock() -> list[str]:
    return [l.strip() for l in LOCKFILE.read_text(encoding="utf-8").splitlines()
            if l.strip() and not l.lstrip().startswith("#")]


def version_de(paquete: str, lineas: list[str]) -> str:
    for linea in lineas:
        if nombre(linea) == paquete:
            return linea.split(";")[0].strip()
    raise SystemExit(f"{paquete} no está en {LOCKFILE.name}")


def uv(*args: str) -> None:
    orden = ["uv", "pip", "install", "--python", str(DESTINO / "python"),
             "--break-system-packages", *args]
    print("  $", " ".join(orden[3:])[:160])
    subprocess.run(orden, check=True)


LANZADOR = """#!/bin/sh
# Intérprete del runtime de MolDesign (scripts/provision_python_embed_linux.py).
# No es un enlace simbólico a propósito: bin/python3.11 busca su biblioteca en
# $ORIGIN/../lib, y un empaquetador que copiara el enlace como archivo lo
# rompería. `exec` conserva el PID, así que Tauri sigue siendo dueño del proceso.
exec "$(dirname -- "$(readlink -f -- "$0")")/bin/python3.11" "$@"
"""


def escribir_lanzador() -> None:
    destino = DESTINO / "python"
    if destino.is_symlink() or destino.exists():
        destino.unlink()
    destino.write_text(LANZADOR, encoding="utf-8")
    destino.chmod(0o755)


def aprovisionar(forzar: bool) -> None:
    if shutil.which("uv") is None:
        raise SystemExit("Hace falta `uv` en el PATH: https://docs.astral.sh/uv/")
    if DESTINO.exists() and any(DESTINO.iterdir()):
        if not forzar:
            raise SystemExit(f"`{DESTINO.name}/` ya existe; repite con --force para reemplazarlo.")
        shutil.rmtree(DESTINO)
    lineas = lineas_del_lock()

    with tempfile.TemporaryDirectory(prefix="moldesign-pbs-") as tmp:
        archivo = Path(tmp) / "cpython.tar.gz"
        print(f"Bajando {PBS['nombre']}…")
        urllib.request.urlretrieve(PBS["url"], archivo)  # noqa: S310
        if archivo.stat().st_size != PBS["bytes"] or sha256(archivo) != PBS["sha256"]:
            raise SystemExit("La descarga de CPython no es la declarada (tamaño o SHA-256). Se descarta.")
        with tarfile.open(archivo) as tar:
            tar.extractall(tmp, filter="data")
        shutil.move(str(Path(tmp) / "python"), DESTINO)

    # python-build-standalone se marca EXTERNALLY-MANAGED; este intérprete es
    # privado del producto y sólo lo modifica este script.
    (DESTINO / "lib" / "python3.11" / "EXTERNALLY-MANAGED").unlink(missing_ok=True)
    # La MISMA ruta que espera Rust (`backend.rs`: PYTHON_BIN = "python").
    escribir_lanzador()

    print("Dependencias del lockfile:")
    uv("--index-url", INDICE_TORCH_CPU, version_de("torch", lineas))
    normales = [l for l in lineas if nombre(l) not in APARTE]
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
        f.write("\n".join(normales) + "\n")
        lista = f.name
    uv("-r", lista, version_de("pip", lineas))
    uv(PDBFIXER)
    uv("--extra-index-url", INDICE_LLAMA_CPU, "--only-binary", "llama_cpp_python",
       version_de("llama_cpp_python", lineas))
    print("Dependencia de construcción (no viaja en el runtime):")
    uv("--only-binary", ":all:", OPENBABEL_CONSTRUCCION)
    # `aimsim-core` arrastra `padelpy` (empaqueta PaDEL-Descriptor.jar bajo AGPL-3.0)
    # como dependencia transitiva; retirarlo de inmediato para que `python-embed/`
    # coincida con el lockfile y pase `check_copyleft_en_runtime.py`.
    subprocess.run(
        [str(DESTINO / "python"), "-m", "pip", "uninstall", "-y", "padelpy"],
        check=False,
    )

    recibo = {
        "formato": 1,
        "via": "orígenes oficiales para Linux (python-build-standalone + PyPI)",
        "plataforma": "linux-x86_64",
        "python": VERSION_PYTHON,
        "dependencias_instaladas": True,
        "lockfile": LOCKFILE.relative_to(RAIZ).as_posix(),
        "lockfile_sha256": sha256(LOCKFILE),
        "descargas": [PBS],
        "casos_especiales": [
            {"paquete": "torch", "origen": INDICE_TORCH_CPU, "motivo": "rueda CPU; la de PyPI para Linux trae CUDA"},
            {"paquete": "pdbfixer", "origen": PDBFIXER.split(" @ ")[1], "motivo": "no está en PyPI"},
            {"paquete": "llama_cpp_python", "origen": INDICE_LLAMA_CPU, "motivo": "ruedas del propio proyecto"},
            {"paquete": "ProDy", "origen": "—", "motivo": "el lockfile lo limita a win32"},
            {"paquete": "openbabel-wheel", "origen": "PyPI", "motivo": "sólo construcción: fuente de tools/openbabel"},
        ],
        "no_garantiza": (
            "bytes idénticos al runtime de Windows: son otras ruedas (manylinux). "
            "Garantiza la lista de nombres y versiones del lockfile."
        ),
    }
    (DESTINO / NOMBRE_RECIBO_FUENTE).write_text(
        json.dumps(recibo, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    print(f"Listo: {DESTINO.relative_to(RAIZ)}/ con recibo {NOMBRE_RECIBO_FUENTE}")


def escribir_solo_recibo() -> None:
    """Para un python-embed ya aprovisionado a mano con los mismos pasos."""
    escribir_lanzador()
    if not (DESTINO / "python").exists():
        raise SystemExit("No hay python-embed/python.")
    v = subprocess.run([str(DESTINO / "python"), "-c", "import platform;print(platform.python_version())"],
                       capture_output=True, text=True, check=True).stdout.strip()
    if v != VERSION_PYTHON:
        raise SystemExit(f"python-embed es {v}, no {VERSION_PYTHON}.")
    recibo = {
        "formato": 1,
        "via": "orígenes oficiales para Linux (python-build-standalone + PyPI)",
        "plataforma": "linux-x86_64",
        "python": VERSION_PYTHON,
        "dependencias_instaladas": True,
        "lockfile": LOCKFILE.relative_to(RAIZ).as_posix(),
        "lockfile_sha256": sha256(LOCKFILE),
        "descargas": [PBS],
        "nota": "aprovisionado con los pasos de este script, ejecutados uno a uno",
    }
    (DESTINO / NOMBRE_RECIBO_FUENTE).write_text(
        json.dumps(recibo, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    print(f"Recibo escrito: python-embed/{NOMBRE_RECIBO_FUENTE}")


def main() -> int:
    if not sys.platform.startswith("linux"):
        raise SystemExit("Este script es para Linux; en Windows usa provision_python_embed.py.")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--fetch", action="store_true", help="aprovisionar python-embed/")
    ap.add_argument("--force", action="store_true", help="reemplazar un python-embed/ existente")
    ap.add_argument("--solo-recibo", action="store_true",
                    help="escribir el recibo de un python-embed ya aprovisionado con estos pasos")
    args = ap.parse_args()
    if args.solo_recibo:
        escribir_solo_recibo()
    elif args.fetch:
        aprovisionar(args.force)
    else:
        ap.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

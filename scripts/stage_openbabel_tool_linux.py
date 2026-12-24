#!/usr/bin/env python3
r"""Materializa Open Babel como HERRAMIENTA EXTERNA en `tools/openbabel/` — Linux.

Es la contraparte Linux de `stage_openbabel_tool.py` y aplica la misma
decisión (docs/79_ADR_FRONTERA_OPEN_BABEL.md): Open Babel es un programa
independiente GPL-2.0-only que MolDesign invoca por subproceso, nunca importa.

# Qué cambia respecto a Windows, y por qué

En Windows `obabel.exe` encuentra sus plugins (`*.obf`) y sus datos junto a sí
mismo. El binario del wheel de Linux, no: busca los plugins en la ruta
absoluta con la que se compiló y, sin `BABEL_LIBDIR`, contesta «Unable to find
OpenBabel plugins» y no convierte nada (medido el 2026-12-22 con `env -i`).

Por eso `bin/obabel` es un lanzador POSIX de cuatro líneas que fija
`BABEL_LIBDIR`, `BABEL_DATADIR` y `LD_LIBRARY_PATH` relativos a su propia
carpeta y ejecuta `bin/obabel.bin`, el ELF del wheel. Fija esas variables
SIEMPRE, ignorando las del usuario: un Open Babel o unos plugins del sistema
producirían un resultado que el informe atribuiría a la versión y los hashes de
este manifiesto, que es lo mismo que prohíbe resolver por `PATH`.

El manifiesto lleva el hash de TODOS los archivos (lanzador incluido), y el
adaptador verifica el del ejecutable antes de cada uso.

# Salida

    tools/openbabel/bin/obabel                    lanzador (el «ejecutable»)
    tools/openbabel/bin/obabel.bin                ELF del wheel
    tools/openbabel/lib/                          libopenbabel, libinchi, plugins y
                                                  las bibliotecas vendorizadas del wheel
    tools/openbabel/share/openbabel/<ver>/        tablas de datos
    tools/openbabel/openbabel-manifest.linux.json versión, hashes, procedencia

El manifiesto de Windows (`openbabel-manifest.json`) no se toca: los dos
conviven y el adaptador elige por plataforma.

# Uso

    python-embed/python scripts/stage_openbabel_tool_linux.py          # escribe
    python-embed/python scripts/stage_openbabel_tool_linux.py --check  # falla si difiere
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import stat
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from openbabel_comun import (
    MUESTRA_PDBQT,
    SCHEMA_VERSION,
    VERSION_REPORTADA as VERSION_INTERNA,
    serializar,
    sha256,
    verificar_conversion_real,
)
from rutas_plataforma import site_packages_de

RAIZ = Path(__file__).resolve().parents[1]
DESTINO = RAIZ / "tools" / "openbabel"
MANIFIESTO = DESTINO / "openbabel-manifest.linux.json"
LICENCIA = DESTINO / "LICENSE-GPL-2.0.txt"
GPL2_EN_EL_ARBOL = RAIZ / "frontend" / "public" / "legal" / "licenses" / "OpenBabel-GPL-2.0.txt"

SITE = site_packages_de(RAIZ / "python-embed")
FUENTE_WHEEL = SITE / "openbabel"
LIBS_WHEEL = SITE / "openbabel_wheel.libs"

EJECUTABLE = "bin/obabel"

#: Directorios de primer nivel que este script posee dentro de tools/openbabel/.
#: Lo demás (fuentes, receta, manifiesto de Windows, licencia) no se toca.
PROPIOS = ("bin", "lib", "share")

PROCEDENCIA = {
    "paquete": "openbabel-wheel",
    "version_paquete": "3.1.1.23",
    "wheel": "openbabel_wheel-3.1.1.23-cp311-cp311-manylinux2014_x86_64.manylinux_2_17_x86_64.whl",
    # Medido el 2026-12-22 sobre el archivo que sirve PyPI (`pip download`).
    "wheel_sha256": "733ebba8a93786674d173e0651be894b2debd3cc68a2c4be62739207d51ba257",
    "plataforma": "CPython 3.11, Linux x86-64 (manylinux2014)",
    "empaquetador_repo": "https://github.com/njzjz/openbabel-wheel",
    "empaquetador_commit": "c6b2731dbd0a559ee56b8084b6d9997df1beb16f",
    "fuentes_incorporadas_repo": "https://github.com/njzjz/openbabel",
    "fuentes_incorporadas_commit": "77993b9a3b96fb9bd86249098beb97ab0fcbafc6",
    "upstream": "https://github.com/openbabel/openbabel",
    "upstream_version": "3.1.1",
    "licencia_spdx": "GPL-2.0-only",
}

LANZADOR = f"""#!/bin/sh
# Lanzador de Open Babel empaquetado por MolDesign (ver stage_openbabel_tool_linux.py).
# Fija SIEMPRE sus rutas: nunca usa plugins, datos ni bibliotecas del sistema.
d=$(CDPATH= cd -- "$(dirname -- "$(readlink -f -- "$0")")/.." && pwd)
BABEL_LIBDIR="$d/lib/openbabel/{VERSION_INTERNA}" BABEL_DATADIR="$d/share/openbabel/{VERSION_INTERNA}" \\
LD_LIBRARY_PATH="$d/lib:$d/lib/vendor" exec "$d/bin/obabel.bin" "$@"
"""


def _copiar(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst, follow_symlinks=True)


def recolectar(destino: Path) -> dict[str, str]:
    if not (FUENTE_WHEEL / "bin" / "obabel").is_file():
        raise SystemExit(
            f"No existe {FUENTE_WHEEL}/bin/obabel.\n"
            "Instala el wheel de construcción en python-embed:\n"
            "  uv pip install --python python-embed/python --break-system-packages "
            "--only-binary :all: openbabel-wheel==3.1.1.23"
        )
    origen = "openbabel-wheel 3.1.1.23 (payload del wheel, manylinux2014)"
    origenes: dict[str, str] = {}

    def copiar(src: Path, relativa: str, etiqueta: str = origen) -> None:
        _copiar(src, destino / relativa)
        origenes[relativa] = etiqueta

    copiar(FUENTE_WHEEL / "bin" / "obabel", "bin/obabel.bin")
    # Bibliotecas: se copian los archivos reales con el nombre de su SONAME,
    # que es lo que busca el cargador. Sin enlaces simbólicos: un enlace en un
    # paquete .deb o en un manifiesto con hashes es una fuente de sorpresas.
    for soname in ("libopenbabel.so.7", "libinchi.so.0"):
        copiar(FUENTE_WHEEL / "lib" / soname, f"lib/{soname}")
    plugins = FUENTE_WHEEL / "lib" / "openbabel" / VERSION_INTERNA
    for so in sorted(plugins.glob("*.so")):
        copiar(so, f"lib/openbabel/{VERSION_INTERNA}/{so.name}")
    if LIBS_WHEEL.is_dir():
        for so in sorted(LIBS_WHEEL.iterdir()):
            if so.is_file():
                copiar(so, f"lib/vendor/{so.name}", "openbabel-wheel (biblioteca vendorizada por auditwheel)")
    datos = FUENTE_WHEEL / "share" / "openbabel" / VERSION_INTERNA
    for archivo in sorted(p for p in datos.rglob("*") if p.is_file()):
        copiar(archivo, f"share/openbabel/{VERSION_INTERNA}/{archivo.relative_to(datos).as_posix()}")

    lanzador = destino / EJECUTABLE
    lanzador.write_text(LANZADOR, encoding="utf-8")
    origenes[EJECUTABLE] = "lanzador de MolDesign (fija BABEL_LIBDIR/BABEL_DATADIR)"
    for rel in ("bin/obabel", "bin/obabel.bin"):
        p = destino / rel
        p.chmod(p.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    if destino == DESTINO and not LICENCIA.is_file():
        shutil.copy2(GPL2_EN_EL_ARBOL, LICENCIA)
    return origenes


def construir_manifiesto(destino: Path, origenes: dict[str, str]) -> dict:
    archivos = {}
    for rel in sorted(origenes):
        ruta = destino / rel
        archivos[rel] = {"bytes": ruta.stat().st_size, "sha256": sha256(ruta), "origen": origenes[rel]}
    return {
        "schema_version": SCHEMA_VERSION,
        "programa": "Open Babel",
        "plataforma": "linux-x86_64",
        "papel": (
            "Programa independiente invocado por MolDesign como herramienta de "
            "línea de órdenes mediante subproceso. NO se enlaza ni se importa."
        ),
        "licencia_spdx": PROCEDENCIA["licencia_spdx"],
        "licencia_texto": LICENCIA.name,
        "sin_garantia": (
            "Open Babel se distribuye SIN NINGUNA GARANTÍA; véanse las secciones "
            "11 y 12 de la GPLv2."
        ),
        "ejecutable": EJECUTABLE,
        "version_paquete": PROCEDENCIA["version_paquete"],
        "version_reportada_por_el_binario": VERSION_INTERNA,
        "procedencia": PROCEDENCIA,
        "archivos": archivos,
    }


def conversion_real(destino: Path) -> str:
    """Una conversión PDBQT→SDF de verdad, con el entorno vacío y puerta G6 (`3.1.0`)."""
    exe = destino / EJECUTABLE
    return verificar_conversion_real(
        exe,
        env={"PATH": "/usr/bin:/bin"},
        version_esperada=VERSION_INTERNA,
    )


def main() -> int:
    if not sys.platform.startswith("linux"):
        raise SystemExit("Este script es para Linux; en Windows usa stage_openbabel_tool.py.")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="comprobar sin escribir")
    args = ap.parse_args()

    if args.check:
        if not MANIFIESTO.is_file():
            print(f"[openbabel-linux] falta {MANIFIESTO.relative_to(RAIZ)}")
            return 1
        manifiesto = json.loads(MANIFIESTO.read_text(encoding="utf-8"))
        declarados = manifiesto.get("archivos", {})
        problemas: list[str] = []
        for rel, info in declarados.items():
            ruta = DESTINO / rel
            if not ruta.is_file():
                problemas.append(f"ausente: {rel}")
            elif ruta.stat().st_size != info["bytes"]:
                problemas.append(f"tamaño distinto: {rel}")
            elif sha256(ruta) != info["sha256"]:
                problemas.append(f"hash distinto: {rel}")
        for rel_exe in (EJECUTABLE, "bin/obabel.bin"):
            ruta_exe = DESTINO / rel_exe
            if ruta_exe.is_file() and not os.access(ruta_exe, os.X_OK):
                problemas.append(f"sin bit de ejecución: {rel_exe}")
        for carpeta in PROPIOS:
            raiz_sub = DESTINO / carpeta
            if not raiz_sub.is_dir():
                continue
            for archivo in sorted(p for p in raiz_sub.rglob("*") if p.is_file()):
                rel = archivo.relative_to(DESTINO).as_posix()
                if rel not in declarados:
                    problemas.append(f"no declarado en el manifiesto: {rel}")
        if not manifiesto.get("verificacion"):
            problemas.append("falta campo 'verificacion' en el manifiesto (puerta G6)")
        if problemas:
            print(f"[openbabel-linux] {len(problemas)} problema(s): {problemas[:10]}")
            return 1
        version = conversion_real(DESTINO)
        print(f"[openbabel-linux] {len(declarados)} archivos coinciden; convierte PDBQT→SDF ({version.splitlines()[0]})")
        return 0

    for nombre in PROPIOS:
        shutil.rmtree(DESTINO / nombre, ignore_errors=True)
    origenes = recolectar(DESTINO)
    version = conversion_real(DESTINO)
    manifiesto = construir_manifiesto(DESTINO, origenes)
    manifiesto["verificacion"] = (
        f"Staging verificado ejecutando el binario: contesta {version!r} y "
        "convierte PDBQT→SDF a un SDF válido."
    )
    MANIFIESTO.write_text(serializar(manifiesto), encoding="utf-8")
    print(f"[openbabel-linux] {len(origenes)} archivos en {DESTINO.relative_to(RAIZ)}; {version.splitlines()[0]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

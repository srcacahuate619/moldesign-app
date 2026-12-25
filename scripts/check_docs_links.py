"""Detecta enlaces Markdown locales rotos en la documentación.

Uso:
    python scripts/check_docs_links.py --report
    python scripts/check_docs_links.py --check

No consulta la red: sólo valida rutas relativas a cada archivo Markdown. Los
links HTTP(S), mailto, anchors internos y referencias externas se omiten a
propósito; un link checker HTTP pertenece a una campaña separada porque no
debe volver frágil el build desktop por disponibilidad de terceros.
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
LINK = re.compile(r"(?<!\!)\[[^\]]*\]\(([^)]+)\)")
EXTERNAL_PREFIXES = ("#", "http://", "https://", "mailto:", "tel:", "data:")
RUTA_ABSOLUTA = re.compile(r"^(?:[A-Za-z]:[\\/]|[\\/])")


def _local_target(raw_target: str) -> str | None:
    target = raw_target.strip()
    if target.startswith("<") and ">" in target:
        target = target[1 : target.index(">")].strip()
    else:
        # Markdown admite un título opcional: (file.md "título").
        target = target.split(maxsplit=1)[0]

    if not target or target.lower().startswith(EXTERNAL_PREFIXES):
        return None
    return target.split("#", maxsplit=1)[0].split("?", maxsplit=1)[0]


RETENIDOS = ROOT / "scripts" / "retenidos_del_publico.txt"
OMITIDOS = ROOT / "scripts" / "omitidos_del_arbol_publico.txt"


def _rutas_de_lista(lista: Path) -> tuple[set[Path], tuple[Path, ...]]:
    """Ficheros y carpetas (entradas que acaban en «/») declarados en una lista de rutas del repositorio."""
    if not lista.is_file():
        return set(), ()
    ficheros: set[Path] = set()
    carpetas: list[Path] = []
    for linea in lista.read_text(encoding="utf-8").splitlines():
        entrada = linea.strip()
        if not entrada or entrada.startswith("#"):
            continue
        if entrada.endswith("/"):
            carpetas.append((ROOT / entrada.rstrip("/")).resolve())
        else:
            ficheros.add((ROOT / entrada).resolve())
    return ficheros, tuple(carpetas)


def _retenidos() -> set[Path]:
    """Rutas retenidas del repositorio público, declaradas en retenidos_del_publico.txt.

    Un enlace a un documento retenido (un manuscrito sin enviar) está roto en el
    repositorio público POR DECISIÓN, no por descuido: la lista es la fuente de
    verdad de esa decisión. Sin esto, la CI del repositorio público fallaba en 23
    enlaces que en el de desarrollo eran válidos (medido el 2026-09-24).
    """
    return _rutas_de_lista(RETENIDOS)[0]


def _fuera_del_publico() -> tuple[set[Path], tuple[Path, ...]]:
    """Retenidos más omitidos (omitidos_del_arbol_publico.txt: material interno fuera de la punta pública)."""
    ret_f, ret_c = _rutas_de_lista(RETENIDOS)
    omi_f, omi_c = _rutas_de_lista(OMITIDOS)
    return ret_f | omi_f, ret_c + omi_c


def _excluido_del_publico(destino: Path, ficheros: set[Path], carpetas: tuple[Path, ...]) -> bool:
    return destino in ficheros or any(destino == c or c in destino.parents for c in carpetas)


def lineas_en_bloques_de_codigo(lineas: list[str]) -> set[int]:
    """Índices (desde 0) de las líneas dentro de un bloque cercado (``` o ~~~), vallas incluidas.

    Un SMARTS como `[CX3](=[OX1])` o un SMILES como `C[C@H](CS)` dentro de un bloque no es un enlace Markdown, y la
    expresión de enlace lo tomaba por uno (`patrones.md`, 2026-11-15: «=[OX1]» salía como enlace roto). Sólo cuentan los
    bloques que se CIERRAN: una valla sin pareja no puede esconder el resto del archivo, que se sigue revisando.
    """
    dentro: set[int] = set()
    abierta: tuple[int, str] | None = None
    for i, linea in enumerate(lineas):
        valla = linea.lstrip()[:3]
        if valla not in ("```", "~~~"):
            continue
        if abierta is None:
            abierta = (i, valla)
        elif valla == abierta[1]:
            dentro.update(range(abierta[0], i + 1))
            abierta = None
    return dentro


def _documentos_a_comprobar() -> list[Path]:
    """Todos los Markdown de documentación: `docs/`, raíz, `site/` y `frontend/public/legal/`."""
    candidatos: list[Path] = []
    if DOCS.is_dir():
        candidatos.extend(sorted(DOCS.rglob("*.md")))
    for nombre in (
        "README.md",
        "AGENTS.md",
        "CONTRIBUTING.md",
        "BUILD_GUIDE.md",
        "SECURITY.md",
        "PRIVACY.md",
        "ROADMAP.md",
    ):
        ruta = ROOT / nombre
        if ruta.is_file():
            candidatos.append(ruta)
    for carpeta in (ROOT / "site", ROOT / "frontend" / "public" / "legal"):
        if carpeta.is_dir():
            candidatos.extend(sorted(carpeta.rglob("*.md")))
    return sorted(set(candidatos))


def find_broken_links() -> list[tuple[Path, int, str]]:
    broken: list[tuple[Path, int, str]] = []
    excluidos_f, excluidos_c = _fuera_del_publico()
    for source in _documentos_a_comprobar():
        lineas = source.read_text(encoding="utf-8").splitlines()
        en_codigo = lineas_en_bloques_de_codigo(lineas)
        for line_number, line in enumerate(lineas, start=1):
            if line_number - 1 in en_codigo:
                continue
            # Un SMILES como ``C[C@H](CS)`` no es un enlace Markdown.
            prose = re.sub(r"`[^`]*`", "", line)
            for raw_target in LINK.findall(prose):
                target = _local_target(raw_target)
                if target is None:
                    continue
                # Una ruta absoluta sólo existe en la máquina que la escribió: `F:/Backups/…` pasaba en
                # local y caía en la CI, que no tiene ese disco (medido en Linux el 2026-10-31).
                if RUTA_ABSOLUTA.match(target):
                    broken.append((source, line_number, raw_target))
                    continue
                destino = (source.parent / target).resolve()
                if not destino.exists() and not _excluido_del_publico(destino, excluidos_f, excluidos_c):
                    broken.append((source, line_number, raw_target))
    return broken


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--report", action="store_true", help="informa sin fallar")
    mode.add_argument("--check", action="store_true", help="falla si hay enlaces locales rotos")
    args = parser.parse_args()

    broken = find_broken_links()
    if broken:
        print(f"Enlaces locales rotos: {len(broken)}")
        for source, line_number, target in broken:
            print(f" - {source.relative_to(ROOT)}:{line_number} -> {target}")
        return 1 if args.check else 0

    print("Documentación: todos los enlaces locales son válidos")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

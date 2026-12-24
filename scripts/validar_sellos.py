#!/usr/bin/env python3
r"""validar_sellos.py — que los experimentos sellados se puedan comprobar desde un clon.

# El problema, medido el 2026-09-23

En un clon limpio del repositorio (Git para Windows, `core.autocrlf=true`)
sólo validaban **12 de 167** experimentos sellados. En la máquina del mantenedor
validaban casi todos. Tres causas, ninguna científica:

1. **Fin de línea.** Muchos activos sellados viven fuera de
   `scripts/artifacts_science/` sin el atributo `-text`: al desprotegerlos, git
   los reescribe con CRLF y su SHA-256 ya no es el sellado.
2. **Ficheros que no viajan.** PDBBind (su licencia no permite redistribuirlo),
   el runtime que aprovisiona `bootstrap_dev_tree.py`, datasets derivados.
   `experiment_manifest.py validate` no distingue «no distribuido» de «roto».
3. **Activos que cambiaron después del sello** (módulos vivos sellados; ver la
   regla 4 del programa experimental). Ésos fallaban también en local.

# Qué hace

Recorre todos los manifiestos con las mismas funciones que
`scripts/experiment_manifest.py` —que no se modifica: está sellado como activo en
26 experimentos— y clasifica cada fichero sellado:

    VERIFICADO        presente y con el hash original, sin mantenimiento
    MANTENIDO         presente con hash re-sellado; no acredita código productor
    VERIFICADO_GZ     PDB ausente pero bytes exactos recuperables desde .pdb.gz
    EN_COPIA          el fichero vivo cambió y una copia conserva el hash sellado
    MANTENIDO_EN_COPIA el activo re-sellado cambió otra vez; el hash re-sellado
                      sigue conservado, sin certificar el productor original
    NO_DISTRIBUIDO    ausente y declarado en scripts/sellos_no_distribuidos.json
    DISTINTO          presente con otro hash y sin divergencia   → fallo
    AUSENTE           ausente y no declarado                     → fallo

`--check` sale con 1 si hay algún fallo o un manifiesto no pasa el esquema.
`--gitattributes` regenera, en `.gitattributes`, el bloque de activos sellados
de texto fuera de `artifacts_science/` que tienen que viajar sin conversión.

    python scripts/validar_sellos.py --check [--detalle]
    python scripts/validar_sellos.py --gitattributes
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import importlib.util
import json
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
ARTEFACTOS = RAIZ / "scripts" / "artifacts_science"
TABLA = RAIZ / "scripts" / "sellos_no_distribuidos.json"
GITATTRIBUTES = RAIZ / ".gitattributes"
CAMPOS = ("dataset_hashes", "model_hashes", "binary_hashes", "assets_hashes")
INICIO = "# >>> activos sellados sin conversión de fin de línea (scripts/validar_sellos.py --gitattributes)"
FIN = "# <<< activos sellados"


def _cargar_manifest_tool():
    ruta = RAIZ / "scripts" / "experiment_manifest.py"
    spec = importlib.util.spec_from_file_location("experiment_manifest", ruta)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _no_distribuido(tabla: list[dict], experimento: str, ruta: str) -> dict | None:
    for e in tabla:
        if (ruta.startswith(e["prefijo"])
                and ruta in e.get("rutas", [ruta])
                and experimento in e.get("experimentos", [experimento])):
            return e
    return None


def revisar(detalle: bool = False) -> tuple[Counter, dict]:
    em = _cargar_manifest_tool()
    declaracion = json.loads(TABLA.read_text(encoding="utf-8"))
    tabla = declaracion["entradas"]
    divergencias = {(d["experimento"], d["ruta"]): d for d in declaracion.get("divergencias_declaradas", [])}
    sin_manifest_declarados: dict[str, dict] = declaracion.get("directorios_sin_manifest", {})
    esquema = em._load_schema()
    base = em._git_toplevel()
    totales: Counter = Counter()
    fallos: dict = defaultdict(list)
    no_distribuidos: Counter = Counter()
    maintained_experiments: set[str] = set()
    vistos_sin_manifest: set[str] = set()
    # C15 (auditoría 1.0.4): iterar TODOS los subdirectorios de artifacts_science/,
    # no sólo los que tienen manifest.json, para que una carpeta sin sellar nunca
    # quede en punto ciego.
    for exp_dir in sorted(p for p in ARTEFACTOS.iterdir() if p.is_dir()):
        exp = exp_dir.name
        manifest_path = exp_dir / "manifest.json"
        if not manifest_path.is_file():
            vistos_sin_manifest.add(exp)
            decl = sin_manifest_declarados.get(exp)
            if decl is None:
                totales["SIN_MANIFEST"] += 1
                fallos[exp].append(
                    "SIN_MANIFEST: directorio en artifacts_science/ sin manifest.json ni declaración explícita"
                )
                continue
            totales["SIN_MANIFEST_DECLARADO"] += 1
            congelados = decl.get("hashes_congelados") or {}
            rutas_en_disco = {
                f.relative_to(RAIZ).as_posix()
                for f in exp_dir.rglob("*")
                if f.is_file()
            }
            for guardada, esperado in congelados.items():
                norm = guardada.replace("\\", "/")
                resuelta = RAIZ / norm
                if not resuelta.is_file():
                    totales["AUSENTE"] += 1
                    fallos[exp].append(f"AUSENTE: {norm}")
                elif em._sha256_file(str(resuelta)) == esperado:
                    totales["VERIFICADO"] += 1
                else:
                    totales["DISTINTO"] += 1
                    fallos[exp].append(f"DISTINTO: {norm}")
            for extra in sorted(rutas_en_disco - {k.replace("\\", "/") for k in congelados}):
                totales["DISTINTO"] += 1
                fallos[exp].append(f"ARCHIVO_NO_DECLARADO: {extra}")
            continue
        if exp in sin_manifest_declarados:
            fallos[exp].append(
                "EXCEPCION_OBSOLETA: declarado en directorios_sin_manifest pero ya tiene manifest.json"
            )
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        errores: list[str] = []
        em._validate(manifest, esquema, "$", errores)
        for e in errores:
            fallos[exp].append(f"ESQUEMA: {e}")
        if not manifest.get("sealed"):
            totales["sin_sellar"] += 1
            continue
        totales["sellados"] += 1
        maintenance = manifest.get("seal_maintenance") or []
        maintained_paths = {e["path"].replace("\\", "/") for e in maintenance}
        if maintenance:
            maintained_experiments.add(exp)
            totales["eventos_mantenimiento"] += len(maintenance)
        for campo in CAMPOS:
            for guardada, esperado in (manifest.get(campo) or {}).items():
                resuelta = em._resolve_stored_path(guardada, base)
                if not Path(resuelta).is_file():
                    # Una copia comprimida sí conserva los bytes científicos.
                    compressed = Path(resuelta + ".gz")
                    if guardada.startswith("data/targets/") and compressed.is_file():
                        digest = hashlib.sha256()
                        try:
                            with gzip.open(compressed, "rb") as stream:
                                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                                    digest.update(chunk)
                        except (OSError, EOFError):
                            fallos[exp].append(f"GZ_INVALIDO: {guardada}")
                            totales["DISTINTO"] += 1
                            continue
                        if digest.hexdigest() == esperado:
                            totales["VERIFICADO_GZ"] += 1
                        else:
                            fallos[exp].append(f"GZ_DISTINTO: {guardada}")
                            totales["DISTINTO"] += 1
                        continue
                    entrada = _no_distribuido(tabla, exp, guardada)
                    if entrada:
                        totales["NO_DISTRIBUIDO"] += 1
                        no_distribuidos[entrada["clase"]] += 1
                    else:
                        totales["AUSENTE"] += 1
                        fallos[exp].append(f"AUSENTE: {guardada}")
                    continue
                if em._sha256_file(resuelta) == esperado:
                    if guardada.replace("\\", "/") in maintained_paths:
                        totales["MANTENIDO"] += 1
                    else:
                        totales["VERIFICADO"] += 1
                    continue
                div = divergencias.get((exp, guardada.replace("\\", "/")))
                copia = RAIZ / div["copia_conservada"] if div else None
                if div and div["hash_sellado"] == esperado and copia.is_file() and em._sha256_file(copia) == esperado:
                    if guardada.replace("\\", "/") in maintained_paths:
                        totales["MANTENIDO_EN_COPIA"] += 1
                    else:
                        totales["EN_COPIA"] += 1
                else:
                    totales["DISTINTO"] += 1
                    fallos[exp].append(f"DISTINTO: {guardada}")
    for exp_decl in sorted(set(sin_manifest_declarados) - vistos_sin_manifest):
        if not (ARTEFACTOS / exp_decl).is_dir():
            fallos[exp_decl].append(
                "EXCEPCION_OBSOLETA: declarado en directorios_sin_manifest pero el directorio no existe"
            )
    return totales, {
        "fallos": dict(fallos), "no_distribuidos": dict(no_distribuidos),
        "experimentos_mantenidos": len(maintained_experiments),
    }


def _activos_de_texto_fuera() -> list[str]:
    """Rutas selladas y versionadas que no cubre `scripts/artifacts_science/** -text`.

    Incluye las copias conservadas de `divergencias_declaradas`: su hash es el sellado, así
    que tampoco pueden cambiar de fin de línea. La de PREP-01 (`scripts/historical_sources/`)
    estaba en git con LF y sólo validaba donde git la desprotegía con CRLF (2026-10-22).
    Declarar `-text` un binario es inocuo, así que no se distingue.
    """
    rastreadas = set(subprocess.run(["git", "-C", str(RAIZ), "ls-files"], capture_output=True, text=True,
                                    encoding="utf-8").stdout.splitlines())
    candidatas = set()
    for manifest_path in ARTEFACTOS.glob("*/manifest.json"):
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        for campo in CAMPOS:
            candidatas.update(guardada.replace("\\", "/") for guardada in manifest.get(campo) or {})
    declaracion = json.loads(TABLA.read_text(encoding="utf-8"))
    candidatas.update(d["copia_conservada"].replace("\\", "/") for d in declaracion.get("divergencias_declaradas", []))
    return sorted(r for r in candidatas if r in rastreadas and not r.startswith("scripts/artifacts_science/"))


def con_conversion(rutas: list[str]) -> list[str]:
    """Las rutas a las que git todavía puede cambiar el fin de línea (atributo `text` no desactivado)."""
    if not rutas:
        return []
    # -z y bytes: en Windows, una tubería en modo texto le mandaría a git «ruta\r».
    salida = subprocess.run(["git", "-C", str(RAIZ), "check-attr", "-z", "--stdin", "text"],
                            input="".join(r + "\0" for r in rutas).encode("utf-8"), capture_output=True,
                            check=True).stdout.decode("utf-8").split("\0")
    ternas = zip(salida[0::3], salida[1::3], salida[2::3])
    return [ruta for ruta, _, valor in ternas if valor != "unset"]


def escribir_gitattributes() -> int:
    rutas = _activos_de_texto_fuera()
    bruto = GITATTRIBUTES.read_bytes().decode("utf-8")
    nl = "\r\n" if "\r\n" in bruto else "\n"
    texto = bruto.replace("\r\n", "\n")
    bloque = (INICIO + "\n# Su SHA-256 está en un manifiesto sellado: git no puede reescribir sus bytes.\n"
              + "".join(f"{r} -text\n" for r in rutas) + FIN + "\n")
    if INICIO in texto:
        antes, resto = texto.split(INICIO, 1)
        texto = antes + bloque + resto.split(FIN + "\n", 1)[1]
    else:
        texto = texto.rstrip("\n") + "\n\n" + bloque
    GITATTRIBUTES.write_bytes(texto.replace("\n", nl).encode("utf-8"))
    print(f".gitattributes: {len(rutas)} activos sellados fuera de artifacts_science/ sin conversión")
    return 0


def main() -> int:
    for flujo in (sys.stdout, sys.stderr):
        if hasattr(flujo, "reconfigure"):
            flujo.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--check", action="store_true")
    g.add_argument("--gitattributes", action="store_true")
    ap.add_argument("--detalle", action="store_true", help="lista cada fichero que falla")
    args = ap.parse_args()
    if args.gitattributes:
        return escribir_gitattributes()
    totales, info = revisar()
    fallos = info["fallos"]
    # Un fichero sellado que git convierte valida aquí y falla en un clon con otro core.autocrlf.
    for ruta in con_conversion(_activos_de_texto_fuera()):
        fallos.setdefault("(.gitattributes)", []).append(f"SIN_-text: {ruta} (python scripts/validar_sellos.py --gitattributes)")
    print(f"sellados {totales['sellados']} (sin sellar {totales['sin_sellar']}, "
          f"sin manifest declarados {totales['SIN_MANIFEST_DECLARADO']}, "
          f"sin manifest sin declarar {totales['SIN_MANIFEST']}); ficheros: "
          f"verificados {totales['VERIFICADO']}, mantenidos {totales['MANTENIDO']} "
          f"({totales['eventos_mantenimiento']} eventos en {info['experimentos_mantenidos']} experimentos), "
          f"verificados vía gz {totales['VERIFICADO_GZ']}, "
          f"en copia conservada {totales['EN_COPIA']}, "
          f"mantenidos en copia {totales['MANTENIDO_EN_COPIA']}, "
          f"no distribuidos {totales['NO_DISTRIBUIDO']} "
          f"{info['no_distribuidos']}, distintos {totales['DISTINTO']}, ausentes {totales['AUSENTE']}")
    if fallos:
        print(f"FALLAN {len(fallos)} experimentos:")
        for exp, lista in sorted(fallos.items()):
            print(f"  {exp}: {len(lista)} — {lista[0]}")
            if args.detalle:
                for linea in lista[1:]:
                    print(f"      {linea}")
        return 1
    print("sin diferencias no declaradas; los activos MANTENIDO no verifican el código productor original")
    return 0


if __name__ == "__main__":
    sys.exit(main())

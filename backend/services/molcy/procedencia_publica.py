"""Saneado de rutas locales en la frontera de salida de la procedencia de Molcy.

El estado interno de un trabajo de Molcy conserva rutas absolutas reales para
ejecutar Blender, localizar el motor y depurar en la máquina local. En cambio,
los artefactos compartibles con terceros —el JSON descargado por
`GET /molcy/trabajos/{job_id}/procedencia` y los metadatos iTXt incrustados en
las fotos PNG— no deben filtrar rutas personales (`$HOME`, `/home/<usuario>`,
`/Users/<usuario>`, `C:\\Users\\<usuario>`) ni el prefijo local del árbol de la
aplicación.

La información necesaria para auditar y reproducir el resultado (versión de
Blender, commit y licencia del motor, SHA-256, ajustes, manifiestos y marcas de
escena) se conserva intacta.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

_RAIZ_APP = Path(__file__).resolve().parents[3]

# Coincide con rutas locales del sistema operativo, nunca con URLs (`https://...`).
_PATRON_HOME_UNIX = re.compile(
    r"(^|[\s\"'=:(\[,{])(/(?:home|Users)/)([^/\s\"'),\]}]+)(?=/|$|[\s\"'),\]}])"
)
_PATRON_HOME_WIN = re.compile(
    r"(^|[\s\"'=:(\[,{])([A-Za-z]:([\\/])Users\3)([^\\/\s\"'),\]}]+)(?=[\\/]|$|[\s\"'),\]}])"
)


def _raices_app() -> list[tuple[str, str]]:
    """Prefijos del árbol local de la aplicación a reducir a rutas relativas."""
    candidatas: list[Path] = [_RAIZ_APP]
    for env_var in ("MOLDESIGN_RECURSOS", "MOLDESIGN_ROOT"):
        valor = os.environ.get(env_var)
        if valor:
            try:
                candidatas.append(Path(valor).resolve())
            except OSError:
                pass
    pares: list[tuple[str, str]] = []
    vistos: set[str] = set()
    for raiz in candidatas:
        texto = str(raiz).rstrip("/\\")
        if not texto or texto in vistos:
            continue
        vistos.add(texto)
        posix = texto.replace("\\", "/")
        win = texto.replace("/", "\\")
        pares.append((posix, "/"))
        if win != posix:
            pares.append((win, "\\"))
    # Reemplazar prefijos más largos primero para evitar cortes parciales.
    pares.sort(key=lambda item: len(item[0]), reverse=True)
    return pares


_MARCADORES_HOME = ("/home/user", "~")
_MARCADOR_HOME_POSIX = _MARCADORES_HOME[0]


def _prefijos_home_reales() -> list[tuple[str, str]]:
    """Rutas reales del directorio personal actual (incluso si no sigue /home/<user>)."""
    candidatas: list[str] = []
    try:
        candidatas.append(str(Path.home()))
    except (RuntimeError, OSError):
        pass
    for env_var in ("HOME", "USERPROFILE"):
        valor = os.environ.get(env_var)
        if valor:
            candidatas.append(valor)

    pares: list[tuple[str, str]] = []
    vistos: set[str] = set()
    for ruta in candidatas:
        limpia = ruta.rstrip("/\\")
        if not limpia or limpia in {"/", "\\"} or limpia in vistos:
            continue
        vistos.add(limpia)
        es_win = len(limpia) >= 2 and limpia[1] == ":"
        reemplazo = f"{limpia[0]}:\\Users\\user" if es_win else _MARCADOR_HOME_POSIX
        pares.append((limpia, reemplazo))
        posix = limpia.replace("\\", "/")
        if posix != limpia:
            pares.append((posix, f"{limpia[0]}:/Users/user" if es_win else _MARCADOR_HOME_POSIX))
    pares.sort(key=lambda item: len(item[0]), reverse=True)
    return pares


def sanear_texto_publico(texto: str) -> str:
    """Elimina prefijos locales de la app y nombres de usuario del SO en una cadena."""
    if not texto:
        return texto
    resultado = texto

    # 1. Reducir rutas dentro del árbol local de la aplicación a relativas (`tools/molcy`).
    for prefijo, _sep in _raices_app():
        if prefijo in resultado:
            resultado = resultado.replace(prefijo + "/", "").replace(prefijo + "\\", "")
            if resultado == prefijo:
                resultado = "."
            else:
                resultado = resultado.replace(prefijo, ".")

    # 2. Sustituir el home real de la sesión actual por un marcador genérico.
    for prefijo, reemplazo in _prefijos_home_reales():
        if prefijo in resultado:
            resultado = resultado.replace(prefijo, reemplazo)

    # 3. Anonimizar cualquier ruta de usuario Unix/macOS/Windows embebida en la cadena.
    resultado = _PATRON_HOME_UNIX.sub(r"\1\2user", resultado)
    resultado = _PATRON_HOME_WIN.sub(r"\1\2user", resultado)
    return resultado


def sanear_procedencia_publica(valor: Any) -> Any:
    """Copia recursivamente una estructura JSON saneando toda ruta local en sus cadenas."""
    if isinstance(valor, str):
        return sanear_texto_publico(valor)
    if isinstance(valor, dict):
        return {k: sanear_procedencia_publica(v) for k, v in valor.items()}
    if isinstance(valor, list):
        return [sanear_procedencia_publica(item) for item in valor]
    if isinstance(valor, tuple):
        return tuple(sanear_procedencia_publica(item) for item in valor)
    return valor

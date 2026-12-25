"""
utils/local_storage.py

Abstracción de almacenamiento local en disco para MolDesign Desktop (F-03).

MolDesign es desktop-only: los archivos moleculares (.pdb, .pdbqt, .sdf,
.mol2) se guardan SIEMPRE en el filesystem local, bajo
`settings.local_data_dir` (por defecto ~/MolDesign/data).

Convención de nombres de objeto (fuente única: StoragePath en
utils/file_handlers.py):

    targets/{pdb_id}/raw.pdb                    → proteína raw del RCSB PDB
    targets/{pdb_id}/prepared.pdbqt             → proteína preparada para Vina
    ligands/{smiles_hash}/conformer.sdf         → conformer 3D del ligando
    ligands/{smiles_hash}/vina_input.pdbqt      → ligando preparado para Vina
    poses/{smiles_hash}/{target_pdb_id}/poses.sdf → poses de docking
    poses/{smiles_hash}/{target_pdb_id}/vina.log  → log de Vina

IMPORTANTE: los prefijos lógicos (`targets/`, `ligands/`, `poses/`) son parte
del contrato de datos. NO cambiarlos — romperían los archivos ya guardados
en discos de usuarios existentes.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import threading
from contextlib import asynccontextmanager
from pathlib import Path, PureWindowsPath
from typing import AsyncGenerator

from core.config import get_settings
from core.exceptions import LocalFileNotFound
from utils.logger import get_logger

log = get_logger(__name__)
settings = get_settings()

#: Rutas que ya se aseguraron con `mkdir(parents=True, exist_ok=True)`. Se
#: vuelve a comprobar que siguen existiendo en disco: un test con `tmp_path` o
#: un usuario pueden borrar la carpeta entre dos llamadas, y no recrearla haría
#: fallar la siguiente escritura.
_dirs_asegurados: set[str] = set()
_dirs_asegurados_lock = threading.Lock()


def data_dir() -> Path:
    """Directorio raíz de datos local (settings.local_data_dir)."""
    d = Path(getattr(settings, "local_data_dir", str(Path.home() / "MolDesign" / "data")))
    clave = str(d)
    if clave in _dirs_asegurados and d.is_dir():
        return d
    with _dirs_asegurados_lock:
        if clave not in _dirs_asegurados or not d.is_dir():
            d.mkdir(parents=True, exist_ok=True)
            _dirs_asegurados.add(clave)
    return d


_WINDOWS_RESERVED_NAMES = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"COM{i}" for i in range(1, 10)}
    | {f"LPT{i}" for i in range(1, 10)}
)


def _es_nombre_reservado_windows(segmento: str) -> bool:
    """Detecta nombres de dispositivo reservados de Windows sin `PureWindowsPath.is_reserved()`
    (deprecado hacia Python 3.15; revisión 2026-12-24)."""
    stem = segmento.split(".", 1)[0].rstrip(" .").upper()
    return stem in _WINDOWS_RESERVED_NAMES


def path_for(object_name: str) -> Path:
    """Resuelve un nombre de objeto lógico a su ruta real en disco."""
    name = str(object_name)
    windows = PureWindowsPath(name)
    parts = name.replace(chr(92), "/").split("/")
    if (not name or windows.drive or windows.root or Path(name).is_absolute()
            or any(p in ("", ".", "..") or ":" in p or chr(0) in p
                   or p != p.rstrip(" .") or _es_nombre_reservado_windows(p)
                   for p in parts)):
        raise ValueError("Nombre de objeto local inválido")
    root = data_dir().resolve()
    path = root.joinpath(*parts).resolve()
    if not path.is_relative_to(root):
        raise ValueError("El objeto local está fuera del directorio de datos")
    return path


# ── Lectura ────────────────────────────────────────────────────────────────────


def _read_bytes_sync(object_name: str) -> bytes:
    path = path_for(object_name)
    if not path.exists():
        raise LocalFileNotFound(
            filename=object_name,
            detail=f"Archivo no encontrado en disco local: {path}"
        )
    return path.read_bytes()


async def read_bytes(object_name: str) -> bytes:
    """
    Lee un objeto del almacenamiento local y retorna sus bytes.

    Lanza LocalFileNotFound si la ruta lógica no existe en disco.
    """
    return await asyncio.to_thread(_read_bytes_sync, object_name)


async def read_text(object_name: str, encoding: str = "utf-8") -> str:
    """Lee un objeto del almacenamiento local y retorna su contenido como string."""
    data = await read_bytes(object_name)
    return data.decode(encoding)


# ── Escritura ──────────────────────────────────────────────────────────────────


def _write_bytes_sync(data: bytes, object_name: str) -> str:
    path = path_for(object_name)
    path.parent.mkdir(parents=True, exist_ok=True)
    # Un lector ve la versión anterior o la nueva completa, nunca un truncado.
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".writing-", delete=False) as tmp:
            temporary = Path(tmp.name)
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    log.debug("archivo guardado en disco local", object_name=object_name, size=len(data))
    return object_name


async def write_bytes(data: bytes, object_name: str) -> str:
    """
    Escribe bytes en el almacenamiento local y retorna el object_name.

    Crea los directorios intermedios necesarios (ej. ligands/{hash}/).
    """
    return await asyncio.to_thread(_write_bytes_sync, data, object_name)


async def write_text(object_name: str, content: str, encoding: str = "utf-8") -> str:
    """Escribe un string en el almacenamiento local (conveniencia sobre write_bytes)."""
    return await write_bytes(content.encode(encoding), object_name)


def _write_file_sync(local_path: str | Path, object_name: str) -> str:
    local_path = Path(local_path)
    if not local_path.exists():
        raise FileNotFoundError(f"Archivo local no encontrado: {local_path}")

    return _write_bytes_sync(local_path.read_bytes(), object_name)


async def write_file(local_path: str | Path, object_name: str) -> str:
    """
    Copia un archivo del filesystem al almacenamiento local.

    Usado después de que AutoDock Vina escribe su output (.sdf de poses)
    en un directorio temporal.
    """
    return await asyncio.to_thread(_write_file_sync, local_path, object_name)


# ── Consultas de existencia / eliminación ─────────────────────────────────────


def _exists_sync(object_name: str) -> bool:
    return path_for(object_name).exists()


async def exists(object_name: str) -> bool:
    """
    Verifica si un objeto existe en disco sin leerlo.

    Usado en services/docking/preparer.py para saber si la proteína
    ya fue preparada (y no repetir el proceso):
        if await exists(StoragePath.target_prepared(pdb_id)):
            return  # ya está listo
    """
    return await asyncio.to_thread(_exists_sync, object_name)


def _delete_sync(object_name: str) -> bool:
    path = path_for(object_name)
    try:
        path.unlink(missing_ok=True)
        return True
    except Exception as e:
        log.warning("error eliminando objeto local", object_name=object_name, error=str(e))
        return False


async def delete(object_name: str) -> bool:
    """Elimina un objeto del almacenamiento local. Retorna True si se eliminó
    (o no existía) y False ante un error del filesystem."""
    return await asyncio.to_thread(_delete_sync, object_name)


# ── Archivos temporales ────────────────────────────────────────────────────────


def _crear_temporal_sync(data: bytes, suffix: str, directory: str) -> Path:
    with tempfile.NamedTemporaryFile(
        suffix=suffix,
        delete=False,
        dir=directory,
    ) as tmp:
        tmp.write(data)
        return Path(tmp.name)


@asynccontextmanager
async def temp_file(object_name: str, suffix: str = "") -> AsyncGenerator[Path, None]:
    """
    Materializa un objeto del almacenamiento local a un archivo temporal.

    Úsalo cuando necesitas pasar un archivo a un proceso externo
    (como AutoDock Vina) que requiere una ruta en el filesystem.

    El archivo temporal se elimina automáticamente al salir del bloque.

    Uso en vina_service.py:
        async with temp_file(StoragePath.target_prepared("7E2Y"), suffix=".pdbqt") as receptor_path:
            await _run_vina(receptor_path, ligand_path, output_path)
        # el archivo ya fue eliminado aquí
    """
    data = await read_bytes(object_name)
    tmp_path = await asyncio.to_thread(
        _crear_temporal_sync, data, suffix, settings.vina_temp_dir
    )

    try:
        yield tmp_path
    finally:
        try:
            await asyncio.to_thread(tmp_path.unlink, missing_ok=True)
        except OSError as e:
            log.warning(
                "no se pudo eliminar archivo temporal",
                path=str(tmp_path),
                error=str(e),
            )

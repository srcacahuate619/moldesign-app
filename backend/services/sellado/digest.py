"""Cálculo determinista de huellas SHA-256 y lectura no destructiva del paquete ZIP v1."""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path
from typing import Any


def sha256_bytes(data: bytes) -> str:
    """SHA-256 hexadecimal en minúsculas de unos bytes exactos."""
    return hashlib.sha256(data).hexdigest()


def sha256_archivo(path: Path) -> str:
    """SHA-256 hexadecimal leyendo en bloques para no cargar archivos grandes completos."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for bloque in iter(lambda: f.read(65536), b""):
            h.update(bloque)
    return h.hexdigest()


def extraer_metadatos_paquete(zip_bytes: bytes) -> dict[str, Any]:
    """Inspecciona ``dossier.zip`` en sólo lectura para extraer metadatos y ``package_content_sha256``.

    No altera ningún byte del ZIP. Si el archivo no es un paquete de dossier v1
    (p. ej. un PDF suelto), devuelve ``package_content_sha256=None`` sin fallar.
    """
    info: dict[str, Any] = {
        "package_content_sha256": None,
        "manifest_version": None,
        "case_id": None,
        "task_id": None,
        "molecule_id": None,
    }
    try:
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            names = zf.namelist()
            checksums_entry = next((n for n in names if n.endswith("/checksums.sha256") or n == "checksums.sha256"), None)
            if checksums_entry:
                info["package_content_sha256"] = sha256_bytes(zf.read(checksums_entry))
            manifest_entry = next((n for n in names if n.endswith("/manifest.json") or n == "manifest.json"), None)
            if manifest_entry:
                manifest = json.loads(zf.read(manifest_entry).decode("utf-8"))
                if isinstance(manifest, dict):
                    info["manifest_version"] = manifest.get("manifest_version")
                    info["case_id"] = manifest.get("case_id")
                    info["task_id"] = manifest.get("task_id")
                    info["molecule_id"] = manifest.get("molecule_id")
    except (zipfile.BadZipFile, UnicodeDecodeError, json.JSONDecodeError, KeyError):
        pass
    return info

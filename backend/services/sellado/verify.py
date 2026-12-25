"""Verificador offline del envolvente de sellado MolDesign v1 (Eje 5C).

Comprueba en capas separadas y sin acceso a red:
1. Integridad del artefacto interior: SHA-256 exacto + ``checksums.sha256`` +
   verificador del paquete reproducible ``services.dossier.verify`` cuando aplica.
2. Sello RFC 3161 (``.tsr``): verificación criptográfica 100 % offline cuando se
   aporta cadena/raíces de confianza (o ``TSA_NO_VERIFICABLE_SIN_CADENA`` si faltan).
3. Ancla OpenTimestamps (``.ots``): validación estructural y del digest inicial
   (``OTS_PENDIENTE`` o ``OTS_COMPLETO_REQUIERE_VERIFICACION_EXTERNA``; nunca
   afirma verificación offline de consenso Bitcoin).
"""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path
from typing import Any

from services.sellado.contrato import (
    DECLARACION_HONESTIDAD,
    ESTADO_OTS_INVALIDA,
    ESTADO_TSA_INVALIDA,
    SCHEMA_VERSION,
)
from services.sellado.digest import extraer_metadatos_paquete, sha256_bytes
from services.sellado.ots import inspeccionar_ots
from services.sellado.rfc3161 import verificar_tsr_offline


def _buscar_entrada(zf: zipfile.ZipFile, nombre_relativo: str) -> str | None:
    objetivo = nombre_relativo.lstrip("/")
    for name in zf.namelist():
        if name == objetivo or name.endswith("/" + objetivo):
            return name
    return None


def verificar_envolvente_bytes(
    envelope_bytes: bytes,
    *,
    trust_roots_pem: bytes | None = None,
    verificar_dossier_interno: bool = True,
) -> dict[str, Any]:
    """Verifica offline un paquete envolvente ``*_sellado.zip`` en memoria."""
    errores: list[str] = []
    avisos: list[str] = []
    resultados_sellos: list[dict[str, Any]] = []

    try:
        zf = zipfile.ZipFile(io.BytesIO(envelope_bytes), "r")
    except zipfile.BadZipFile as exc:
        return {
            "valid": False,
            "integrity_ok": False,
            "errors": [f"El envolvente no es un ZIP válido: {exc}"],
            "warnings": [],
            "seals": [],
            "honesty_notice": DECLARACION_HONESTIDAD,
        }

    with zf:
        # 0. Validar rutas del envolvente antes de leer contenido (anti zip-slip / symlinks).
        vistos: set[str] = set()
        for info in zf.infolist():
            nombre = info.filename
            if (
                nombre.startswith("/")
                or nombre.startswith("\\")
                or (len(nombre) > 1 and nombre[1] == ":")
                or "\\" in nombre
                or any(p == ".." for p in nombre.split("/"))
            ):
                return {
                    "valid": False,
                    "integrity_ok": False,
                    "errors": [f"Entrada insegura en el envolvente: {nombre!r}."],
                    "warnings": [],
                    "seals": [],
                    "honesty_notice": DECLARACION_HONESTIDAD,
                }
            if (info.external_attr >> 16) & 0xF000 == 0xA000:
                return {
                    "valid": False,
                    "integrity_ok": False,
                    "errors": [f"Enlace simbólico prohibido en el envolvente: {nombre!r}."],
                    "warnings": [],
                    "seals": [],
                    "honesty_notice": DECLARACION_HONESTIDAD,
                }
            if nombre in vistos:
                return {
                    "valid": False,
                    "integrity_ok": False,
                    "errors": [f"Entrada duplicada en el envolvente: {nombre!r}."],
                    "warnings": [],
                    "seals": [],
                    "honesty_notice": DECLARACION_HONESTIDAD,
                }
            vistos.add(nombre)

        sello_entry = _buscar_entrada(zf, "sello.json")
        if not sello_entry:
            return {
                "valid": False,
                "integrity_ok": False,
                "errors": ["Falta sello.json dentro del envolvente."],
                "warnings": [],
                "seals": [],
                "honesty_notice": DECLARACION_HONESTIDAD,
            }

        try:
            sello = json.loads(zf.read(sello_entry).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            return {
                "valid": False,
                "integrity_ok": False,
                "errors": [f"sello.json ilegible: {exc}"],
                "warnings": [],
                "seals": [],
                "honesty_notice": DECLARACION_HONESTIDAD,
            }

        if sello.get("schema") != SCHEMA_VERSION:
            errores.append(f"Esquema no soportado en sello.json: {sello.get('schema')!r}.")

        artifact = sello.get("artifact") or {}
        artifact_name = str(artifact.get("name") or "")
        declared_sha = str(artifact.get("sha256") or "").lower()
        declared_size = artifact.get("size")

        art_entry = _buscar_entrada(zf, artifact_name) if artifact_name else None
        if not art_entry:
            errores.append(f"Falta el artefacto sellado '{artifact_name}' en el envolvente.")
            return {
                "valid": False,
                "integrity_ok": False,
                "errors": errores,
                "warnings": avisos,
                "seals": [],
                "honesty_notice": DECLARACION_HONESTIDAD,
            }

        art_bytes = zf.read(art_entry)
        actual_sha = sha256_bytes(art_bytes)
        if actual_sha != declared_sha:
            errores.append(
                f"SHA-256 del artefacto modificado: calculado={actual_sha}, declarado={declared_sha}."
            )
        if declared_size is not None and len(art_bytes) != int(declared_size):
            errores.append(
                f"Tamaño del artefacto alterado: real={len(art_bytes)} B, declarado={declared_size} B."
            )

        # Comprobar archivo .sha256 sidecar si existe
        sha_sidecar_entry = _buscar_entrada(zf, f"{artifact_name}.sha256")
        if sha_sidecar_entry:
            sidecar_txt = zf.read(sha_sidecar_entry).decode("utf-8", errors="replace").strip()
            if not sidecar_txt.lower().startswith(actual_sha):
                errores.append("El sidecar .sha256 no coincide con el SHA-256 real del artefacto.")

        # Comprobar package_content_sha256 si fue declarado
        declared_content_sha = artifact.get("package_content_sha256")
        if declared_content_sha:
            meta = extraer_metadatos_paquete(art_bytes)
            if meta.get("package_content_sha256") != str(declared_content_sha).lower():
                errores.append("package_content_sha256 (checksums.sha256 interno) no coincide.")

        # Verificar paquete reproducible interior (dossier.zip v1) si procede
        dossier_check: dict[str, Any] | None = None
        if verificar_dossier_interno and artifact_name.endswith(".zip"):
            try:
                from services.dossier.verify import verificar_paquete as verificar_dossier_bytes

                informe_dossier = verificar_dossier_bytes(art_bytes)
                dossier_ok = bool(informe_dossier.valido)
                dossier_check = {
                    "checked": True,
                    "valid": dossier_ok,
                    "errors": list(informe_dossier.errores),
                }
                if not dossier_ok:
                    errores.append("El paquete dossier.zip interior no supera verify_dossier_package.")
            except Exception as exc:  # noqa: BLE001
                avisos.append(f"No se ejecutó la verificación interna de dossier.zip: {exc}")

        # Verificar cada sello declarado
        for seal_entry in sello.get("seals") or []:
            method = seal_entry.get("method")
            if method == "rfc3161":
                tsr_name = seal_entry.get("file")
                if not tsr_name:
                    resultados_sellos.append({
                        "method": "rfc3161",
                        "status": seal_entry.get("status", "error"),
                        "valid": False,
                        "reason": seal_entry.get("error") or "Sin archivo .tsr.",
                    })
                    continue
                entry_path = _buscar_entrada(zf, str(tsr_name))
                if not entry_path:
                    errores.append(f"Falta el archivo de sello RFC 3161 declarado: {tsr_name}.")
                    resultados_sellos.append({
                        "method": "rfc3161",
                        "status": ESTADO_TSA_INVALIDA,
                        "valid": False,
                        "reason": f"Archivo ausente: {tsr_name}",
                    })
                    continue
                tsr_bytes = zf.read(entry_path)
                decl_file_sha = seal_entry.get("file_sha256")
                if decl_file_sha and sha256_bytes(tsr_bytes) != str(decl_file_sha).lower():
                    errores.append(f"SHA-256 alterado en el sidecar {tsr_name}.")
                chain_name = seal_entry.get("chain_file")
                chain_pem = None
                if chain_name:
                    c_entry = _buscar_entrada(zf, str(chain_name))
                    if c_entry:
                        chain_pem = zf.read(c_entry)
                res_tsa = verificar_tsr_offline(
                    tsr_bytes,
                    actual_sha,
                    trust_roots_pem=trust_roots_pem,
                    extra_certs_pem=chain_pem,
                    expected_nonce=seal_entry.get("nonce"),
                    expected_policy_oid=seal_entry.get("policy_oid"),
                )
                res_tsa["method"] = "rfc3161"
                if res_tsa.get("status") == ESTADO_TSA_INVALIDA:
                    errores.append(f"Sello RFC 3161 inválido: {res_tsa.get('reason')}")
                resultados_sellos.append(res_tsa)

            elif method == "opentimestamps":
                ots_name = seal_entry.get("file")
                if not ots_name:
                    resultados_sellos.append({
                        "method": "opentimestamps",
                        "status": seal_entry.get("status", "error"),
                        "valid_structure": False,
                        "reason": seal_entry.get("error") or "Sin archivo .ots.",
                    })
                    continue
                entry_path = _buscar_entrada(zf, str(ots_name))
                if not entry_path:
                    errores.append(f"Falta el archivo OpenTimestamps declarado: {ots_name}.")
                    resultados_sellos.append({
                        "method": "opentimestamps",
                        "status": ESTADO_OTS_INVALIDA,
                        "valid_structure": False,
                        "reason": f"Archivo ausente: {ots_name}",
                    })
                    continue
                ots_bytes = zf.read(entry_path)
                decl_file_sha = seal_entry.get("file_sha256")
                if decl_file_sha and sha256_bytes(ots_bytes) != str(decl_file_sha).lower():
                    errores.append(f"SHA-256 alterado en el sidecar {ots_name}.")
                res_ots = inspeccionar_ots(ots_bytes, actual_sha)
                res_ots["method"] = "opentimestamps"
                if res_ots.get("status") == ESTADO_OTS_INVALIDA:
                    errores.append(f"Prueba OpenTimestamps inválida: {res_ots.get('reason')}")
                resultados_sellos.append(res_ots)

    integrity_ok = len(errores) == 0
    return {
        "valid": integrity_ok,
        "integrity_ok": integrity_ok,
        "artifact_name": artifact_name,
        "artifact_sha256": actual_sha,
        "dossier_check": dossier_check,
        "seals": resultados_sellos,
        "errors": errores,
        "warnings": avisos,
        "scientific_endorsement": False,
        "honesty_notice": DECLARACION_HONESTIDAD,
    }


def verificar_envolvente_archivo(
    envelope_path: Path,
    *,
    trust_roots_path: Path | None = None,
    verificar_dossier_interno: bool = True,
) -> dict[str, Any]:
    """Verifica un archivo ``*_sellado.zip`` en disco sin acceso a red."""
    roots = trust_roots_path.read_bytes() if trust_roots_path else None
    return verificar_envolvente_bytes(
        envelope_path.read_bytes(),
        trust_roots_pem=roots,
        verificar_dossier_interno=verificar_dossier_interno,
    )

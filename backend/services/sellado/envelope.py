"""Construcción determinista y no circular del paquete envolvente de sellado (Eje 5C).

El archivo ``dossier.zip`` v1 se almacena dentro del envolvente en modo
``ZIP_STORED`` (sin recomprimir ni alterar un solo byte), de modo que:
- ``SHA-256(dossier.zip)`` coincide exactamente con el digest sellado por
  RFC 3161 (``.tsr``) y/o OpenTimestamps (``.ots``).
- ``scripts/verify_dossier_package.py`` sobre el ``dossier.zip`` interior sigue
  pasando sin modificaciones.
"""

from __future__ import annotations

import io
import json
import zipfile
from typing import Any

from services.sellado.contrato import (
    AVISO_METADATOS_TSA,
    AVISO_OTS_EXTERNO,
    AVISO_OTS_PENDIENTE,
    AVISO_TERMINOS_TSA,
    DECLARACION_HONESTIDAD,
    construir_sello_json,
)
from services.sellado.digest import extraer_metadatos_paquete, sha256_bytes

#: Fecha fija para entradas ZIP deterministas (igual que `services/dossier/package.py`).
_ZIP_DATE = (1980, 1, 1, 0, 0, 0)


def _escribir_entrada(zf: zipfile.ZipFile, ruta: str, data: bytes, *, comprimir: bool = True) -> None:
    info = zipfile.ZipInfo(filename=ruta, date_time=_ZIP_DATE)
    info.compress_type = zipfile.ZIP_DEFLATED if comprimir else zipfile.ZIP_STORED
    info.create_system = 0
    info.external_attr = 0o644 << 16
    zf.writestr(info, data, compress_type=info.compress_type, compresslevel=6 if comprimir else None)


def generar_guia_verificacion_md(
    *,
    artifact_name: str,
    artifact_sha256: str,
    tiene_tsr: bool,
    tiene_chain: bool,
    tiene_ots: bool,
    ots_pendiente: bool,
) -> str:
    """Genera ``VERIFICAR_SELLO.md`` con comandos independientes y declaraciones honestas."""
    lineas = [
        "# Verificación del sello de evidencia MolDesign (v1)",
        "",
        f"- **Artefacto sellado:** `{artifact_name}`",
        f"- **SHA-256:** `{artifact_sha256}`",
        "",
        "## Qué prueba y qué NO prueba este sello",
        "",
        f"> {DECLARACION_HONESTIDAD}",
        "",
        f"- **Metadatos temporales:** {AVISO_METADATOS_TSA}",
        f"- **Condiciones de la TSA:** {AVISO_TERMINOS_TSA}",
        "",
        "## 1. Integridad del paquete reproducible (100 % offline)",
        "",
        "```bash",
        f"sha256sum -c {artifact_name}.sha256",
        f"python scripts/verify_dossier_package.py {artifact_name}",
        "```",
        "",
    ]

    if tiene_tsr:
        ca_arg = " -CAfile tsa-chain.pem" if tiene_chain else " -CAfile <raices-tsa.pem>"
        lineas.extend([
            "## 2. Sello RFC 3161 (100 % offline con OpenSSL o verify_sello.py)",
            "",
            "Un `.tsr` con su cadena de certificados se comprueba **sin conexión a red**:",
            "",
            "```bash",
            f"openssl ts -verify -in {artifact_name}.tsr -data {artifact_name}{ca_arg}",
            f"python scripts/verify_sello.py <este_envolvente.zip> --trust-roots <raices-tsa.pem>",
            "```",
            "",
        ])

    if tiene_ots:
        lineas.extend([
            "## 3. Ancla pública OpenTimestamps (.ots, Bitcoin)",
            "",
            f"> {AVISO_OTS_PENDIENTE if ots_pendiente else AVISO_OTS_EXTERNO}",
            "",
            "La verificación contra Bitcoin **requiere red una vez** (o un nodo Bitcoin Core) "
            "con el cliente estándar `ots` — MolDesign no promete verificación offline de Bitcoin:",
            "",
            "```bash",
            f"# Si el recibo sigue pendiente, actualizarlo cuando el bloque se haya minado:",
            f"ots upgrade {artifact_name}.ots",
            f"# Verificar el ancla pública contra la cadena de Bitcoin:",
            f"ots verify {artifact_name}.ots",
            "```",
            "",
        ])

    return "\n".join(lineas)


def construir_envolvente_sellado(
    *,
    dossier_zip_bytes: bytes,
    artifact_name: str,
    tsa_result: dict[str, Any] | None = None,
    ots_result: dict[str, Any] | None = None,
    created_at: str | None = None,
) -> tuple[bytes, dict[str, Any]]:
    """Construye el ZIP envolvente ``<raiz>_sellado.zip`` sin modificar ``dossier_zip_bytes``."""
    artifact_sha256 = sha256_bytes(dossier_zip_bytes)
    meta = extraer_metadatos_paquete(dossier_zip_bytes)
    seals: list[dict[str, Any]] = []

    tsr_bytes: bytes | None = None
    chain_pem: bytes | None = None
    ots_bytes: bytes | None = None
    ots_pendiente = False

    if tsa_result:
        if tsa_result.get("tsr_bytes"):
            tsr_bytes = bytes(tsa_result["tsr_bytes"])
            chain_pem = bytes(tsa_result["chain_pem"]) if tsa_result.get("chain_pem") else None
            tsr_file = f"{artifact_name}.tsr"
            seals.append({
                "method": "rfc3161",
                "status": "complete",
                "offline_verifiable": True,
                "tsa_url": tsa_result.get("tsa_url"),
                "tsa_subject": tsa_result.get("tsa_subject"),
                "gen_time": tsa_result.get("gen_time"),
                "policy_oid": tsa_result.get("policy_oid"),
                "hash_alg": "sha256",
                "nonce": tsa_result.get("nonce"),
                "file": tsr_file,
                "file_sha256": sha256_bytes(tsr_bytes),
                "chain_file": "tsa-chain.pem" if chain_pem else None,
                "chain_sha256": sha256_bytes(chain_pem) if chain_pem else None,
                "what_it_proves": tsa_result.get("what_it_proves"),
            })
        else:
            seals.append({
                "method": "rfc3161",
                "status": str(tsa_result.get("status") or "error"),
                "offline_verifiable": False,
                "tsa_url": tsa_result.get("tsa_url"),
                "error": tsa_result.get("error"),
            })

    if ots_result:
        if ots_result.get("ots_bytes"):
            ots_bytes = bytes(ots_result["ots_bytes"])
            ots_file = f"{artifact_name}.ots"
            ots_pendiente = ots_result.get("status") != "complete"
            seals.append({
                "method": "opentimestamps",
                "status": "pending" if ots_pendiente else "complete",
                "offline_verifiable": False,
                "requires_external_bitcoin_verification": True,
                "calendars": list(ots_result.get("calendars") or []),
                "file": ots_file,
                "file_sha256": sha256_bytes(ots_bytes),
                "bitcoin_block_heights": list(ots_result.get("bitcoin_block_heights") or []),
                "what_it_proves": ots_result.get("what_it_proves")
                or (AVISO_OTS_PENDIENTE if ots_pendiente else AVISO_OTS_EXTERNO),
            })
        else:
            seals.append({
                "method": "opentimestamps",
                "status": str(ots_result.get("status") or "error"),
                "offline_verifiable": False,
                "calendars": list(ots_result.get("calendars") or []),
                "error": ots_result.get("error"),
            })

    sello = construir_sello_json(
        artifact_name=artifact_name,
        artifact_size=len(dossier_zip_bytes),
        artifact_sha256=artifact_sha256,
        package_content_sha256=meta.get("package_content_sha256"),
        manifest_version=meta.get("manifest_version"),
        case_id=meta.get("case_id"),
        task_id=meta.get("task_id"),
        molecule_id=meta.get("molecule_id"),
        seals=seals,
        created_at=created_at,
    )

    raiz = artifact_name[:-4] if artifact_name.endswith(".zip") else artifact_name
    prefijo = f"{raiz}_sellado"
    guia = generar_guia_verificacion_md(
        artifact_name=artifact_name,
        artifact_sha256=artifact_sha256,
        tiene_tsr=tsr_bytes is not None,
        tiene_chain=chain_pem is not None,
        tiene_ots=ots_bytes is not None,
        ots_pendiente=ots_pendiente,
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        # El ZIP interior se guarda sin recomprimir (bytes idénticos garantizados).
        _escribir_entrada(zf, f"{prefijo}/{artifact_name}", dossier_zip_bytes, comprimir=False)
        _escribir_entrada(
            zf,
            f"{prefijo}/{artifact_name}.sha256",
            f"{artifact_sha256}  {artifact_name}\n".encode("utf-8"),
        )
        if tsr_bytes is not None:
            _escribir_entrada(zf, f"{prefijo}/{artifact_name}.tsr", tsr_bytes, comprimir=False)
        if chain_pem is not None:
            _escribir_entrada(zf, f"{prefijo}/tsa-chain.pem", chain_pem)
        if ots_bytes is not None:
            _escribir_entrada(zf, f"{prefijo}/{artifact_name}.ots", ots_bytes, comprimir=False)
        _escribir_entrada(
            zf,
            f"{prefijo}/sello.json",
            (json.dumps(sello, indent=2, ensure_ascii=False) + "\n").encode("utf-8"),
        )
        _escribir_entrada(zf, f"{prefijo}/VERIFICAR_SELLO.md", guia.encode("utf-8"))

    return buf.getvalue(), sello

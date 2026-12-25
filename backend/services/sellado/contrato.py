"""Contrato de esquema y declaraciones de honestidad del sellado de evidencia v1 (Eje 5C).

Principios de diseño (segunda opinión 2026-12-24, §4.3):
- No circularidad: el sello cubre ``SHA-256(dossier.zip)`` como sidecar o ZIP
  envolvente sin modificar ni un solo byte dentro de ``dossier.zip`` v1.
- RFC 3161 (``.tsr`` + cadena TSA): capa verificable **100 % offline** con
  ``cryptography`` + ``asn1crypto`` o con ``openssl ts -verify``.
- OpenTimestamps (``.ots``): ancla pública en Bitcoin; MolDesign **no promete**
  verificación offline de Bitcoin. Un recibo pendiente NO prueba fecha alguna,
  y un recibo completo se verifica una vez con red o nodo Bitcoin mediante el
  cliente estándar ``ots verify``.
- Privacidad / metadatos: nunca sale el dossier ni datos científicos; sólo sale
  el hash SHA-256. Aun así, la TSA o calendario aprende a qué hora se selló un
  digest desde esta IP; por eso el sellado es estrictamente opt-in por corrida.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

SCHEMA_VERSION = "moldesign-evidence-seal/v1"

# Estados verificables de la capa RFC 3161
ESTADO_TSA_VALIDA = "FECHA_TSA_VALIDA"
ESTADO_TSA_SIN_CADENA = "TSA_NO_VERIFICABLE_SIN_CADENA"
ESTADO_TSA_INVALIDA = "TSA_INVALIDA"
ESTADO_TSA_ERROR = "TSA_ERROR"

# Estados honestos de la capa OpenTimestamps
ESTADO_OTS_PENDIENTE = "OTS_PENDIENTE"
ESTADO_OTS_COMPLETO_EXTERNO = "OTS_COMPLETO_REQUIERE_VERIFICACION_EXTERNA"
ESTADO_OTS_INVALIDA = "OTS_INVALIDA"
ESTADO_OTS_ERROR = "OTS_ERROR"

DECLARACION_HONESTIDAD = (
    "Un sello acredita únicamente integridad y existencia temporal del hash SHA-256 "
    "del archivo sellado. No acredita autoría, identidad institucional, corrección "
    "científica, preparación válida ni eficacia farmacológica."
)

AVISO_METADATOS_TSA = (
    "Sólo se envía el hash SHA-256 (nunca el dossier ni estructuras químicas). "
    "Aun así, el servidor externo (TSA o calendario OTS) conoce la fecha, hora e IP "
    "desde la que se solicitó el sello; si el patrón temporal es confidencial, no uses "
    "sellado externo o emplea una TSA interna de tu organización."
)

AVISO_TERMINOS_TSA = (
    "La TSA pública predeterminada es una comodidad, no un compromiso de disponibilidad "
    "ni de licencia. Las condiciones de uso y límites de volumen de la TSA elegida son "
    "responsabilidad del usuario; puedes configurar la URL de tu propia TSA."
)

AVISO_OTS_PENDIENTE = (
    "Recibo OpenTimestamps PENDIENTE: es sólo un compromiso en calendario(s) y todavía "
    "NO prueba fecha en Bitcoin. Actualiza el recibo más tarde (o al reabrir la app) "
    "para obtener el camino Merkle hacia un bloque minado."
)

AVISO_OTS_EXTERNO = (
    "Ancla pública OpenTimestamps completa: MolDesign verifica la integridad interna "
    "del recibo y el hash inicial, pero NO promete verificación offline de Bitcoin. "
    "Verifica la inclusión en la cadena real una vez con red o un nodo Bitcoin usando "
    "`ots verify`."
)


def construir_sello_json(
    *,
    artifact_name: str,
    artifact_size: int,
    artifact_sha256: str,
    package_content_sha256: str | None = None,
    manifest_version: int | None = None,
    case_id: str | None = None,
    task_id: str | None = None,
    molecule_id: str | None = None,
    seals: list[dict[str, Any]] | None = None,
    created_at: str | None = None,
) -> dict[str, Any]:
    """Construye el objeto canónico ``sello.json`` (schema ``moldesign-evidence-seal/v1``)."""
    return {
        "schema": SCHEMA_VERSION,
        "created_at": created_at or datetime.now(UTC).isoformat(),
        "artifact": {
            "name": artifact_name,
            "size": int(artifact_size),
            "sha256": artifact_sha256.lower(),
            "package_content_sha256": package_content_sha256.lower() if package_content_sha256 else None,
            "manifest_version": manifest_version,
            "case_id": case_id,
            "task_id": task_id,
            "molecule_id": molecule_id,
        },
        "seals": list(seals or []),
        "scientific_endorsement": False,
        "honesty_notice": DECLARACION_HONESTIDAD,
        "metadata_leakage_notice": AVISO_METADATOS_TSA,
        "tsa_terms_notice": AVISO_TERMINOS_TSA,
    }

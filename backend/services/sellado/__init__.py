"""Sellado criptográfico externo para paquetes reproducibles de MolDesign (Eje 5C)."""

from services.sellado.contrato import (
    AVISO_METADATOS_TSA,
    AVISO_OTS_EXTERNO,
    AVISO_OTS_PENDIENTE,
    AVISO_TERMINOS_TSA,
    DECLARACION_HONESTIDAD,
    SCHEMA_VERSION,
    construir_sello_json,
)
from services.sellado.digest import extraer_metadatos_paquete, sha256_archivo, sha256_bytes

__all__ = [
    "AVISO_METADATOS_TSA",
    "AVISO_OTS_EXTERNO",
    "AVISO_OTS_PENDIENTE",
    "AVISO_TERMINOS_TSA",
    "DECLARACION_HONESTIDAD",
    "SCHEMA_VERSION",
    "construir_sello_json",
    "extraer_metadatos_paquete",
    "sha256_archivo",
    "sha256_bytes",
]

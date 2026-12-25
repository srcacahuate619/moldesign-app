"""Superficie HTTP opt-in para sellado criptográfico externo (RFC 3161 y OpenTimestamps, Eje 5C).

- ``POST /evaluation/dossier/{id}/package`` permanece 100 % offline y sin cambios.
- Toda salida de red (TSA RFC 3161 o calendarios OTS) pasa por
  ``services.red.exigir_permiso`` (consentimiento por cuenta y destino, veto
  absoluto de ``MOLDESIGN_OFFLINE=1``, cero cambios de CSP).
- Los sellos se indexan por ``artifact_sha256`` (contenido, no sólo ruta) en
  ``evidence_seals`` para sobrevivir a cambios de carpeta y permitir el upgrade
  diferido de recibos ``.ots`` pendientes.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from api.dependencies import get_current_user_optional
from api.routers.evaluation_dossier import (
    _artefactos,
    _content_disposition,
    _contexto_estructural,
    _reunir,
)
from core.database import get_db
from core.i18n import current_locale
from core.models import EvidenceSealORM, UserORM
from services import red
from services.dossier.localization import traducir_dossier
from services.dossier.model import build_case_dossier
from services.dossier.package import construir_paquete
from services.dossier.pdf import render_dossier_pdf
from services.dossier.preparacion import build_preparacion
from services.dossier.schemas import CaseProjection
from services.sellado.contrato import (
    AVISO_METADATOS_TSA,
    AVISO_OTS_EXTERNO,
    AVISO_OTS_PENDIENTE,
    AVISO_TERMINOS_TSA,
    DECLARACION_HONESTIDAD,
)
from services.sellado.digest import extraer_metadatos_paquete, sha256_bytes
from services.sellado.envelope import construir_envolvente_sellado
from services.sellado.ots import DEFAULT_OTS_CALENDARS, solicitar_sello_ots
from services.sellado.rfc3161 import DEFAULT_TSA_URL, solicitar_sello_tsa
from services.sellado.storage import (
    actualizar_sello_ots_en_db,
    buscar_sellos_por_hash,
    registrar_sello,
)
from utils.logger import get_logger

log = get_logger(__name__)
router = APIRouter(prefix="/sellado", tags=["Sellado criptográfico"])

_RE_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_SERVICIOS_SELLADO = ("tsa-digicert", "tsa-freetsa", "ots-a-pool", "ots-b-pool")


class SealedDossierRequest(BaseModel):
    projection: CaseProjection
    metodos: list[Literal["rfc3161", "opentimestamps"]] = Field(
        default_factory=lambda: ["rfc3161", "opentimestamps"],
        description="Capas de sellado opt-in a solicitar sobre SHA-256(dossier.zip).",
    )
    tsa_url: str | None = Field(
        default=None,
        description="URL opcional de autoridad RFC 3161 (debe estar declarada en services/red.py).",
    )
    strict_network: bool = Field(
        default=False,
        description=(
            "Si es True, devuelve 403 cuando falta consentimiento de red o está activo MOLDESIGN_OFFLINE. "
            "Si es False, entrega el paquete envolvente con el dossier intacto y el sello marcado como no solicitado."
        ),
    )


def _serializar_fila_sello(fila: EvidenceSealORM) -> dict[str, Any]:
    return {
        "id": str(fila.id),
        "molecule_id": str(fila.molecule_id) if fila.molecule_id else None,
        "task_id": fila.task_id,
        "artifact_kind": fila.artifact_kind,
        "artifact_name": fila.artifact_name,
        "artifact_sha256": fila.artifact_sha256,
        "artifact_size": fila.artifact_size,
        "package_content_sha256": fila.package_content_sha256,
        "method": fila.method,
        "status": fila.status,
        "metadata": fila.metadata_json or {},
        "what_it_proves": fila.what_it_proves,
        "created_at": fila.created_at.isoformat() if fila.created_at else None,
        "updated_at": fila.updated_at.isoformat() if fila.updated_at else None,
    }


@router.get("/health", summary="Estado de destinos y consentimientos para sellado externo")
async def sellado_health(
    current_user: UserORM | None = Depends(get_current_user_optional),
) -> dict[str, Any]:
    uid = str(current_user.id) if current_user is not None else None
    offline = red.modo_offline()
    destinos = []
    for dest in red.DESTINOS:
        if dest.servicio not in _SERVICIOS_SELLADO:
            continue
        autorizado = False
        if not offline and uid:
            try:
                red.exigir_permiso(f"https://{dest.host}/", uid)
                autorizado = True
            except red.SalidaNoAutorizada:
                autorizado = False
        destinos.append({
            **dest.to_dict(),
            "autorizado": autorizado,
        })
    return {
        "offline": offline,
        "destinos": destinos,
        "default_tsa_url": DEFAULT_TSA_URL,
        "default_ots_calendars": list(DEFAULT_OTS_CALENDARS),
        "honesty_notice": DECLARACION_HONESTIDAD,
        "metadata_leakage_notice": AVISO_METADATOS_TSA,
        "tsa_terms_notice": AVISO_TERMINOS_TSA,
        "ots_pending_notice": AVISO_OTS_PENDIENTE,
        "ots_external_notice": AVISO_OTS_EXTERNO,
    }


@router.post(
    "/dossier/{molecule_id}",
    summary="Exportar paquete reproducible envuelto con sellado RFC 3161 / OpenTimestamps (opt-in)",
    response_class=Response,
    responses={200: {"content": {"application/zip": {}}}},
)
async def exportar_dossier_sellado(
    molecule_id: uuid.UUID,
    body: SealedDossierRequest,
    current_user: UserORM | None = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Construye ``dossier.zip`` v1 intacto y lo envuelve con sellos opt-in RFC 3161 / OTS."""
    projection = body.projection
    molecule, eval_result, target = await _reunir(molecule_id, projection, current_user, db)
    ahora = datetime.now(timezone.utc)
    contexto = await asyncio.to_thread(
        _contexto_estructural, eval_result, getattr(target, "pdb_id", None)
    )
    dossier = build_case_dossier(
        projection=projection,
        molecule=molecule,
        eval_result=eval_result,
        target=target,
        generated_at=ahora,
        contexto=contexto,
    )
    dossier = traducir_dossier(dossier, current_locale())
    pdf = render_dossier_pdf(dossier).getvalue()
    artefactos = await _artefactos(eval_result, target, molecule)
    auditoria = traducir_dossier(
        build_preparacion(dossier, eval_result, projection, contexto), current_locale()
    )
    dossier_bytes, _, raiz = construir_paquete(
        dossier=dossier,
        pdf_bytes=pdf,
        projection_json=projection.model_dump_json(indent=2),
        artefactos=artefactos,
        preparacion=auditoria,
    )
    artifact_name = f"{raiz}.zip"
    artifact_sha = sha256_bytes(dossier_bytes)
    meta = extraer_metadatos_paquete(dossier_bytes)
    uid_str = str(current_user.id) if current_user is not None else None
    uid_val = current_user.id if current_user is not None else None
    task_id = getattr(eval_result, "celery_task_id", None) or getattr(eval_result, "task_id", None)

    tsa_res: dict[str, Any] | None = None
    ots_res: dict[str, Any] | None = None

    if "rfc3161" in body.metodos:
        tsa_url = body.tsa_url or DEFAULT_TSA_URL
        try:
            tsa_res = await asyncio.to_thread(
                solicitar_sello_tsa, artifact_sha, tsa_url, user_id=uid_str
            )
        except red.SalidaNoAutorizada as exc:
            if body.strict_network:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Salida de red no autorizada.",
                ) from exc
            tsa_res = {
                "method": "rfc3161",
                "status": "no_solicitado_por_red",
                "tsa_url": tsa_url,
                "error": str(exc),
            }

    if "opentimestamps" in body.metodos:
        try:
            ots_res = await asyncio.to_thread(
                solicitar_sello_ots, artifact_sha, user_id=uid_str
            )
        except red.SalidaNoAutorizada as exc:
            if body.strict_network:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Salida de red no autorizada.",
                ) from exc
            ots_res = {
                "method": "opentimestamps",
                "status": "no_solicitado_por_red",
                "calendars": list(DEFAULT_OTS_CALENDARS),
                "error": str(exc),
            }

    envelope_bytes, _sello_json = construir_envolvente_sellado(
        dossier_zip_bytes=dossier_bytes,
        artifact_name=artifact_name,
        tsa_result=tsa_res,
        ots_result=ots_res,
        created_at=ahora.isoformat(),
    )

    # Persistir sellos obtenidos indexados por artifact_sha256 (clave real por contenido).
    persistidos = 0
    if tsa_res and tsa_res.get("tsr_bytes"):
        await registrar_sello(
            db,
            user_id=uid_val,
            molecule_id=molecule_id,
            task_id=str(task_id) if task_id else None,
            artifact_name=artifact_name,
            artifact_sha256=artifact_sha,
            artifact_size=len(dossier_bytes),
            package_content_sha256=meta.get("package_content_sha256"),
            method="rfc3161",
            status="complete",
            proof_bytes=tsa_res["tsr_bytes"],
            proof_ext="tsr",
            chain_pem=tsa_res.get("chain_pem"),
            metadata={
                "tsa_url": tsa_res.get("tsa_url"),
                "tsa_subject": tsa_res.get("tsa_subject"),
                "gen_time": tsa_res.get("gen_time"),
                "policy_oid": tsa_res.get("policy_oid"),
                "nonce": tsa_res.get("nonce"),
            },
            what_it_proves=tsa_res.get("what_it_proves"),
        )
        persistidos += 1

    if ots_res and ots_res.get("ots_bytes"):
        await registrar_sello(
            db,
            user_id=uid_val,
            molecule_id=molecule_id,
            task_id=str(task_id) if task_id else None,
            artifact_name=artifact_name,
            artifact_sha256=artifact_sha,
            artifact_size=len(dossier_bytes),
            package_content_sha256=meta.get("package_content_sha256"),
            method="opentimestamps",
            status="complete" if ots_res.get("status") == "complete" else "pending",
            proof_bytes=ots_res["ots_bytes"],
            proof_ext="ots",
            metadata={
                "calendars": ots_res.get("calendars", []),
                "bitcoin_block_heights": ots_res.get("bitcoin_block_heights", []),
            },
            what_it_proves=ots_res.get("what_it_proves"),
        )
        persistidos += 1

    if persistidos:
        await db.commit()

    return Response(
        content=envelope_bytes,
        media_type="application/zip",
        headers={
            "Content-Disposition": _content_disposition("attachment", f"{raiz}_sellado.zip"),
            "X-Artifact-SHA256": artifact_sha,
            "Access-Control-Expose-Headers": "Content-Disposition, X-Artifact-SHA256",
        },
    )


@router.get(
    "/por-hash/{artifact_sha256}",
    summary="Consultar sellos persistidos por contenido (SHA-256 del paquete)",
)
async def sellos_por_hash(
    artifact_sha256: str,
    current_user: UserORM | None = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    limpio = artifact_sha256.strip().lower()
    if not _RE_SHA256.match(limpio):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Hash SHA-256 inválido")
    uid = current_user.id if current_user is not None else None
    filas = await buscar_sellos_por_hash(db, limpio, user_id=uid)
    return {
        "artifact_sha256": limpio,
        "count": len(filas),
        "seals": [_serializar_fila_sello(f) for f in filas],
        "honesty_notice": DECLARACION_HONESTIDAD,
    }


@router.post(
    "/ots/{seal_id}/actualizar",
    summary="Actualizar un recibo OpenTimestamps pendiente (opt-in, requiere red)",
)
async def actualizar_sello_ots_endpoint(
    seal_id: uuid.UUID,
    current_user: UserORM | None = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    stmt = select(EvidenceSealORM).where(EvidenceSealORM.id == seal_id)
    if current_user is not None:
        stmt = stmt.where(EvidenceSealORM.user_id == current_user.id)
    fila = await db.scalar(stmt)
    if fila is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sello no encontrado")
    if fila.method != "opentimestamps":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este sello no es un recibo OpenTimestamps",
        )
    try:
        resultado = await actualizar_sello_ots_en_db(db, fila)
    except red.SalidaNoAutorizada as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Salida de red no autorizada.",
        ) from exc
    if resultado.get("upgraded"):
        await db.commit()
    return {
        "seal": _serializar_fila_sello(fila),
        "upgraded": bool(resultado.get("upgraded")),
        "status": resultado.get("status"),
        "what_it_proves": resultado.get("what_it_proves"),
    }

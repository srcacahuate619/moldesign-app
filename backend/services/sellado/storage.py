"""Persistencia por contenido (SHA-256) y actualización diferida de sellos OTS (Eje 5C).

Los blobs ``.tsr``, ``.ots`` y ``tsa-chain.pem`` viven en ``utils.local_storage``
bajo ``seals/<artifact_sha256>/...`` y los metadatos viven en ``evidence_seals``,
indexados por ``artifact_sha256`` (nunca sólo por ruta), para que un sello siga
siendo recuperable aunque el usuario mueva archivos o directorios.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.exceptions import LocalFileNotFound
from core.models import EvidenceSealORM
from services import red
from services.sellado.ots import actualizar_sello_ots
from utils import local_storage
from utils.logger import get_logger

log = get_logger(__name__)


async def registrar_sello(
    db: AsyncSession,
    *,
    user_id: uuid.UUID | None,
    molecule_id: uuid.UUID | None,
    task_id: str | None,
    artifact_name: str,
    artifact_sha256: str,
    artifact_size: int,
    package_content_sha256: str | None,
    method: str,
    status: str,
    proof_bytes: bytes | None = None,
    proof_ext: str = "bin",
    chain_pem: bytes | None = None,
    metadata: dict[str, Any] | None = None,
    what_it_proves: str | None = None,
) -> EvidenceSealORM:
    """Guarda el blob en ``local_storage`` y registra la fila indexada por ``artifact_sha256``."""
    sha = artifact_sha256.strip().lower()
    seal_id = uuid.uuid4()
    proof_path: str | None = None
    chain_path: str | None = None

    if proof_bytes is not None:
        proof_path = f"seals/{sha}/{seal_id}.{proof_ext}"
        await local_storage.write_bytes(proof_bytes, proof_path)
    if chain_pem is not None:
        chain_path = f"seals/{sha}/{seal_id}.chain.pem"
        await local_storage.write_bytes(chain_pem, chain_path)

    fila = EvidenceSealORM(
        id=seal_id,
        user_id=user_id,
        molecule_id=molecule_id,
        task_id=task_id,
        artifact_kind="dossier_zip",
        artifact_name=artifact_name,
        artifact_sha256=sha,
        artifact_size=int(artifact_size),
        package_content_sha256=package_content_sha256.lower() if package_content_sha256 else None,
        method=method,
        status=status,
        proof_path=proof_path,
        chain_path=chain_path,
        metadata_json=metadata or {},
        what_it_proves=what_it_proves,
    )
    db.add(fila)
    await db.flush()
    return fila


async def buscar_sellos_por_hash(
    db: AsyncSession,
    artifact_sha256: str,
    *,
    user_id: uuid.UUID | None = None,
) -> list[EvidenceSealORM]:
    """Recupera sellos por contenido (``artifact_sha256``), independientemente de la ruta."""
    sha = artifact_sha256.strip().lower()
    stmt = select(EvidenceSealORM).where(EvidenceSealORM.artifact_sha256 == sha)
    if user_id is not None:
        stmt = stmt.where(EvidenceSealORM.user_id == user_id)
    stmt = stmt.order_by(EvidenceSealORM.created_at.desc())
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def actualizar_sello_ots_en_db(
    db: AsyncSession,
    fila: EvidenceSealORM,
) -> dict[str, Any]:
    """Intenta actualizar un registro ``opentimestamps`` pendiente y guarda el .ots actualizado."""
    if fila.method != "opentimestamps" or not fila.proof_path:
        return {"upgraded": False, "status": fila.status}
    try:
        ots_bytes = await local_storage.read_bytes(fila.proof_path)
    except LocalFileNotFound:
        ots_bytes = b""
    if not ots_bytes:
        return {"upgraded": False, "status": "error", "reason": "No se pudo leer el archivo .ots guardado."}

    uid = str(fila.user_id) if fila.user_id else None
    resultado = await asyncio.to_thread(
        actualizar_sello_ots,
        ots_bytes,
        fila.artifact_sha256,
        user_id=uid,
    )
    if resultado.get("upgraded") and resultado.get("ots_bytes"):
        await local_storage.write_bytes(resultado["ots_bytes"], fila.proof_path)
        fila.status = "complete"
        meta = dict(fila.metadata_json or {})
        meta["bitcoin_block_heights"] = resultado.get("bitcoin_block_heights", [])
        meta["upgraded_at"] = datetime.now(UTC).isoformat()
        fila.metadata_json = meta
        fila.what_it_proves = resultado.get("what_it_proves") or fila.what_it_proves
        await db.flush()
    return resultado


async def intentar_actualizar_ots_pendientes(db: AsyncSession) -> int:
    """Revisa sellos OTS pendientes al arrancar (segunda opinión §4.3.4).

    Nunca sale a red en modo offline y nunca falla si el usuario no concedió
    permiso al calendario correspondiente: captura ``SalidaNoAutorizada`` y
    conserva el estado pendiente.
    """
    if red.modo_offline():
        return 0
    stmt = (
        select(EvidenceSealORM)
        .where(
            EvidenceSealORM.method == "opentimestamps",
            EvidenceSealORM.status == "pending",
        )
        .limit(20)
    )
    res = await db.execute(stmt)
    pendientes = list(res.scalars().all())
    actualizados = 0
    for fila in pendientes:
        try:
            out = await actualizar_sello_ots_en_db(db, fila)
            if out.get("upgraded"):
                actualizados += 1
        except red.SalidaNoAutorizada:
            continue
        except Exception as exc:  # noqa: BLE001
            log.warning("ots_auto_upgrade_fallo", seal_id=str(fila.id), error=str(exc)[:160])
    if actualizados:
        await db.commit()
    return actualizados

"""Emisión, actualización diferida e inspección estructural de OpenTimestamps (.ots).

Decisión auditada (segunda opinión 2026-12-24, §4.3.1 y §4.3.2):
- MolDesign emite archivos ``.ots`` v1 conformes a la especificación estándar
  (enviando únicamente el SHA-256 a calendarios OTS con consentimiento explícito
  vía ``services.red.exigir_permiso``) y soporta actualización diferida
  (``ots upgrade``) al reabrir la aplicación o a petición del usuario.
- MolDesign **NO promete verificación offline de Bitcoin**: una cabecera aislada
  no demuestra inclusión en la cadena de mayor trabajo. Al inspeccionar un
  ``.ots``, MolDesign valida el formato, las operaciones y el hash inicial, y
  delega la verificación contra la cadena de Bitcoin al cliente estándar
  ``ots verify`` (requiere red una vez o un nodo Bitcoin).
"""

from __future__ import annotations

import hashlib
from typing import Any

from services import red
from services.sellado.contrato import (
    AVISO_METADATOS_TSA,
    AVISO_OTS_EXTERNO,
    AVISO_OTS_PENDIENTE,
    ESTADO_OTS_COMPLETO_EXTERNO,
    ESTADO_OTS_ERROR,
    ESTADO_OTS_INVALIDA,
    ESTADO_OTS_PENDIENTE,
)

#: Cabecera mágica estándar OpenTimestamps DetachedTimestampFile v1 (31 bytes).
OTS_HEADER_MAGIC = b"\x00OpenTimestamps\x00\x00Proof\x00\xbf\x89\xe2\xe8\x84\xe8\x92\x94"
OTS_MAJOR_VERSION = 1

# Tags de operaciones estándar OpenTimestamps
OP_SHA256 = 0x08
OP_RIPEMD160 = 0x03
OP_SHA1 = 0x02
OP_KECCAK256 = 0x67
OP_APPEND = 0xF0
OP_PREPEND = 0xF1
OP_REVERSE = 0xF2
OP_HEXLIFY = 0xF3

# Tags de estructura del árbol de Timestamp
TAG_ATTESTATION = 0x00
TAG_FORK = 0xFF

# Tags de atestaciones estándar (8 bytes)
ATTESTATION_PENDING = bytes.fromhex("83dfe30d2ef90c8e")
ATTESTATION_BITCOIN = bytes.fromhex("0588960d73d71901")

#: Límites anti-DoS al parsear pruebas externas.
MAX_OTS_BYTES = 131_072
MAX_OTS_DEPTH = 64
MAX_OTS_NODES = 512

DEFAULT_OTS_CALENDARS: tuple[str, ...] = (
    "https://a.pool.opentimestamps.org",
    "https://b.pool.opentimestamps.org",
)


def _encode_varuint(value: int) -> bytes:
    if value < 0:
        raise ValueError("varuint negativo no permitido")
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def _decode_varuint(buf: bytes, pos: int) -> tuple[int, int]:
    value = 0
    shift = 0
    while True:
        if pos >= len(buf):
            raise ValueError("varuint truncado en prueba .ots")
        byte = buf[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not (byte & 0x80):
            return value, pos
        shift += 7
        if shift > 63:
            raise ValueError("varuint excede 64 bits en prueba .ots")


def _encode_varbytes(data: bytes) -> bytes:
    return _encode_varuint(len(data)) + data


def _decode_varbytes(buf: bytes, pos: int, max_len: int = 4096) -> tuple[bytes, int]:
    length, pos = _decode_varuint(buf, pos)
    if length > max_len or pos + length > len(buf):
        raise ValueError("campo de bytes truncado o fuera de límite en .ots")
    return buf[pos : pos + length], pos + length


def construir_ots_desde_respuestas(
    artifact_sha256_hex: str,
    respuestas_calendarios: list[bytes],
) -> bytes:
    """Empaqueta una o varias ramas de calendario en un ``DetachedTimestampFile`` v1 estándar."""
    digest = bytes.fromhex(artifact_sha256_hex.strip().lower())
    if len(digest) != 32:
        raise ValueError("Se esperaba un SHA-256 de 32 bytes para construir .ots.")
    if not respuestas_calendarios:
        raise ValueError("Se requiere al menos una respuesta de calendario OTS.")

    out = bytearray()
    out.extend(OTS_HEADER_MAGIC)
    out.extend(_encode_varuint(OTS_MAJOR_VERSION))
    out.append(OP_SHA256)
    out.extend(digest)

    for idx, rama in enumerate(respuestas_calendarios):
        if idx < len(respuestas_calendarios) - 1:
            out.append(TAG_FORK)
        out.extend(rama)
    return bytes(out)


def _aplicar_op(op_tag: int, msg: bytes, arg: bytes | None) -> bytes:
    if op_tag == OP_SHA256:
        return hashlib.sha256(msg).digest()
    if op_tag == OP_SHA1:
        return hashlib.sha1(msg).digest()
    if op_tag == OP_RIPEMD160:
        return hashlib.new("ripemd160", msg).digest()
    if op_tag == OP_APPEND:
        assert arg is not None
        return msg + arg
    if op_tag == OP_PREPEND:
        assert arg is not None
        return arg + msg
    if op_tag == OP_REVERSE:
        return msg[::-1]
    if op_tag == OP_HEXLIFY:
        return msg.hex().encode("ascii")
    raise ValueError(f"Operación OTS no soportada: 0x{op_tag:02x}")


def inspeccionar_ots(ots_bytes: bytes, artifact_sha256_hex: str) -> dict[str, Any]:
    """Inspecciona un archivo ``.ots`` v1: valida cabecera, digest inicial, operaciones y atestaciones.

    NO afirma verificación offline de Bitcoin (segunda opinión §4.3.2):
    - Si sólo hay atestaciones pendientes → ``OTS_PENDIENTE`` (aún no prueba fecha).
    - Si hay al menos una atestación Bitcoin → ``OTS_COMPLETO_REQUIERE_VERIFICACION_EXTERNA``,
      indicando las alturas de bloque y el comando ``ots verify``.
    """
    try:
        esperado = bytes.fromhex(artifact_sha256_hex.strip().lower())
        if len(esperado) != 32:
            raise ValueError("SHA-256 esperado inválido.")
    except ValueError as exc:
        return {"status": ESTADO_OTS_INVALIDA, "valid_structure": False, "reason": str(exc)}

    if not ots_bytes or len(ots_bytes) > MAX_OTS_BYTES:
        return {
            "status": ESTADO_OTS_INVALIDA,
            "valid_structure": False,
            "reason": "Archivo .ots vacío o mayor al límite permitido.",
        }
    if not ots_bytes.startswith(OTS_HEADER_MAGIC):
        return {
            "status": ESTADO_OTS_INVALIDA,
            "valid_structure": False,
            "reason": "Cabecera mágica OpenTimestamps inválida.",
        }

    pos = len(OTS_HEADER_MAGIC)
    try:
        version, pos = _decode_varuint(ots_bytes, pos)
        if version != OTS_MAJOR_VERSION:
            return {
                "status": ESTADO_OTS_INVALIDA,
                "valid_structure": False,
                "reason": f"Versión OTS no soportada: {version}.",
            }
        if pos >= len(ots_bytes) or ots_bytes[pos] != OP_SHA256:
            return {
                "status": ESTADO_OTS_INVALIDA,
                "valid_structure": False,
                "reason": "Sólo se admiten pruebas OTS con operación inicial SHA-256.",
            }
        pos += 1
        if pos + 32 > len(ots_bytes):
            return {
                "status": ESTADO_OTS_INVALIDA,
                "valid_structure": False,
                "reason": "Digest inicial truncado en .ots.",
            }
        file_digest = ots_bytes[pos : pos + 32]
        pos += 32
        if file_digest != esperado:
            return {
                "status": ESTADO_OTS_INVALIDA,
                "valid_structure": False,
                "reason": "El digest inicial del .ots no coincide con el SHA-256 del artefacto.",
            }

        pending: list[dict[str, str]] = []
        bitcoin_attestations: list[dict[str, Any]] = []
        nodos = 0

        def _recorrer(cursor: int, msg: bytes, depth: int) -> int:
            nonlocal nodos
            if depth > MAX_OTS_DEPTH:
                raise ValueError("Profundidad máxima excedida en .ots.")
            while True:
                nodos += 1
                if nodos > MAX_OTS_NODES:
                    raise ValueError("Número máximo de nodos excedido en .ots.")
                if cursor >= len(ots_bytes):
                    raise ValueError("Prueba .ots truncada inesperadamente.")
                tag = ots_bytes[cursor]
                cursor += 1
                if tag == TAG_FORK:
                    cursor = _recorrer(cursor, msg, depth + 1)
                    continue
                if tag == TAG_ATTESTATION:
                    if cursor + 8 > len(ots_bytes):
                        raise ValueError("Atestación truncada en .ots.")
                    att_tag = ots_bytes[cursor : cursor + 8]
                    cursor += 8
                    payload, cursor = _decode_varbytes(ots_bytes, cursor, max_len=1024)
                    if att_tag == ATTESTATION_PENDING:
                        uri_bytes, _ = _decode_varbytes(payload, 0, max_len=512)
                        uri = uri_bytes.decode("utf-8", errors="replace")
                        pending.append({"calendar_url": uri, "commitment_hex": msg.hex()})
                    elif att_tag == ATTESTATION_BITCOIN:
                        height, _ = _decode_varuint(payload, 0)
                        bitcoin_attestations.append(
                            {"block_height": int(height), "merkle_root_hex": msg.hex()}
                        )
                    return cursor
                # Operación
                arg: bytes | None = None
                if tag in (OP_APPEND, OP_PREPEND):
                    arg, cursor = _decode_varbytes(ots_bytes, cursor, max_len=4096)
                elif tag not in (OP_SHA256, OP_RIPEMD160, OP_SHA1, OP_REVERSE, OP_HEXLIFY):
                    raise ValueError(f"Tag OTS desconocido: 0x{tag:02x}")
                msg = _aplicar_op(tag, msg, arg)

        fin = _recorrer(pos, file_digest, 0)
        if fin != len(ots_bytes):
            return {
                "status": ESTADO_OTS_INVALIDA,
                "valid_structure": False,
                "reason": "Bytes sobrantes al final de la prueba .ots.",
            }
    except Exception as exc:  # noqa: BLE001
        return {
            "status": ESTADO_OTS_INVALIDA,
            "valid_structure": False,
            "reason": f"Estructura .ots inválida: {exc}",
        }

    if bitcoin_attestations:
        alturas = sorted({int(a["block_height"]) for a in bitcoin_attestations})
        return {
            "status": ESTADO_OTS_COMPLETO_EXTERNO,
            "valid_structure": True,
            "digest_matches": True,
            "verified_offline_bitcoin": False,
            "bitcoin_block_heights": alturas,
            "bitcoin_attestations": bitcoin_attestations,
            "pending_commitments": pending,
            "what_it_proves": AVISO_OTS_EXTERNO,
        }

    if pending:
        return {
            "status": ESTADO_OTS_PENDIENTE,
            "valid_structure": True,
            "digest_matches": True,
            "verified_offline_bitcoin": False,
            "bitcoin_block_heights": [],
            "pending_commitments": pending,
            "what_it_proves": AVISO_OTS_PENDIENTE,
        }

    return {
        "status": ESTADO_OTS_INVALIDA,
        "valid_structure": False,
        "reason": "La prueba .ots no contiene ninguna atestación.",
    }


def solicitar_sello_ots(
    artifact_sha256_hex: str,
    *,
    calendar_urls: tuple[str, ...] = DEFAULT_OTS_CALENDARS,
    user_id: str | None = None,
    timeout_s: float = 10.0,
) -> dict[str, Any]:
    """Envía opt-in el SHA-256 a los calendarios OTS autorizados y devuelve un ``.ots`` pendiente."""
    import httpx

    digest = bytes.fromhex(artifact_sha256_hex.strip().lower())
    if len(digest) != 32:
        raise ValueError("Se esperaba un SHA-256 de 32 bytes.")

    # Exigir consentimiento explícito para TODOS los calendarios solicitados antes de salir a red.
    for cal_url in calendar_urls:
        red.exigir_permiso(f"{cal_url.rstrip('/')}/digest", user_id)

    ramas: list[bytes] = []
    usados: list[str] = []
    errores: list[str] = []

    with httpx.Client(timeout=timeout_s, follow_redirects=False) as client:
        for cal_url in calendar_urls:
            endpoint = f"{cal_url.rstrip('/')}/digest"
            try:
                resp = client.post(
                    endpoint,
                    content=digest,
                    headers={
                        "Accept": "application/vnd.opentimestamps.v1",
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                )
                resp.raise_for_status()
                if resp.content and len(resp.content) <= MAX_OTS_BYTES:
                    ramas.append(resp.content)
                    usados.append(cal_url)
            except Exception as exc:  # noqa: BLE001
                errores.append(f"{cal_url}: {type(exc).__name__}")

    if not ramas:
        return {
            "method": "opentimestamps",
            "status": ESTADO_OTS_ERROR,
            "calendars": list(calendar_urls),
            "error": "Ningún calendario OTS respondió: " + "; ".join(errores),
        }

    ots_bytes = construir_ots_desde_respuestas(artifact_sha256_hex, ramas)
    inspeccion = inspeccionar_ots(ots_bytes, artifact_sha256_hex)
    return {
        "method": "opentimestamps",
        "status": "complete" if inspeccion.get("bitcoin_block_heights") else "pending",
        "inspection_status": inspeccion.get("status"),
        "calendars": usados,
        "ots_bytes": ots_bytes,
        "bitcoin_block_heights": inspeccion.get("bitcoin_block_heights", []),
        "pending_commitments": inspeccion.get("pending_commitments", []),
        "metadata_leakage_notice": AVISO_METADATOS_TSA,
        "what_it_proves": inspeccion.get("what_it_proves", AVISO_OTS_PENDIENTE),
    }


def actualizar_sello_ots(
    ots_bytes: bytes,
    artifact_sha256_hex: str,
    *,
    user_id: str | None = None,
    timeout_s: float = 10.0,
) -> dict[str, Any]:
    """Intenta actualizar un ``.ots`` pendiente consultando los calendarios declarados."""
    import httpx

    info = inspeccionar_ots(ots_bytes, artifact_sha256_hex)
    if not info.get("valid_structure"):
        return {"upgraded": False, "status": ESTADO_OTS_INVALIDA, "reason": info.get("reason")}
    if info.get("bitcoin_block_heights"):
        return {
            "upgraded": False,
            "status": ESTADO_OTS_COMPLETO_EXTERNO,
            "ots_bytes": ots_bytes,
            "bitcoin_block_heights": info["bitcoin_block_heights"],
            "what_it_proves": AVISO_OTS_EXTERNO,
        }

    pendientes = info.get("pending_commitments") or []
    nuevas_ramas: list[bytes] = []
    with httpx.Client(timeout=timeout_s, follow_redirects=False) as client:
        for item in pendientes:
            cal = str(item["calendar_url"]).rstrip("/")
            commit_hex = str(item["commitment_hex"])
            url = f"{cal}/timestamp/{commit_hex}"
            red.exigir_permiso(url, user_id)
            try:
                resp = client.get(url, headers={"Accept": "application/vnd.opentimestamps.v1"})
                if resp.status_code == 200 and resp.content and len(resp.content) <= MAX_OTS_BYTES:
                    # Construimos rama con la misma trayectoria + sufijo devuelto por el calendario
                    # Si el calendario ya devolvió una rama válida desde el commitment, la combinamos.
                    nuevas_ramas.append((bytes.fromhex(commit_hex), resp.content))  # type: ignore[arg-type]
            except Exception:  # noqa: BLE001
                continue

    if not nuevas_ramas:
        return {
            "upgraded": False,
            "status": ESTADO_OTS_PENDIENTE,
            "ots_bytes": ots_bytes,
            "what_it_proves": AVISO_OTS_PENDIENTE,
        }

    # Sustituir la atestación pendiente en el árbol .ots original por el sufijo completo
    actualizado = _reemplazar_pendiente_en_ots(ots_bytes, nuevas_ramas)  # type: ignore[arg-type]
    post = inspeccionar_ots(actualizado, artifact_sha256_hex)
    if post.get("valid_structure") and post.get("bitcoin_block_heights"):
        return {
            "upgraded": True,
            "status": ESTADO_OTS_COMPLETO_EXTERNO,
            "ots_bytes": actualizado,
            "bitcoin_block_heights": post["bitcoin_block_heights"],
            "what_it_proves": AVISO_OTS_EXTERNO,
        }
    return {
        "upgraded": False,
        "status": ESTADO_OTS_PENDIENTE,
        "ots_bytes": ots_bytes,
        "what_it_proves": AVISO_OTS_PENDIENTE,
    }


def _reemplazar_pendiente_en_ots(
    ots_bytes: bytes,
    reemplazos: list[tuple[bytes, bytes]],
) -> bytes:
    """Reemplaza nodos ``PendingAttestation`` cuyo commitment coincide con un upgrade recibido."""
    mapa = {commit: sufijo for commit, sufijo in reemplazos}
    pos = len(OTS_HEADER_MAGIC)
    version, pos = _decode_varuint(ots_bytes, pos)
    op0 = ots_bytes[pos]
    file_digest = ots_bytes[pos + 1 : pos + 33]
    cursor_inicial = pos + 33

    salida = bytearray(OTS_HEADER_MAGIC)
    salida.extend(_encode_varuint(version))
    salida.append(op0)
    salida.extend(file_digest)

    def _copiar(cursor: int, msg: bytes, depth: int) -> int:
        if depth > MAX_OTS_DEPTH:
            raise ValueError("Profundidad máxima excedida")
        while True:
            tag = ots_bytes[cursor]
            cursor += 1
            if tag == TAG_FORK:
                salida.append(TAG_FORK)
                cursor = _copiar(cursor, msg, depth + 1)
                continue
            if tag == TAG_ATTESTATION:
                inicio_att = cursor - 1
                att_tag = ots_bytes[cursor : cursor + 8]
                cursor += 8
                _, cursor = _decode_varbytes(ots_bytes, cursor, max_len=1024)
                if att_tag == ATTESTATION_PENDING and msg in mapa:
                    salida.extend(mapa[msg])
                else:
                    salida.extend(ots_bytes[inicio_att:cursor])
                return cursor
            inicio_op = cursor - 1
            arg: bytes | None = None
            if tag in (OP_APPEND, OP_PREPEND):
                arg, cursor = _decode_varbytes(ots_bytes, cursor, max_len=4096)
            salida.extend(ots_bytes[inicio_op:cursor])
            msg = _aplicar_op(tag, msg, arg)

    _copiar(cursor_inicial, file_digest, 0)
    return bytes(salida)

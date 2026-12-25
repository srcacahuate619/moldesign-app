"""Códigos de error HTTP legibles por máquina y saneamiento de rutas locales (Eje 5B).

Motivo (segunda opinión 2026-12-24, §4.2):
1. El frontend y los expedientes no deben ramificar leyendo prosa en español ni
   en inglés: cada respuesta HTTP >= 400 expone una cabecera estable
   ``X-MolDesign-Error-Code`` en ``SCREAMING_SNAKE_CASE``, manteniendo intacto
   el contrato JSON existente ``{"detail": ...}``.
2. Si un error envuelto de una librería de terceros arrastra una ruta absoluta
   del sistema de archivos del usuario (``/home/<usuario>/...`` o
   ``C:\\Users\\<usuario>\\...``), se sanea antes de enviarla al cliente o al
   dossier.
"""

from __future__ import annotations

import re
from typing import Any

from fastapi import HTTPException

#: Cabecera HTTP estable que porta el código de error legible por máquina.
ERROR_CODE_HEADER = "X-MolDesign-Error-Code"

#: Patrones de rutas absolutas locales de usuario (Linux, macOS, Windows).
_RE_RUTA_WIN_USER = re.compile(r"(?i)[A-Z]:\\(?:Users|Documents and Settings)\\[^\s\"',;)\]}]+")
_RE_RUTA_WIN_DRIVE = re.compile(r"(?i)(?<![A-Za-z0-9_])[A-Z]:\\(?:[^\s\"',;)\]}]+\\)+[^\s\"',;)\]}]*")
_RE_RUTA_POSIX_USER = re.compile(r"/(?:home|Users|root)/[^\s\"',;)\]}]+")
_RE_RUTA_POSIX_TMP = re.compile(r"/(?:tmp|var/folders|private/var)/[^\s\"',;)\]}]+")

#: Reglas ordenadas de clasificación estable (subcadena en minúsculas → código).
_REGLAS_CODIGO: tuple[tuple[str, str], ...] = (
    ("origen no autorizado", "FORBIDDEN_ORIGIN"),
    ("demasiados intentos", "RATE_LIMIT_EXCEEDED"),
    ("salida de red no autorizada", "NETWORK_CONSENT_REQUIRED"),
    ("no es un destino declarado", "NETWORK_DESTINATION_UNDECLARED"),
    ("el destino cambió desde que lo viste", "NETWORK_DESTINATION_CHANGED"),
    ("header authorization requerido", "AUTH_REQUIRED"),
    ("formato de token inválido", "TOKEN_MALFORMED"),
    ("tipo de token inválido", "TOKEN_TYPE_INVALID"),
    ("token de refresco revocado", "REFRESH_TOKEN_REVOKED"),
    ("token revocado", "TOKEN_REVOKED"),
    ("sesión invitada caducada", "GUEST_SESSION_EXPIRED"),
    ("sesión molchat no válida", "MOLCHAT_SESSION_INVALID"),
    ("prueba invitada", "GUEST_PROOF_INVALID"),
    ("oauth externo no disponible", "OAUTH_UNAVAILABLE_DESKTOP"),
    ("solo disponible en modo desktop", "DESKTOP_ONLY"),
    ("lanzamiento de escritorio no autorizado", "DESKTOP_LAUNCH_UNAUTHORIZED"),
    ("backend sin secreto de lanzamiento", "DESKTOP_LAUNCH_MISCONFIGURED"),
    ("identidad reservada", "IDENTITY_RESERVED"),
    ("usuario no encontrado", "USER_NOT_FOUND"),
    ("usuario desactivado", "USER_DISABLED"),
    ("no tienes permiso", "PERMISSION_DENIED"),
    ("sin permiso", "PERMISSION_DENIED"),
    ("no puedes revocar una sesión de otra cuenta", "PERMISSION_DENIED"),
    ("las credenciales sólo se entregan al sidecar", "SIDECAR_ONLY_ENDPOINT"),
    ("se requiere una sesión mh1", "MOLCHAT_SESSION_REQUIRED"),
    ("mm-gbsa no disponible", "MMGBSA_UNAVAILABLE"),
    ("mm-gbsa no evaluado", "MMGBSA_NOT_EVALUATED"),
    ("el perfil admet no se pudo calcular", "ADMET_CALCULATION_FAILED"),
    ("selectividad no evaluada", "SELECTIVITY_NOT_EVALUATED"),
    ("no se puede evaluar", "ANTI_TARGET_UNAVAILABLE"),
    ("el snapshot no corresponde", "SNAPSHOT_MISMATCH"),
    ("no se pudo leer el snapshot", "SNAPSHOT_UNREADABLE"),
    ("hash del receptor preparado no coincide", "RECEPTOR_HASH_MISMATCH"),
    ("falta el receptor preparado", "RECEPTOR_PREPARED_MISSING"),
    ("no conserva receptor preparado", "RECEPTOR_PREPARED_MISSING"),
    ("no contiene átomos analizables", "RECEPTOR_NO_ATOMS"),
    ("no se pudo leer el receptor", "RECEPTOR_UNREADABLE"),
    ("pose solicitada no se puede interpretar", "POSE_UNPARSEABLE"),
    ("debe ser un rango de pose", "INVALID_POSE_RANK"),
    ("no tiene un resultado terminado con poses", "EVALUATION_NO_POSES"),
    ("son de moléculas distintas", "MOLECULE_MISMATCH"),
    ("la corrida seleccionada ya no es la vigente", "STALE_RUN"),
    ("la corrida cambió durante el guardado", "CONCURRENT_RUN_CHANGE"),
    ("el guardado requiere el task_id", "TASK_ID_REQUIRED"),
    ("batch no encontrado", "BATCH_NOT_FOUND"),
    ("batch aun en progreso", "BATCH_IN_PROGRESS"),
    ("batch no completado", "BATCH_NOT_COMPLETED"),
    ("supera el límite", "LIMIT_EXCEEDED"),
    ("supera 10000 filas", "LIMIT_EXCEEDED"),
    ("supera 256 columnas", "LIMIT_EXCEEDED"),
    ("máximo 500 moléculas", "BATCH_SIZE_LIMIT"),
    ("maximo 500 moleculas", "BATCH_SIZE_LIMIT"),
    ("formato no soportado", "UNSUPPORTED_FORMAT"),
    ("archivo excel inválido", "INVALID_EXCEL"),
    ("csv malformado", "MALFORMED_CSV"),
    ("solo acepta audio", "UNSUPPORTED_MEDIA_TYPE"),
    ("sólo acepta audio", "UNSUPPORTED_MEDIA_TYPE"),
    ("supera el máximo de", "PAYLOAD_TOO_LARGE"),
    ("preflight del servidor bloquea", "PREFLIGHT_BLOCKED"),
    ("clave de idempotencia no encontrada", "IDEMPOTENCY_KEY_NOT_FOUND"),
    ("molécula no accesible", "MOLECULE_FORBIDDEN"),
    ("molécula no encontrada", "MOLECULE_NOT_FOUND"),
    ("molecula no encontrada", "MOLECULE_NOT_FOUND"),
    ("molecule not found", "MOLECULE_NOT_FOUND"),
    ("no existe resultado para esta molécula", "RESULT_NOT_FOUND"),
    ("no existe una corrida guardada", "RUN_NOT_FOUND"),
    ("no existe o no pertenece a esta molécula", "RUN_NOT_FOUND"),
    ("no terminó con éxito", "RUN_NOT_COMPLETED"),
    ("no entra en la misma tabla sar", "SAR_TARGET_MISMATCH"),
    ("cohorte explícita admite hasta", "COHORT_LIMIT_EXCEEDED"),
    ("pdb id inválido", "INVALID_PDB_ID"),
    ("identificador de receptor inválido", "INVALID_RECEPTOR_ID"),
    ("no encontrada en alphafold db", "ALPHAFOLD_NOT_FOUND"),
    ("alphafold db no está disponible", "ALPHAFOLD_UNAVAILABLE"),
    ("rcsb no está disponible", "RCSB_UNAVAILABLE"),
    ("no se pudo encontrar el pdb", "TARGET_NOT_FOUND"),
    ("target biologico", "TARGET_NOT_FOUND"),
    ("paquete fiel", "MOLCY_PACKAGE_ERROR"),
)


def sanitizar_rutas_en_error(texto: str) -> str:
    """Reemplaza rutas absolutas locales en mensajes de error por un marcador neutro."""
    if not texto:
        return texto
    limpio = _RE_RUTA_WIN_USER.sub("[local-path]", texto)
    limpio = _RE_RUTA_WIN_DRIVE.sub("[local-path]", limpio)
    limpio = _RE_RUTA_POSIX_USER.sub("[local-path]", limpio)
    limpio = _RE_RUTA_POSIX_TMP.sub("[local-path]", limpio)
    return limpio


def sanitizar_payload_error(payload: Any) -> Any:
    """Sanea recursivamente rutas locales en campos ``detail``/``message`` de errores JSON."""
    if isinstance(payload, dict):
        out: dict[str, Any] = {}
        for k, v in payload.items():
            if k in {"detail", "message", "mensaje", "error"} and isinstance(v, str):
                out[k] = sanitizar_rutas_en_error(v)
            elif isinstance(v, (dict, list)):
                out[k] = sanitizar_payload_error(v)
            else:
                out[k] = v
        return out
    if isinstance(payload, list):
        return [sanitizar_payload_error(item) for item in payload]
    return payload


def codigo_error_http(status_code: int, detail: Any) -> str:
    """Deriva un código estable legible por máquina a partir de ``status_code`` y ``detail``."""
    if isinstance(detail, dict):
        for clave in ("code", "error_code", "codigo"):
            val = detail.get(clave)
            if isinstance(val, str) and val.strip():
                return re.sub(r"[^A-Za-z0-9_]+", "_", val.strip()).upper()
        texto = str(detail.get("message") or detail.get("mensaje") or detail.get("detail") or "")
    elif isinstance(detail, list):
        return "VALIDATION_ERROR" if status_code == 422 else f"HTTP_{status_code}"
    else:
        texto = str(detail or "")

    low = texto.lower()
    for patron, codigo in _REGLAS_CODIGO:
        if patron in low:
            return codigo

    por_estado = {
        400: "BAD_REQUEST",
        401: "UNAUTHORIZED",
        403: "FORBIDDEN",
        404: "NOT_FOUND",
        409: "CONFLICT",
        413: "PAYLOAD_TOO_LARGE",
        415: "UNSUPPORTED_MEDIA_TYPE",
        422: "VALIDATION_ERROR",
        429: "RATE_LIMIT_EXCEEDED",
        500: "INTERNAL_SERVER_ERROR",
        502: "BAD_GATEWAY",
        503: "SERVICE_UNAVAILABLE",
    }
    return por_estado.get(status_code, f"HTTP_{status_code}")


def error_http(
    status_code: int,
    detail: Any,
    *,
    code: str | None = None,
    headers: dict[str, str] | None = None,
) -> HTTPException:
    """Construye una ``HTTPException`` con código estable en ``X-MolDesign-Error-Code``."""
    hdrs = dict(headers or {})
    hdrs.setdefault(ERROR_CODE_HEADER, code or codigo_error_http(status_code, detail))
    return HTTPException(status_code=status_code, detail=detail, headers=hdrs)

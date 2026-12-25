"""
api/middleware.py

Middleware base del MVP.

Responsabilidades en esta fase:
- CORS consistente con config.py
- request_id por request
- logging estructurado de entrada/salida
- limpieza de contexto al finalizar

No añadimos aún rate limiting ni autenticación global obligatoria porque
el roadmap marca eso como posterior al cierre del núcleo científico.
"""

from __future__ import annotations

import time
from uuid import uuid4
from core.http_errors import (
    ERROR_CODE_HEADER,
    codigo_error_http,
    sanitizar_payload_error,
)
from core.i18n import (
    iterate_in_threadpool,
    localize_json_response,
    parse_accept_language,
    reset_request_locale,
    set_request_locale,
)
from core.i18n_plantillas import traducir

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import JSONResponse

from core.config import get_settings
from utils.logger import bind_context, clear_context, get_logger

settings = get_settings()
log = get_logger(__name__)


def register_middleware(app: FastAPI) -> None:
    """Registra middleware HTTP base para el MVP."""
    from api.body_limit import BodyLimitMiddleware
    app.add_middleware(BodyLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-Request-ID", "X-Process-Time", "Content-Disposition", "content-disposition",
                        "X-Molcy-Fotograma", "X-Molcy-Orden", "X-Molcy-Total", "X-Artifact-SHA256",
                        ERROR_CODE_HEADER],
    )

    @app.middleware("http")
    async def request_context_middleware(request: Request, call_next):
        from services.red import fijar_identidad_peticion
        fijar_identidad_peticion(None)
        origin = request.headers.get("origin")
        if (request.method.upper() not in {"GET", "HEAD", "OPTIONS"}
                and origin and origin not in settings.cors_origins):
            req_locale = parse_accept_language(request.headers.get("accept-language"))
            return JSONResponse(
                status_code=403,
                content={"detail": traducir("Origen no autorizado", req_locale)},
                headers={ERROR_CODE_HEADER: "FORBIDDEN_ORIGIN", "Content-Language": req_locale},
            )
        request_id = request.headers.get("X-Request-ID") or str(uuid4())
        started = time.perf_counter()
        locale = parse_accept_language(request.headers.get("accept-language"))
        locale_token = set_request_locale(locale)

        bind_context(
            request_id=request_id,
            method=request.method,
            path=request.url.path,
            query=str(request.url.query),
        )

        log.info("request iniciada")
        try:
            response = await call_next(request)
            if (
                response.status_code >= 400
                and "application/json" in response.headers.get("content-type", "").lower()
                and hasattr(response, "body_iterator")
            ):
                import json as _json
                chunks = [chunk async for chunk in response.body_iterator]
                body = b"".join(
                    chunk.encode("utf-8") if isinstance(chunk, str) else chunk
                    for chunk in chunks
                )
                try:
                    err_payload = _json.loads(body)
                except (UnicodeDecodeError, _json.JSONDecodeError):
                    response.body_iterator = iterate_in_threadpool(iter([body]))
                else:
                    detail_val = err_payload.get("detail") if isinstance(err_payload, dict) else err_payload
                    if ERROR_CODE_HEADER not in response.headers:
                        response.headers[ERROR_CODE_HEADER] = codigo_error_http(
                            response.status_code, detail_val
                        )
                    sanitized = sanitizar_payload_error(err_payload)
                    encoded = _json.dumps(
                        sanitized, ensure_ascii=False, separators=(",", ":")
                    ).encode("utf-8")
                    response.body_iterator = iterate_in_threadpool(iter([encoded]))
                    response.headers["content-length"] = str(len(encoded))
            response = await localize_json_response(
                response,
                openapi=request.url.path == getattr(request.app, "openapi_url", None),
                endpoint=request.url.path,
            )
        except Exception:
            log.exception("request falló con excepción no controlada")
            raise
        finally:
            reset_request_locale(locale_token)
            fijar_identidad_peticion(None)
            clear_context()

        elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
        response.headers["X-Request-ID"] = request_id
        response.headers["X-Process-Time"] = str(elapsed_ms)
        response.headers.setdefault(
            "Content-Language",
            locale,
        )

        bind_context(elapsed_ms=elapsed_ms)
        log.info(
            "request completada",
            status_code=response.status_code,
            elapsed_ms=elapsed_ms,
        )
        clear_context()

        return response

    # En producción sólo se aceptan nombres locales. `testserver` pertenece
    # exclusivamente a TestClient en desarrollo; nunca al ejecutable instalado.
    allowed_hosts = ["127.0.0.1", "localhost", "tauri.localhost"]
    if settings.environment != "production":
        allowed_hosts.append("testserver")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)

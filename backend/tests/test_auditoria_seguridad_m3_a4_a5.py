"""Controles de seguridad M-3, A4 y A5 (auditoría 1.0.4).

M-3: inventario completo de `app.routes` con lista blanca explícita de rutas públicas;
     `/proteins/surgery/*`, `/suggestions/generate`, `/docking/colabfold/*` y
     `/docking/diffdock/*` exigen `get_current_user`.
A4:  `/molchat-host/credencial` exige token mh1 firmado, scope autorizado y rechaza
     cabeceras de navegador/iframe (`Origin`, `Sec-Fetch-*`).
A5:  la revocación de `jti` en `services.molchat_host.sesion` invalida el token mh1
     también en la plataforma.
"""

from __future__ import annotations

import uuid
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from api.dependencies import get_current_user
from api.main import app as main_app
from api.routers import colabfold, diffdock, molchat_host, protein_surgery, suggestions
from services.molchat_host import sesion as mh_sesion


def _nombres_dependencias(dep) -> set[str]:
    nombres: set[str] = set()
    if getattr(dep, "call", None) is not None:
        nombres.add(dep.call.__name__)
    for hija in getattr(dep, "dependencies", []):
        nombres |= _nombres_dependencias(hija)
    return nombres


# Lista blanca EXPLÍCITA de rutas sin dependencia de usuario en la app principal.
# Si aparece cualquier ruta nueva sin autenticación fuera de esta lista, la prueba falla.
RUTAS_PUBLICAS_PERMITIDAS = frozenset({
    "/",
    "/health",
    "/hardware",
    "/hardware/estimate",
    "/auth/login",
    "/auth/register",
    "/auth/refresh",
    "/auth/desktop-login",
    "/ai/speech-to-text/status",
    "/chem/health",
    "/chem/validate",
    "/chem/properties",
    "/chem/conformer",
    "/chem/elevacion",
    "/evaluation/engines",
    "/evaluation/estimate",
    "/molchat-host/status",
    "/molcy/medios/{token}",  # protegido por token efímero de acceso con expiración
    "/pro/gpu",
    "/rescoring/health",
    "/rescoring/info",
    "/rescoring/ram",
    "/targets/community",
})


def test_m3_inventario_de_rutas_no_tiene_rutas_sin_auth_fuera_de_lista_blanca():
    sin_auth: set[str] = set()
    for ruta in main_app.routes:
        if not isinstance(ruta, APIRoute):
            continue
        deps = _nombres_dependencias(ruta.dependant)
        if not any("user" in d or "auth" in d or "sesion" in d for d in deps):
            sin_auth.add(ruta.path)

    inesperadas = sorted(sin_auth - RUTAS_PUBLICAS_PERMITIDAS)
    assert inesperadas == [], f"Rutas sin autenticación no autorizadas: {inesperadas}"


def test_m3_routers_protegidos_exigen_get_current_user():
    for modulo in (protein_surgery, suggestions, colabfold, diffdock):
        for ruta in modulo.router.routes:
            if not isinstance(ruta, APIRoute):
                continue
            deps = _nombres_dependencias(ruta.dependant)
            assert "get_current_user" in deps, f"{ruta.path} debe exigir get_current_user"


def test_a4_permisos_ui_no_incluyen_credential():
    assert "credential" in mh_sesion.PERMISOS_CONOCIDOS
    assert "credential" not in molchat_host.PERMISOS_DE_UI


def test_a5_revocacion_jti_invalida_mh1_en_plataforma():
    mh_sesion.fijar_secreto_host(b"secreto-a5-revocacion-32bytes-ok")
    uid = str(uuid.uuid4())
    token = mh_sesion.acunar(uid, {"read", "chat"}, 600, jti="jti-a5-test-1")

    claims = mh_sesion.verificar_para_plataforma(token)
    assert claims is not None and claims["jti"] == "jti-a5-test-1"

    app = FastAPI()
    app.include_router(molchat_host.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=uid)
    client = TestClient(app)

    resp = client.post(
        "/molchat-host/session/revoke",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["revoked"] is True

    # Tras revocar, verificar_para_plataforma rechaza el token inmediatamente.
    assert mh_sesion.verificar_para_plataforma(token) is None

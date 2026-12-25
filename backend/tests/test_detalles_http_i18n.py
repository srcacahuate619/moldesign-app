"""Pruebas del Eje 5B: guardián AST i18n HTTP, códigos de error estables y saneamiento de rutas."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware import register_middleware
from core.http_errors import (
    ERROR_CODE_HEADER,
    codigo_error_http,
    error_http,
    sanitizar_rutas_en_error,
)

ROOT = Path(__file__).resolve().parents[2]


def _cargar_guardian():
    spec = importlib.util.spec_from_file_location(
        "check_detalles_http_i18n", ROOT / "scripts" / "check_detalles_http_i18n.py"
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def test_cero_detalles_http_pendientes_en_el_repositorio():
    mod = _cargar_guardian()
    pendientes = mod.escanear_repositorio(ROOT)
    assert pendientes == [], f"Quedan detalles HTTP en castellano sin traducción EN: {pendientes[:5]}"


def test_guardian_controles_positivos_y_negativos():
    mod = _cargar_guardian()

    muestra_positiva = '''
from fastapi import HTTPException
from starlette.responses import JSONResponse

def f(x):
    raise HTTPException(400, "El archivo nuevo no es válido en absoluto.")
def g(x):
    raise HTTPException(status_code=409, detail=f"La corrida nueva {x} quedó bloqueada.")
def h():
    require_owned_molecule(forbidden_detail="No tienes permiso para borrar este nuevo recurso.")
def j():
    return JSONResponse(status_code=403, content={"detail": "Acceso denegado para este nuevo perfil."})
'''
    hallazgos = mod.escanear_fuente(muestra_positiva, "demo.py")
    assert len(hallazgos) == 4

    muestra_negativa = '''
from fastapi import HTTPException

def ok(exc, bloqueo):
    raise HTTPException(404, "Evaluation not found")
def ok2():
    raise HTTPException(400, "Invalid molecule_id")
def ok3(bloqueo):
    raise HTTPException(409, detail=bloqueo)
def ok4(exc):
    raise HTTPException(400, detail=str(exc))
def ok5():
    raise HTTPException(400, "PDBQT_SIN_ORIGEN")
'''
    assert mod.escanear_fuente(muestra_negativa, "demo_ok.py") == []

    # Control del trinquete: subir de 0 a 1 falla
    errores = mod.evaluar_trinquete(hallazgos[:1], {"pendientes": 0, "fingerprints": []})
    assert len(errores) >= 2


def test_sanitizar_rutas_en_error_oculta_rutas_locales_linux_y_windows():
    msg_linux = "Error al abrir /home/investigador/secretos/caso1.pdb para docking"
    limpio_linux = sanitizar_rutas_en_error(msg_linux)
    assert "/home/investigador" not in limpio_linux
    assert "[local-path]" in limpio_linux

    msg_win = r"No se pudo leer C:\Users\Alicia\Documents\ligando_privado.sdf"
    limpio_win = sanitizar_rutas_en_error(msg_win)
    assert "Alicia" not in limpio_win
    assert "[local-path]" in limpio_win


def test_codigo_error_http_y_middleware_en_ingles_y_espanol():
    assert codigo_error_http(401, "Sesión invitada caducada") == "GUEST_SESSION_EXPIRED"
    assert codigo_error_http(403, "Salida de red no autorizada.") == "NETWORK_CONSENT_REQUIRED"
    assert codigo_error_http(429, "Demasiados intentos. Intente de nuevo en 30 segundos.") == "RATE_LIMIT_EXCEEDED"
    assert codigo_error_http(409, {"code": "custom_conflict", "message": "x"}) == "CUSTOM_CONFLICT"

    app = FastAPI()
    register_middleware(app)

    @app.get("/test-err-404")
    async def err_404():
        raise error_http(404, "Batch no encontrado")

    @app.get("/test-err-path")
    async def err_path():
        raise error_http(422, "El perfil ADMET no se pudo calcular (/home/alice/privado/x.sdf).")

    client = TestClient(app)

    # En inglés: traduce detail Y conserva X-MolDesign-Error-Code estable
    res_en = client.get("/test-err-404", headers={"Accept-Language": "en"})
    assert res_en.status_code == 404
    assert res_en.json()["detail"] == "Batch not found"
    assert res_en.headers.get(ERROR_CODE_HEADER) == "BATCH_NOT_FOUND"

    # En español: conserva español Y mismo código estable
    res_es = client.get("/test-err-404", headers={"Accept-Language": "es"})
    assert res_es.status_code == 404
    assert res_es.json()["detail"] == "Batch no encontrado"
    assert res_es.headers.get(ERROR_CODE_HEADER) == "BATCH_NOT_FOUND"

    # Ruta local saneada + traducida en inglés
    res_path = client.get("/test-err-path", headers={"Accept-Language": "en"})
    assert res_path.status_code == 422
    assert "alice" not in res_path.json()["detail"]
    assert "[local-path]" in res_path.json()["detail"]
    assert res_path.json()["detail"].startswith("Could not compute the ADMET profile")
    assert res_path.headers.get(ERROR_CODE_HEADER) == "ADMET_CALCULATION_FAILED"

    # Origen prohibido en inglés: traduce + código estable
    res_origin = client.post(
        "/test-err-404",
        headers={"Origin": "https://evil.example", "Accept-Language": "en"},
    )
    assert res_origin.status_code == 403
    assert res_origin.json()["detail"] == "Unauthorized origin"
    assert res_origin.headers.get(ERROR_CODE_HEADER) == "FORBIDDEN_ORIGIN"

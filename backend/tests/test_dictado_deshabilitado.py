"""El dictado con faster-whisper sigue deshabilitado y nada descarga pesos en silencio.

El modelo `tiny` de faster-whisper no viaja en el instalador: `WhisperModel` lo bajaba de
Hugging Face en el primer uso, sin petición explícita, y lo escribía dentro de la carpeta de
instalación. Esa vía permanece cerrada en el backend (`POST /ai/speech-to-text` y
`WhisperTranscriber.load`).

El dictado local de MolChat ahora usa TinyASR nativo empaquetado (`tools/tinyasr/`, pesos
Apache-2.0 y Silero VAD MIT), por lo que la sesión del panel sí concede `transcribe`, pero
estas pruebas exigen además que la copia incluida de MolChat:

* compruebe el permiso `transcribe` y el ajuste de dictado en `/v1/transcribe` y `/v1/transcribe/stream`;
* nunca añada `faster-whisper` (`LocalWhisperSTT`) en modo alojado, para que habilitar el
  permiso nunca pueda disparar una descarga silenciosa desde Hugging Face.
"""
from __future__ import annotations

import sys
import types
import uuid
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.dependencies import get_current_user
from api.routers import agent_platform, molchat_host
from services import speech_to_text


def _faster_whisper_que_no_puede_usarse(monkeypatch):
    """Un faster_whisper falso que falla si alguien intenta crear un modelo (descargarlo)."""
    falso = types.ModuleType("faster_whisper")

    class WhisperModel:  # noqa: D401 - doble de prueba
        def __init__(self, *args, **kwargs):
            raise AssertionError("se intentó cargar (y descargar) el modelo de faster-whisper")

    falso.WhisperModel = WhisperModel
    monkeypatch.setitem(sys.modules, "faster_whisper", falso)


def _cliente() -> TestClient:
    app = FastAPI()
    app.include_router(agent_platform.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=uuid.uuid4())
    return TestClient(app)


def test_el_dictado_esta_deshabilitado():
    assert speech_to_text.DICTADO_DESHABILITADO is True
    assert speech_to_text.dictado_habilitado() is False


def test_cargar_el_transcriptor_no_crea_ningun_modelo(monkeypatch):
    _faster_whisper_que_no_puede_usarse(monkeypatch)
    transcriptor = speech_to_text.WhisperTranscriber()
    assert transcriptor.load() is False
    assert transcriptor.transcribe(b"\x00" * 32) == ""
    assert transcriptor._load_error == speech_to_text.MOTIVO_DICTADO_DESHABILITADO


def test_el_endpoint_responde_deshabilitado_sin_leer_el_audio(monkeypatch):
    _faster_whisper_que_no_puede_usarse(monkeypatch)

    def no_llamar():
        raise AssertionError("el endpoint pidió el transcriptor con el dictado deshabilitado")

    monkeypatch.setattr(speech_to_text, "get_transcriber", no_llamar)
    respuesta = _cliente().post("/ai/speech-to-text", content=b"RIFF....WAVE",
                                headers={"content-type": "audio/wav"})
    assert respuesta.status_code == 503
    assert respuesta.json()["detail"] == speech_to_text.MOTIVO_DICTADO_DESHABILITADO


def test_el_estado_dice_que_esta_deshabilitado_y_por_que():
    cuerpo = _cliente().get("/ai/speech-to-text/status").json()
    assert cuerpo["available"] is False
    assert cuerpo["disabled"] is True
    assert cuerpo["reason"] == speech_to_text.MOTIVO_DICTADO_DESHABILITADO


def test_la_sesion_de_molchat_concede_transcribe_para_tinyasr_local():
    """Con TinyASR empaquetado (y sin faster-whisper en modo alojado), la UI recibe `transcribe`."""
    assert "transcribe" in molchat_host.PERMISOS_DE_UI
    assert "credential" not in molchat_host.PERMISOS_DE_UI
    assert molchat_host.PERMISOS_DE_UI == {"read", "chat", "plan", "approve", "cancel", "transcribe"}


def test_el_sidecar_exige_permiso_y_nunca_carga_faster_whisper_en_modo_alojado():
    """Conceder `transcribe` sólo es seguro si el sidecar comprueba permiso/ajuste y jamás añade
    faster-whisper en modo alojado (evitando descargas silenciosas de Hugging Face)."""
    from pathlib import Path

    raiz = Path(__file__).resolve().parents[2] / "tools" / "molchat" / "src" / "molchat_agent" / "server"
    app = (raiz / "app.py").read_text(encoding="utf-8")
    assert 'need_transcribe = require("transcribe")' in app
    inicio = app.index("async def transcribe(request: Request)")
    assert "await need_transcribe(request)" in app[inicio:inicio + 200]
    assert "if not _voice_enabled():" in app[inicio:inicio + 260]
    inicio_stream = app.index("async def transcribe_stream_start(request: Request)")
    assert "await need_transcribe(request)" in app[inicio_stream:inicio_stream + 200]
    assert "if not _voice_enabled():" in app[inicio_stream:inicio_stream + 260]

    serve = (raiz / "serve.py").read_text(encoding="utf-8")
    assert "if faster_whisper_available() and not hosted:" in serve

    settings = (raiz / "settings_store.py").read_text(encoding="utf-8")
    assert '"voice_enabled": False' in settings

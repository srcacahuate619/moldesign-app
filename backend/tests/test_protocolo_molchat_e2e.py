"""Dos procesos reales: sesión, contrato y cálculo desde el sidecar vendorizado.

La identidad de plataforma es una cuenta sintética y el backend sólo monta el
router de host. No usa ni modifica la base de datos ni los archivos del usuario.

Contrato de dictado offline (TinyASR):
- Los pesos (~33 MB) y la biblioteca nativa por plataforma no viajan en Git
  (`.gitignore`; se materializan con `scripts/stage_tinyasr.py --write`).
- Esta prueba comprueba siempre las invariantes sin red ni binarios (puerta
  opt-in cerrada por defecto con HTTP 403, normalizador químico offline,
  `pcm-worklet.js`, persistencia de `/v1/settings/voice`), y verifica de forma
  estricta la rama que corresponda al árbol:
  - con `tools/tinyasr/` materializado: `stt='local'`, `supported=True` y
    ciclo real `/v1/transcribe/stream -> /chunk -> /finish`;
  - en un clon limpio sin binarios (CI / evaluador externo): declaración honesta
    `stt='none'`, `supported=False`, `reason='motor'` y rechazo `501` al
    intentar abrir streaming (nunca descarga pesos ni delega a nube).
"""
import os
from pathlib import Path
import socket
import threading
import time
from types import SimpleNamespace
from uuid import uuid4

import httpx
import uvicorn
from fastapi import FastAPI, HTTPException, Request

from api.dependencies import get_current_user
from api.routers import molchat_host
from services.molchat_host import launcher, sesion


def _verificar_contrato_de_voz(
    client: httpx.Client,
    base_url: str,
    headers: dict[str, str],
    *,
    tinyasr_disponible: bool,
) -> None:
    """Comprueba la puerta opt-in de micrófono y la disponibilidad honesta de STT."""
    esperado_stt = 'local' if tinyasr_disponible else 'none'
    esperado_motivo = None if tinyasr_disponible else 'motor'

    # Arranca apagado por omisión (opt-in) y rechaza audio con 403 antes de tocar el motor.
    voz = client.get(base_url + '/v1/settings/voice', headers=headers)
    assert voz.status_code == 200, voz.text
    assert voz.json() == {
        'enabled': False,
        'supported': tinyasr_disponible,
        'stt': esperado_stt,
        'available': False,
        'reason': esperado_motivo,
    }
    bloqueado = client.post(base_url + '/v1/transcribe/stream', headers=headers, json={'lang': 'es'})
    assert bloqueado.status_code == 403

    # Normalizador químico offline y AudioWorklet no dependen de los pesos nativos.
    norm = client.post(
        base_url + '/v1/voice/normalize',
        headers=headers,
        json={'text': 'Abre molchat con salvo tamul en mod design', 'lang': 'es'},
    )
    assert norm.status_code == 200, norm.text
    assert norm.json()['text'] == 'Abre MolChat con salbutamol en MolDesign'
    worklet = client.get(base_url + '/pcm-worklet.js')
    assert worklet.status_code == 200
    assert 'javascript' in worklet.headers.get('content-type', '')

    activado = client.put(base_url + '/v1/settings/voice', headers=headers, json={'enabled': True})
    assert activado.status_code == 200, activado.text
    assert activado.json() == {
        'enabled': True,
        'supported': tinyasr_disponible,
        'stt': esperado_stt,
        'available': tinyasr_disponible,
        'reason': esperado_motivo,
    }

    if tinyasr_disponible:
        iniciado = client.post(base_url + '/v1/transcribe/stream', headers=headers, json={'lang': 'es'})
        assert iniciado.status_code == 200, iniciado.text
        sid = iniciado.json()['session_id']
        chunk = client.post(
            f"{base_url}/v1/transcribe/stream/{sid}/chunk",
            headers={**headers, 'Content-Type': 'application/octet-stream'},
            content=bytes(16000),
        )
        assert chunk.status_code == 200, chunk.text
        fin = client.post(
            f"{base_url}/v1/transcribe/stream/{sid}/finish",
            headers={**headers, 'Content-Type': 'application/octet-stream'},
            content=b'',
        )
        assert fin.status_code == 200, fin.text
        assert fin.json()['done'] is True
    else:
        # Sin biblioteca/pesos locales, el servidor rechaza con 501 en lugar de descargar nada.
        sin_motor = client.post(base_url + '/v1/transcribe/stream', headers=headers, json={'lang': 'es'})
        assert sin_motor.status_code == 501

    apagado = client.put(base_url + '/v1/settings/voice', headers=headers, json={'enabled': False})
    assert apagado.status_code == 200
    assert apagado.json()['enabled'] is False
    assert apagado.json()['supported'] is tinyasr_disponible
    assert apagado.json()['available'] is False
    rechazado = client.post(base_url + '/v1/transcribe/stream', headers=headers, json={'lang': 'es'})
    assert rechazado.status_code == 403


def test_session_y_propiedades_cruzan_los_dos_procesos(tmp_path, monkeypatch):
    uid = str(uuid4())
    app = FastAPI()
    app.include_router(molchat_host.router)
    llamadas = []

    def identidad(request: Request):
        token = request.headers.get('authorization', '').removeprefix('Bearer ')
        if token == 'operador-sintetico':
            return SimpleNamespace(id=uid)
        validado = sesion.verificar_para_plataforma(token)
        if validado and validado['sub'] == uid:
            llamadas.append(request.url.path)
            return SimpleNamespace(id=uid)
        raise HTTPException(401, 'sesión de prueba inválida')

    app.dependency_overrides[get_current_user] = identidad
    for nombre, archivo in [('MOLCHAT_MEMORY_FILE', 'memory.db'),
                            ('MOLCHAT_EXEC_STORE', 'exec.db'),
                            ('MOLCHAT_CONSENTS_FILE', 'consents.json'),
                            ('MOLCHAT_SETTINGS_FILE', 'settings.json')]:
        monkeypatch.setenv(nombre, str(tmp_path / archivo))
    monkeypatch.setenv('MOLCHAT_PROVIDER', 'fake')
    # Una credencial heredada del entorno nunca debe desplazar la cuenta del turno.
    monkeypatch.setenv('MOLDESIGN_TOKEN', 'test-old-token')

    # Aislar la resolución de TinyASR frente a un `~/.molchat/tinyasr` ajeno al repositorio:
    # si el entorno ya fijó `MOLCHAT_TINYASR_DIR` (p. ej. para ensayar el modo sin binarios),
    # se respeta; si no, manda únicamente el `tools/tinyasr/` del propio árbol.
    override_tinyasr = os.environ.get('MOLCHAT_TINYASR_DIR')
    if override_tinyasr:
        tinyasr_disponible = launcher._tinyasr_listo(Path(override_tinyasr))
    else:
        carpeta_molchat, _ = launcher.localizar()
        assert carpeta_molchat is not None
        tinyasr_dir = launcher.directorio_tinyasr(carpeta_molchat)
        tinyasr_disponible = tinyasr_dir is not None
        monkeypatch.setenv(
            'MOLCHAT_TINYASR_DIR',
            str(tinyasr_dir) if tinyasr_dir is not None else str(tmp_path / 'tinyasr-ausente'),
        )

    instancia = []

    def obtener(url):
        if not instancia:
            instancia.append(launcher.Lanzador(moldesign_url=url, arranque_timeout_s=40))
        return instancia[0]

    monkeypatch.setattr(launcher, 'obtener_lanzador', obtener)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(('127.0.0.1', 0))
    sock.listen(32)
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level='error', lifespan='off'))
    thread = threading.Thread(target=lambda: server.run(sockets=[sock]), daemon=True)
    thread.start()
    try:
        until = time.monotonic() + 15
        while not server.started and time.monotonic() < until:
            time.sleep(0.05)
        assert server.started
        with httpx.Client(timeout=45, trust_env=False) as client:
            session = client.post(f'http://127.0.0.1:{port}/molchat-host/session',
                                  headers={'Authorization': 'Bearer operador-sintetico'})
            assert session.status_code == 200, session.text
            data = session.json()
            assert instancia[0]._moldesign_url == f'http://127.0.0.1:{port}'
            headers = {'Authorization': 'Bearer ' + data['token']}
            turn = client.post(data['url'] + '/v1/chat', headers=headers,
                               json={'text': 'Calcula propiedades de CCOC(=O)c1ccccc1'})
            assert turn.status_code == 200, turn.text
            assert 'MolDesign / RDKit' in turn.text
            assert '150.2' in turn.text  # calculado, no aparece en el dataset de demostración
            assert '/molchat-host/contract' in llamadas
            assert '/molchat-host/properties' in llamadas
            assert client.post(data['url'] + '/v1/chat', json={'text': 'hola'}).status_code == 401
            _verificar_contrato_de_voz(
                client,
                data['url'],
                headers,
                tinyasr_disponible=tinyasr_disponible,
            )
    finally:
        if instancia:
            instancia[0].detener()
        server.should_exit = True
        thread.join(timeout=15)
        sock.close()
        assert not thread.is_alive()

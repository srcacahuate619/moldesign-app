"""Un vídeo cuyo caso o cuya carpeta de salida ya no está no es un render fallido.

Antes (hasta 2026-12-02) el historial lo enseñaba como «El render falló» y no se podía eliminar: `eliminar` necesitaba
la carpeta del trabajo para borrarla. Lo que se fija aquí:

- el estado es `no_disponible`, con la causa (`caso`, `salida_ausente` o `salida_desconocida`) y la fecha del índice;
- quitarlo del archivo retira sólo su índice y NO toca ningún archivo: el vídeo sigue en su caso o en su carpeta;
- un render en curso no se quita;
- con el caso o la carpeta en su sitio nada cambia (control).
"""
import json
import shutil
import uuid
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.dependencies import get_current_user
from api.routers import molcy
from services.molcy import renderer, salidas, storage


@pytest.fixture
def entorno(tmp_path, monkeypatch):
    datos = tmp_path / "datos"
    datos.mkdir()
    for modulo in (storage, salidas, renderer):
        monkeypatch.setattr(modulo, "data_dir", lambda: datos)
    usuario, caso_id, tarea = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    carpeta_caso = tmp_path / "casos" / "VMAT2"
    carpeta_caso.mkdir(parents=True)
    (carpeta_caso / "case.json").write_text(json.dumps({
        "id": caso_id, "ownerUserId": usuario, "schemaVersion": 7, "name": "VMAT2",
        "runs": [{"taskId": tarea}]}), encoding="utf-8")
    registro_casos = tmp_path / "authorized_cases.json"
    registro_casos.write_text(json.dumps({"version": 1, "cases": {caso_id: str(carpeta_caso)}}), encoding="utf-8")
    monkeypatch.setenv("MOLDESIGN_CASE_REGISTRY", str(registro_casos))
    elegida = tmp_path / "otro_disco" / "videos"
    elegida.mkdir(parents=True)
    salida_id = str(uuid.uuid4())
    registro_salidas = tmp_path / "molcy-salidas.json"
    registro_salidas.write_text(json.dumps({"version": 1, "folders": {salida_id: str(elegida)}}), encoding="utf-8")
    monkeypatch.setenv("MOLDESIGN_MOLCY_OUTPUTS", str(registro_salidas))
    return SimpleNamespace(usuario=usuario, caso_id=caso_id, tarea=tarea, carpeta_caso=carpeta_caso,
                           registro_casos=registro_casos, salida_id=salida_id, elegida=elegida,
                           registro_salidas=registro_salidas)


def _video_terminado(raiz, job):
    (raiz / "salida").mkdir()
    (raiz / "salida" / "molcy.mp4").write_bytes(b"mp4")
    renderer.guardar_estado(raiz, {"id": job, "estado": "completo", "video": "molcy.mp4", "creado_s": 1_700_000_000})


def _en_el_caso(e):
    job = str(uuid.uuid4())
    caso = next(c for c in storage.casos(e.usuario) if c["id"] == e.caso_id)
    raiz = storage.crear_raiz(e.usuario, job, caso, "VMAT2", "8T69", e.tarea)
    _video_terminado(raiz, job)
    return job, raiz


def _en_la_salida(e):
    job = str(uuid.uuid4())
    raiz = storage.crear_raiz(e.usuario, job, None, "VMAT2", "8T69", None, salida=salidas.carpeta(e.salida_id))
    _video_terminado(raiz, job)
    return job, raiz


def _sin_registrar(registro, clave):
    datos = json.loads(registro.read_text(encoding="utf-8"))
    datos[clave] = {}
    registro.write_text(json.dumps(datos), encoding="utf-8")


def test_control_con_su_caso_el_video_sigue_completo(entorno):
    job, _ = _en_el_caso(entorno)
    assert renderer.leer_estado(entorno.usuario, job)["estado"] == "completo"


def test_caso_eliminado_no_disponible_y_quitarlo_no_toca_sus_archivos(entorno):
    job, raiz = _en_el_caso(entorno)
    _sin_registrar(entorno.registro_casos, "cases")  # lo que deja «Eliminar caso» en Evaluación

    estado = renderer.leer_estado(entorno.usuario, job)
    assert estado["estado"] == "no_disponible" and estado["causa"] == "caso"
    assert isinstance(estado["creado_s"], float)
    assert [t["estado"] for t in renderer.listar(entorno.usuario)] == ["no_disponible"]

    assert renderer.eliminar(entorno.usuario, job) is True
    assert not storage.indice_trabajo(entorno.usuario, job).exists()
    assert renderer.listar(entorno.usuario) == []
    # Ningún archivo del investigador se toca: el vídeo sigue en la carpeta molcy de su caso.
    assert (raiz / "salida" / "molcy.mp4").read_bytes() == b"mp4"
    assert (raiz / "estado.json").is_file()


def test_disco_ausente_no_disponible_y_al_volver_los_archivos_siguen(entorno):
    job, raiz = _en_la_salida(entorno)
    apartada = entorno.elegida.with_name("videos_desconectado")
    entorno.elegida.rename(apartada)  # el disco no está

    estado = renderer.leer_estado(entorno.usuario, job)
    assert estado["estado"] == "no_disponible" and estado["causa"] == "salida_ausente"
    assert renderer.eliminar(entorno.usuario, job) is True
    assert not storage.indice_trabajo(entorno.usuario, job).exists()
    assert (apartada / salidas.SUBCARPETA / raiz.name / "salida" / "molcy.mp4").read_bytes() == b"mp4"


def test_carpeta_que_esta_instalacion_no_reconoce(entorno):
    job, raiz = _en_la_salida(entorno)
    _sin_registrar(entorno.registro_salidas, "folders")
    estado = renderer.leer_estado(entorno.usuario, job)
    assert estado["estado"] == "no_disponible" and estado["causa"] == "salida_desconocida"
    assert renderer.eliminar(entorno.usuario, job) is True
    assert (raiz / "salida" / "molcy.mp4").is_file()


def test_un_render_en_curso_no_se_quita_del_archivo(entorno):
    job, _ = _en_el_caso(entorno)
    _sin_registrar(entorno.registro_casos, "cases")
    with renderer.reservar(job):
        with pytest.raises(ValueError, match="Cancela"):
            renderer.eliminar(entorno.usuario, job)
    assert (storage.indice_trabajo(entorno.usuario, job) / "ubicacion.json").is_file()


def test_una_redireccion_sigue_siendo_un_fallo(entorno):
    """Sólo el caso o la carpeta que faltan son «no disponible»; un índice dañado no se maquilla."""
    job, _ = _en_el_caso(entorno)
    (storage.indice_trabajo(entorno.usuario, job) / "ubicacion.json").write_text("[]", encoding="utf-8")
    assert renderer.leer_estado(entorno.usuario, job)["estado"] == "fallido"


def test_api_lista_y_quita_del_archivo(entorno):
    job, raiz = _en_el_caso(entorno)
    _sin_registrar(entorno.registro_casos, "cases")
    app = FastAPI()
    app.include_router(molcy.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=uuid.UUID(entorno.usuario))
    client = TestClient(app)
    trabajo = client.get("/molcy/trabajos").json()["trabajos"][0]
    assert (trabajo["id"], trabajo["estado"], trabajo["causa"]) == (job, "no_disponible", "caso")
    assert client.get(f"/molcy/trabajos/{job}").json()["estado"] == "no_disponible"
    assert client.delete(f"/molcy/trabajos/{job}").json() == {"eliminado": True}
    assert client.get("/molcy/trabajos").json() == {"trabajos": []}
    assert (raiz / "salida" / "molcy.mp4").is_file()

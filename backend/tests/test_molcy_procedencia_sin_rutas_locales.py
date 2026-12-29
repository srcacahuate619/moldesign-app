"""Guardianes de frontera de salida: procedencia de Molcy sin rutas locales (BUG-04)
y motivos de catálogo sin excepciones crudas de Meeko/Python (BUG-14).
"""

from __future__ import annotations

import hashlib
import json
import uuid
from pathlib import Path
from types import SimpleNamespace

from PIL import Image

from api.routers import molcy as molcy_router
from services.molcy import fotos, procedencia_publica, renderer
from services.targets.disponibilidad import motivo_no_disponible, sanear_motivo_no_disponible


def _estado_con_rutas_personales(usuario_falso: str) -> dict:
    home_falso = f"/home/{usuario_falso}"
    home_real = str(Path.home())
    raiz_app = str(Path(__file__).resolve().parents[2])
    return {
        "id": str(uuid.uuid4()),
        "tipo": "fotos",
        "estado": "completo",
        "pdb_id": "8T69",
        "escena": "resultado",
        "escena_fotos": {"archivo": "escena_acta.json", "sha256": "a" * 64},
        "renderizador": {
            "blender": f"{home_falso}/proyectos/molcy-igpu-01/blender/blender",
            "motor": f"{raiz_app}/tools/molcy",
            "motor_commit": "ddda09d1234567890",
            "motor_licencia": "MIT",
            "perfil_real": f"{home_real}/.config/blender/5.2",
            "molecular_nodes_encontrados": [
                {
                    "ruta": f"{home_falso}/proyectos/molcy-igpu-01/perfil/extensions",
                    "version": "520.3.0",
                },
                {
                    "ruta": r"C:\Users\investigador_win\AppData\Roaming\Blender Foundation",
                    "version": "520.3.0",
                },
            ],
        },
        "fuente": {
            "origen": "moldex",
            "pdb_id": "8T69",
            "target_name": "VMAT2",
            "repositorio": "https://github.com/srcacahuate619/moldesign-app",
        },
        "fotos": [],
    }


def test_procedencia_molcy_sanea_rutas_locales_con_control_positivo(monkeypatch, tmp_path: Path):
    usuario_falso = "investigador_privado_xyz"
    estado_bruto = _estado_con_rutas_personales(usuario_falso)
    # Control positivo: sin saneado, el estado interno sí contiene el usuario falso y Path.home().
    # En Windows `json.dumps` escapa `\` como `\\`, así que se compara la forma serializada.
    home_json = json.dumps(str(Path.home()), ensure_ascii=False)[1:-1]
    serializado_bruto = json.dumps(estado_bruto, ensure_ascii=False)
    assert usuario_falso in serializado_bruto
    assert home_json in serializado_bruto
    assert "investigador_win" in serializado_bruto

    job_dir = tmp_path / "job"
    salida = job_dir / "salida"
    salida.mkdir(parents=True)
    acta_path = salida / "escena_acta.json"
    acta_bytes = json.dumps(
        {
            "render_ajustes": {
                "blender": f"/home/{usuario_falso}/proyectos/molcy-igpu-01/blender/blender",
                "motor": "CYCLES",
            },
            "escena": "resultado",
        }
    ).encode("utf-8")
    acta_path.write_bytes(acta_bytes)
    estado_bruto["escena_fotos"]["sha256"] = hashlib.sha256(acta_bytes).hexdigest()

    monkeypatch.setattr(renderer, "leer_estado", lambda _uid, _jid: estado_bruto)
    monkeypatch.setattr(renderer, "raiz_trabajo", lambda _uid, _jid: job_dir)

    user = SimpleNamespace(id=uuid.uuid4())
    respuesta = molcy_router.procedencia(uuid.uuid4(), user)
    texto = json.dumps(respuesta, ensure_ascii=False)

    assert usuario_falso not in texto
    assert home_json not in texto
    assert str(Path.home()) not in texto
    assert "investigador_win" not in texto
    # El estado interno no fue mutado en sitio (sigue sirviendo para ejecutar Blender).
    assert usuario_falso in estado_bruto["renderizador"]["blender"]
    # Los datos de reproducibilidad y URLs públicas se conservan intactos.
    assert respuesta["trabajo"]["renderizador"]["motor"] == "tools/molcy"
    assert respuesta["trabajo"]["renderizador"]["blender"] == "/home/user/proyectos/molcy-igpu-01/blender/blender"
    assert respuesta["trabajo"]["renderizador"]["motor_commit"] == "ddda09d1234567890"
    assert respuesta["trabajo"]["fuente"]["repositorio"] == "https://github.com/srcacahuate619/moldesign-app"
    assert respuesta["build"]["render_ajustes"]["blender"] == "/home/user/proyectos/molcy-igpu-01/blender/blender"


def test_png_entregado_no_filtra_rutas_locales_en_itxt(tmp_path: Path):
    usuario_falso = "usuario_png_secreto"
    salida = tmp_path / "salida"
    salida.mkdir(parents=True)
    bruto = salida / "bruto.png"
    Image.new("RGBA", (64, 64), (20, 30, 40, 255)).save(bruto)
    bruto_sha = hashlib.sha256(bruto.read_bytes()).hexdigest()

    estado = _estado_con_rutas_personales(usuario_falso)
    acta_path = salida / "foto_01.json"
    acta = {
        "guion": "resultado",
        "formato": "horizontal",
        "fotogramas_fuente": 1,
        "beat": "vista",
        "momento": "pose",
        "tipo": "principal",
        "segundos": 1.2,
        "render_ajustes": {
            "blender": f"/home/{usuario_falso}/blender/blender",
            "dispositivo": "CPU",
            "muestras": 128,
        },
        "png": {"sha256": bruto_sha, "esquinas": None},
    }
    acta_path.write_text(json.dumps(acta), encoding="utf-8")
    op = {"fotograma": 1, "ancho": 64, "alto": 64, "resolucion": "720p", "dispositivo": "cpu", "cpu_hilos": 1}

    entregada = fotos._entregar(tmp_path, estado, op, acta, acta_path, bruto)
    destino = salida / entregada["archivo"]
    with Image.open(destino) as img:
        info_serializada = json.dumps(dict(img.info), ensure_ascii=False)

    home_json = json.dumps(str(Path.home()), ensure_ascii=False)[1:-1]
    assert usuario_falso not in info_serializada
    assert home_json not in info_serializada
    assert str(Path.home()) not in info_serializada
    assert "/home/user/blender/blender" in info_serializada
    assert "ddda09d1234567890" in info_serializada


def test_disponibilidad_catalogo_no_expone_excepciones_crudas_de_meeko():
    # Control positivo sobre el saneador directo.
    crudo = "Meeko no puede construir el receptor (RuntimeError: Expected 2 paddings for (A:50, A:52) with bonds [(10, 11)], but got 0\r)."
    saneado = sanear_motivo_no_disponible(crudo)
    assert "RuntimeError" not in saneado
    assert "paddings" not in saneado
    assert "\r" not in saneado
    assert "A:50" in saneado and "A:52" in saneado

    # Verificación sobre el catálogo real (1FEM, 1VKG y el resto de entradas no disponibles).
    for pdb_id in ("1FEM", "1UZJ", "1VKG", "1XWD", "3HH2", "5I3T", "6NTW", "7D42", "8WTW"):
        motivo = motivo_no_disponible(pdb_id)
        assert motivo is not None, f"{pdb_id} debe seguir figurando como no disponible"
        assert "RuntimeError" not in motivo, f"{pdb_id}: {motivo}"
        assert "Traceback" not in motivo, f"{pdb_id}: {motivo}"
        assert "\r" not in motivo, f"{pdb_id}: {motivo}"

    # Entradas con motivos ya legibles (residuos eliminados en sitio) se conservan intactas.
    motivo_1epb = motivo_no_disponible("1EPB")
    assert motivo_1epb is not None
    assert "Meeko elimina" in motivo_1epb
    assert "GLY A24" in motivo_1epb

"""Las vistas previas del catálogo son las del manifiesto, cubren el catálogo y el guardián ve cuando no.

    python -m pytest scripts/tests/test_construir_previas_receptores.py -q

La primera prueba mira los archivos del repositorio, que son los que copia el export a `out/` y viajan en el
instalador. Las demás montan un juego sintético y lo estropean de una en una: un guardián que sólo dice «OK» no
demuestra que vea (restricción 2 de AGENTS.md).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

import construir_previas_receptores as cpr


def test_las_previas_del_repositorio_cuadran_con_su_manifiesto() -> None:
    assert cpr.verificar() == []
    manifiesto = json.loads((cpr.SALIDA / "manifiesto.json").read_text(encoding="utf-8"))
    ids = {fila["pdb_id"] for fila in manifiesto["receptores"]}
    assert ids == set(cpr.ids_del_catalogo())
    assert manifiesto["totales"]["sin_vista_previa"] == []
    # Lo que la interfaz promete en el rótulo: el ligando del depósito o el receptor solo, nunca otra cosa.
    assert {fila["sujeto"] for fila in manifiesto["receptores"]} <= cpr.SUJETOS
    # Cada bucle viene de una ronda con su motor y sus escenas trazados.
    for fila in manifiesto["receptores"]:
        assert fila["motor_molcy"], fila["pdb_id"]
        assert fila["escenas"]["git_sha"], fila["pdb_id"]
        assert len(fila["origen"]["bucle_mp4_sha256"]) == 64


def _juego(tmp_path: Path) -> tuple[Path, Path, Path]:
    salida = tmp_path / "previas"
    salida.mkdir()
    filas = []
    for pdb, sujeto in (("1AAA", "ligando_cocristal"), ("2BBB", "receptor_solo")):
        archivos = {}
        for clave, ext, contenido in (("video", "webm", b"webm-" + pdb.encode()), ("poster", "webp", b"webp-" + pdb.encode())):
            ruta = salida / f"{pdb}.{ext}"
            ruta.write_bytes(contenido)
            archivos[clave] = {"ruta": ruta.name, "sha256": cpr.sha256(ruta), "bytes": len(contenido)}
        archivos["video"]["fotogramas"] = cpr.FOTOGRAMAS
        filas.append({"pdb_id": pdb, "sujeto": sujeto, "archivos": archivos})
    manifiesto = {"esquema": cpr.ESQUEMA, "totales": {"sin_vista_previa": []}, "receptores": filas}
    cpr.escribir_json(salida / "manifiesto.json", manifiesto)
    mapa = tmp_path / "mapa.json"
    cpr.escribir_json(mapa, cpr.mapa_ui(manifiesto, cpr.sha256(salida / "manifiesto.json")))
    catalogo = tmp_path / "curated_targets.json"
    catalogo.write_text(json.dumps([{"pdb_id": "1aaa"}, {"pdb_id": "2BBB"}]), encoding="utf-8")
    return salida, mapa, catalogo


def test_el_juego_sintetico_esta_limpio(tmp_path: Path) -> None:
    assert cpr.verificar(*_juego(tmp_path)) == []


@pytest.mark.parametrize(
    ("estropear", "se_espera"),
    [
        (lambda s, m, c: (s / "1AAA.webm").write_bytes(b"otro video"), "1AAA.webm no es el del manifiesto"),
        (lambda s, m, c: (s / "2BBB.webp").unlink(), "falta 2BBB.webp"),
        (lambda s, m, c: (s / "3CCC.webm").write_bytes(b"suelto"), "3CCC.webm: está en la carpeta y no en el manifiesto"),
        (lambda s, m, c: c.write_text(json.dumps([{"pdb_id": "1AAA"}, {"pdb_id": "2BBB"}, {"pdb_id": "4DDD"}]), encoding="utf-8"),
         "sin vista previa no declarados: 4DDD"),
        (lambda s, m, c: m.unlink(), "falta"),
        (lambda s, m, c: cpr.escribir_json(m, {**json.loads(m.read_text(encoding="utf-8")), "receptores": {"1AAA": "ligando_cocristal"}}),
         "no corresponde al manifiesto"),
    ],
    ids=["video-alterado", "poster-ausente", "archivo-suelto", "catalogo-crece", "sin-mapa", "mapa-desfasado"],
)
def test_el_guardian_ve_cada_estropicio(tmp_path: Path, estropear, se_espera: str) -> None:
    salida, mapa, catalogo = _juego(tmp_path)
    estropear(salida, mapa, catalogo)
    problemas = cpr.verificar(salida, mapa, catalogo)
    assert any(se_espera in p for p in problemas), problemas


def test_un_sujeto_que_no_es_del_contrato_se_rechaza(tmp_path: Path) -> None:
    salida, mapa, catalogo = _juego(tmp_path)
    manifiesto = json.loads((salida / "manifiesto.json").read_text(encoding="utf-8"))
    manifiesto["receptores"][0]["sujeto"] = "pose_acoplada"
    cpr.escribir_json(salida / "manifiesto.json", manifiesto)
    assert any("sujeto 'pose_acoplada'" in p for p in cpr.verificar(salida, mapa, catalogo))


def test_la_ronda_del_resumen_decide_la_carpeta(tmp_path: Path) -> None:
    """La ronda local sustituye a Colab donde el resumen lo dice (1C3R y 7KQM salieron mal en Colab), y una ronda
    suelta (7SRQ) trae su motor en `bundle`."""
    resumen = tmp_path / "resumen.json"
    resumen.write_text(json.dumps({
        "rondas": {"colab": {"motor": "a3d0d10", "moldesign_build": "6d92f08e"}, "local": {"motor": "ddda09d", "moldesign_build": "57eda19b"}},
        "receptores": [
            {"pdb": "1AJ6", "ronda": "colab", "sujeto": "ligando_cocristal", "motor": "a3d0d10"},
            {"pdb": "1C3R", "ronda": "local", "sujeto": "receptor_solo", "motor": None, "avisos_qc": ["bucle_con_punto_ciego"]},
        ],
    }), encoding="utf-8")
    extra = tmp_path / "ronda_7srq" / "drive_simulado"
    extra.mkdir(parents=True)
    (extra / "resumen_catalogo.json").write_text(json.dumps({
        "bundle": {"molcy": {"commit": "59800eb15e60", "fuente_del_motor": {"commit": "ddda09db072d"}}},
        "receptores": [{"pdb": "7SRQ", "estado": "listo", "sujeto": "ligando_cocristal", "avisos_qc": []}],
    }), encoding="utf-8")
    fuentes = cpr.fuentes_desde_resumenes(resumen, tmp_path / "colab", tmp_path / "local", [extra])
    assert fuentes["1AJ6"].carpeta == tmp_path / "colab" / "1AJ6"
    assert fuentes["1C3R"].carpeta == tmp_path / "local" / "1C3R"
    assert fuentes["1C3R"].motor == "ddda09d"
    assert fuentes["1C3R"].avisos_qc == ("bucle_con_punto_ciego",)
    assert fuentes["7SRQ"].carpeta == extra / "receptores" / "7SRQ"
    assert fuentes["7SRQ"].motor == "ddda09d"
    assert fuentes["7SRQ"].ronda == "local-ronda_7srq"


def test_una_ronda_suelta_que_no_termino_no_entra(tmp_path: Path) -> None:
    resumen = tmp_path / "resumen.json"
    resumen.write_text(json.dumps({"rondas": {}, "receptores": []}), encoding="utf-8")
    extra = tmp_path / "suelta"
    extra.mkdir()
    (extra / "resumen_catalogo.json").write_text(json.dumps({
        "receptores": [{"pdb": "7SRQ", "estado": "qc_rechazado", "sujeto": "ligando_cocristal"}],
    }), encoding="utf-8")
    with pytest.raises(cpr.ErrorDePrevias, match="no lo dejó listo"):
        cpr.fuentes_desde_resumenes(resumen, tmp_path, tmp_path, [extra])

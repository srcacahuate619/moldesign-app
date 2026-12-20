"""Paquete de escena: cargas formales inválidas y hotspots fuera de `prepared.pdb`.

Medido al rendir con Molcy la previsualización de los 380 receptores (2026-11-17):
9GKV no se podía abrir (`'0 ' is not a valid charge identifier`) y en 23 escenas el
catálogo listaba hotspots de una cadena que la preparación quitó, marcados `parseado`;
el motor los buscaba por número y resaltaba otro residuo de otra cadena.
"""
import hashlib
import importlib.util
import json
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location(
    "build_scene_package", RAIZ / "scripts" / "scene_export" / "build_scene_package.py")
bsp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bsp)


def _atomo(cadena, numero, resname, carga="  "):
    return (f"ATOM  {1:5d}  CA  {resname:>3} {cadena}{numero:4d}    "
            f"{1.0:8.3f}{2.0:8.3f}{3.0:8.3f}  1.00 20.00           C{carga}\n")


def test_la_carga_sin_signo_se_vacia_y_se_cuenta():
    texto = _atomo("B", 11, "THR", "0 ") + _atomo("B", 12, "SER", "  ") + "END\n"
    limpio, n = bsp.normalizar_cargas(texto)
    assert n == 1
    assert limpio.splitlines()[0][78:80] == "  "
    assert limpio.splitlines()[0][:78] == texto.splitlines()[0][:78]
    assert limpio.splitlines()[1:] == texto.splitlines()[1:]


def test_las_cargas_validas_no_se_tocan():
    texto = _atomo("A", 1, "LYS", "1+") + _atomo("A", 2, "ASP", "1-") + _atomo("A", 3, "GLY")
    limpio, n = bsp.normalizar_cargas(texto)
    assert (limpio, n) == (texto, 0)


def test_un_hotspot_de_una_cadena_quitada_no_esta_en_preparado():
    preparado = _atomo("A", 95, "ARG") + _atomo("A", 150, "GLU")
    hs = bsp.marcar_presencia(bsp.parsear_hotspots([
        {"name": "C:TRP95", "importance": 1.0},     # cadena quitada; el 95 de la A es ARG
        {"name": "A:GLU150", "importance": 0.9},
        {"name": "A:TRP95", "importance": 0.8},     # misma cadena y número, otro residuo
        {"name": "raro", "importance": 0.1},
    ]), preparado)
    assert [h.get("en_preparado") for h in hs] == [False, True, False, None]


def test_el_manifiesto_y_la_escena_firman_los_bytes_del_paquete(tmp_path):
    entrada = next(e for e in bsp.cargar_catalogo() if e["pdb_id"] == "1KLI")
    bsp.construir(entrada, tmp_path, bsp._sha256_fichero(bsp.CATALOGO))
    paquete = tmp_path / "1KLI"
    manifiesto = (paquete / "MANIFEST.sha256").read_bytes()
    assert b"\r" not in manifiesto
    firmas = {}
    for linea in manifiesto.decode("utf-8").splitlines():
        firma, nombre = linea.split("  ", 1)
        datos = (paquete / nombre).read_bytes()
        assert b"\r" not in datos
        assert hashlib.sha256(datos).hexdigest() == firma
        firmas[nombre] = firma
    geometria = json.loads((paquete / "scene.json").read_bytes())["geometria"]
    assert firmas == {g["ruta"]: g["sha256"] for g in geometria.values() if g}
    assert set(firmas) == {p.relative_to(paquete).as_posix() for p in (paquete / "geometry").iterdir()}


def _contexto(autorizadas):
    return {"politica": {"metales_eliminados": ["ZN"], "cofactores_eliminados": ["HEM"]},
            "cofactors_whitelist": autorizadas, "especies_del_sitio_perdidas": ["ZN"],
            "cadenas_perdidas_cerca_del_sitio": [], "huecos": [], "aguas_en_la_estructura": 0,
            "aguas_en_la_caja": 0, "resolucion": 2.0, "operadores": 1, "generado": False}


def test_la_razon_dice_que_la_lista_de_cofactores_de_la_entrada_esta_vacia():
    """Sin ese dato, quien lee `scene.json` no sabe por qué faltan el zinc o el HEM."""
    razones = {x["id"]: x["razon"] for x in bsp._restricciones(_contexto([]))["no_dibujar"]}
    assert razones["metales_en_prepared"] == (
        "El receptor acoplado NO contiene ZN (en el sitio: ZN). La preparación sólo conserva las "
        "especies de `cofactors_whitelist`, y esta entrada del catálogo la tiene vacía.")
    assert razones["cofactores_en_prepared"].endswith("y esta entrada del catálogo la tiene vacía.")
    con_lista = {x["id"]: x["razon"] for x in bsp._restricciones(_contexto(["MG", "FAD"]))["no_dibujar"]}
    assert con_lista["cofactores_en_prepared"].endswith("y esta entrada autoriza FAD, MG.")

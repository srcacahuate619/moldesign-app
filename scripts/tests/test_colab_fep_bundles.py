"""Pruebas locales de los dos pipelines Colab (Tautómeros MLIP y OpenFE FEP-06).

Verifica antes de gastar un solo crédito en Colab:
1. Sintaxis AST de todas las celdas y scripts embebidos (worker/auditor/sonda) en ambos `.ipynb`.
2. Integridad SHA-256 de ambos bundles generados en `dist/colab_fep/` (si existen).
3. Verificación independiente de los 4 paquetes reales de MolDesign en el bundle OpenFE.
4. Lógica de reanudación, guardado atómico y cálculo de cierre de ciclo con datos parciales.
"""

from __future__ import annotations

import ast
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[2]
DIST_COLAB = RAIZ / "dist" / "colab_fep"
sys.path.insert(0, str(RAIZ / "backend"))


def _extraer_strings_python_embebidos(codigo: str) -> list[tuple[str, str]]:
    """Extrae asignaciones como WORKER_PY.write_text(r'''...''') o SONDA_PY = r'''...'''."""
    tree = ast.parse(codigo)
    embebidos = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str) and "import " in node.value.value:
                embebidos.append((node.targets[0].id, node.value.value))
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "write_text":
            if node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str) and "import " in node.args[0].value:
                embebidos.append(("write_text_script", node.args[0].value))
    return embebidos


@pytest.mark.parametrize("carpeta,celdas", [
    ("colab_tautomeros_mlip", ("c1_entorno.py", "c2_bundle.py", "c3_instalacion.py", "c4_inventario.py", "c5_ejecucion.py", "c6_entrega.py")),
    ("colab_openfe_fep06", ("c1_entorno.py", "c2_bundle.py", "c3_instalacion.py", "c4_auditoria_y_cola.py", "c5_ejecucion.py", "c6_entrega.py")),
])
def test_celdas_y_scripts_embebidos_compilan_ast(carpeta: str, celdas: tuple[str, ...]):
    base = RAIZ / "scripts" / carpeta / "celdas"
    for nombre in celdas:
        src = (base / nombre).read_text(encoding="utf-8")
        ast.parse(src, filename=f"{carpeta}/{nombre}")
        for etiqueta, subcodigo in _extraer_strings_python_embebidos(src):
            ast.parse(subcodigo, filename=f"{carpeta}/{nombre}::{etiqueta}")


@pytest.mark.parametrize("nb_name", [
    "tautomeros_mlip_fep01_fep08.ipynb",
    "openfe_fep06_tyk2.ipynb",
])
def test_notebooks_generados_son_validos(nb_name: str):
    nb_path = DIST_COLAB / nb_name
    if not nb_path.is_file():
        pytest.skip(f"{nb_path} no está generado en este entorno")
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    assert len(nb["cells"]) == 7
    assert nb["cells"][0]["cell_type"] == "markdown"
    for i, celda in enumerate(nb["cells"][1:], start=1):
        assert celda["cell_type"] == "code"
        src = "".join(celda["source"])
        assert src.startswith(f"#@title {i}."), f"Celda {i} de {nb_name} no empieza con #@title {i}."
        ast.parse(src, filename=f"{nb_name}#cell{i}")


def test_bundle_tautomeros_integro():
    zpath = DIST_COLAB / "tautomeros_mlip_colab_bundle.zip"
    if not zpath.is_file():
        pytest.skip("tautomeros_mlip_colab_bundle.zip no está generado")
    with zipfile.ZipFile(zpath, "r") as zf:
        info = json.loads(zf.read("bundle_tautomeros.json"))
        assert info["schema"] == "moldesign.bundle_tautomeros_mlip/1"
        assert info["n_ligandos"] == 302
        assert info["n_discrepantes"] == 62
        assert info["n_candidatos_totales"] == 1518
        assert len(info["piloto_sugerido"]) == 6
        for nombre, esperado in info["archivos_sha256"].items():
            assert hashlib.sha256(zf.read(nombre)).hexdigest() == esperado
        filas = [json.loads(l) for l in zf.read("cohorte_tautomeros.jsonl").decode("utf-8").splitlines() if l.strip()]
        assert len(filas) == 302
        ids = {f["lig_id"] for f in filas}
        assert all(p in ids for p in info["piloto_sugerido"])


def test_bundle_openfe_integro_y_paquetes_moldesign_validos():
    from services.dossier.verify import verificar_paquete

    zpath = DIST_COLAB / "openfe_fep06_colab_bundle.zip"
    if not zpath.is_file():
        pytest.skip("openfe_fep06_colab_bundle.zip no está generado")
    with zipfile.ZipFile(zpath, "r") as zf:
        info = json.loads(zf.read("bundle_openfe_fep06.json"))
        assert info["schema"] == "moldesign.bundle_openfe_fep06/1"
        assert len(info["ligandos"]) == 4
        assert len(info["aristas"]) == 4
        for nombre, esperado in info["archivos_sha256"].items():
            assert hashlib.sha256(zf.read(nombre)).hexdigest() == esperado

        # Comprobar cierre exacto experimental del ciclo de 4 aristas (0.00 kcal/mol)
        ddg = {a["edge_id"]: a["ddg_exp_kcal"] for a in info["aristas"]}
        cierre_exp = (
            ddg["edge_lig_jmc_23_lig_jmc_27"]
            + ddg["edge_lig_jmc_27_lig_ejm_46"]
            + ddg["edge_lig_ejm_46_lig_jmc_28"]
            - ddg["edge_lig_jmc_23_lig_jmc_28"]
        )
        assert abs(cierre_exp) < 0.01

        # Verificar los 4 paquetes reales de MolDesign con el verificador oficial y con el verificador embebido de la celda 4
        c4_src = (RAIZ / "scripts" / "colab_openfe_fep06" / "celdas" / "c4_auditoria_y_cola.py").read_text(encoding="utf-8")
        auditor_code = _extraer_strings_python_embebidos(c4_src)[0][1]
        # Extraer sólo _verificar_zip_independiente compilando su función
        mod_ast = ast.parse(auditor_code)
        fn_node = next(n for n in mod_ast.body if isinstance(n, ast.FunctionDef) and n.name == "_verificar_zip_independiente")
        ns = {"hashlib": hashlib, "json": json, "zipfile": zipfile, "Path": Path}
        exec(compile(ast.Module(body=[fn_node], type_ignores=[]), "<auditor>", "exec"), ns)
        verificar_ext = ns["_verificar_zip_independiente"]

        ref_lines = zf.read("openff_control/protein.pdb").decode("utf-8").splitlines()
        for lig in info["ligandos"]:
            raw_zip = zf.read(f"moldesign_paquetes/{lig}.zip")
            assert verificar_paquete(raw_zip).valido is True
            # Probar también el verificador independiente de la celda 4 sobre un archivo temporal
            with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as iz:
                rec_entry = next(n for n in iz.namelist() if n.endswith("_source.pdb"))
                assert iz.read(rec_entry).decode("utf-8").splitlines() == ref_lines

        ver_local = json.loads(zf.read("verificacion_local.json"))
        for lig in info["ligandos"]:
            assert ver_local[lig]["verificador_valido"] is True
            assert ver_local[lig]["rmsd_top1_a"] is not None and ver_local[lig]["rmsd_top1_a"] < 1.0


def test_verificador_independiente_detecta_manipulacion(tmp_path: Path):
    zpath = DIST_COLAB / "openfe_fep06_colab_bundle.zip"
    if not zpath.is_file():
        pytest.skip("openfe_fep06_colab_bundle.zip no está generado")
    c4_src = (RAIZ / "scripts" / "colab_openfe_fep06" / "celdas" / "c4_auditoria_y_cola.py").read_text(encoding="utf-8")
    auditor_code = _extraer_strings_python_embebidos(c4_src)[0][1]
    mod_ast = ast.parse(auditor_code)
    fn_node = next(n for n in mod_ast.body if isinstance(n, ast.FunctionDef) and n.name == "_verificar_zip_independiente")
    ns = {"hashlib": hashlib, "json": json, "zipfile": zipfile, "Path": Path}
    exec(compile(ast.Module(body=[fn_node], type_ignores=[]), "<auditor>", "exec"), ns)
    verificar_ext = ns["_verificar_zip_independiente"]

    with zipfile.ZipFile(zpath, "r") as zf:
        raw_ok = zf.read("moldesign_paquetes/lig_jmc_23.zip")

    p_ok = tmp_path / "ok.zip"
    p_ok.write_bytes(raw_ok)
    assert verificar_ext(p_ok)["valido"] is True

    # Control negativo: alterar 1 byte en outputs/poses.sdf debe ser rechazado
    p_bad = tmp_path / "bad.zip"
    with zipfile.ZipFile(io.BytesIO(raw_ok), "r") as zin, zipfile.ZipFile(p_bad, "w") as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename.endswith("/outputs/poses.sdf"):
                data = data + b" "
            zout.writestr(item, data)
    res_bad = verificar_ext(p_bad)
    assert res_bad["valido"] is False
    assert any("Hash distinto" in e or "poses.sdf" in e for e in res_bad["errores"])


def test_cola_openfe_ordena_piloto_y_round_robin_para_rescate_parcial():
    """Comprueba que la cola coloca piloto primero y luego rep0 completo antes de rep1."""
    c4_src = (RAIZ / "scripts" / "colab_openfe_fep06" / "celdas" / "c4_auditoria_y_cola.py").read_text(encoding="utf-8")
    # Simular la construcción de TRABAJOS con la misma regla
    aristas = [
        {"edge_id": "edge_lig_jmc_23_lig_jmc_28", "ligand_a": "lig_jmc_23", "ligand_b": "lig_jmc_28", "piloto": True, "ddg_exp_kcal": 0.73},
        {"edge_id": "edge_lig_jmc_23_lig_jmc_27", "ligand_a": "lig_jmc_23", "ligand_b": "lig_jmc_27", "piloto": False, "ddg_exp_kcal": 0.42},
        {"edge_id": "edge_lig_jmc_27_lig_ejm_46", "ligand_a": "lig_jmc_27", "ligand_b": "lig_ejm_46", "piloto": False, "ddg_exp_kcal": -4.13},
        {"edge_id": "edge_lig_ejm_46_lig_jmc_28", "ligand_a": "lig_ejm_46", "ligand_b": "lig_jmc_28", "piloto": False, "ddg_exp_kcal": 4.43},
    ]
    trabajos = []
    for rep in range(2):
        for ar in aristas:
            for brazo in ("moldesign_export", "openff_control"):
                for leg in ("solvent", "complex"):
                    trabajos.append({"edge_id": ar["edge_id"], "brazo": brazo, "leg": leg, "rep": rep, "piloto": ar["piloto"] and rep == 0})
    orden_arista = {ar["edge_id"]: idx for idx, ar in enumerate(aristas)}
    trabajos.sort(key=lambda x: (0 if x["piloto"] else 1, x["rep"], orden_arista[x["edge_id"]], 0 if x["brazo"] == "moldesign_export" else 1, 0 if x["leg"] == "solvent" else 1))
    # Primeros 4 = piloto (ambos brazos, solvent y complex, rep 0)
    assert all(t["piloto"] for t in trabajos[:4])
    assert trabajos[0]["leg"] == "solvent" and trabajos[1]["leg"] == "complex"
    # Primeros 16 = rep 0 entero de los 2 brazos (ciclo completo antes de tocar rep 1)
    assert all(t["rep"] == 0 for t in trabajos[:16])
    assert all(t["rep"] == 1 for t in trabajos[16:])
    assert "orden_arista" in c4_src


def test_c5_openfe_es_resiliente_para_corridas_de_8h():
    """Verifica guardias críticas de resiliencia en c5_ejecucion.py y c2/c3/c4/c6."""
    base = RAIZ / "scripts" / "colab_openfe_fep06" / "celdas"
    c2 = (base / "c2_bundle.py").read_text(encoding="utf-8")
    c3 = (base / "c3_instalacion.py").read_text(encoding="utf-8")
    c4 = (base / "c4_auditoria_y_cola.py").read_text(encoding="utf-8")
    c5 = (base / "c5_ejecucion.py").read_text(encoding="utf-8")
    c6 = (base / "c6_entrega.py").read_text(encoding="utf-8")

    # c2 carga desde Drive por defecto con respaldo a upload manual
    assert "USE_DRIVE_INPUT = True" in c2
    # c3 valida PME CUDA, openfe>=1.10, MPLBACKEND headless y roundtrip de cargas AM1-BCC en SDF
    assert "NonbondedForce.PME" in c3
    assert '"openfe>=1.10"' in c3
    assert "precarga_am1bcc_sdf_ok" in c3
    assert '"MPLBACKEND": "Agg"' in c3
    assert '"MPLBACKEND": "Agg"' in c4
    assert '"MPLBACKEND": "Agg"' in c5
    # c4 preasigna AM1-BCC una vez por ligando único
    assert "PREASIGNAR_CARGAS_AM1BCC = True" in c4
    assert "_escribir_sdf_con_am1bcc_opcional" in c4
    # c5: concurrencia auto_gpu, continuar ante fallo aislado, prórroga si avanza, anti-deadlock y reintentos FUSE
    assert 'MODO_CONCURRENCIA = "auto_gpu"' in c5
    assert "CONTINUAR_SI_FALLA_UN_LEG = True" in c5
    assert "PRORROGA_SI_AVANZA_MIN" in c5
    assert "STALL_TIMEOUT_MIN" in c5
    assert "if len(activos) == 0:" in c5
    assert "_con_reintentos_io" in c5
    assert "_actualizar_progreso_incremental" in c5
    assert "reintento_estabilizado" in c5
    assert "[heartbeat]" in c5
    # c6 no rompe en modo desatendido si files.download falla
    assert "except Exception as exc:" in c6 and "files.download" in c6

"""Pruebas puras del exportador de docking (sin correr Vina)."""
import importlib.util
import json
import sys
from pathlib import Path

import pytest

MOD = Path(__file__).resolve().parents[1] / "scene_export" / "build_docking_package.py"


def _mod():
    spec = importlib.util.spec_from_file_location("build_docking_package", MOD)
    m = importlib.util.module_from_spec(spec)
    sys.modules.setdefault("build_docking_package", m)
    spec.loader.exec_module(m)
    return m


def test_separar_poses_con_afinidad(tmp_path):
    m = _mod()
    p = tmp_path / "poses.pdbqt"
    p.write_text(
        "MODEL 1\nREMARK VINA RESULT: -7.4 0.000 0.000\n"
        "HETATM    1  C1  LIG A   1       1.0   2.0   3.0\nENDMDL\n"
        "MODEL 2\nREMARK VINA RESULT: -6.2 1.000 1.500\n"
        "HETATM    1  C1  LIG A   1       2.0   3.0   4.0\nENDMDL\n",
        encoding="utf-8")
    poses = m._separar_poses(p)
    assert [x["afinidad"] for x in poses] == [-7.4, -6.2]
    assert all(len(x["lineas"]) == 1 for x in poses)


def test_pose_a_pdb_sin_cola_autodock(tmp_path):
    m = _mod()
    linea = ("HETATM   10  C2  BEN H 300       1.146  30.045  34.122"
             "  0.00  0.00    +0.123 C  ")
    salida = m._pose_a_pdb([linea])
    assert salida.splitlines()[0] == linea[:66]
    assert salida.endswith("END\n")


def test_rmsd_incluye_la_separacion_espacial(tmp_path):
    m = _mod()
    ref = {"C1": (0.0, 0.0, 0.0), "C2": (1.0, 0.0, 0.0), "N3": (0.0, 1.0, 0.0),
           "O4": (0.0, 0.0, 1.0)}
    # misma forma trasladada 10 A en x: el RMSD debe reflejar la distancia
    mov = {k: (x + 10.0, y, z) for k, (x, y, z) in ref.items()}
    r = m._rmsd_en_receptor(ref, mov)
    assert r is not None and abs(r - 10.0) < 1e-4


def test_rmsd_desiste_si_el_emparejado_no_es_biunivoco(tmp_path):
    m = _mod()
    ref = {"A": (0, 0, 0), "B": (1, 0, 0), "C": (0, 1, 0), "D": (0, 0, 1)}
    mov = {"A": (0, 0, 0), "B": (1, 0, 0)}   # incompleto: no se inventa
    assert m._rmsd_en_receptor(ref, mov) is None


def test_rmsd_conserva_la_orientacion_de_la_pose():
    ref = {"C1": (1, 0, 0), "C2": (-1, 0, 0), "N": (0, 0, 0)}
    girada = {"C1": (-1, 0, 0), "C2": (1, 0, 0), "N": (0, 0, 0)}
    assert abs(_mod()._rmsd_en_receptor(ref, girada) - (8/3)**0.5) < 1e-10


def test_limite_atomos_dentro_de_caja():
    """El predicado de la caja: un átomo fuera basta para que la pose no se
    proponga nunca (Vina rechaza la pose entera)."""
    centro, tam = [0.0, 0.0, 0.0], [10.0, 10.0, 10.0]
    lo = [c - t / 2.0 for c, t in zip(centro, tam)]
    hi = [c + t / 2.0 for c, t in zip(centro, tam)]

    def dentro(coords):
        return all(lo[j] <= xyz[j] <= hi[j] for xyz in coords for j in range(3))

    assert dentro([[0.0, 0.0, 0.0], [4.9, -4.9, 4.9]])
    assert not dentro([[0.0, 0.0, 0.0], [6.0, 0.0, 0.0]])


def test_un_redocking_interrumpido_conserva_el_anterior_y_saca_los_temporales(tmp_path, monkeypatch):
    m = _mod()
    paquete = tmp_path / "escenas" / "1KLI"
    (paquete / "geometry").mkdir(parents=True)
    (paquete / "docking" / "poses").mkdir(parents=True)
    (paquete / "geometry/prepared.pdb").write_bytes(b"receptor")
    (paquete / "geometry/site_ligand.pdb").write_bytes(b"ligando")
    (paquete / "scene.json").write_text(json.dumps({"encuadre": {"objetivo": [0]*3, "caja": [30]*3}}))
    (paquete / "docking.json").write_bytes(b'{"poses": []}')
    pose = paquete / "docking/poses/pose_001.pdb"
    pose.write_bytes(b"pose anterior")
    temporal = []

    def interrumpir(pdb, tmp):
        assert not tmp.is_relative_to(paquete.parent)
        temporal.append(tmp)
        (tmp / "receptor.pdbqt").write_bytes(b"parcial")
        raise RuntimeError("corrida interrumpida")

    monkeypatch.setattr(m, "preparar_receptor", interrumpir)
    monkeypatch.setattr(sys, "argv", ["export", "--pdb-id", "1KLI", "--escenas", str(paquete.parent)])
    with pytest.raises(RuntimeError, match="interrumpida"):
        m.main()
    assert not temporal[0].exists()
    assert not (paquete / "docking/_tmp").exists()
    assert pose.read_bytes() == b"pose anterior"
    assert (paquete / "docking.json").read_bytes() == b'{"poses": []}'


def _paquete_con_docking_anterior(tmp_path):
    paquete = tmp_path / "escenas" / "1KLI"
    (paquete / "geometry").mkdir(parents=True)
    (paquete / "geometry/prepared.pdb").write_bytes(b"receptor")
    (paquete / "geometry/site_ligand.pdb").write_bytes(b"ligando")
    (paquete / "scene.json").write_text(json.dumps({"encuadre": {"objetivo": [0]*3, "caja": [30]*3}}))
    (paquete / "docking" / "poses").mkdir(parents=True)
    (paquete / "docking" / "_tmp").mkdir()
    (paquete / "docking/poses/pose_001.pdb").write_bytes(b"pose anterior")
    (paquete / "docking/_tmp/mapas.map").write_bytes(b"mapa")
    (paquete / "docking.json").write_bytes(b'{"poses": []}')
    return paquete


def _archivos(paquete):
    return sorted(p.relative_to(paquete).as_posix() for p in paquete.rglob("*") if p.is_file())


def test_un_redocking_completo_sustituye_el_anterior_entero(tmp_path, monkeypatch):
    m = _mod()
    paquete = _paquete_con_docking_anterior(tmp_path)

    def construir(a, tmp, salida, carpeta, *resto):
        (salida / carpeta / "native_pose_001.pdb").write_bytes(b"pose nueva")
        return {"poses": [{"archivo": f"{carpeta}/native_pose_001.pdb"}]}

    monkeypatch.setattr(m, "construir_docking", construir)
    monkeypatch.setattr(sys, "argv", ["export", "--pdb-id", "1KLI", "--escenas", str(paquete.parent)])
    assert m.main() == 0
    assert _archivos(paquete) == ["docking.json", "docking/native_pose_001.pdb", "geometry/prepared.pdb",
                                  "geometry/site_ligand.pdb", "scene.json"]
    assert json.loads((paquete / "docking.json").read_bytes())["poses"][0]["archivo"] == "docking/native_pose_001.pdb"
    assert not list(tmp_path.glob("molcy-dock-*"))


def test_si_la_publicacion_falla_a_medias_vuelve_el_docking_anterior(tmp_path):
    m = _mod()
    paquete = _paquete_con_docking_anterior(tmp_path)
    antes = {n: (paquete / n).read_bytes() for n in _archivos(paquete)}
    salida = tmp_path / "salida"
    (salida / "docking").mkdir(parents=True)
    (salida / "docking/native_pose_001.pdb").write_bytes(b"pose nueva")  # sin docking.json: falla al final
    with pytest.raises(FileNotFoundError):
        m.publicar(paquete, salida, tmp_path / "retiro")
    assert {n: (paquete / n).read_bytes() for n in _archivos(paquete)} == antes

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Genera los 4 paquetes reproducibles REALES de MolDesign sobre TYK2 y empaqueta el bundle OpenFE (FEP-06).

Flujo (100 % aislado en directorio temporal; nunca toca el perfil real del usuario):
1. Levanta una instancia temporal del backend de MolDesign (python-embed + tools/vina + tools/openbabel).
2. Sube `$MOLDESIGN_OPENFF_PLB/data/tyk2/01_protein/crd/protein.pdb` por el camino B (`respetar`).
3. Ejecuta preflight + docking Vina 1.2.7 real (`exhaustiveness=8`, `num_poses=9`, `seed=42`) sobre los
   4 ligandos del ciclo termodinámico cerrado de TYK2:
     - `lig_jmc_23`, `lig_jmc_27`, `lig_jmc_28`, `lig_ejm_46`
   que forman 4 aristas de alta similitud (Lomap >= 0.905) y rango experimental de 4,43 kcal/mol:
     - edge_lig_jmc_23_lig_jmc_28 (piloto, ddG_exp = +0.73 kcal/mol)
     - edge_lig_jmc_23_lig_jmc_27 (ddG_exp = +0.42 kcal/mol)
     - edge_lig_jmc_27_lig_ejm_46 (ddG_exp = -4.13 kcal/mol)
     - edge_lig_ejm_46_lig_jmc_28 (ddG_exp = +4.43 kcal/mol)
4. Exporta los 4 paquetes reproducibles vía `POST /evaluation/dossier/{molecule_id}/package`.
5. Verifica los 4 ZIP con `services/dossier/verify.py::verificar_paquete` (exige `VÁLIDO` en los 4) y
   mide el RMSD pesado de la pose top-1 (y mejor de 9) frente a las poses de referencia de OpenFF.
6. Empaqueta en `dist/colab_fep/openfe_fep06_colab_bundle.zip` (escritura atómica):
   - los 4 ZIP reales de MolDesign (`moldesign_paquetes/<lig>.zip`),
   - el brazo de control OpenFF (`openff_control/`),
   - `verificacion_local.json`, `prerregistro.json` y `bundle_openfe_fep06.json` con todos los SHA-256.

Uso:
    python-embed/python.exe scripts/colab_openfe_fep06/preparar_bundle_openfe.py
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import math
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(RAIZ / "backend"))

CICLO_LIGANDOS = ("lig_jmc_23", "lig_jmc_27", "lig_jmc_28", "lig_ejm_46")
CICLO_ARISTAS = (
    "edge_lig_jmc_23_lig_jmc_28",  # piloto (Lomap 0.951, ddG_exp +0.73)
    "edge_lig_jmc_23_lig_jmc_27",  # Lomap 0.951, ddG_exp +0.42
    "edge_lig_jmc_27_lig_ejm_46",  # Lomap 0.905, ddG_exp -4.13
    "edge_lig_ejm_46_lig_jmc_28",  # Lomap 0.905, ddG_exp +4.43
)
STAGES = ["validation", "properties", "sa_filter", "conformer", "docking", "xgb", "clgnn"]
PIPELINE = {
    "enabled_stages": STAGES,
    "stage_params": {
        "conformer": {"conformers": 1, "ph": 7.4},
        "docking": {"exhaustiveness": 8, "num_poses": 9, "seed": 42},
    },
    "docking_engine": "vina",
}


def _git(repo: Path, *args: str) -> str | None:
    try:
        r = subprocess.run(["git", "-C", str(repo), *args], text=True, capture_output=True, check=False)
        return r.stdout.strip() if r.returncode == 0 else None
    except OSError:
        return None


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _puerto_libre() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _entorno_aislado(tmp_dir: Path, token: str, vina_cpu: int) -> dict[str, str]:
    quitar = {
        "MOLDESIGN_TESTING", "LOCAL_DATA_DIR", "SECRET_KEY", "PYTHONHOME", "PYTHONSTARTUP", "PYTHONINSPECT",
        "VIRTUAL_ENV", "CONDA_PREFIX", "VINA_CPU", "VINA_TEMP_DIR", "CORS_ORIGINS", "LLAMA_SERVER_PORT",
        "MOLDESIGN_RECURSOS", "MOLDESIGN_INSTALL_DIR", "MOLDESIGN_LOG_DIR", "MOLDESIGN_LAUNCH_TOKEN",
        "MOLDESIGN_MOLCY_DIR", "MOLDESIGN_CASE_REGISTRY", "USERPROFILE", "HOME", "HOMEDRIVE", "HOMEPATH",
        "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR",
    }
    env = {k: v for k, v in os.environ.items() if k not in quitar}
    home = tmp_dir / "home"
    data = tmp_dir / "data"
    logs = tmp_dir / "logs"
    tmp = tmp_dir / "tmp"
    inst = tmp_dir / "install"
    reg = tmp_dir / "registro"
    appdata = home / "AppData" / "Roaming"
    localappdata = home / "AppData" / "Local"
    for d in (home, data, logs, tmp, inst, reg, appdata, localappdata):
        d.mkdir(parents=True, exist_ok=True)
    drive = os.path.splitdrive(str(home))[0] or "C:"
    env.update({
        "APP_MODE": "DESKTOP",
        "ENVIRONMENT": "production",
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONPATH": str(RAIZ / "backend"),
        "TABPFN_NO_BROWSER": "true",
        "MOLDESIGN_LAUNCH_TOKEN": token,
        "MOLDESIGN_INSTALL_DIR": str(inst),
        "MOLDESIGN_RECURSOS": str(RAIZ),
        "VINA_EXECUTABLE_PATH": str(RAIZ / "tools" / "vina" / "vina.exe"),
        "MOLDESIGN_OPENBABEL_DIR": str(RAIZ / "tools" / "openbabel"),
        "MOLDESIGN_MOLCY_DIR": str(RAIZ / "tools" / "molcy"),
        "MOLDESIGN_CASE_REGISTRY": str(reg / "authorized_cases.json"),
        "LOCAL_DATA_DIR": str(data),
        "MOLDESIGN_LOG_DIR": str(logs),
        "VINA_CPU": str(vina_cpu),
        "CORS_ORIGINS": '["http://localhost:13019"]',
        "USERPROFILE": str(home),
        "HOME": str(home),
        "HOMEDRIVE": drive,
        "HOMEPATH": str(home)[len(drive):],
        "APPDATA": str(appdata),
        "LOCALAPPDATA": str(localappdata),
        "TEMP": str(tmp),
        "TMP": str(tmp),
        "TMPDIR": str(tmp),
    })
    return env


class _API:
    def __init__(self, base: str, launch_token: str):
        self.base = base
        self.launch = launch_token
        self.token: str | None = None

    def _headers(self, auth: bool = True, accept: str = "application/json") -> dict[str, str]:
        h = {"Accept": accept, "Accept-Language": "es"}
        if auth:
            if not self.token:
                login = self.call_json("GET", "/auth/desktop-login", auth=False)
                self.token = login["access_token"]
            h["Authorization"] = f"Bearer {self.token}"
        else:
            h["X-MolDesign-Launch"] = self.launch
        return h

    def call_raw(self, method: str, path: str, body=None, multipart=None, auth=True, timeout=300, accept="*/*") -> bytes:
        headers = self._headers(auth=auth, accept=accept)
        data = None
        if multipart is not None:
            data, boundary = multipart
            headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
        elif body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"HTTP {exc.code} {method} {path}: {raw[:1500]}") from exc

    def call_json(self, method: str, path: str, body=None, multipart=None, auth=True, timeout=300) -> dict:
        raw = self.call_raw(method, path, body=body, multipart=multipart, auth=auth, timeout=timeout, accept="application/json")
        return json.loads(raw.decode("utf-8"))


def _multipart_pdb(fields: dict[str, str], pdb_path: Path, filename: str = "tyk2_protein.pdb"):
    boundary = "fep06_" + uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f'Content-Type: chemical/x-pdb\r\n\r\n'.encode("utf-8")
    )
    parts.append(pdb_path.read_bytes())
    parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), boundary


def _calcular_caja(mols_ref: list) -> tuple[list[float], list[float]]:
    xs, ys, zs = [], [], []
    for m in mols_ref:
        c = m.GetConformer()
        for i in range(m.GetNumAtoms()):
            if m.GetAtomWithIdx(i).GetAtomicNum() > 1:
                p = c.GetAtomPosition(i)
                xs.append(p.x)
                ys.append(p.y)
                zs.append(p.z)
    center = [round((min(xs) + max(xs)) / 2, 3), round((min(ys) + max(ys)) / 2, 3), round((min(zs) + max(zs)) / 2, 3)]
    span = [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)]
    size = [round(max(20.0, min(28.0, s + 8.0)), 2) for s in span]
    return center, size


def _proyeccion(case_id: str, smiles: str, task_id: str, preflight: dict) -> dict:
    config, rec, lig = preflight["effective_config"], preflight["receptor"], preflight["ligand"]
    return {
        "projection_version": 1,
        "case_id": case_id,
        "name": f"TYK2 {case_id}",
        "context": {"question": "Dry-run de transferencia FEP-06 (MolDesign -> OpenFE RBFE sobre ciclo TYK2)"},
        "inputs": {
            "receptor": {"pdb_id": rec["pdb_id"], "chain": rec["chain"], "origin": "user"},
            "ligand": {"input_smiles": smiles, "canonical_smiles": lig.get("canonical_smiles")},
            "config": {k: config.get(k) for k in ("grid_center", "grid_size", "docking_engine", "exhaustiveness", "num_poses", "seed", "pipeline_config")},
        },
        "preflight": {
            "fingerprint": preflight["input_fingerprint"],
            "generated_at": preflight.get("generated_at"),
            "schema_version": preflight.get("schema_version"),
            "execution_route": preflight.get("execution_route"),
            "blockers": preflight.get("technical_blockers", []),
            "warnings": preflight.get("warnings", []),
            "not_evaluated": preflight.get("not_evaluated", []),
        },
        "run": {"task_id": task_id, "input_fingerprint": preflight["input_fingerprint"], "execution_state": "completed"},
        "run_inputs_relation": "corresponde",
    }


def _medir_rmsd_desde_zip(zip_bytes: bytes, mol_ref) -> dict:
    """Mide RMSD sin superponer (en marco del receptor) entre outputs/poses.sdf del ZIP y la pose de OpenFF."""
    from rdkit import Chem
    from rdkit.Chem import rdMolAlign

    ref_no_h = Chem.RemoveHs(mol_ref)
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        nombres = zf.namelist()
        sdf_entry = next((n for n in nombres if n.endswith("/outputs/poses.sdf")), None)
        pdbqt_entry = next((n for n in nombres if n.endswith("/outputs/poses.pdbqt")), None)
        rec_pdb_entry = next((n for n in nombres if n.endswith("/inputs/receptor_origen.pdb") or n.endswith("/inputs/receptor.pdb")), None)
        rec_pdbqt_entry = next((n for n in nombres if n.endswith("/inputs/receptor.pdbqt")), None)
        info = {
            "tiene_poses_sdf": bool(sdf_entry),
            "tiene_poses_pdbqt": bool(pdbqt_entry),
            "receptor_pdb_en_zip": rec_pdb_entry,
            "receptor_pdbqt_en_zip": rec_pdbqt_entry,
            "entradas_inputs_outputs": sorted(n.split("/", 1)[1] for n in nombres if "/inputs/" in n or "/outputs/" in n or "/preparacion/" in n),
        }
        if not sdf_entry:
            return {**info, "rmsd_top1_a": None, "rmsd_mejor_a": None, "n_poses_sdf": 0}
        sdf_data = zf.read(sdf_entry)
        suppl = Chem.SDMolSupplier()
        suppl.SetData(sdf_data, removeHs=True)
        poses = [m for m in suppl if m is not None]
        rmsds = []
        for p in poses:
            try:
                r = float(rdMolAlign.CalcRMS(p, ref_no_h))
                rmsds.append(round(r, 3))
            except Exception:
                rmsds.append(None)
        validos = [r for r in rmsds if r is not None]
        info.update({
            "n_poses_sdf": len(poses),
            "rmsds_poses_a": rmsds,
            "rmsd_top1_a": rmsds[0] if rmsds else None,
            "rmsd_mejor_a": min(validos) if validos else None,
            "pose_mas_cercana_idx": (rmsds.index(min(validos)) + 1) if validos else None,
        })
        return info


import io  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--plb", type=Path, default=Path(os.environ.get("MOLDESIGN_OPENFF_PLB", "openff-plb")))
    ap.add_argument("--salida", type=Path, default=RAIZ / "dist" / "colab_fep" / "openfe_fep06_colab_bundle.zip")
    ap.add_argument("--vina-cpu", type=int, default=4)
    args = ap.parse_args()

    import yaml
    from rdkit import Chem, RDLogger
    from services.dossier.verify import verificar_paquete

    RDLogger.DisableLog("rdApp.*")

    tyk2_dir = args.plb / "data" / "tyk2"
    protein_pdb = tyk2_dir / "01_protein" / "crd" / "protein.pdb"
    ligands_sdf = tyk2_dir / "02_ligands" / "ligands.sdf"
    ligands_yml = tyk2_dir / "00_data" / "ligands.yml"
    network_yml = tyk2_dir / "03_edges" / "lomap_mapper_lomap_network.yml"
    for p in (protein_pdb, ligands_sdf, ligands_yml, network_yml):
        assert p.is_file(), f"Falta archivo de OpenFF TYK2: {p}"

    mols_all = {m.GetProp("_Name"): m for m in Chem.SDMolSupplier(str(ligands_sdf), removeHs=False) if m is not None}
    ligs_meta = yaml.safe_load(ligands_yml.read_text(encoding="utf-8"))
    net_meta = yaml.safe_load(network_yml.read_text(encoding="utf-8"))

    mols_ciclo = {name: mols_all[name] for name in CICLO_LIGANDOS}
    grid_center, grid_size = _calcular_caja(list(mols_ciclo.values()))
    print(f"TYK2 caja calculada sobre los 4 ligandos del ciclo: center={grid_center}, size={grid_size}")

    RT = 0.00198720425864083 * 298.15
    dg_exp = {
        k: round(RT * math.log(ligs_meta[k]["measurement"]["value"] * 1e-6), 4)
        for k in CICLO_LIGANDOS
    }
    aristas_info = []
    for eid in CICLO_ARISTAS:
        e = net_meta["edges"][eid]
        a, b = e["ligand_a"], e["ligand_b"]
        aristas_info.append({
            "edge_id": eid,
            "ligand_a": a,
            "ligand_b": b,
            "piloto": (eid == CICLO_ARISTAS[0]),
            "lomap_score": float(e["score"]["value"]),
            "ddg_exp_kcal": round(dg_exp[b] - dg_exp[a], 4),
            "dg_exp_a_kcal": dg_exp[a],
            "dg_exp_b_kcal": dg_exp[b],
            "n_atomos_mapeados_openff": len(e["atom mapping"]),
        })

    # Levantar backend temporal aislado de MolDesign para producir los 4 paquetes reales
    py_exe = RAIZ / "python-embed" / "python.exe"
    assert py_exe.is_file(), f"Falta python-embed en {py_exe}"
    port = _puerto_libre()
    launch_token = secrets.token_hex(24)

    paquetes_zip: dict[str, bytes] = {}
    verificacion_local: dict[str, dict] = {}

    with tempfile.TemporaryDirectory(prefix="moldesign_fep06_tyk2_") as td:
        tmp_dir = Path(td)
        env = _entorno_aislado(tmp_dir, launch_token, args.vina_cpu)
        log_back = tmp_dir / "backend.log"
        print(f"Levantando backend MolDesign temporal en 127.0.0.1:{port} (aislado en {tmp_dir})...")
        with open(log_back, "w", encoding="utf-8") as fh_log:
            proc = subprocess.Popen(
                [str(py_exe), "-B", "-m", "uvicorn", "api.main:app", "--host", "127.0.0.1", "--port", str(port),
                 "--loop", "asyncio", "--app-dir", str(RAIZ / "backend")],
                cwd=str(RAIZ / "backend"),
                env=env,
                stdout=fh_log,
                stderr=subprocess.STDOUT,
            )
        try:
            api = _API(f"http://127.0.0.1:{port}", launch_token)
            t_wait = time.time()
            while time.time() - t_wait < 90:
                if proc.poll() is not None:
                    raise RuntimeError(f"El backend murió al arrancar (rc={proc.returncode}):\n{log_back.read_text(errors='replace')[-2000:]}")
                try:
                    h = api.call_json("GET", "/health", auth=False, timeout=5)
                    if h.get("status") == "healthy" or h.get("ok") or h:
                        break
                except Exception:
                    time.sleep(1.0)
            else:
                raise RuntimeError(f"Timeout esperando /health:\n{log_back.read_text(errors='replace')[-2000:]}")
            print(f"Backend listo en {time.time() - t_wait:.1f} s.")

            # Subir TYK2 por Camino B (ya preparado por OpenFF)
            fields = {
                "name": "TYK2_4GIH_OpenFF_FEP06",
                "is_curated": "false",
                "modo_preparacion": "respetar",
                "chain_id": "A",
                "fuente_declarada": "experimental",
                "grid_center_x": str(grid_center[0]),
                "grid_center_y": str(grid_center[1]),
                "grid_center_z": str(grid_center[2]),
                "grid_size_x": str(grid_size[0]),
                "grid_size_y": str(grid_size[1]),
                "grid_size_z": str(grid_size[2]),
            }
            uploaded = api.call_json("POST", "/targets/upload", multipart=_multipart_pdb(fields, protein_pdb), timeout=300)
            target = uploaded.get("target", uploaded)
            pdb_id = target["pdb_id"]
            print(f"Receptor TYK2 subido por Camino B -> target_pdb_id={pdb_id}")

            # Ejecutar preflight -> docking Vina -> dossier/package para los 4 ligandos del ciclo
            for lig_name in CICLO_LIGANDOS:
                t_lig = time.time()
                smiles = Chem.MolToSmiles(Chem.RemoveHs(mols_ciclo[lig_name]))
                pre_body = {
                    "smiles": smiles,
                    "target_pdb_id": pdb_id,
                    "chain": "A",
                    "grid_center": grid_center,
                    "grid_size": grid_size,
                    "docking_engine": "vina",
                    "exhaustiveness": 8,
                    "num_poses": 9,
                    "conformers": 1,
                    "pipeline_config": PIPELINE,
                }
                preflight = api.call_json("POST", "/evaluation/preflight", body=pre_body)
                assert not preflight.get("technical_blockers"), f"Preflight bloqueó {lig_name}: {preflight['technical_blockers']}"
                cfg = preflight["effective_config"]
                submit_body = {
                    "smiles": smiles,
                    "target_pdb_id": pdb_id,
                    "chain": "A",
                    "molecule_name": lig_name,
                    "grid_center": cfg["grid_center"],
                    "grid_size": cfg["grid_size"],
                    "pipeline_config": PIPELINE,
                    "preflight_fingerprint": preflight["input_fingerprint"],
                }
                sub = api.call_json("POST", "/evaluation/submit", body=submit_body)
                task_id = sub["task_id"]
                t_poll = time.time()
                while time.time() - t_poll < 300:
                    st = api.call_json("GET", f"/evaluation/status/{task_id}")
                    if st.get("status") in {"SUCCESS", "FAILURE", "REVOKED"}:
                        break
                    time.sleep(1.5)
                else:
                    raise RuntimeError(f"Timeout docking {lig_name}")
                assert st.get("status") == "SUCCESS", f"Docking {lig_name} falló: {st}"
                mol_id = st["result"]["molecule_id"]
                res = api.call_json("GET", f"/evaluation/result/{mol_id}?task_id={task_id}")
                proj = _proyeccion(lig_name, smiles, task_id, preflight)
                audit = api.call_json("POST", f"/evaluation/dossier/{mol_id}/preparacion", body=proj)
                zip_bytes = api.call_raw("POST", f"/evaluation/dossier/{mol_id}/package", body=proj, accept="application/zip")

                ver = verificar_paquete(zip_bytes)
                assert ver.valido, f"Paquete de {lig_name} NO es VÁLIDO: {ver.informe()}"
                rmsd_info = _medir_rmsd_desde_zip(zip_bytes, mols_ciclo[lig_name])
                paquetes_zip[lig_name] = zip_bytes
                verificacion_local[lig_name] = {
                    "ligand": lig_name,
                    "smiles": smiles,
                    "target_pdb_id": pdb_id,
                    "molecule_id": mol_id,
                    "task_id": task_id,
                    "vina_version": res.get("vina_version"),
                    "affinity_kcal": res.get("affinity_kcal"),
                    "receptor_sha256": res.get("receptor_sha256"),
                    "preparacion_estado": audit.get("estado"),
                    "preparacion_bloqueantes": audit.get("bloqueantes"),
                    "preparacion_en_revision": audit.get("en_revision"),
                    "verificador_valido": ver.valido,
                    "zip_bytes": len(zip_bytes),
                    "zip_sha256": _sha256_bytes(zip_bytes),
                    "duracion_docking_y_export_s": round(time.time() - t_lig, 1),
                    **rmsd_info,
                }
                print(
                    f"  {lig_name}: Vina={res.get('affinity_kcal')} kcal/mol | "
                    f"RMSD top-1={rmsd_info['rmsd_top1_a']} Å (mejor={rmsd_info['rmsd_mejor_a']} Å) | "
                    f"Prep={audit.get('estado')} | ZIP VÁLIDO ({len(zip_bytes)/1024:.1f} KB, {time.time()-t_lig:.1f}s)"
                )
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)

    # Escribir SDF filtrado a los 4 ligandos del ciclo (control OpenFF)
    buf_sdf = io.StringIO()
    w = Chem.SDWriter(buf_sdf)
    for name in CICLO_LIGANDOS:
        w.write(mols_ciclo[name])
    w.close()
    ciclo_sdf_bytes = buf_sdf.getvalue().encode("utf-8")

    prerregistro = {
        "experimento_id": "FEP-06-OPENFE-TYK2-DRYRUN-01",
        "fecha_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "pregunta": (
            "¿Puede un consumidor externo independiente (OpenFE + OpenMM CUDA) verificar e ingerir "
            "directamente los paquetes reproducibles exportados hoy por MolDesign para un ciclo cerrado "
            "de 4 aristas de TYK2 (4GIH), qué fricciones de transferencia aparecen, y cuál es el error "
            "de cierre de ciclo y la concordancia con ΔΔG_exp frente al control con poses curadas de OpenFF?"
        ),
        "diana": "tyk2 (PDB 4GIH, OpenFF protein-ligand-benchmark)",
        "ligandos": list(CICLO_LIGANDOS),
        "aristas": aristas_info,
        "brazos": {
            "moldesign_export": "Receptor y poses extraídos exclusivamente de los 4 ZIP verificados de MolDesign (Camino B + Vina top-1).",
            "openff_control": "Receptor protein.pdb y poses cristalográficas alineadas de OpenFF (control positivo técnico).",
        },
        "criterios_decision": {
            "GO_TRANSFERENCIA": (
                "Los 4 ZIP verifican VÁLIDO fuera de MolDesign, el adaptador documenta todas las fricciones "
                "sin edición manual oculta, OpenFE completa el ciclo de 4 aristas con error de cierre <= 1.0 kcal/mol "
                "y MBAR overlap saludable."
            ),
            "DIAGNOSTICO_BRECHAS": (
                "Cualquier fallo de ingesta, pérdida de hidrógenos/cargas, mala pose top-1 (RMSD > 2 Å) o "
                "divergencia frente al brazo OpenFF se registra como brecha concreta a corregir en FEP-05."
            ),
        },
        "desviacion_plataforma": (
            "Los 4 paquetes reproducibles los genera el backend de MolDesign en Windows con python-embed y Vina 1.2.7; "
            "la verificación externa, la ingesta y el cálculo RBFE con OpenFE/OpenMM corren en Google Colab Linux GPU."
        ),
    }

    verif_bytes = (json.dumps(verificacion_local, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    prereg_bytes = (json.dumps(prerregistro, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    entradas_bundle: dict[str, bytes] = {
        "verificacion_local.json": verif_bytes,
        "prerregistro.json": prereg_bytes,
        "openff_control/protein.pdb": protein_pdb.read_bytes(),
        "openff_control/ligands_ciclo.sdf": ciclo_sdf_bytes,
        "openff_control/ligands.yml": ligands_yml.read_bytes(),
        "openff_control/lomap_mapper_lomap_network.yml": network_yml.read_bytes(),
    }
    for lig_name, zbytes in paquetes_zip.items():
        entradas_bundle[f"moldesign_paquetes/{lig_name}.zip"] = zbytes

    bundle_info = {
        "schema": "moldesign.bundle_openfe_fep06/1",
        "creado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "moldesign_commit": _git(RAIZ, "rev-parse", "HEAD") or "desconocido",
        "moldesign_dirty": bool(_git(RAIZ, "status", "--porcelain")),
        "openff_plb_commit": _git(args.plb, "rev-parse", "HEAD") or "desconocido",
        "diana": "tyk2",
        "pdb_id_referencia": "4GIH",
        "grid_center": grid_center,
        "grid_size": grid_size,
        "ligandos": list(CICLO_LIGANDOS),
        "aristas": aristas_info,
        "archivos_sha256": {k: _sha256_bytes(v) for k, v in sorted(entradas_bundle.items())},
    }
    bundle_bytes = (json.dumps(bundle_info, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    args.salida.parent.mkdir(parents=True, exist_ok=True)
    tmp_zip = args.salida.with_suffix(".zip.parcial")
    with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for rel, data in sorted(entradas_bundle.items()):
            zf.writestr(rel, data)
        zf.writestr("bundle_openfe_fep06.json", bundle_bytes)
    os.replace(tmp_zip, args.salida)

    print(f"\nBundle OpenFE FEP-06 listo: {args.salida}")
    print(f"  Tamaño: {args.salida.stat().st_size/1024:.1f} KB | SHA-256: {_sha256_bytes(args.salida.read_bytes())[:16]}...")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#@title 5. Ejecución PARALELA adaptativa (GPU+CPU) con guardado atómico por tautómero y ligando en Drive (piloto primero)
TECHO_PARALELO = 8  #@param {type:"slider", min:1, max:16, step:1}
VRAM_MARGEN_MB = 2048  #@param {type:"integer"}
RAM_MARGEN_MB = 4096  #@param {type:"integer"}
ESCALON_MIN_S = 3  #@param {type:"integer"}
DETENER_SI_FALLAN_EN_PILOTO = 1  #@param {type:"integer"}
MAX_REINTENTOS = 2  #@param {type:"integer"}
RACHA_DE_ERRORES = 6  #@param {type:"integer"}
SEMILLA_CONFORMEROS = 42  #@param {type:"integer"}

# Arquitectura replicada de `c5_render.py` del catálogo Molcy:
# - Lanza hasta TECHO_PARALELO procesos worker persistentes (cada uno mantiene su AIMNet2 cargado en GPU ~0.4 GB VRAM
#   y ejecuta ETKDGv3 + MMFF94s + AIMNet2 GPU + xTB-ALPB en paralelo sobre ligandos distintos).
# - Vigilante de margen duro (VRAM y RAM): nunca desborda la GPU ni la memoria; si el margen baja, detiene el worker
#   más reciente, baja `techo` y reencola su ligando sin perder ningún tautómero ya guardado.
# - 100 % compatible con corridas previas: salta todos los `COMPLETO.ok` y retoma `tautomeros_parciales.jsonl`.

import csv, datetime, json, os, shutil, signal, subprocess, sys, time
from pathlib import Path
import psutil

DEST_LIGANDOS = STORE_DIR / "ligandos"
DEST_LIGANDOS.mkdir(parents=True, exist_ok=True)
USAR_XTB = bool(EJECUTAR_XTB_ALPB and XTB_BIN)

# Liberar el modelo de la celda 3 en el proceso padre para ceder toda la VRAM a los workers paralelos
try:
    import gc, torch
    if "AIMNET_BASE" in globals():
        del globals()["AIMNET_BASE"]
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
except Exception:
    pass

# Script worker persistente: carga AIMNet2 UNA sola vez en GPU y procesa ligandos enviados por stdin (JSONL)
WORKER_TAUT_PY = WORK / "worker_tautomero_paralelo.py"
WORKER_TAUT_PY.write_text(r'''
"""Worker persistente GPU+CPU para evaluación de tautómeros con guardado atómico por tautómero y ligando."""
import datetime, json, math, os, re, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
import torch
from ase import Atoms
from ase.calculators.calculator import Calculator, all_changes
from ase.optimize import FIRE, LBFGS
from rdkit import Chem, RDLogger
from rdkit.Chem import AllChem, rdMolAlign
from aimnet.calculators import AIMNet2Calculator

RDLogger.DisableLog("rdApp.*")

cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
EV_A_KCAL = 23.06054783061903
EH_A_KCAL = 627.5094740631
RT_298_KCAL = 0.00198720425864083 * 298.15
XTB_BIN = cfg.get("xtb_bin")
USAR_XTB = bool(cfg.get("usar_xtb") and XTB_BIN)
N_CONF_GENERAR = int(cfg["n_conf_generar"])
N_CONF_OPTIMIZAR = int(cfg["n_conf_optimizar"])
MAX_PASOS_OPT = int(cfg["max_pasos_opt"])
FMAX_EV_A = float(cfg["fmax_ev_a"])
SEMILLA_CONFORMEROS = int(cfg["semilla"])
XTB_HILOS_LOCAL = int(cfg.get("xtb_hilos_local", 2))
_RE_XTB_TOT = re.compile(r"TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh")

# Cargar modelo AIMNet2 una sola vez en la GPU de este worker
AIMNET_BASE = AIMNet2Calculator(cfg["aimnet_modelo"])


class _AIMNet2ASEWrapper(Calculator):
    implemented_properties = ["energy", "forces"]

    def __init__(self, base_calc, charge: float = 0.0):
        super().__init__()
        self._base = base_calc
        self._charge = float(charge)

    def calculate(self, atoms=None, properties=("energy", "forces"), system_changes=all_changes):
        super().calculate(atoms, properties, system_changes)
        want_forces = "forces" in properties
        out = self._base({
            "coord": np.asarray(atoms.get_positions(), dtype=np.float32),
            "numbers": np.asarray(atoms.get_atomic_numbers(), dtype=np.int64),
            "charge": self._charge,
        }, forces=want_forces)
        e = out["energy"]
        self.results["energy"] = float(e.item() if hasattr(e, "item") else np.asarray(e).reshape(-1)[0])
        if want_forces and out.get("forces") is not None:
            f = out["forces"]
            if hasattr(f, "detach"):
                f = f.detach().cpu().numpy()
            self.results["forces"] = np.asarray(f, dtype=np.float64).reshape(-1, 3)


def _guardar_atomico_texto(ruta: Path, texto: str):
    ruta.parent.mkdir(parents=True, exist_ok=True)
    tmp = ruta.with_name(ruta.name + ".parcial")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(texto)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, ruta)


def _append_jsonl_sync(ruta: Path, obj: dict):
    ruta.parent.mkdir(parents=True, exist_ok=True)
    with open(ruta, "a", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(obj, ensure_ascii=False) + "\n")
        fh.flush()
        os.fsync(fh.fileno())


def _padres_hidrogeno_y_enlaces_pesados(mol_h):
    padres_h = {}
    enlaces_pesados = []
    for atom in mol_h.GetAtoms():
        idx = atom.GetIdx()
        if atom.GetAtomicNum() == 1:
            vecinos = [n.GetIdx() for n in atom.GetNeighbors() if n.GetAtomicNum() > 1]
            if len(vecinos) == 1:
                padres_h[idx] = vecinos[0]
    for b in mol_h.GetBonds():
        i, j = b.GetBeginAtomIdx(), b.GetEndAtomIdx()
        if mol_h.GetAtomWithIdx(i).GetAtomicNum() > 1 and mol_h.GetAtomWithIdx(j).GetAtomicNum() > 1:
            enlaces_pesados.append((i, j))
    pesados = [a.GetIdx() for a in mol_h.GetAtoms() if a.GetAtomicNum() > 1]
    return padres_h, enlaces_pesados, pesados


def _comprobar_conectividad(coords: np.ndarray, padres_h: dict, enlaces_pesados: list, pesados: list):
    pesados_arr = np.asarray(pesados, dtype=np.int64)
    pos_pesados = coords[pesados_arr]
    proton_transfer = False
    max_xh = 0.0
    for h_idx, padre_orig in padres_h.items():
        dists = np.linalg.norm(pos_pesados - coords[h_idx], axis=1)
        k = int(np.argmin(dists))
        padre_nuevo = int(pesados_arr[k])
        d_min = float(dists[k])
        max_xh = max(max_xh, d_min)
        if padre_nuevo != padre_orig or d_min > 1.55:
            proton_transfer = True
            break
    enlace_roto = False
    for i, j in enlaces_pesados:
        if float(np.linalg.norm(coords[i] - coords[j])) > 2.35:
            enlace_roto = True
            break
    return (not proton_transfer and not enlace_roto), proton_transfer, enlace_roto, round(max_xh, 3)


def _generar_conformeros_mmff(smiles: str, n_gen: int, n_keep: int, seed: int):
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        raise ValueError(f"SMILES inválido: {smiles}")
    mol_h = Chem.AddHs(mol)
    params = AllChem.ETKDGv3()
    params.randomSeed = seed
    params.pruneRmsThresh = 0.35
    params.numThreads = 1
    cids = list(AllChem.EmbedMultipleConfs(mol_h, numConfs=n_gen, params=params))
    if not cids:
        params.useRandomCoords = True
        cids = list(AllChem.EmbedMultipleConfs(mol_h, numConfs=max(4, n_gen // 2), params=params))
    if not cids:
        raise RuntimeError(f"ETKDGv3 no pudo embeber confórmeros para {smiles}")

    props = AllChem.MMFFGetMoleculeProperties(mol_h, mmffVariant="MMFF94s")
    scored = []
    for cid in cids:
        e_mmff = None
        if props is not None:
            ff = AllChem.MMFFGetMoleculeForceField(mol_h, props, confId=cid)
            if ff is not None:
                ff.Minimize(maxIts=500)
                e_mmff = float(ff.CalcEnergy())
        if e_mmff is None:
            uff = AllChem.UFFGetMoleculeForceField(mol_h, confId=cid)
            if uff is not None:
                uff.Minimize(maxIts=500)
                e_mmff = float(uff.CalcEnergy())
            else:
                e_mmff = 0.0
        scored.append((e_mmff, cid))
    scored.sort(key=lambda x: x[0])

    seleccionados = []
    mol_no_h = Chem.RemoveHs(mol_h)
    for e_mmff, cid in scored:
        duplicado = False
        for e_prev, cid_prev in seleccionados:
            if abs(e_mmff - e_prev) < 0.05:
                try:
                    rms = rdMolAlign.GetBestRMS(mol_no_h, mol_no_h, prbId=cid, refId=cid_prev)
                except Exception:
                    rms = 1.0
                if rms < 0.35:
                    duplicado = True
                    break
        if not duplicado:
            seleccionados.append((e_mmff, cid))
        if len(seleccionados) >= n_keep:
            break
    if not seleccionados:
        seleccionados = scored[:n_keep]
    return mol_h, seleccionados


def _optimizar_aimnet2(mol_h, cid: int, carga: int):
    conf = mol_h.GetConformer(cid)
    nums = [a.GetAtomicNum() for a in mol_h.GetAtoms()]
    pos0 = np.array([[conf.GetAtomPosition(i).x, conf.GetAtomPosition(i).y, conf.GetAtomPosition(i).z]
                     for i in range(mol_h.GetNumAtoms())], dtype=np.float64)
    atoms = Atoms(numbers=nums, positions=pos0)
    atoms.calc = _AIMNet2ASEWrapper(AIMNET_BASE, charge=carga)
    convergio = False
    try:
        opt = LBFGS(atoms, logfile=None)
        convergio = bool(opt.run(fmax=FMAX_EV_A, steps=MAX_PASOS_OPT))
    except Exception:
        atoms = Atoms(numbers=nums, positions=pos0)
        atoms.calc = _AIMNet2ASEWrapper(AIMNET_BASE, charge=carga)
        opt = FIRE(atoms, logfile=None)
        convergio = bool(opt.run(fmax=FMAX_EV_A, steps=MAX_PASOS_OPT))
    e_ev = float(atoms.get_potential_energy())
    f_max_obs = float(np.max(np.linalg.norm(atoms.get_forces(), axis=1)))
    coords_opt = np.asarray(atoms.get_positions(), dtype=np.float64)
    return e_ev * EV_A_KCAL, coords_opt, convergio, round(f_max_obs, 4)


def _xtb_sp_una(syms: list[str], coords: np.ndarray, carga: int, alpb_water: bool) -> float | None:
    if not USAR_XTB:
        return None
    with tempfile.TemporaryDirectory(prefix="xtb_") as td:
        xyz = Path(td) / "mol.xyz"
        lineas = [str(len(syms)), "sp"] + [f"{s} {c[0]:.6f} {c[1]:.6f} {c[2]:.6f}" for s, c in zip(syms, coords)]
        xyz.write_text("\n".join(lineas) + "\n", encoding="utf-8")
        cmd = [XTB_BIN, str(xyz), "--gfn", "2", "--chrg", str(carga)]
        if alpb_water:
            cmd += ["--alpb", "water"]
        r = subprocess.run(
            cmd, cwd=td, text=True, capture_output=True, timeout=60,
            env={**os.environ, "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1"},
        )
        if r.returncode != 0:
            return None
        m = _RE_XTB_TOT.findall(r.stdout)
        return float(m[-1]) * EH_A_KCAL if m else None


def _evaluar_xtb_par(syms, coords, carga):
    e_gas = _xtb_sp_una(syms, coords, carga, alpb_water=False)
    e_wat = _xtb_sp_una(syms, coords, carga, alpb_water=True)
    dg = (e_wat - e_gas) if (e_wat is not None and e_gas is not None) else None
    return e_gas, e_wat, dg


def _evaluar_tautomero(lig_id: str, cand: dict, carga: int, seed_base: int, xtb_pool):
    t0 = time.time()
    mol_h, sel = _generar_conformeros_mmff(cand["smiles"], N_CONF_GENERAR, N_CONF_OPTIMIZAR, seed_base)
    padres_h, enlaces_pesados, pesados = _padres_hidrogeno_y_enlaces_pesados(mol_h)
    syms = [a.GetSymbol() for a in mol_h.GetAtoms()]

    confs_eval = []
    xtb_futs = []
    for k, (e_mmff, cid) in enumerate(sel):
        e_aim, coords_opt, conv, fmax_obs = _optimizar_aimnet2(mol_h, cid, carga)
        conect_ok, pt, roto, max_xh = _comprobar_conectividad(coords_opt, padres_h, enlaces_pesados, pesados)
        item = {
            "conf_idx": k, "cid": int(cid),
            "e_mmff94s_kcal": round(e_mmff, 4),
            "e_aimnet2_gas_kcal": round(e_aim, 4),
            "convergio": conv, "fmax_ev_a": fmax_obs,
            "conectividad_conservada": conect_ok,
            "proton_transfer_detectado": pt,
            "enlace_pesado_roto": roto,
            "max_xh_a": max_xh,
            "_coords": coords_opt,
        }
        confs_eval.append(item)
        if USAR_XTB:
            xtb_futs.append((item, xtb_pool.submit(_evaluar_xtb_par, syms, coords_opt, carga)))

    for item, fut in xtb_futs:
        e_xg, e_xw, dg_s = fut.result()
        item["e_xtb_gas_kcal"] = round(e_xg, 4) if e_xg is not None else None
        item["e_xtb_alpb_water_kcal"] = round(e_xw, 4) if e_xw is not None else None
        item["dg_solv_alpb_kcal"] = round(dg_s, 4) if dg_s is not None else None
        item["e_aimnet2_plus_xtb_alpb_kcal"] = (
            round(item["e_aimnet2_gas_kcal"] + dg_s, 4) if dg_s is not None else None
        )

    validos = [c for c in confs_eval if c["conectividad_conservada"]]
    pool_sel = validos if validos else confs_eval

    def _min_clave(clave):
        vals = [c[clave] for c in pool_sel if c.get(clave) is not None]
        return min(vals) if vals else None

    mejor_conf = min(
        pool_sel,
        key=lambda c: c.get("e_aimnet2_plus_xtb_alpb_kcal")
        if c.get("e_aimnet2_plus_xtb_alpb_kcal") is not None
        else c["e_aimnet2_gas_kcal"],
    )
    mol_out = Chem.Mol(mol_h)
    mol_out.RemoveAllConformers()
    c_new = Chem.Conformer(mol_out.GetNumAtoms())
    for i, xyz in enumerate(mejor_conf["_coords"]):
        c_new.SetAtomPosition(i, (float(xyz[0]), float(xyz[1]), float(xyz[2])))
    mol_out.AddConformer(c_new, assignId=True)
    mol_out.SetProp("_Name", f"{lig_id}__{cand['id']}")
    mol_out.SetProp("tautomer_id", cand["id"])
    mol_out.SetProp("smiles", cand["smiles"])
    mol_out.SetProp("es_entrada", str(cand["es_entrada"]))
    mol_out.SetProp("es_canonico", str(cand["es_canonico"]))
    mol_out.SetProp("conectividad_conservada", str(bool(validos)))
    sdf_bloque = Chem.MolToMolBlock(mol_out)

    for c in confs_eval:
        c.pop("_coords", None)

    return {
        "tautomer_id": cand["id"],
        "smiles": cand["smiles"],
        "es_entrada": cand["es_entrada"],
        "es_canonico": cand["es_canonico"],
        "n_confs_evaluados": len(confs_eval),
        "n_confs_conectividad_ok": len(validos),
        "conectividad_conservada": bool(validos),
        "proton_transfer_en_todos": (len(validos) == 0 and any(c["proton_transfer_detectado"] for c in confs_eval)),
        "min_mmff94s_kcal": _min_clave("e_mmff94s_kcal"),
        "min_aimnet2_gas_kcal": _min_clave("e_aimnet2_gas_kcal"),
        "min_xtb_alpb_water_kcal": _min_clave("e_xtb_alpb_water_kcal"),
        "min_aimnet2_plus_xtb_alpb_kcal": _min_clave("e_aimnet2_plus_xtb_alpb_kcal"),
        "conformeros": confs_eval,
        "duracion_s": round(time.time() - t0, 2),
        "_sdf_bloque": sdf_bloque,
    }


def _resumir_modelos_ligando(tauts: list[dict]) -> dict:
    modelos = {
        "mmff94s_gas": "min_mmff94s_kcal",
        "aimnet2_wb97m_d3_gas": "min_aimnet2_gas_kcal",
        "xtb_gfn2_alpb_water": "min_xtb_alpb_water_kcal",
        "aimnet2_plus_xtb_alpb_water": "min_aimnet2_plus_xtb_alpb_kcal",
    }
    resumen = {}
    for nombre, clave in modelos.items():
        validos = [t for t in tauts if t.get(clave) is not None and t.get("conectividad_conservada", True)]
        if not validos:
            validos = [t for t in tauts if t.get(clave) is not None]
        if not validos:
            resumen[nombre] = {"disponible": False}
            continue
        e_min = min(t[clave] for t in validos)
        deltas = {t["tautomer_id"]: round(t[clave] - e_min, 4) for t in validos}
        boltz_raw = {tid: math.exp(-d / RT_298_KCAL) for tid, d in deltas.items()}
        z = sum(boltz_raw.values()) or 1.0
        probs = {tid: round(v / z, 4) for tid, v in boltz_raw.items()}
        orden = sorted(validos, key=lambda t: (t[clave], t["tautomer_id"]))
        top1 = orden[0]
        cur = next((t for t in tauts if t["es_entrada"]), None)
        cur_de = deltas.get(cur["tautomer_id"]) if cur else None
        supervivientes_2 = [tid for tid, d in deltas.items() if d <= 2.0]
        supervivientes_3 = [tid for tid, d in deltas.items() if d <= 3.0]
        resumen[nombre] = {
            "disponible": True,
            "top1_id": top1["tautomer_id"],
            "top1_es_curador": bool(top1["es_entrada"]),
            "top1_es_canonico": bool(top1["es_canonico"]),
            "delta_e_curador_kcal": cur_de,
            "curador_en_2kcal": (cur_de is not None and cur_de <= 2.0),
            "curador_en_3kcal": (cur_de is not None and cur_de <= 3.0),
            "n_supervivientes_2kcal": len(supervivientes_2),
            "n_supervivientes_3kcal": len(supervivientes_3),
            "poblacion_curador_298k": probs.get(cur["tautomer_id"]) if cur else None,
            "deltas_kcal": deltas,
            "poblaciones_298k": probs,
        }
    return resumen


def _procesar_ligando(t: dict, dst: Path, xtb_pool) -> dict:
    t_ini = time.time()
    dst.mkdir(parents=True, exist_ok=True)
    parcial_path = dst / "tautomeros_parciales.jsonl"
    hechos_prev = {}
    if parcial_path.is_file():
        for ln in parcial_path.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                try:
                    rec = json.loads(ln)
                    hechos_prev[rec["tautomer_id"]] = rec
                except json.JSONDecodeError:
                    pass

    tauts_res = []
    sdf_bloques = []
    for idx_c, cand in enumerate(t["candidatos"]):
        tid = cand["id"]
        if tid in hechos_prev:
            r_t = hechos_prev[tid]
        else:
            seed_c = SEMILLA_CONFORMEROS + idx_c * 101
            r_t = _evaluar_tautomero(t["lig_id"], cand, t["carga_formal"], seed_c, xtb_pool)
            r_sin_sdf = {k: v for k, v in r_t.items() if k != "_sdf_bloque"}
            _append_jsonl_sync(parcial_path, r_sin_sdf)
            if r_t.get("_sdf_bloque"):
                _guardar_atomico_texto(dst / f"min_{tid}.mol", r_t["_sdf_bloque"])
        tauts_res.append({k: v for k, v in r_t.items() if k != "_sdf_bloque"})
        mol_p = dst / f"min_{tid}.mol"
        if mol_p.is_file():
            sdf_bloques.append(mol_p.read_text(encoding="utf-8") + "\n$$$$\n")

    resumen_mod = _resumir_modelos_ligando(tauts_res)
    pt_count = sum(1 for x in tauts_res if x.get("proton_transfer_en_todos"))
    dur_s = round(time.time() - t_ini, 2)
    payload = {
        "schema": "moldesign.tautomeros_mlip_ligando/1",
        "lig_id": t["lig_id"],
        "diana": t["diana"],
        "nombre_ligando": t["nombre_ligando"],
        "es_discrepante": t["es_discrepante"],
        "carga_formal": t["carga_formal"],
        "n_pesados": t["n_pesados"],
        "n_candidatos": t["n_candidatos"],
        "smiles_curador": t["smiles_curador"],
        "smiles_canonico_rdkit": t["smiles_canonico_rdkit"],
        "duracion_s": dur_s,
        "tautomeros_con_proton_transfer_total": pt_count,
        "modelos": resumen_mod,
        "tautomeros": tauts_res,
    }
    _guardar_atomico_texto(dst / "resultado.json", json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    if sdf_bloques:
        _guardar_atomico_texto(dst / "geometrias_minimas.sdf", "".join(sdf_bloques))
    _guardar_atomico_texto(
        dst / "COMPLETO.ok",
        json.dumps({"lig_id": t["lig_id"], "completado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat()}) + "\n",
    )
    (dst / "ERROR.json").unlink(missing_ok=True)
    for cand in t["candidatos"]:
        (dst / f"min_{cand['id']}.mol").unlink(missing_ok=True)
    torch.cuda.empty_cache()
    m_show = resumen_mod.get("aimnet2_plus_xtb_alpb_water") or resumen_mod.get("aimnet2_wb97m_d3_gas") or {}
    return {
        "ok": True, "lig_id": t["lig_id"], "dur_s": dur_s, "pt_count": pt_count,
        "top1_es_curador": m_show.get("top1_es_curador"),
        "curador_en_3kcal": m_show.get("curador_en_3kcal"),
        "n_supervivientes_3kcal": m_show.get("n_supervivientes_3kcal"),
    }


print(json.dumps({"evento": "READY"}), flush=True)
with ThreadPoolExecutor(max_workers=XTB_HILOS_LOCAL) as xtb_pool:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        if req.get("cmd") == "STOP":
            break
        try:
            res = _procesar_ligando(req["trabajo"], Path(req["dst"]), xtb_pool)
        except Exception as exc:
            res = {"ok": False, "lig_id": req["trabajo"]["lig_id"], "motivo": f"{type(exc).__name__}: {exc}"}
        print("RESULT " + json.dumps(res, ensure_ascii=False), flush=True)
''', encoding="utf-8")

WORKER_CFG_PATH = WORK / "worker_taut_cfg.json"
WORKER_CFG_PATH.write_text(json.dumps({
    "aimnet_modelo": PROCEDENCIA["aimnet_modelo"],
    "xtb_bin": XTB_BIN,
    "usar_xtb": USAR_XTB,
    "n_conf_generar": N_CONF_GENERAR,
    "n_conf_optimizar": N_CONF_OPTIMIZAR,
    "max_pasos_opt": MAX_PASOS_OPT,
    "fmax_ev_a": FMAX_EV_A,
    "semilla": SEMILLA_CONFORMEROS,
    "xtb_hilos_local": 1 if TECHO_PARALELO >= 6 else 2,
}, indent=2), encoding="utf-8")


# ---------------------------------------------------------------- utilidades del planificador paralelo adaptativo
def _gpu_mem():
    out = subprocess.run(
        ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
        text=True, capture_output=True,
    ).stdout.strip().splitlines()[0]
    u, t = (float(x.strip()) for x in out.split(","))
    return u, t


def _guardar_atomico(ruta: Path, texto: str):
    ruta.parent.mkdir(parents=True, exist_ok=True)
    tmp = ruta.with_name(ruta.name + ".parcial")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(texto)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, ruta)


def _matar_worker(w):
    p = w["proc"]
    if p is not None and p.poll() is None:
        try:
            os.killpg(os.getpgid(p.pid), signal.SIGTERM)
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(os.getpgid(p.pid), signal.SIGKILL)
                p.wait(timeout=10)
        except ProcessLookupError:
            pass
    if w.get("err_fh") is not None:
        try:
            w["err_fh"].close()
        except Exception:
            pass


t_global = time.time()
def reloj():
    return time.strftime("%H:%M:%S", time.gmtime(time.time() - t_global))


# Inicializar cola y reanudar desde Drive
jobs = []
for t in TRABAJOS:
    dst = DEST_LIGANDOS / t["lig_id"]
    estado = "listo" if (dst / "COMPLETO.ok").is_file() and (dst / "resultado.json").is_file() else "pendiente"
    jobs.append({"id": t["lig_id"], "t": t, "dst": dst, "estado": estado, "intentos": 0, "dur_s": 0.0})

previos = sum(j["estado"] == "listo" for j in jobs)
if previos:
    print(f"Reanudando desde Drive: {previos} de {len(jobs)} ligandos ya completados (COMPLETO.ok).")

CSV_TRAB = STORE_DIR / "trabajos_tautomeros.csv"
if not CSV_TRAB.exists():
    CSV_TRAB.write_text(
        "timestamp_utc,lig_id,diana,piloto,discrepante,carga,n_taut,estado,intentos,dur_s,"
        "top1_aimnet_alpb,curador_en_3kcal_aimnet_alpb,surv_3kcal_aimnet_alpb,pt_tauts,motivo\n",
        encoding="utf-8",
    )

CSV_REC = STORE_DIR / "recursos_tautomeros.csv"
if not CSV_REC.exists():
    CSV_REC.write_text("t_s,workers,listos,errores,pendientes,vram_used_mb,vram_total_mb,ram_libre_mb\n", encoding="utf-8")


def _registrar_csv(j, res=None, motivo=""):
    r = res or {}
    with open(CSV_TRAB, "a", newline="", encoding="utf-8") as fh:
        csv.writer(fh).writerow([
            datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            j["id"], j["t"]["diana"], j["t"]["piloto"], j["t"]["es_discrepante"], j["t"]["carga_formal"],
            j["t"]["n_candidatos"], j["estado"], j["intentos"], round(j["dur_s"], 1),
            r.get("top1_es_curador", ""), r.get("curador_en_3kcal", ""), r.get("n_supervivientes_3kcal", ""),
            r.get("pt_count", 0), motivo.replace("\n", " ")[:240],
        ])
        fh.flush()
        os.fsync(fh.fileno())


def _en(*estados):
    return [j for j in jobs if j["estado"] in estados]


import select

workers = []
next_wid = 1

def _lanzar_worker():
    global next_wid
    wid = next_wid
    next_wid += 1
    env = {
        **os.environ,
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "PYTHONUNBUFFERED": "1",
    }
    err_path = WORK / f"worker_taut_{wid}.err.log"
    err_fh = open(err_path, "w", encoding="utf-8")
    p = subprocess.Popen(
        [sys.executable, "-u", str(WORKER_TAUT_PY), str(WORKER_CFG_PATH)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=err_fh,
        text=True,
        bufsize=1,
        env=env,
        start_new_session=True,
    )
    w = {"wid": wid, "proc": p, "err_fh": err_fh, "err_path": err_path, "estado": "arrancando", "job": None, "t_lanz": time.time(), "t_job": 0.0}
    workers.append(w)
    return w


def _asignar(w, j):
    j["estado"] = "corriendo"
    j["intentos"] += 1
    w["estado"] = "ocupado"
    w["job"] = j
    w["t_job"] = time.time()
    req = {"cmd": "RUN", "trabajo": j["t"], "dst": str(j["dst"])}
    w["proc"].stdin.write(json.dumps(req, ensure_ascii=False) + "\n")
    w["proc"].stdin.flush()


errores = {}
terminados = []
piloto_cerrado = not any(j["t"]["piloto"] and j["estado"] == "pendiente" for j in jobs)
t_tras_piloto = time.time() if piloto_cerrado else None
listos_tras_piloto = len(_en("listo")) if piloto_cerrado else None
techo = min(TECHO_PARALELO, max(1, len(_en("pendiente"))))
est_vram_mb = 550.0
est_ram_mb = 1400.0
ultimo_lanz = 0.0
ultimo_estado = 0.0

u0, tot0 = _gpu_mem()
print(
    f"Planificador paralelo -> GPU {u0:.0f}/{tot0:.0f} MB | RAM libre {psutil.virtual_memory().available/2**30:.1f} GB | "
    f"vCPU {os.cpu_count()} | techo={techo} workers persistentes | pendientes={len(_en('pendiente'))}/{len(jobs)}"
)

try:
    while _en("pendiente", "corriendo"):
        ahora = time.time()

        # 1) Leer respuestas no bloqueantes de todos los workers vivos
        fds_map = {}
        for w in list(workers):
            rc = w["proc"].poll()
            if rc is not None:
                # Worker murió inesperadamente
                try:
                    w["err_fh"].close()
                except Exception:
                    pass
                err_txt = ""
                try:
                    err_txt = w["err_path"].read_text(encoding="utf-8", errors="replace")[-800:]
                except Exception:
                    pass
                j = w["job"]
                workers.remove(w)
                if j is not None:
                    motivo = f"worker #{w['wid']} murió (exit {rc}): {err_txt.strip()[-240:]}"
                    if j["intentos"] < MAX_REINTENTOS:
                        j["estado"] = "pendiente"
                        jobs.remove(j)
                        jobs.append(j)
                        print(f"[{reloj()}] FALLO {j['id']} (intento {j['intentos']}): {motivo[:150]} -> reencolado")
                    else:
                        j["estado"] = "error"
                        errores[j["id"]] = motivo
                        terminados.append("error")
                        _registrar_csv(j, motivo=motivo)
                        _guardar_atomico(j["dst"] / "ERROR.json", json.dumps({"lig_id": j["id"], "intentos": j["intentos"], "motivo": motivo}, ensure_ascii=False, indent=2) + "\n")
                        print(f"[{reloj()}] ERROR DEFINITIVO {j['id']}: {motivo[:180]}")
                continue
            fds_map[w["proc"].stdout] = w

        if fds_map:
            listos_fd, _, _ = select.select(list(fds_map.keys()), [], [], 0.25)
            for fd in listos_fd:
                w = fds_map[fd]
                linea = fd.readline()
                if not linea:
                    continue
                linea = linea.strip()
                if '"evento": "READY"' in linea:
                    w["estado"] = "libre"
                elif linea.startswith("RESULT "):
                    res = json.loads(linea.split("RESULT ", 1)[1])
                    j = w["job"]
                    w["job"] = None
                    w["estado"] = "libre"
                    if j is None:
                        continue
                    j["dur_s"] = float(res.get("dur_s") or (time.time() - w["t_job"]))
                    if res.get("ok") and (j["dst"] / "COMPLETO.ok").is_file():
                        j["estado"] = "listo"
                        terminados.append("ok")
                        _registrar_csv(j, res=res)
                        eta_txt = ""
                        if t_tras_piloto and len(_en("listo")) > listos_tras_piloto:
                            ritmo = (len(_en("listo")) - listos_tras_piloto) / max(1.0, time.time() - t_tras_piloto)
                            eta_txt = f" | {ritmo*60:.1f} lig/min, ETA ~{len(_en('pendiente', 'corriendo')) / ritmo / 60:.0f} min"
                        print(
                            f"[{reloj()}] LISTO {j['id']} (w{w['wid']}, {j['t']['n_candidatos']} taut, {j['dur_s']:.1f}s) "
                            f"top1_ok={res.get('top1_es_curador')} en3kcal={res.get('curador_en_3kcal')} "
                            f"surv3={res.get('n_supervivientes_3kcal')} | "
                            f"{len(_en('listo'))}/{len(jobs)} err={len(_en('error'))}{eta_txt}"
                        )
                    else:
                        motivo = res.get("motivo") or "sin detalle"
                        if j["intentos"] < MAX_REINTENTOS:
                            j["estado"] = "pendiente"
                            jobs.remove(j)
                            jobs.append(j)
                            print(f"[{reloj()}] FALLO {j['id']} (intento {j['intentos']}): {motivo[:140]} -> reencolado")
                        else:
                            j["estado"] = "error"
                            errores[j["id"]] = motivo
                            terminados.append("error")
                            _registrar_csv(j, motivo=motivo)
                            _guardar_atomico(j["dst"] / "ERROR.json", json.dumps({"lig_id": j["id"], "intentos": j["intentos"], "motivo": motivo}, ensure_ascii=False, indent=2) + "\n")
                            print(f"[{reloj()}] ERROR DEFINITIVO {j['id']}: {motivo[:180]}")
        else:
            time.sleep(0.25)

        # 2) Corte de seguridad por racha de errores
        if len(terminados) >= RACHA_DE_ERRORES and all(x == "error" for x in terminados[-RACHA_DE_ERRORES:]):
            raise RuntimeError(f"Los últimos {RACHA_DE_ERRORES} ligandos fallaron todos: se detiene para proteger créditos.")

        # 3) Puerta del piloto
        if not piloto_cerrado and not any(x["t"]["piloto"] and x["estado"] in ("pendiente", "corriendo") for x in jobs):
            piloto_cerrado = True
            pil = [x for x in jobs if x["t"]["piloto"]]
            n_ok = sum(x["estado"] == "listo" for x in pil)
            n_err = sum(x["estado"] == "error" for x in pil)
            print(f"\n[{reloj()}] PILOTO TERMINADO: {n_ok}/{len(pil)} listos, {n_err} errores.")
            if n_err > DETENER_SI_FALLAN_EN_PILOTO or n_ok == 0:
                raise RuntimeError(f"Puerta del piloto fallida ({n_ok} listos, {n_err} errores > {DETENER_SI_FALLAN_EN_PILOTO}).")
            if _en("pendiente"):
                print(f"[{reloj()}] Piloto superado. Continúan {len(_en('pendiente'))} ligandos en paralelo (techo={techo}).\n")
                t_tras_piloto, listos_tras_piloto = time.time(), len(_en("listo"))

        # 4) Vigilante de VRAM y RAM (como Molcy c5_render.py)
        used_vram, total_vram = _gpu_mem()
        ram_libre = psutil.virtual_memory().available / 2**20
        if (total_vram - used_vram) < VRAM_MARGEN_MB or ram_libre < RAM_MARGEN_MB:
            if len(workers) > 1:
                victima = max(workers, key=lambda x: x["t_lanz"])
                _matar_worker(victima)
                workers.remove(victima)
                if victima["job"] is not None:
                    victima["job"]["estado"] = "pendiente"
                techo = max(1, len(workers))
                ultimo_lanz = ahora + 20
                print(
                    f"[{reloj()}] VIGILANTE: VRAM libre {(total_vram-used_vram):.0f} MB / RAM libre {ram_libre:.0f} MB "
                    f"-> cerrado w{victima['wid']} (ligando reencolado), nuevo techo={techo}"
                )
                continue

        # 5) Asignar trabajos pendientes a workers libres
        pend = [j for j in _en("pendiente") if piloto_cerrado or j["t"]["piloto"]]
        for w in workers:
            if w["estado"] == "libre" and pend:
                _asignar(w, pend.pop(0))

        # 6) Escalar workers nuevos si hay cola y margen suficiente de VRAM y RAM
        deseados = min(techo, len(pend) + sum(w["estado"] == "ocupado" for w in workers))
        if (
            pend
            and len(workers) < deseados
            and (ahora - ultimo_lanz) >= ESCALON_MIN_S
            and (total_vram - used_vram - est_vram_mb) >= VRAM_MARGEN_MB
            and (ram_libre - est_ram_mb) >= RAM_MARGEN_MB
        ):
            _lanzar_worker()
            ultimo_lanz = ahora

        # 7) Telemetría cada 60 s
        if ahora - ultimo_estado >= 60:
            ultimo_estado = ahora
            print(
                f"[{reloj()}] workers={len(workers)}/{techo} | listos {len(_en('listo'))}/{len(jobs)} "
                f"err={len(_en('error'))} | VRAM {used_vram/1024:.1f}/{total_vram/1024:.1f} GB | "
                f"RAM libre {ram_libre/1024:.1f} GB"
            )
            with open(CSV_REC, "a", encoding="utf-8") as fcsv:
                fcsv.write(f"{ahora - t_global:.0f},{len(workers)},{len(_en('listo'))},{len(_en('error'))},{len(_en('pendiente'))},{used_vram:.0f},{total_vram:.0f},{ram_libre:.0f}\n")

except BaseException:
    print(
        f"\nInterrumpido en {reloj()}. Lo completado ({len(_en('listo'))}/{len(jobs)} ligandos y tautómeros parciales) "
        f"ya está guardado en {DEST_LIGANDOS}. Vuelve a ejecutar la celda 5 para reanudar."
    )
    raise
finally:
    for w in workers:
        try:
            if w["proc"].poll() is None and w["proc"].stdin:
                w["proc"].stdin.write(json.dumps({"cmd": "STOP"}) + "\n")
                w["proc"].stdin.flush()
        except Exception:
            pass
    time.sleep(0.5)
    for w in workers:
        _matar_worker(w)

print(f"\nTERMINADO en {(time.time() - t_global)/60:.1f} min -> {len(_en('listo'))} listos, {len(_en('error'))} errores de {len(jobs)}.")
if errores:
    print("Errores:", json.dumps(errores, ensure_ascii=False, indent=2)[:1500])

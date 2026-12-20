#@title 3. Instalar AIMNet2 (GPU), RDKit, ASE y xTB (binario aislado vía micromamba) + verificación
INSTALAR_XTB = True  #@param {type:"boolean"}
AIMNET_MODELO = "aimnet2"  #@param ["aimnet2", "aimnet2_wb97m"]

import datetime, json, os, shutil, subprocess, sys
from pathlib import Path

def _pip_install(*paquetes):
    cmd = [sys.executable, "-m", "pip", "install", "-q", *paquetes]
    print("Instalando:", " ".join(paquetes))
    subprocess.run(cmd, check=True)

# 1) RDKit + ASE + AIMNet2 + psutil (usa el PyTorch CUDA ya presente en Colab)
try:
    import rdkit, ase, aimnet, psutil  # noqa: F401
    print("RDKit, ASE, AIMNet2 y psutil ya disponibles.")
except ImportError:
    _pip_install("rdkit", "ase", "aimnet[ase]", "psutil")

import torch
import rdkit
import ase
import psutil
from aimnet.calculators import AIMNet2Calculator

assert torch.cuda.is_available(), "PyTorch no detecta CUDA. Verifica el runtime GPU de Colab."
DEVICE = "cuda"

# 2) xTB GFN2-ALPB(water) aislado en /content/xtb_env (nunca altera el Python de Colab)
XTB_BIN = None
if INSTALAR_XTB:
    XTB_ENV = Path("/content/xtb_env")
    MM_BIN = Path("/content/micromamba_bin/micromamba")
    xtb_cand = XTB_ENV / "bin" / "xtb"
    if not xtb_cand.is_file():
        if not MM_BIN.is_file():
            MM_BIN.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                f"curl -Ls https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xvj -C {MM_BIN.parent} --strip-components=1 bin/micromamba",
                shell=True, check=True,
            )
            os.chmod(MM_BIN, 0o755)
        print("Instalando xTB (conda-forge) en entorno aislado /content/xtb_env...")
        subprocess.run(
            [str(MM_BIN), "create", "-y", "-q", "-p", str(XTB_ENV), "-c", "conda-forge", "xtb"],
            check=True,
        )
    assert xtb_cand.is_file(), f"No se encontró xtb en {xtb_cand}"
    XTB_BIN = str(xtb_cand)
    r_xtb = subprocess.run([XTB_BIN, "--version"], text=True, capture_output=True)
    xtb_ver = next((l.strip() for l in (r_xtb.stdout + "\n" + r_xtb.stderr).splitlines() if "xtb version" in l.lower()), "xtb-ok")
    print("xTB listo:", XTB_BIN, "|", xtb_ver)
else:
    xtb_ver = "deshabilitado"

# 3) Sonda real en GPU: molécula neutra (H2O) + anión cargado (acetato, q=-1)
print(f"Cargando {AIMNET_MODELO} en GPU ({torch.cuda.get_device_name(0)})...")
try:
    AIMNET_BASE = AIMNet2Calculator(AIMNET_MODELO)
except Exception:
    if AIMNET_MODELO != "aimnet2":
        AIMNET_BASE = AIMNet2Calculator("aimnet2")
        AIMNET_MODELO = "aimnet2"
    else:
        raise

# Prueba con agua neutra y acetato (-1) para verificar cargas formales en GPU
res_h2o = AIMNET_BASE({
    "coord": [[0.0, 0.0, 0.119], [0.0, 0.763, -0.477], [0.0, -0.763, -0.477]],
    "numbers": [8, 1, 1],
    "charge": 0.0,
}, forces=True)
e_h2o = float(res_h2o["energy"].item() if hasattr(res_h2o["energy"], "item") else res_h2o["energy"])

# Acetato CH3COO- (carga -1)
from rdkit import Chem
from rdkit.Chem import AllChem
_ac = Chem.AddHs(Chem.MolFromSmiles("CC(=O)[O-]"))
AllChem.EmbedMolecule(_ac, AllChem.ETKDGv3())
AllChem.MMFFOptimizeMolecule(_ac)
_conf = _ac.GetConformer()
_coords = [[_conf.GetAtomPosition(i).x, _conf.GetAtomPosition(i).y, _conf.GetAtomPosition(i).z] for i in range(_ac.GetNumAtoms())]
_nums = [a.GetAtomicNum() for a in _ac.GetAtoms()]
res_ac = AIMNET_BASE({"coord": _coords, "numbers": _nums, "charge": -1.0}, forces=True)
e_ac = float(res_ac["energy"].item() if hasattr(res_ac["energy"], "item") else res_ac["energy"])
print(f"Sonda AIMNet2 GPU OK -> H2O={e_h2o:.4f} eV | CH3COO-(q=-1)={e_ac:.4f} eV")

# Sonda xTB ALPB(water) sobre acetato (-1)
if XTB_BIN:
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        xyz_p = Path(td) / "ac.xyz"
        syms = [a.GetSymbol() for a in _ac.GetAtoms()]
        lines = [str(len(syms)), "acetate"] + [f"{s} {c[0]:.6f} {c[1]:.6f} {c[2]:.6f}" for s, c in zip(syms, _coords)]
        xyz_p.write_text("\n".join(lines) + "\n", encoding="utf-8")
        rx = subprocess.run(
            [XTB_BIN, str(xyz_p), "--gfn", "2", "--alpb", "water", "--chrg", "-1"],
            cwd=td, text=True, capture_output=True,
            env={**os.environ, "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1"},
        )
        assert rx.returncode == 0 and "TOTAL ENERGY" in rx.stdout, f"Sonda xTB falló:\n{(rx.stdout+rx.stderr)[-1000:]}"
        tot_line = [l for l in rx.stdout.splitlines() if "TOTAL ENERGY" in l][-1].strip()
        print("Sonda xTB GFN2-ALPB(water) OK ->", tot_line)

import importlib.metadata as _im
def _ver(pkg):
    try:
        return _im.version(pkg)
    except Exception:
        return "desconocida"

PROCEDENCIA = {
    "registrado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "gpu": GPU_INFO,
    "torch_gpu_name": torch.cuda.get_device_name(0),
    "torch_version": torch.__version__,
    "cuda_version": torch.version.cuda,
    "rdkit_version": rdkit.__version__,
    "ase_version": ase.__version__,
    "aimnet_version": _ver("aimnet"),
    "aimnet_modelo": AIMNET_MODELO,
    "xtb_bin": XTB_BIN,
    "xtb_version": xtb_ver,
    "sonda_h2o_ev": e_h2o,
    "sonda_acetato_ev": e_ac,
}
tmp_proc = STORE_DIR / "procedencia_entorno.json.parcial"
tmp_proc.write_text(json.dumps(PROCEDENCIA, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
os.replace(tmp_proc, STORE_DIR / "procedencia_entorno.json")
print("Procedencia sellada en", STORE_DIR / "procedencia_entorno.json")

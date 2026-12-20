#@title 3. Instalar OpenFE + OpenMM CUDA en entorno aislado (micromamba, sin reiniciar kernel) + sonda GPU PME/AM1-BCC
CUDA_RANGE = "cuda-version>=12.0,<13.0"  #@param {type:"string"}

import datetime, json, os, subprocess, time
from pathlib import Path

MM_BIN = Path("/content/micromamba_bin/micromamba")
OPENFE_ENV = Path("/content/openfe_env")
OPENFE_PY = OPENFE_ENV / "bin" / "python"

if not OPENFE_PY.is_file():
    if not MM_BIN.is_file():
        MM_BIN.parent.mkdir(parents=True, exist_ok=True)
        print("Descargando micromamba...")
        subprocess.run(
            f"curl -Ls https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xvj -C {MM_BIN.parent} --strip-components=1 bin/micromamba",
            shell=True, check=True,
        )
        os.chmod(MM_BIN, 0o755)

    print("Creando entorno aislado /content/openfe_env desde conda-forge (~5–8 min la primera vez)...")
    env_mm = {**os.environ, "MAMBA_ROOT_PREFIX": "/content/mamba_root"}
    cmd = [
        str(MM_BIN), "create", "-y", "-p", str(OPENFE_ENV),
        "-c", "conda-forge", "--override-channels",
        "python=3.11", "openfe>=1.10", "openmm>=8.1", "ambertools", CUDA_RANGE, "pyyaml", "matplotlib-base",
    ]
    r = subprocess.run(cmd, env=env_mm)
    if r.returncode != 0:
        raise RuntimeError(f"Falló la instalación de OpenFE con micromamba (exit {r.returncode}).")
else:
    print("Reutilizando entorno aislado ya instalado en", OPENFE_ENV)
    if not (OPENFE_ENV / "bin" / "antechamber").is_file():
        print("Completando ambertools en entorno existente...")
        env_mm = {**os.environ, "MAMBA_ROOT_PREFIX": "/content/mamba_root"}
        subprocess.run(
            [str(MM_BIN), "install", "-y", "-p", str(OPENFE_ENV), "-c", "conda-forge", "--override-channels", "ambertools"],
            env=env_mm, check=True,
        )

assert OPENFE_PY.is_file(), f"No existe {OPENFE_PY}"

# Sonda real de OpenFE + OpenMM CUDA PME + AmberTools AM1-BCC + preservación de cargas preasignadas en SDF
SONDA_PY = r'''
import json, shutil, tempfile
from pathlib import Path
import openfe, gufe, openmm, rdkit, yaml
from openmm import unit as omm_unit
from openfe.protocols.openmm_rfe import RelativeHybridTopologyProtocol

# 1) Probar ejecución real en CUDA con NonbondedForce PME + caja periódica (verifica kernels FFT/PTX)
plat = openmm.Platform.getPlatformByName("CUDA")
sys_test = openmm.System()
box_nm = 3.0
sys_test.setDefaultPeriodicBoxVectors(
    openmm.Vec3(box_nm, 0, 0) * omm_unit.nanometer,
    openmm.Vec3(0, box_nm, 0) * omm_unit.nanometer,
    openmm.Vec3(0, 0, box_nm) * omm_unit.nanometer,
)
nb = openmm.NonbondedForce()
nb.setNonbondedMethod(openmm.NonbondedForce.PME)
nb.setCutoffDistance(0.9 * omm_unit.nanometer)
positions = []
for i in range(16):
    sys_test.addParticle(16.0)
    nb.addParticle(0.1 if i % 2 == 0 else -0.1, 0.3, 0.5)
    positions.append(openmm.Vec3(0.5 + 0.4 * (i % 4), 0.5 + 0.4 * (i // 4), 1.5))
sys_test.addForce(nb)
integ = openmm.LangevinMiddleIntegrator(300 * omm_unit.kelvin, 1.0 / omm_unit.picosecond, 0.002 * omm_unit.picosecond)
ctx = openmm.Context(sys_test, integ, plat)
ctx.setPositions(positions * omm_unit.nanometer)
integ.step(20)
e_kj = ctx.getState(getEnergy=True).getPotentialEnergy().value_in_unit(omm_unit.kilojoule_per_mole)
del ctx

# 2) Verificar configuración de RelativeHybridTopologyProtocol (idéntica a la del worker)
from openff.units import unit as off_unit
_solv = openfe.SolventComponent(positive_ion="Na+", negative_ion="Cl-", neutralize=True, ion_concentration=0.15 * off_unit.molar)
st = RelativeHybridTopologyProtocol.default_settings()
st.protocol_repeats = 1
st.simulation_settings.equilibration_length = 0.5 * off_unit.nanosecond
st.simulation_settings.production_length = 2.0 * off_unit.nanosecond
st.simulation_settings.n_replicas = 11
if hasattr(st, "lambda_settings") and hasattr(st.lambda_settings, "lambda_windows"):
    st.lambda_settings.lambda_windows = 11
if hasattr(st, "output_settings") and hasattr(st.output_settings, "checkpoint_interval"):
    st.output_settings.checkpoint_interval = 250.0 * off_unit.picosecond
if hasattr(st.simulation_settings, "real_time_analysis_interval"):
    st.simulation_settings.real_time_analysis_interval = 250.0 * off_unit.picosecond
st.engine_settings.compute_platform = "CUDA"
_proto_test = RelativeHybridTopologyProtocol(settings=st)

# 3) Verificar AmberTools (antechamber/sqm) y preservación de cargas AM1-BCC al guardar/leer SDF
from openff.toolkit.topology import Molecule
from openff.toolkit.utils.toolkits import AmberToolsToolkitWrapper
assert shutil.which("antechamber"), "antechamber no está en PATH"
assert AmberToolsToolkitWrapper.is_available(), "AmberToolsToolkitWrapper no está disponible"
_m = Molecule.from_smiles("CCO")
_m.generate_conformers(n_conformers=1)
_m.assign_partial_charges("am1bcc")

precarga_ok = False
with tempfile.TemporaryDirectory() as td:
    p_sdf = Path(td) / "cco_charged.sdf"
    _m.to_file(str(p_sdf), file_format="sdf")
    _smc = openfe.SmallMoleculeComponent.from_sdf_file(str(p_sdf))
    _q = _smc.to_openff().partial_charges
    precarga_ok = (_q is not None and len(_q) == _m.n_atoms)

try:
    import netCDF4  # noqa: F401
    netcdf4_ok = True
except Exception:
    netcdf4_ok = False

info = {
    "openfe": getattr(openfe, "__version__", "?"),
    "gufe": getattr(gufe, "__version__", "?"),
    "openmm": openmm.__version__,
    "rdkit": rdkit.__version__,
    "ambertools_ok": True,
    "antechamber": shutil.which("antechamber"),
    "precarga_am1bcc_sdf_ok": precarga_ok,
    "netcdf4_ok": netcdf4_ok,
    "cuda_platform_ok": True,
    "cuda_pme_ok": True,
    "sonda_energia_kj": round(float(e_kj), 4),
    "protocol_production_length": str(st.simulation_settings.production_length),
    "protocol_equilibration_length": str(st.simulation_settings.equilibration_length),
    "protocol_n_replicas": int(st.simulation_settings.n_replicas),
    "protocol_repeats": int(st.protocol_repeats),
}
print("SONDA_OPENFE_OK " + json.dumps(info))
'''

OPENFE_SUB_ENV = {
    **os.environ,
    "PATH": f"{OPENFE_ENV / 'bin'}:{os.environ.get('PATH', '')}",
    "CONDA_PREFIX": str(OPENFE_ENV),
    "AMBERHOME": str(OPENFE_ENV),
    "MPLBACKEND": "Agg",
}
r = subprocess.run([str(OPENFE_PY), "-c", SONDA_PY], env=OPENFE_SUB_ENV, text=True, capture_output=True)
if r.returncode != 0 or "SONDA_OPENFE_OK " not in r.stdout:
    salida_err = (r.stdout + "\n" + r.stderr)[-2500:]
    raise RuntimeError(f"Sonda OpenFE/OpenMM CUDA falló:\n{salida_err}")

linea_ok = [l for l in r.stdout.splitlines() if l.startswith("SONDA_OPENFE_OK ")][-1]
sonda = json.loads(linea_ok.split("SONDA_OPENFE_OK ", 1)[1])

PROCEDENCIA_OPENFE = {
    "registrado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "gpu": GPU_INFO,
    "vcpus": os.cpu_count(),
    "openfe_python": str(OPENFE_PY),
    **sonda,
}
for intento in range(5):
    try:
        tmp_p = STORE_DIR / "procedencia_openfe.json.parcial"
        tmp_p.write_text(json.dumps(PROCEDENCIA_OPENFE, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp_p, STORE_DIR / "procedencia_openfe.json")
        break
    except OSError:
        if intento == 4:
            raise
        time.sleep(2 ** intento)

print("OpenFE + OpenMM CUDA PME + AmberTools verificados:")
print(json.dumps(PROCEDENCIA_OPENFE, indent=2, ensure_ascii=False))
if "T4" in GPU_INFO:
    print("\nAVISO GPU T4: el protocolo validacion_2ns en T4 es ~3x más lento que en A100; se usará modo secuencial (1 leg a la vez) para evitar timeouts.")
elif "L4" in GPU_INFO:
    print("\nGPU L4 detectada: en modo auto_gpu correrá 1 leg a la vez (~10–15 min solvent, ~25–35 min complex).")
elif "A100" in GPU_INFO or "H100" in GPU_INFO:
    print("\nGPU A100/H100 detectada: óptimo para completar el ciclo de 32 legs en ~5–7 horas (~4–7 min solvent, ~14–22 min complex).")

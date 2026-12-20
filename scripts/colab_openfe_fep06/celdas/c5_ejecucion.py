#@title 5. Ejecución RESILIENTE OpenFE/OpenMM CUDA con guardado atómico por leg en Drive (sin caídas en corridas de 8 h)
MODO_CONCURRENCIA = "auto_gpu"  #@param ["auto_gpu", "secuencial_1", "manual"]
TECHO_GLOBAL = 2  #@param {type:"slider", min:1, max:4, step:1}
TECHO_SOLVENT = 2  #@param {type:"slider", min:1, max:4, step:1}
TECHO_COMPLEX = 1  #@param {type:"slider", min:1, max:2, step:1}
CONTINUAR_SI_FALLA_UN_LEG = True  #@param {type:"boolean"}
MAX_REINTENTOS = 2  #@param {type:"slider", min:1, max:3, step:1}
TIMEOUT_SOLVENT_MIN = 120  #@param {type:"integer"}
TIMEOUT_COMPLEX_MIN = 240  #@param {type:"integer"}
PRORROGA_SI_AVANZA_MIN = 60  #@param {type:"integer"}
STALL_TIMEOUT_MIN = 45  #@param {type:"integer"}
VRAM_MARGEN_MB = 2048  #@param {type:"integer"}
RAM_MARGEN_MB = 1536  #@param {type:"integer"}
DISCO_MARGEN_GB = 10  #@param {type:"integer"}
ESCALON_MIN_S = 15  #@param {type:"integer"}
GUARDAR_TRAYECTORIAS_NC = False  #@param {type:"boolean"}

# Diseño resiliente para sesiones largas desatendidas (8+ h):
# 1. Concurrencia inteligente (`auto_gpu`):
#    - OpenMM CUDA sobre un complejo (~35k átomos) ya satura 85–95% de una GPU; mezclar 2 complex + 2 solvent
#      multiplicó x4 el tiempo por leg el 29/11 y provocó timeouts en solvent.
#    - En A100/H100 (>=36 GB VRAM y >=4 vCPU): corre 1 complex en exclusiva o hasta 2 solvent en paralelo, sin mezclarlos.
#    - En L4/T4 o <4 vCPU: corre estrictamente 1 leg a la vez (máxima velocidad por leg, guarda COMPLETO.ok cada 10–35 min).
# 2. Nunca pierde 8 horas por un fallo aislado:
#    - Si un leg falla por inestabilidad numérica (NaN/OpenMM), reintenta una vez con minimización reforzada (10 000 pasos)
#      y lo declara honestamente en resultado.json ("reintento_estabilizado": true).
#    - Si falla por CUDA OOM, baja el techo a 1 automáticamente y reintenta.
#    - Si tras MAX_REINTENTOS un leg sigue fallando, guarda ERROR.json + worker.log en Drive y PASA AL SIGUIENTE LEG.
#    - Sólo aborta de inmediato si hay un fallo sistémico de entorno (0 éxitos en toda la corrida y >=4 crashes rápidos <3 min).
# 3. Cero deadlocks y tolerancia a cortes de Drive FUSE:
#    - Cuando activos == 0, siempre lanza el siguiente leg si hay >=5 GB de disco libre.
#    - Todo guardado a Drive se respalda primero en local y reintenta 5 veces ante OSError de FUSE; si Drive falla
#      momentáneamente, se reintenta sincronizar en el bucle sin detener la GPU.
# 4. Visibilidad real de progreso:
#    - El worker imprime un latido cada 90 s con tamaño de simulation.nc e iteración actual de OpenMM.
#    - Si un leg llega al timeout pero sigue avanzando en disco/GPU, recibe una prórroga automática de +60 min.

import csv, datetime, json, math, os, shutil, signal, statistics, subprocess, time
from collections import defaultdict
from pathlib import Path
import psutil

DEST_TRABAJOS = STORE_DIR / "trabajos"
DEST_TRABAJOS.mkdir(parents=True, exist_ok=True)
LOCAL_SCRATCH_BASE = WORK / "scratch_openfe"
LOCAL_SCRATCH_BASE.mkdir(parents=True, exist_ok=True)
LOCAL_MIRROR_BASE = OUT_LOCAL / "respaldo_trabajos"
LOCAL_MIRROR_BASE.mkdir(parents=True, exist_ok=True)

# Asegurar AmberTools (antechamber/sqm) disponible en /content/openfe_env/bin y expuesto en PATH
if not (OPENFE_ENV / "bin" / "antechamber").is_file():
    print("Instalando ambertools en /content/openfe_env (requerido por OpenFF para cargas AM1-BCC)...")
    _env_mm = {**os.environ, "MAMBA_ROOT_PREFIX": "/content/mamba_root"}
    subprocess.run(
        [str(MM_BIN), "install", "-y", "-p", str(OPENFE_ENV), "-c", "conda-forge", "--override-channels", "ambertools"],
        env=_env_mm, check=True,
    )
assert (OPENFE_ENV / "bin" / "antechamber").is_file(), f"No se encontró antechamber en {OPENFE_ENV / 'bin'}"


def _gpu_stats():
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
            text=True, capture_output=True, timeout=10,
        ).stdout.strip().splitlines()[0]
        parts = [float(x.strip()) for x in out.split(",")]
        return parts[0], parts[1], parts[2]
    except Exception:
        return 0.0, 16384.0, 0.0


vram_base, vram_tot, _ = _gpu_stats()
n_vcpus = os.cpu_count() or 2

if MODO_CONCURRENCIA == "secuencial_1":
    techo_global, techo_solvent, techo_complex = 1, 1, 1
    no_mezclar_tipos = True
elif MODO_CONCURRENCIA == "auto_gpu":
    if vram_tot >= 36000 and n_vcpus >= 4:
        techo_global, techo_solvent, techo_complex = 2, 2, 1
        no_mezclar_tipos = True
    else:
        techo_global, techo_solvent, techo_complex = 1, 1, 1
        no_mezclar_tipos = True
else:
    techo_global = max(1, int(TECHO_GLOBAL))
    techo_solvent = max(1, int(TECHO_SOLVENT))
    techo_complex = max(1, int(TECHO_COMPLEX))
    no_mezclar_tipos = False

hilos_por_worker = max(1, min(4, n_vcpus // max(1, techo_global)))
OPENFE_WORKER_ENV = {
    **os.environ,
    "PATH": f"{OPENFE_ENV / 'bin'}:{os.environ.get('PATH', '')}",
    "CONDA_PREFIX": str(OPENFE_ENV),
    "AMBERHOME": str(OPENFE_ENV),
    "MPLBACKEND": "Agg",
    "OMP_NUM_THREADS": str(hilos_por_worker),
    "OPENMM_CPU_THREADS": str(hilos_por_worker),
}

EST_VRAM_SOLVENT_MB = 1200.0
EST_VRAM_COMPLEX_MB = 3500.0
EST_RAM_MB = 2800.0
EST_DISCO_GB = 2.0
FACTOR_SEGURIDAD = 1.25

# Script worker que corre dentro de /content/openfe_env/bin/python (subproceso aislado por leg)
WORKER_PY = WORK / "worker_openfe_leg.py"
WORKER_PY.write_text(r'''
"""Ejecuta 1 unidad atómica de OpenFE RBFE: (brazo, arista, leg solvent/complex, 1 réplica) con latido de progreso."""
import datetime, json, os, shutil, sys, threading, time
from pathlib import Path
import numpy as np
import openfe
from openfe.protocols.openmm_rfe import RelativeHybridTopologyProtocol
from openff.units import unit
from gufe.protocols import protocoldag

cfg_path = Path(sys.argv[1])
cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

t0 = time.time()
bdir = Path(cfg["brazo_dir"])
work_dir = Path(cfg["local_work_dir"])
dst_dir = Path(cfg["drive_dst_dir"])
work_dir.mkdir(parents=True, exist_ok=True)
shared_dir = work_dir / "shared"
scratch_dir = work_dir / "scratch"
shared_dir.mkdir(parents=True, exist_ok=True)
scratch_dir.mkdir(parents=True, exist_ok=True)

stop_hb = threading.Event()
estado_fase = {"fase": "setup"}


def _leer_iteracion_nc(shared_root: Path):
    ncs = [p for p in shared_root.rglob("*.nc") if p.is_file() and "checkpoint" not in p.name.lower()]
    if not ncs:
        ncs = [p for p in shared_root.rglob("*.nc") if p.is_file()]
    total_mb = sum(p.stat().st_size for p in shared_root.rglob("*.nc") if p.is_file()) / 1e6
    iter_actual = None
    if ncs:
        newest = max(ncs, key=lambda p: p.stat().st_mtime)
        try:
            import netCDF4
            with netCDF4.Dataset(str(newest), "r") as ds:
                if "iteration" in ds.dimensions:
                    iter_actual = int(ds.dimensions["iteration"].size)
        except Exception:
            pass
    return len(ncs), round(total_mb, 2), iter_actual


def _hilo_latido():
    while not stop_hb.wait(90.0):
        n_nc, nc_mb, it = _leer_iteracion_nc(shared_dir)
        elap = (time.time() - t0) / 60.0
        print(
            f"[heartbeat] {cfg['job_id']} | t={elap:.1f} min | fase={estado_fase['fase']} | "
            f"nc_files={n_nc} ({nc_mb:.1f} MB) | iter={it}",
            flush=True,
        )


hb_thread = threading.Thread(target=_hilo_latido, daemon=True)
hb_thread.start()

try:
    ligA = openfe.SmallMoleculeComponent.from_sdf_file(str(bdir / f"{cfg['ligand_a']}.sdf"))
    ligB = openfe.SmallMoleculeComponent.from_sdf_file(str(bdir / f"{cfg['ligand_b']}.sdf"))
    qA = ligA.to_openff().partial_charges is not None
    qB = ligB.to_openff().partial_charges is not None
    map_data = json.loads((bdir / f"mapping_{cfg['edge_id']}.json").read_text(encoding="utf-8"))
    atom_map = {int(k): int(v) for k, v in map_data["componentA_to_componentB"].items()}
    mapping = openfe.LigandAtomMapping(componentA=ligA, componentB=ligB, componentA_to_componentB=atom_map)

    solvent = openfe.SolventComponent(positive_ion="Na+", negative_ion="Cl-", neutralize=True, ion_concentration=0.15 * unit.molar)
    if cfg["leg"] == "complex":
        rec_file = bdir / ("receptor_desde_moldesign.pdb" if cfg["brazo"] == "moldesign_export" else "receptor_openff.pdb")
        protein = openfe.ProteinComponent.from_pdb_file(str(rec_file))
        sysA = openfe.ChemicalSystem({"ligand": ligA, "protein": protein, "solvent": solvent}, name=f"{cfg['ligand_a']}_complex")
        sysB = openfe.ChemicalSystem({"ligand": ligB, "protein": protein, "solvent": solvent}, name=f"{cfg['ligand_b']}_complex")
    else:
        sysA = openfe.ChemicalSystem({"ligand": ligA, "solvent": solvent}, name=f"{cfg['ligand_a']}_solvent")
        sysB = openfe.ChemicalSystem({"ligand": ligB, "solvent": solvent}, name=f"{cfg['ligand_b']}_solvent")

    settings = RelativeHybridTopologyProtocol.default_settings()
    settings.protocol_repeats = 1
    eq_ns = float(cfg["eq_ns"])
    prod_ns = float(cfg["prod_ns"])
    reintento_estab = bool(cfg.get("reintento_estabilizado", False))
    if reintento_estab:
        # Reintento estabilizado tras fallo numérico: duplica pasos de minimización y añade 0.25 ns de equilibrado
        if hasattr(settings.simulation_settings, "minimization_steps"):
            settings.simulation_settings.minimization_steps = max(10000, int(settings.simulation_settings.minimization_steps) * 2)
        eq_ns = round(eq_ns + 0.25, 3)

    settings.simulation_settings.equilibration_length = eq_ns * unit.nanosecond
    settings.simulation_settings.production_length = prod_ns * unit.nanosecond
    settings.simulation_settings.n_replicas = int(cfg["n_lambda"])
    if hasattr(settings, "lambda_settings") and hasattr(settings.lambda_settings, "lambda_windows"):
        settings.lambda_settings.lambda_windows = int(cfg["n_lambda"])
    chk_ps = min(250.0, prod_ns * 500.0) * unit.picosecond
    if hasattr(settings, "output_settings") and hasattr(settings.output_settings, "checkpoint_interval"):
        settings.output_settings.checkpoint_interval = chk_ps
    if hasattr(settings.simulation_settings, "real_time_analysis_interval"):
        settings.simulation_settings.real_time_analysis_interval = chk_ps
    settings.engine_settings.compute_platform = "CUDA"

    protocol = RelativeHybridTopologyProtocol(settings=settings)
    dag = protocol.create(stateA=sysA, stateB=sysB, mapping=mapping, name=cfg["job_id"])

    print(
        f"[worker] Iniciando {cfg['job_id']} | eq={eq_ns} ns, prod={prod_ns} ns, "
        f"n_lambda={cfg['n_lambda']} | platform=CUDA | pre_am1bcc=({qA},{qB}) | estabilizado={reintento_estab}",
        flush=True,
    )
    estado_fase["fase"] = "execute_DAG"
    dag_result = protocoldag.execute_DAG(
        dag,
        shared_basedir=shared_dir,
        scratch_basedir=scratch_dir,
        keep_shared=True,
        n_retries=2,
    )
    if not dag_result.ok():
        raise RuntimeError(f"ProtocolDAG falló para {cfg['job_id']}: {dag_result.protocol_unit_failures}")

    estado_fase["fase"] = "gather_mbar"
    proto_res = protocol.gather([dag_result])
    est = proto_res.get_estimate()
    unc = proto_res.get_uncertainty()
    est_kcal = float(est.m_as(unit.kilocalorie_per_mole))
    unc_kcal = float(unc.m_as(unit.kilocalorie_per_mole))

    diag = {}
    for ures in dag_result.protocol_unit_results:
        outs = getattr(ures, "outputs", None) or {}
        if isinstance(outs, dict):
            if "unit_estimate" in outs:
                try:
                    diag["unit_estimate_kcal"] = float(outs["unit_estimate"].m_as(unit.kilocalorie_per_mole))
                except Exception:
                    pass
            if "unit_estimate_error" in outs:
                try:
                    diag["unit_estimate_error_kcal"] = float(outs["unit_estimate_error"].m_as(unit.kilocalorie_per_mole))
                except Exception:
                    pass
            if "forward_and_reverse_energies" in outs and isinstance(outs["forward_and_reverse_energies"], dict):
                fr = outs["forward_and_reverse_energies"]
                try:
                    diag["forward_reverse_fractions"] = [float(x) for x in fr.get("fractions", [])]
                except Exception:
                    pass
            if "replica_exchange_statistics" in outs and isinstance(outs["replica_exchange_statistics"], dict):
                rx = outs["replica_exchange_statistics"]
                if "eigenvalues" in rx:
                    try:
                        diag["replica_exchange_eigenvalues"] = [round(float(x), 4) for x in rx["eigenvalues"][:4]]
                    except Exception:
                        pass
            if "overlap_matrix" in outs:
                try:
                    om = np.asarray(outs["overlap_matrix"], dtype=float)
                    if om.ndim == 2 and om.shape[0] > 1:
                        off = [float(om[i, i + 1]) for i in range(om.shape[0] - 1)]
                        diag["mbar_min_adjacent_overlap"] = round(min(off), 4)
                        diag["mbar_adjacent_overlaps"] = [round(x, 4) for x in off]
                except Exception:
                    pass

    dur_s = round(time.time() - t0, 1)
    resultado = {
        "schema": "moldesign.openfe_fep06_leg_result/1",
        "job_id": cfg["job_id"],
        "brazo": cfg["brazo"],
        "edge_id": cfg["edge_id"],
        "ligand_a": cfg["ligand_a"],
        "ligand_b": cfg["ligand_b"],
        "leg": cfg["leg"],
        "rep": cfg["rep"],
        "ddg_exp_kcal": cfg["ddg_exp_kcal"],
        "eq_ns": eq_ns,
        "prod_ns": prod_ns,
        "n_lambda": cfg["n_lambda"],
        "reintento_estabilizado": reintento_estab,
        "cargas_am1bcc_preasignadas": bool(qA and qB),
        "forcefield_small_molecule": str(settings.forcefield_settings.small_molecule_forcefield),
        "forcefields_system": list(settings.forcefield_settings.forcefields),
        "estimate_kcal_mol": round(est_kcal, 4),
        "uncertainty_kcal_mol": round(unc_kcal, 4),
        "diagnosticos_mbar": diag,
        "duracion_s": dur_s,
        "completado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }

    # Guardar primero en local (inmune a FUSE) y luego atómicamente en Drive con reintentos
    texto_res = json.dumps(resultado, ensure_ascii=False, indent=2) + "\n"
    local_res = work_dir / "resultado_local.json"
    local_res.write_text(texto_res, encoding="utf-8")

    for intento in range(5):
        try:
            dst_dir.mkdir(parents=True, exist_ok=True)
            tmp_res = dst_dir / "resultado.json.parcial"
            with open(tmp_res, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(texto_res)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_res, dst_dir / "resultado.json")
            break
        except OSError as exc:
            print(f"[worker aviso] Error FUSE escribiendo resultado.json (intento {intento+1}/5): {exc}", flush=True)
            time.sleep(2 ** intento)

    if cfg.get("guardar_nc"):
        for nc in shared_dir.rglob("*.nc"):
            try:
                dst_nc = dst_dir / nc.name
                tmp_nc = dst_dir / (nc.name + ".parcial")
                shutil.copyfile(nc, tmp_nc)
                os.replace(tmp_nc, dst_nc)
            except OSError as exc:
                print(f"[worker aviso] No se pudo copiar {nc.name}: {exc}", flush=True)

    for aux in shared_dir.rglob("*.json"):
        if aux.stat().st_size <= 5 * 1024 * 1024:
            try:
                dst_aux = dst_dir / f"shared_{aux.name}"
                tmp_aux = dst_dir / f"shared_{aux.name}.parcial"
                shutil.copyfile(aux, tmp_aux)
                os.replace(tmp_aux, dst_aux)
            except OSError:
                pass

    print(
        f"OPENFE_LEG_OK {cfg['job_id']} | dG={est_kcal:+.3f} ± {unc_kcal:.3f} kcal/mol | "
        f"min_overlap={diag.get('mbar_min_adjacent_overlap')} | {dur_s/60:.1f} min",
        flush=True,
    )
finally:
    stop_hb.set()
''', encoding="utf-8")


def _rss_arbol_mb(p):
    try:
        raiz = psutil.Process(p.pid)
        procs = [raiz] + raiz.children(recursive=True)
    except psutil.NoSuchProcess:
        return 0.0
    tot = 0
    for x in procs:
        try:
            tot += x.memory_info().rss
        except psutil.NoSuchProcess:
            pass
    return tot / 2**20


t_global = time.time()


def reloj():
    return time.strftime("%H:%M:%S", time.gmtime(time.time() - t_global))


pendientes_sync: list[tuple[Path, Path]] = []


def _con_reintentos_io(fn, desc: str, intentos: int = 5):
    for i in range(intentos):
        try:
            return fn()
        except OSError as exc:
            if i == intentos - 1:
                print(f"[{reloj()}] AVISO I/O Drive ({desc}): {exc}")
                return None
            time.sleep(min(16, 2 ** i))
    return None


def _guardar_atomico(ruta: Path, texto: str, respaldo_local: Path | None = None):
    if respaldo_local is not None:
        respaldo_local.parent.mkdir(parents=True, exist_ok=True)
        respaldo_local.write_text(texto, encoding="utf-8")

    def _op():
        ruta.parent.mkdir(parents=True, exist_ok=True)
        tmp = ruta.with_name(ruta.name + ".parcial")
        with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(texto)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, ruta)
        return True

    ok = _con_reintentos_io(_op, f"guardar {ruta.name}")
    if not ok and respaldo_local is not None:
        pendientes_sync.append((respaldo_local, ruta))


def _copiar_atomico(src: Path, dst: Path, respaldo_local: Path | None = None):
    if respaldo_local is not None and src.is_file():
        respaldo_local.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, respaldo_local)

    def _op():
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_name(dst.name + ".parcial")
        shutil.copyfile(src, tmp)
        os.replace(tmp, dst)
        return True

    ok = _con_reintentos_io(_op, f"copiar {dst.name}")
    if not ok and respaldo_local is not None:
        pendientes_sync.append((respaldo_local, dst))


def _vaciar_pendientes_sync():
    if not pendientes_sync:
        return
    restantes = []
    for src, dst in pendientes_sync:
        if not src.is_file():
            continue
        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            tmp = dst.with_name(dst.name + ".parcial")
            shutil.copyfile(src, tmp)
            os.replace(tmp, dst)
        except OSError:
            restantes.append((src, dst))
    pendientes_sync[:] = restantes


def _matar(j):
    p = j.get("proc")
    if p is not None and p.poll() is None:
        try:
            os.killpg(os.getpgid(p.pid), signal.SIGTERM)
            try:
                p.wait(timeout=20)
            except subprocess.TimeoutExpired:
                os.killpg(os.getpgid(p.pid), signal.SIGKILL)
                p.wait(timeout=20)
        except ProcessLookupError:
            pass
    if j.get("log_fh") is not None:
        try:
            j["log_fh"].close()
        except Exception:
            pass
    j["proc"] = None
    j["log_fh"] = None


def _bytes_actividad_local(lw: Path) -> int:
    total = 0
    if not lw.exists():
        return 0
    for p in lw.rglob("*"):
        if p.is_file() and (p.name == "worker.log" or p.suffix == ".nc"):
            try:
                total += p.stat().st_size
            except OSError:
                pass
    return total


# Inicializar cola y reanudar desde Drive (salta sólo COMPLETO.ok + resultado.json; reintenta errores viejos)
jobs = []
errores_previos = 0
for t in TRABAJOS:
    dst = DEST_TRABAJOS / t["job_id"]
    ya_ok = (dst / "COMPLETO.ok").is_file() and (dst / "resultado.json").is_file()
    if not ya_ok and (dst / "ERROR.json").is_file():
        errores_previos += 1
    jobs.append({
        "id": t["job_id"], "t": t, "dst": dst,
        "local_work": LOCAL_SCRATCH_BASE / t["job_id"],
        "mirror": LOCAL_MIRROR_BASE / t["job_id"],
        "estado": "listo" if ya_ok else "pendiente",
        "intentos": 0, "dur_s": 0.0, "reintento_estabilizado": False,
        "proc": None, "log_fh": None, "log_path": None,
        "t_ini": 0.0, "timeout_s": 0, "prorroga_usada": False,
        "ultimo_avance_t": 0.0, "ultimo_bytes_io": 0, "pico_ram": 0.0,
    })

previos = sum(j["estado"] == "listo" for j in jobs)
print(
    f"Estado inicial en Drive -> completados previos: {previos}/{len(jobs)} | "
    f"errores de sesiones anteriores (se reintentarán limpio): {errores_previos} | "
    f"por ejecutar: {len(jobs) - previos}"
)

CSV_TRAB = STORE_DIR / "trabajos_openfe.csv"
if not CSV_TRAB.exists():
    _guardar_atomico(
        CSV_TRAB,
        "timestamp_utc,job_id,brazo,edge_id,leg,rep,piloto,estado,intentos,dur_min,dg_kcal,unc_kcal,min_overlap,pico_ram_mb,motivo\n",
    )

CSV_REC = STORE_DIR / "recursos_openfe.csv"
if not CSV_REC.exists():
    _guardar_atomico(
        CSV_REC,
        "t_s,activos,solvent_act,complex_act,listos,errores,pendientes,vram_used_mb,vram_total_mb,ram_libre_mb,disco_libre_gb\n",
    )


def _registrar_csv(j, res=None, motivo=""):
    r = res or {}
    ov = (r.get("diagnosticos_mbar") or {}).get("mbar_min_adjacent_overlap", "")
    fila = [
        datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        j["id"], j["t"]["brazo"], j["t"]["edge_id"], j["t"]["leg"], j["t"]["rep"], j["t"]["piloto"],
        j["estado"], j["intentos"], round(j["dur_s"] / 60.0, 2),
        r.get("estimate_kcal_mol", ""), r.get("uncertainty_kcal_mol", ""), ov, round(j["pico_ram"]),
        motivo.replace("\n", " ")[:240],
    ]
    def _op():
        with open(CSV_TRAB, "a", newline="", encoding="utf-8") as fh:
            csv.writer(fh).writerow(fila)
            fh.flush()
            os.fsync(fh.fileno())
        return True
    _con_reintentos_io(_op, "append trabajos_openfe.csv")


def _en(*estados):
    return [j for j in jobs if j["estado"] in estados]


def _actualizar_progreso_incremental():
    """Escribe progreso_resumen.json en Drive tras cada leg completado (rescatable ante corte abrupto)."""
    legs_map = defaultdict(lambda: {"solvent": [], "complex": []})
    for j in jobs:
        if j["estado"] != "listo":
            continue
        p_res = j["dst"] / "resultado.json"
        if not p_res.is_file():
            p_res = j["mirror"] / "resultado.json"
        if not p_res.is_file():
            continue
        try:
            d = json.loads(p_res.read_text(encoding="utf-8"))
            legs_map[(j["t"]["brazo"], j["t"]["edge_id"])][j["t"]["leg"]].append(d)
        except Exception:
            pass

    brazos_out = {}
    ciclo_eids = (
        "edge_lig_jmc_23_lig_jmc_27",
        "edge_lig_jmc_27_lig_ejm_46",
        "edge_lig_ejm_46_lig_jmc_28",
        "edge_lig_jmc_23_lig_jmc_28",
    )
    for brazo in sorted({b for b, _ in legs_map.keys()}):
        ar_calc = {}
        for ar in BUNDLE["aristas"]:
            eid = ar["edge_id"]
            sol = legs_map[(brazo, eid)]["solvent"]
            cmp = legs_map[(brazo, eid)]["complex"]
            if sol and cmp:
                dg_s = sum(r["estimate_kcal_mol"] for r in sol) / len(sol)
                dg_c = sum(r["estimate_kcal_mol"] for r in cmp) / len(cmp)
                ddg = round(dg_c - dg_s, 4)
                ar_calc[eid] = {
                    "ddg_exp_kcal": ar["ddg_exp_kcal"],
                    "ddg_calc_kcal": ddg,
                    "error_kcal": round(ddg - ar["ddg_exp_kcal"], 4),
                    "n_sol": len(sol), "n_cmp": len(cmp),
                }
        cierre = None
        if all(e in ar_calc for e in ciclo_eids):
            cierre = round(
                ar_calc[ciclo_eids[0]]["ddg_calc_kcal"]
                + ar_calc[ciclo_eids[1]]["ddg_calc_kcal"]
                + ar_calc[ciclo_eids[2]]["ddg_calc_kcal"]
                - ar_calc[ciclo_eids[3]]["ddg_calc_kcal"],
                4,
            )
        errs = [v["error_kcal"] for v in ar_calc.values()]
        rmse = round(math.sqrt(sum(e**2 for e in errs) / len(errs)), 4) if errs else None
        brazos_out[brazo] = {
            "aristas_completas": len(ar_calc),
            "error_cierre_ciclo_kcal": cierre,
            "rmse_vs_exp_kcal": rmse,
            "aristas": ar_calc,
        }

    snap = {
        "actualizado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "listos": len(_en("listo")),
        "errores": len(_en("error")),
        "pendientes": len(_en("pendiente", "corriendo")),
        "totales": len(jobs),
        "brazos": brazos_out,
    }
    _guardar_atomico(
        STORE_DIR / "progreso_resumen.json",
        json.dumps(snap, ensure_ascii=False, indent=2) + "\n",
        respaldo_local=OUT_LOCAL / "progreso_resumen.json",
    )


def _lanzar_leg(j):
    lw = j["local_work"]
    shutil.rmtree(lw, ignore_errors=True)
    lw.mkdir(parents=True, exist_ok=True)
    _con_reintentos_io(lambda: j["dst"].mkdir(parents=True, exist_ok=True), f"mkdir {j['id']}")
    cfg_job = {
        **j["t"],
        "brazo_dir": str(PREPARADOS_DIR / j["t"]["brazo"]),
        "local_work_dir": str(lw),
        "drive_dst_dir": str(j["dst"]),
        "guardar_nc": bool(GUARDAR_TRAYECTORIAS_NC),
        "reintento_estabilizado": bool(j["reintento_estabilizado"]),
    }
    cfg_file = lw / "job_config.json"
    cfg_file.write_text(json.dumps(cfg_job, indent=2), encoding="utf-8")
    j["log_path"] = lw / "worker.log"
    j["log_fh"] = open(j["log_path"], "w", encoding="utf-8")
    j["intentos"] += 1
    ahora_l = time.time()
    j["t_ini"] = ahora_l
    j["ultimo_avance_t"] = ahora_l
    j["ultimo_bytes_io"] = 0
    j["prorroga_usada"] = False
    j["pico_ram"] = 0.0
    j["timeout_s"] = (TIMEOUT_SOLVENT_MIN if j["t"]["leg"] == "solvent" else TIMEOUT_COMPLEX_MIN) * 60
    j["proc"] = subprocess.Popen(
        [str(OPENFE_PY), "-u", str(WORKER_PY), str(cfg_file)],
        stdout=j["log_fh"],
        stderr=subprocess.STDOUT,
        start_new_session=True,
        env=OPENFE_WORKER_ENV,
    )
    j["estado"] = "corriendo"
    tag = " [ESTABILIZADO]" if j["reintento_estabilizado"] else ""
    print(f"[{reloj()}] LANZANDO {j['id']} (intento {j['intentos']}/{MAX_REINTENTOS}{tag}, activos={len(_en('corriendo'))})")


errores = {}
fallos_rapidos_sistemicos = 0
duraciones_sol_s: list[float] = []
duraciones_cmp_s: list[float] = []
piloto_cerrado = not any(j["t"]["piloto"] and j["estado"] == "pendiente" for j in jobs)
obs_vram_por_job = 0.0
obs_ram_por_job = 0.0
ultimo_lanz = 0.0
ultimo_estado = 0.0

print(
    f"Planificador RESILIENTE OpenFE CUDA -> GPU {vram_tot/1024:.1f} GB ({GPU_INFO.split(',')[0]}) | "
    f"vCPUs={n_vcpus} (hilos/worker={hilos_por_worker}) | modo={MODO_CONCURRENCIA} | "
    f"techos: global={techo_global}, solvent={techo_solvent}, complex={techo_complex} | "
    f"continuar_si_falla={CONTINUAR_SI_FALLA_UN_LEG} | pendientes={len(_en('pendiente'))}/{len(jobs)}"
)

try:
    while _en("pendiente", "corriendo"):
        ahora = time.time()
        used_vram, total_vram, gpu_util = _gpu_stats()
        _vaciar_pendientes_sync()

        # 1) Avanzar procesos activos, vigilar progreso real y recoger terminados / timeouts / bloqueos
        for j in list(_en("corriendo")):
            j["pico_ram"] = max(j["pico_ram"], _rss_arbol_mb(j["proc"]))
            obs_ram_por_job = max(obs_ram_por_job, j["pico_ram"])
            bytes_io = _bytes_actividad_local(j["local_work"])
            if bytes_io > j["ultimo_bytes_io"]:
                j["ultimo_bytes_io"] = bytes_io
                j["ultimo_avance_t"] = ahora

            rc = j["proc"].poll()
            elap_s = ahora - j["t_ini"]
            sin_avance_s = ahora - j["ultimo_avance_t"]
            stalled = (rc is None) and (sin_avance_s > STALL_TIMEOUT_MIN * 60) and (gpu_util < 5.0)
            timed_out = (rc is None) and (elap_s > j["timeout_s"])

            # Si llegó al timeout pero sigue avanzando en disco o GPU, conceder prórroga automática única
            if timed_out and not stalled and not j["prorroga_usada"] and (sin_avance_s < 600 or gpu_util >= 20.0):
                j["timeout_s"] += PRORROGA_SI_AVANZA_MIN * 60
                j["prorroga_usada"] = True
                print(
                    f"[{reloj()}] PRÓRROGA +{PRORROGA_SI_AVANZA_MIN} min para {j['id']} "
                    f"(sigue avanzando: último I/O hace {sin_avance_s/60:.1f} min, GPU {gpu_util:.0f}%)"
                )
                timed_out = False

            if rc is None and not timed_out and not stalled:
                continue

            if timed_out or stalled:
                _matar(j)
                rc = -9
            else:
                if j["log_fh"] is not None:
                    try:
                        j["log_fh"].close()
                    except Exception:
                        pass
                j["log_fh"] = None
                j["proc"] = None

            j["dur_s"] = ahora - j["t_ini"]
            if j["log_path"] and j["log_path"].is_file():
                _copiar_atomico(j["log_path"], j["dst"] / "worker.log", respaldo_local=j["mirror"] / "worker.log")
                log_tail = j["log_path"].read_text(encoding="utf-8", errors="replace")[-2500:]
            else:
                log_tail = ""

            # Rescatar resultado_local.json si el worker terminó bien pero FUSE falló al escribirlo en Drive
            res_drive = j["dst"] / "resultado.json"
            res_local = j["local_work"] / "resultado_local.json"
            if res_local.is_file():
                j["mirror"].mkdir(parents=True, exist_ok=True)
                shutil.copyfile(res_local, j["mirror"] / "resultado.json")
            if not res_drive.is_file() and res_local.is_file():
                _copiar_atomico(res_local, res_drive, respaldo_local=j["mirror"] / "resultado.json")
            res_efectivo = res_drive if res_drive.is_file() else (res_local if res_local.is_file() else None)

            if not timed_out and not stalled and rc == 0 and res_efectivo is not None and "OPENFE_LEG_OK " in log_tail:
                res_data = json.loads(res_efectivo.read_text(encoding="utf-8"))
                _guardar_atomico(
                    j["dst"] / "COMPLETO.ok",
                    json.dumps({"job_id": j["id"], "completado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat()}) + "\n",
                    respaldo_local=j["mirror"] / "COMPLETO.ok",
                )
                _con_reintentos_io(lambda: (j["dst"] / "ERROR.json").unlink(missing_ok=True), "unlink ERROR.json", intentos=2)
                j["estado"] = "listo"
                fallos_rapidos_sistemicos = 0
                if j["t"]["leg"] == "solvent":
                    duraciones_sol_s.append(j["dur_s"])
                else:
                    duraciones_cmp_s.append(j["dur_s"])
                _registrar_csv(j, res=res_data)
                _actualizar_progreso_incremental()

                ov = (res_data.get("diagnosticos_mbar") or {}).get("mbar_min_adjacent_overlap")
                # Estimar ETA restante con tiempos reales observados
                pend_s = sum(1 for x in _en("pendiente", "corriendo") if x["t"]["leg"] == "solvent")
                pend_c = sum(1 for x in _en("pendiente", "corriendo") if x["t"]["leg"] == "complex")
                avg_s = (sum(duraciones_sol_s) / len(duraciones_sol_s)) if duraciones_sol_s else 600.0
                avg_c = (sum(duraciones_cmp_s) / len(duraciones_cmp_s)) if duraciones_cmp_s else 1500.0
                eta_h = (pend_s * avg_s / max(1, techo_solvent) + pend_c * avg_c / max(1, techo_complex)) / 3600.0
                print(
                    f"[{reloj()}] LISTO {j['id']} ({j['dur_s']/60:.1f} min) -> "
                    f"dG={res_data['estimate_kcal_mol']:+.3f} ± {res_data['uncertainty_kcal_mol']:.3f} kcal/mol | "
                    f"min_ov={ov} | {len(_en('listo'))}/{len(jobs)} listos | ETA~{eta_h:.1f} h"
                )
            else:
                if stalled:
                    etiqueta = f"STALL sin avance > {STALL_TIMEOUT_MIN} min (GPU {gpu_util:.0f}%)"
                elif timed_out:
                    etiqueta = f"TIMEOUT > {j['timeout_s']//60} min"
                else:
                    etiqueta = f"worker exit {rc}"
                motivo = etiqueta + "\n" + log_tail[-1200:]
                low = log_tail.lower()

                es_oom = ("out of memory" in low) or ("cuda_error_out_of_memory" in low)
                es_numerico = any(k in low for k in ("nan", "particle coordinate", "openmmexception", "constraint", "energy is"))
                es_crash_rapido = (not timed_out and not stalled and j["dur_s"] < 180.0)

                if es_oom and techo_global > 1:
                    techo_global, techo_solvent, techo_complex = 1, 1, 1
                    print(f"[{reloj()}] OOM detectado en {j['id']} -> reduciendo concurrencia a 1 leg a la vez.")

                if j["intentos"] < MAX_REINTENTOS and not timed_out:
                    if es_numerico:
                        j["reintento_estabilizado"] = True
                    j["estado"] = "pendiente"
                    jobs.remove(j)
                    jobs.append(j)
                    print(
                        f"[{reloj()}] FALLO {j['id']} (intento {j['intentos']}/{MAX_REINTENTOS}): {etiqueta} "
                        f"-> reencolado al final (estabilizado={j['reintento_estabilizado']})"
                    )
                else:
                    j["estado"] = "error"
                    errores[j["id"]] = motivo
                    if es_crash_rapido and len(_en("listo")) == 0:
                        fallos_rapidos_sistemicos += 1
                    _registrar_csv(j, motivo=etiqueta)
                    _guardar_atomico(
                        j["dst"] / "ERROR.json",
                        json.dumps({
                            "job_id": j["id"], "intentos": j["intentos"], "etiqueta": etiqueta,
                            "dur_min": round(j["dur_s"] / 60.0, 2), "motivo": motivo,
                        }, ensure_ascii=False, indent=2) + "\n",
                        respaldo_local=j["mirror"] / "ERROR.json",
                    )
                    print(f"[{reloj()}] ERROR DEFINITIVO {j['id']} (se omite y sigue la cola): {etiqueta}")
                    for ln in log_tail.strip().splitlines()[-4:]:
                        print(f"    | {ln}")
            shutil.rmtree(j["local_work"], ignore_errors=True)

        # 2) Protección SOLO contra entorno roto (0 éxitos y >=4 crashes rápidos <3 min seguidos)
        if len(_en("listo")) == 0 and fallos_rapidos_sistemicos >= 4:
            raise RuntimeError(
                f"Fallo sistémico de entorno detectado (0 éxitos y {fallos_rapidos_sistemicos} crashes rápidos <3 min). "
                f"Revisa worker.log en {DEST_TRABAJOS} antes de gastar más créditos."
            )

        # 3) Puerta del piloto (informativa en modo resiliente; nunca mata una corrida válida por 1 fallo aislado)
        if not piloto_cerrado and not any(x["t"]["piloto"] and x["estado"] in ("pendiente", "corriendo") for x in jobs):
            piloto_cerrado = True
            pil = [x for x in jobs if x["t"]["piloto"]]
            n_ok = sum(x["estado"] == "listo" for x in pil)
            n_err = sum(x["estado"] == "error" for x in pil)
            print(f"\n[{reloj()}] PILOTO OPENFE TERMINADO: {n_ok}/{len(pil)} listos, {n_err} errores.")
            if n_ok == 0 and not CONTINUAR_SI_FALLA_UN_LEG:
                raise RuntimeError(f"Piloto 0/{len(pil)} listos y CONTINUAR_SI_FALLA_UN_LEG=False.")
            if n_err > 0 and not CONTINUAR_SI_FALLA_UN_LEG:
                raise RuntimeError(f"Puerta estricta del piloto fallida ({n_ok}/{len(pil)} listos, {n_err} errores).")
            if _en("pendiente"):
                print(f"[{reloj()}] Continuando con los {len(_en('pendiente'))} legs restantes...\n")

        # 4) Vigilar márgenes duros (sólo pausa si hay >1 activo; con 1 activo nunca pausa)
        ram_libre = psutil.virtual_memory().available / 2**20
        disco_libre = shutil.disk_usage(str(LOCAL_SCRATCH_BASE)).free / 2**30
        activos = _en("corriendo")
        if activos:
            obs_vram_por_job = max(obs_vram_por_job, max(0.0, used_vram - vram_base) / len(activos))

        if ((total_vram - used_vram) < VRAM_MARGEN_MB or ram_libre < RAM_MARGEN_MB or disco_libre < DISCO_MARGEN_GB) and len(activos) > 1:
            victima = max(activos, key=lambda x: x["t_ini"])
            _matar(victima)
            shutil.rmtree(victima["local_work"], ignore_errors=True)
            victima["estado"] = "pendiente"
            techo_global = max(1, len(activos) - 1)
            obs_vram_por_job *= 1.15
            ultimo_lanz = ahora + 30
            print(
                f"[{reloj()}] VIGILANTE: VRAM libre {(total_vram-used_vram):.0f} MB / RAM libre {ram_libre:.0f} MB / "
                f"disco {disco_libre:.1f} GB -> pausado {victima['id']} (reencolado), nuevo techo_global={techo_global}"
            )
            continue

        # 5) Admitir nuevo leg sin deadlocks y sin mezclar complex con solvent en modo auto_gpu
        pend = [j for j in _en("pendiente") if piloto_cerrado or j["t"]["piloto"]]
        if pend and len(activos) < techo_global and (len(activos) == 0 or (ahora - ultimo_lanz) >= ESCALON_MIN_S):
            n_sol_act = sum(x["t"]["leg"] == "solvent" for x in activos)
            n_cmp_act = sum(x["t"]["leg"] == "complex" for x in activos)
            elegible = None
            for cand in pend:
                if cand["t"]["leg"] == "solvent":
                    if n_sol_act < techo_solvent and not (no_mezclar_tipos and n_cmp_act > 0):
                        elegible = cand
                        break
                else:
                    if n_cmp_act < techo_complex and not (no_mezclar_tipos and n_sol_act > 0):
                        elegible = cand
                        break
            if elegible is not None:
                if len(activos) == 0:
                    # Regla anti-deadlock: con 0 activos, siempre lanzar si hay al menos 5 GB de disco libre
                    if disco_libre >= 5.0:
                        _lanzar_leg(elegible)
                        ultimo_lanz = ahora
                    else:
                        raise RuntimeError(f"Disco local casi lleno ({disco_libre:.1f} GB libres < 5 GB).")
                else:
                    est_v = max(
                        EST_VRAM_SOLVENT_MB if elegible["t"]["leg"] == "solvent" else EST_VRAM_COMPLEX_MB,
                        obs_vram_por_job * FACTOR_SEGURIDAD,
                    )
                    est_r = max(EST_RAM_MB, obs_ram_por_job * FACTOR_SEGURIDAD)
                    cabe_vram = (total_vram - used_vram - est_v) >= VRAM_MARGEN_MB
                    cabe_ram = (ram_libre - est_r) >= RAM_MARGEN_MB
                    cabe_disco = (disco_libre - EST_DISCO_GB) >= DISCO_MARGEN_GB
                    if cabe_vram and cabe_ram and cabe_disco:
                        _lanzar_leg(elegible)
                        ultimo_lanz = ahora

        # 6) Telemetría cada 60 s (nunca rompe la corrida si Drive falla)
        if ahora - ultimo_estado >= 60:
            ultimo_estado = ahora
            act_now = _en("corriendo")
            n_s = sum(x["t"]["leg"] == "solvent" for x in act_now)
            n_c = sum(x["t"]["leg"] == "complex" for x in act_now)
            resumen_act = ", ".join(
                f"{x['t']['brazo'][:2]}:{x['t']['edge_id'][-10:]}:{x['t']['leg'][0]}r{x['t']['rep']}({(ahora-x['t_ini'])/60:.0f}m)"
                for x in act_now
            ) or "ninguno"
            print(
                f"[{reloj()}] activos={len(act_now)}/{techo_global} [{resumen_act}] | "
                f"listos {len(_en('listo'))}/{len(jobs)} err={len(_en('error'))} | "
                f"GPU {gpu_util:.0f}% VRAM {used_vram/1024:.1f}/{total_vram/1024:.1f} GB | "
                f"RAM libre {ram_libre/1024:.1f} GB | disco {disco_libre:.0f} GB"
            )
            try:
                with open(CSV_REC, "a", encoding="utf-8") as fcsv:
                    fcsv.write(
                        f"{ahora - t_global:.0f},{len(act_now)},{n_s},{n_c},{len(_en('listo'))},{len(_en('error'))},"
                        f"{len(_en('pendiente'))},{used_vram:.0f},{total_vram:.0f},{ram_libre:.0f},{disco_libre:.1f}\n"
                    )
            except OSError as exc:
                print(f"[{reloj()}] AVISO telemetría Drive omitida: {exc}")
        time.sleep(3)

except BaseException:
    for j in _en("corriendo"):
        _matar(j)
        shutil.rmtree(j["local_work"], ignore_errors=True)
        j["estado"] = "pendiente"
    _vaciar_pendientes_sync()
    _actualizar_progreso_incremental()
    print(
        f"\nInterrumpido en {reloj()}. Los {len(_en('listo'))}/{len(jobs)} legs completados ya están guardados "
        f"atómicamente en {DEST_TRABAJOS}. Vuelve a ejecutar celdas 1–5 para reanudar sin repetir nada."
    )
    raise

_vaciar_pendientes_sync()
_actualizar_progreso_incremental()
print(f"\nTERMINADO en {(time.time() - t_global)/60:.1f} min -> {len(_en('listo'))} listos, {len(_en('error'))} errores de {len(jobs)}.")
if errores:
    print("Trabajos con error definitivo (el resto de la cola completó normalmente):", list(errores.keys()))

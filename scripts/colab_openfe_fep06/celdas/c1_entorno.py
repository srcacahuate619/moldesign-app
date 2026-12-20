#@title 1. Verificar GPU (A100 o L4 recomendada), disco, RAM y driver CUDA
import os, platform, shutil, subprocess, sys

gpu_out = subprocess.run(
    ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader"],
    text=True, capture_output=True,
)
if gpu_out.returncode != 0 or not gpu_out.stdout.strip():
    raise RuntimeError("No hay GPU asignada. OpenFE/OpenMM RBFE requiere GPU CUDA (A100 o L4 recomendada).")

GPU_INFO = gpu_out.stdout.strip().splitlines()[0]
print("GPU:", GPU_INFO)
print("Python host:", sys.version.split()[0], "| OS:", platform.platform(), "| vCPU:", os.cpu_count())
print(subprocess.run(["df", "-h", "/content"], text=True, capture_output=True).stdout.strip())

faltan = [p for p in ("curl", "bzip2", "tar") if not shutil.which(p)]
if faltan:
    subprocess.run(["apt-get", "update", "-qq"], check=True)
    subprocess.run(["apt-get", "install", "-y", "-qq", *faltan], check=True)

try:
    import psutil  # noqa: F401
except ImportError:
    subprocess.run([sys.executable, "-m", "pip", "install", "-q", "psutil"], check=True)
print("Entorno base verificado.")

#@title 1. Verificar GPU, disco, RAM y CPU
import os, platform, shutil, subprocess, sys

gpu_out = subprocess.run(
    ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader"],
    text=True, capture_output=True,
)
if gpu_out.returncode != 0 or not gpu_out.stdout.strip():
    raise RuntimeError("No hay GPU asignada. En Colab elige GPU L4, T4 o A100.")

GPU_INFO = gpu_out.stdout.strip().splitlines()[0]
print("GPU:", GPU_INFO)
print("Python:", sys.version.split()[0], "| OS:", platform.platform(), "| vCPU:", os.cpu_count())
print(subprocess.run(["df", "-h", "/content"], text=True, capture_output=True).stdout.strip())

# Asegurar utilidades básicas de sistema (curl, bzip2, tar) para micromamba/xTB
faltan = [p for p in ("curl", "bzip2", "tar") if not shutil.which(p)]
if faltan:
    subprocess.run(["apt-get", "update", "-qq"], check=True)
    subprocess.run(["apt-get", "install", "-y", "-qq", *faltan], check=True)
print("Entorno base verificado.")

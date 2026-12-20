#@title 2. Cargar bundle tautomeros_mlip_colab_bundle.zip y montar Google Drive
REUTILIZAR_SI_EXISTE = True  #@param {type:"boolean"}
USE_DRIVE_INPUT = False  #@param {type:"boolean"}
DRIVE_ZIP_PATH = "/content/drive/MyDrive/tautomeros_mlip_colab_bundle.zip"  #@param {type:"string"}
SAVE_TO_DRIVE = True  #@param {type:"boolean"}
DRIVE_OUT_DIR = "/content/drive/MyDrive/moldesign_tautomeros_mlip"  #@param {type:"string"}

import hashlib, json, os, shutil, zipfile
from pathlib import Path

WORK = Path("/content/tautomeros_work")
BUNDLE_DIR = WORK / "bundle"
OUT_LOCAL = WORK / "salida_local"

if USE_DRIVE_INPUT or SAVE_TO_DRIVE:
    from google.colab import drive
    drive.mount("/content/drive")

ya_listo = (
    REUTILIZAR_SI_EXISTE
    and (BUNDLE_DIR / "bundle_tautomeros.json").is_file()
    and (BUNDLE_DIR / "cohorte_tautomeros.jsonl").is_file()
)
if ya_listo:
    print("Reutilizando bundle de tautómeros ya extraído en", BUNDLE_DIR)
else:
    BUNDLE_DIR.mkdir(parents=True, exist_ok=True)
    if USE_DRIVE_INPUT:
        zip_path = Path(DRIVE_ZIP_PATH)
    else:
        from google.colab import files
        uploaded = files.upload()
        if not uploaded:
            raise RuntimeError("No se subió ningún archivo ZIP.")
        zip_path = Path(next(iter(uploaded.keys()))).resolve()
    assert zip_path.is_file(), f"No existe {zip_path}"
    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(BUNDLE_DIR)

OUT_LOCAL.mkdir(parents=True, exist_ok=True)
STORE_DIR = Path(DRIVE_OUT_DIR) if SAVE_TO_DRIVE else (OUT_LOCAL / "entregables")
STORE_DIR.mkdir(parents=True, exist_ok=True)

BUNDLE = json.loads((BUNDLE_DIR / "bundle_tautomeros.json").read_text(encoding="utf-8"))
for nombre, esperado in BUNDLE["archivos_sha256"].items():
    p = BUNDLE_DIR / nombre
    assert p.is_file(), f"Falta {nombre} en el bundle"
    actual = hashlib.sha256(p.read_bytes()).hexdigest()
    assert actual == esperado, f"SHA-256 distinto en {nombre}: {actual} != {esperado}"

# Copiar metadatos del bundle y prerregistro al destino permanente (escritura atómica)
for nombre in ("bundle_tautomeros.json", "prerregistro.json"):
    dst = STORE_DIR / nombre
    tmp = STORE_DIR / (nombre + ".parcial")
    shutil.copyfile(BUNDLE_DIR / nombre, tmp)
    os.replace(tmp, dst)

print(
    f"Bundle verificado -> {BUNDLE['n_ligandos']} ligandos MULTIESTADO "
    f"({BUNDLE['n_discrepantes']} discrepantes curador vs RDKit) | "
    f"{BUNDLE['n_candidatos_totales']} tautómeros totales | "
    f"commit MolDesign {BUNDLE['moldesign_commit'][:10]}"
)
print(f"Destino permanente (checkpoints y resultados): {STORE_DIR}")

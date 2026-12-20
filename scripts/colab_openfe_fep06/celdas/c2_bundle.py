#@title 2. Cargar bundle openfe_fep06_colab_bundle.zip y montar Google Drive
REUTILIZAR_SI_EXISTE = True  #@param {type:"boolean"}
USE_DRIVE_INPUT = True  #@param {type:"boolean"}
DRIVE_ZIP_PATH = "/content/drive/MyDrive/openfe_fep06_colab_bundle.zip"  #@param {type:"string"}
SAVE_TO_DRIVE = True  #@param {type:"boolean"}
DRIVE_OUT_DIR = "/content/drive/MyDrive/moldesign_openfe_fep06"  #@param {type:"string"}

import hashlib, json, os, shutil, time, zipfile
from pathlib import Path

WORK = Path("/content/openfe_work")
BUNDLE_DIR = WORK / "bundle"
OUT_LOCAL = WORK / "salida_local"

if USE_DRIVE_INPUT or SAVE_TO_DRIVE:
    from google.colab import drive
    if not Path("/content/drive/MyDrive").exists():
        drive.mount("/content/drive")
    else:
        print("Google Drive ya montado en /content/drive")

ya_listo = (
    REUTILIZAR_SI_EXISTE
    and (BUNDLE_DIR / "bundle_openfe_fep06.json").is_file()
    and (BUNDLE_DIR / "openff_control" / "protein.pdb").is_file()
)
if ya_listo:
    print("Reutilizando bundle OpenFE FEP-06 ya extraído en", BUNDLE_DIR)
else:
    BUNDLE_DIR.mkdir(parents=True, exist_ok=True)
    zip_path = None
    if USE_DRIVE_INPUT:
        cand = Path(DRIVE_ZIP_PATH)
        if cand.is_file():
            zip_path = cand
            print("Usando bundle desde Drive:", zip_path)
        else:
            print(f"AVISO: no se encontró {cand} en Drive; solicitando subida manual...")
    if zip_path is None:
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

BUNDLE = json.loads((BUNDLE_DIR / "bundle_openfe_fep06.json").read_text(encoding="utf-8"))
for rel, esperado in BUNDLE["archivos_sha256"].items():
    p = BUNDLE_DIR / rel
    assert p.is_file(), f"Falta {rel} en el bundle"
    actual = hashlib.sha256(p.read_bytes()).hexdigest()
    assert actual == esperado, f"SHA-256 distinto en {rel}: {actual} != {esperado}"

# Copiar trazabilidad del bundle al destino permanente (escritura atómica con reintentos ante FUSE)
for nombre in ("bundle_openfe_fep06.json", "prerregistro.json", "verificacion_local.json"):
    for intento in range(5):
        try:
            tmp = STORE_DIR / (nombre + ".parcial")
            shutil.copyfile(BUNDLE_DIR / nombre, tmp)
            os.replace(tmp, STORE_DIR / nombre)
            break
        except OSError as exc:
            if intento == 4:
                raise
            print(f"Reintentando copia a Drive de {nombre} ({exc})...")
            time.sleep(2 ** intento)

print(
    f"Bundle FEP-06 verificado -> diana {BUNDLE['diana']} ({BUNDLE['pdb_id_referencia']}) | "
    f"{len(BUNDLE['ligandos'])} ligandos | {len(BUNDLE['aristas'])} aristas en ciclo cerrado | "
    f"commit MolDesign {BUNDLE['moldesign_commit'][:10]}"
)
print(f"Destino permanente (checkpoints y resultados): {STORE_DIR}")

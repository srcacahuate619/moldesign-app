#!/usr/bin/env python3
"""Materializa y verifica `tools/tinyasr/` para el instalador de MolDesign.

Construye la biblioteca nativa de TinyASR (`libtinyasr.so` en Linux,
`tinyasr.dll` en Windows, `libtinyasr.dylib` en macOS) desde el commit fijado
de `dkaraush/tinyasr` (Apache-2.0) y obtiene exactamente los dos pesos
fijados por SHA-256 (`en-es-it-pt.tzf.gz` Apache-2.0 y `silero_vad.onnx.gz`
MIT) sin descargar los otros 70 idiomas del repositorio upstream.

Uso:
    python scripts/stage_tinyasr.py --check
    python scripts/stage_tinyasr.py --write [--fuente <clon-tinyasr>]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESTINO = ROOT / "tools" / "tinyasr"

REPOSITORIO = "https://github.com/dkaraush/tinyasr"
COMMIT = "82df8aaa266baacd80f54f80459028dd24e55b31"
CRATE_TYPES_UPSTREAM = 'crate-type = ["rlib", "staticlib"]'
CRATE_TYPES_CON_CDYLIB = 'crate-type = ["rlib", "staticlib", "cdylib"]'

PESOS_FIJADOS: dict[str, str] = {
    "en-es-it-pt.tzf.gz": "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
    "silero_vad.onnx.gz": "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
}


def nombre_biblioteca(plataforma: str | None = None) -> str:
    destino = plataforma or sys.platform
    if destino == "win32":
        return "tinyasr.dll"
    if destino == "darwin":
        return "libtinyasr.dylib"
    return "libtinyasr.so"


def sha256_archivo(ruta: Path) -> str:
    h = hashlib.sha256()
    with ruta.open("rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


def hash_registrado(ruta_sha: Path) -> str | None:
    if not ruta_sha.is_file():
        return None
    for token in ruta_sha.read_text(encoding="utf-8").split():
        if len(token) == 64 and all(c in "0123456789abcdefABCDEF" for c in token):
            return token.lower()
    return None


def verificar(carpeta: Path | None = None, *, plataforma: str | None = None) -> list[str]:
    """Problemas en `tools/tinyasr/` (lista vacía = listo para empaquetar)."""
    objetivo = carpeta or DESTINO
    problemas: list[str] = []
    lib = nombre_biblioteca(plataforma)
    ruta_lib = objetivo / lib
    ruta_sha = objetivo / f"{lib}.sha256"
    if not ruta_lib.is_file():
        problemas.append(f"falta {lib}")
    else:
        esperado = hash_registrado(ruta_sha)
        if esperado is None:
            problemas.append(f"falta o es inválido {lib}.sha256")
        else:
            actual = sha256_archivo(ruta_lib)
            if actual != esperado:
                problemas.append(f"{lib}: SHA-256 {actual[:12]} != registrado {esperado[:12]}")
    if not (objetivo / "tinyasr.LICENSE").is_file():
        problemas.append("falta tinyasr.LICENSE")
    for nombre, esperado in PESOS_FIJADOS.items():
        ruta = objetivo / nombre
        if not ruta.is_file():
            problemas.append(f"falta {nombre}")
            continue
        actual = sha256_archivo(ruta)
        if actual != esperado:
            problemas.append(f"{nombre}: SHA-256 {actual[:12]} != fijado {esperado[:12]}")
    return problemas


def _run(cmd: list[str], cwd: Path) -> str:
    res = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        sys.stdout.write(res.stdout)
        sys.stderr.write(res.stderr)
        raise SystemExit(f"falló: {' '.join(cmd)}")
    return (res.stdout + res.stderr).strip()


def _preparar_fuente(destino_clon: Path) -> Path:
    destino_clon.mkdir(parents=True, exist_ok=True)
    _run(["git", "init"], destino_clon)
    _run(["git", "remote", "add", "origin", f"{REPOSITORIO}.git"], destino_clon)
    _run(["git", "fetch", "--depth=1", "--filter=blob:none", "origin", COMMIT], destino_clon)
    _run(["git", "sparse-checkout", "init", "--cone"], destino_clon)
    _run(["git", "sparse-checkout", "set", "src", "include"], destino_clon)
    _run(["git", "checkout", COMMIT], destino_clon)
    return destino_clon


def escribir(fuente: Path | None = None, destino: Path | None = None) -> None:
    objetivo = destino or DESTINO
    objetivo.mkdir(parents=True, exist_ok=True)
    lib = nombre_biblioteca()
    with tempfile.TemporaryDirectory(prefix="moldesign-tinyasr-build-") as tmp:
        clon = fuente.resolve() if fuente else _preparar_fuente(Path(tmp) / "tinyasr")
        head = _run(["git", "rev-parse", "HEAD"], clon)
        if head != COMMIT:
            raise SystemExit(f"el clon está en {head[:12]} y el commit fijado es {COMMIT[:12]}")

        cargo_toml = clon / "Cargo.toml"
        texto = cargo_toml.read_text(encoding="utf-8")
        if CRATE_TYPES_CON_CDYLIB not in texto:
            if CRATE_TYPES_UPSTREAM not in texto:
                raise SystemExit("Cargo.toml cambió su crate-type upstream; revisa antes de construir")
            cargo_toml.write_text(texto.replace(CRATE_TYPES_UPSTREAM, CRATE_TYPES_CON_CDYLIB, 1), encoding="utf-8")

        print(f"Construyendo {lib} desde dkaraush/tinyasr@{COMMIT[:12]} …", flush=True)
        _run(["cargo", "build", "--release", "--features", "c-api"], clon)
        compilada = clon / "target" / "release" / lib
        if not compilada.is_file():
            raise SystemExit(f"cargo no produjo {compilada}")
        rustc = _run(["rustc", "--version"], clon)

        tmp_lib = objetivo / f"{lib}.tmp"
        shutil.copyfile(compilada, tmp_lib)
        shutil.copymode(compilada, tmp_lib)
        tmp_lib.replace(objetivo / lib)
        digest = sha256_archivo(objetivo / lib)
        (objetivo / f"{lib}.sha256").write_text(f"{digest}  {lib}\n", encoding="utf-8")
        shutil.copyfile(clon / "LICENSE", objetivo / "tinyasr.LICENSE")
        (objetivo / "tinyasr.build.json").write_text(
            json.dumps(
                {
                    "repositorio": REPOSITORIO,
                    "commit": head,
                    "commit_fijado": COMMIT,
                    "otro_commit_permitido": False,
                    "plataforma": sys.platform,
                    "rustc": rustc,
                    "features": ["c-api"],
                    "parche": {"Cargo.toml": f"{CRATE_TYPES_UPSTREAM} -> {CRATE_TYPES_CON_CDYLIB}"},
                    "sha256": {
                        lib: digest,
                        "include/tinyasr.h": sha256_archivo(clon / "include" / "tinyasr.h"),
                        "src/ffi.rs": sha256_archivo(clon / "src" / "ffi.rs"),
                    },
                },
                indent=2,
                ensure_ascii=False,
            ) + "\n",
            encoding="utf-8",
        )

        for nombre, esperado in PESOS_FIJADOS.items():
            ruta = objetivo / nombre
            if ruta.is_file() and sha256_archivo(ruta) == esperado:
                continue
            blob = subprocess.run(
                ["git", "show", f"{COMMIT}:models/{nombre}"],
                cwd=clon, capture_output=True, check=False,
            )
            if blob.returncode != 0:
                raise SystemExit(f"no se pudo extraer models/{nombre}: {blob.stderr.decode('utf-8', 'replace')}")
            tmp_peso = objetivo / f"{nombre}.tmp"
            tmp_peso.write_bytes(blob.stdout)
            actual = sha256_archivo(tmp_peso)
            if actual != esperado:
                tmp_peso.unlink(missing_ok=True)
                raise SystemExit(f"{nombre}: SHA-256 {actual} != fijado {esperado}")
            tmp_peso.replace(ruta)

    problemas = verificar(objetivo)
    if problemas:
        raise SystemExit("tools/tinyasr no verificó:\n  " + "\n  ".join(problemas))
    print(f"{objetivo}: listo ({lib} + {len(PESOS_FIJADOS)} pesos verificados)")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--write", action="store_true", help="construye y materializa tools/tinyasr/")
    parser.add_argument("--check", action="store_true", help="verifica biblioteca y pesos fijados")
    parser.add_argument("--fuente", type=Path, default=None, help="clon local de dkaraush/tinyasr en el commit fijado")
    parser.add_argument("--destino", type=Path, default=None, help="directorio destino (por defecto tools/tinyasr/)")
    args = parser.parse_args(argv)
    if args.write:
        escribir(args.fuente, args.destino)
        return 0
    problemas = verificar(args.destino)
    if problemas:
        print("tools/tinyasr NO está listo:\n  " + "\n  ".join(problemas), file=sys.stderr)
        return 1
    objetivo = args.destino or DESTINO
    print(f"{objetivo} íntegro: {nombre_biblioteca()} + {len(PESOS_FIJADOS)} pesos fijados")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Corredor Unix/Linux del motor Molcy: replica `tools/molcy/scripts/correr_caso.ps1` sin PowerShell.

No modifica nada dentro de `tools/molcy/` (el manifiesto SHA-256 del motor se conserva intacto).
Códigos de salida: 0 = OK, 1 = FALLO, 3 = OMITIDO (el MP4 ya existía).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from utils.procesos import BANDERAS_SIN_VENTANA
except ImportError:  # pragma: no cover - si el script se ejecuta aislado sin backend/ en sys.path
    BANDERAS_SIN_VENTANA = 0

ADDON = "bl_ext.blender_org.molecularnodes"
ERROR_CODIFICAR = re.compile(r"Traceback|ENCODE_MAL|ENCODE_SIN_VERIFICAR|NO_SOBREESCRIBO")
CIERRE_OK = re.compile(r"CIERRE_AL_DIA|CIERRE_LISTO")


def _ahora() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")


def _append(path: Path, line: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", errors="replace") as stream:
        stream.write(line + "\n")


def _leer_desde(path: Path, offset: int) -> str:
    try:
        with path.open("rb") as stream:
            stream.seek(offset)
            return stream.read().decode("utf-8", errors="replace")
    except OSError:
        return ""


def _ejecutar_y_registrar(cmd: list[str], log_path: Path, *, cwd: Path | None = None) -> tuple[int, str]:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    trabajo = cwd or log_path.parent
    trabajo.mkdir(parents=True, exist_ok=True)
    with log_path.open("ab") as stream:
        offset = stream.tell()
        proc = subprocess.run(
            cmd,
            cwd=str(trabajo),
            stdout=stream,
            stderr=subprocess.STDOUT,
            check=False,
            creationflags=BANDERAS_SIN_VENTANA,
        )
    return proc.returncode, _leer_desde(log_path, offset)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ejecuta el pipeline de vídeo Molcy en Linux/Unix.")
    parser.add_argument("--pdb", required=True)
    parser.add_argument("--sufijo", required=True)
    parser.add_argument("--carpeta", required=True)
    parser.add_argument("--formato", default="biblioteca")
    parser.add_argument("--renderizador", choices=("cpu", "gpu"), default="gpu")
    parser.add_argument("--guion", default="sitio_activo")
    parser.add_argument("--sujeto", default="ligando_cocristal")
    parser.add_argument("--root", default="")
    parser.add_argument("--blender", default=os.environ.get("MOLCY_BLENDER", ""))
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--ajustes", default="")
    parser.add_argument("--solo-construir", action="store_true")
    args = parser.parse_args(argv)

    root = Path(args.root) if args.root else Path(__file__).resolve().parents[3] / "tools" / "molcy"
    carpeta = Path(args.carpeta)
    estado_path = carpeta / "_molcy_estado.log"
    log_path = carpeta / f"run_{args.formato}_{args.sufijo}.log"
    marca_fallo = carpeta / f"FALLO_{args.formato}_{args.sufijo}.txt"
    render_dir = carpeta / f"render_{args.formato}_{args.sufijo}"
    over_dir = carpeta / f"render_{args.formato}_{args.sufijo}_titulo"
    mp4 = carpeta / f"{args.pdb}_{args.guion}_{args.formato}_{args.sufijo}.mp4"
    build = carpeta / f"build_{args.formato}_{args.sufijo}.json"

    maestro = root / "scripts" / "maestro.py"
    cierre_py = root / "scripts" / "marca" / "cierre.py"
    contraste = root / "scripts" / "salida" / "contraste.py"
    codificar = root / "scripts" / "salida" / "codificar.py"
    sellar = root / "scripts" / "salida" / "sellar_mp4.py"
    postcheck = root / "scripts" / "salida" / "postcheck_nitidez.py"

    def estado(mensaje: str) -> None:
        _append(estado_path, f"{_ahora()} [{args.pdb}/{args.formato}/{args.sufijo}] {mensaje}")

    def log(mensaje: str) -> None:
        _append(log_path, f"{_ahora()} {mensaje}")

    def fallo(motivo: str) -> int:
        carpeta.mkdir(parents=True, exist_ok=True)
        marca_fallo.write_text(
            f"FALLO {args.pdb} | {args.formato} | {args.sufijo} | {motivo} | {_ahora()}\n",
            encoding="utf-8",
        )
        log(f"FALLO {motivo}")
        estado(f"FALLO {motivo}")
        return 1

    estado("INICIO")
    marca_fallo.unlink(missing_ok=True)
    if not args.blender or not Path(args.blender).is_file():
        return fallo(f"SIN_BLENDER({args.blender})")
    if not args.solo_construir and mp4.exists():
        log("VIDEO_YA_EXISTE: no se sobrescribe (usa otro --sufijo)")
        estado("OMITIDO video ya existe")
        return 3

    log("RUN_START")
    extra: list[str] = []
    if args.solo_construir:
        extra.append("--solo-construir")
    if args.ajustes:
        if not Path(args.ajustes).is_file():
            return fallo(f"SIN_AJUSTES({args.ajustes})")
        extra.extend(["--ajustes", args.ajustes])

    cmd_maestro = [
        args.blender, "-b", "--factory-startup", "--addons", ADDON,
        "--python", str(maestro), "--",
        args.pdb, "--guion", args.guion, "--sujeto", args.sujeto,
        "--formato", args.formato, "--renderizador", args.renderizador,
        "--sufijo", args.sufijo, "--experimental-look", *extra,
    ]
    rc, nuevas = _ejecutar_y_registrar(cmd_maestro, log_path)
    if "QC_ABORTADO" in nuevas:
        return fallo("QC_ABORTADO")
    if rc != 0:
        return fallo(f"MAESTRO_EXIT_{rc}")
    if "Traceback" in nuevas:
        return fallo("TRACEBACK_MAESTRO")

    if args.solo_construir:
        if "CONSTRUIDO_OK" not in nuevas:
            return fallo("SIN_CONSTRUIDO_OK")
        log("RUN_DONE (solo construir)")
        estado("OK solo construir")
        return 0

    if not build.is_file():
        return fallo("SIN_ACTA_FINAL")
    try:
        acta = json.loads(build.read_text(encoding="utf-8"))
        esperados = int(
            acta["fotogramas_render_unicos"]
            if acta.get("fotogramas_render_unicos") is not None
            else acta["fotogramas"]
        )
        fps = int(acta["formato"]["fps"])
        ancho = int(acta["formato"]["ancho"])
        alto = int(acta["formato"]["alto"])
    except (OSError, ValueError, KeyError, TypeError):
        return fallo("ACTA_ILEGIBLE")

    pngs = len(list(render_dir.glob("*.png"))) if render_dir.is_dir() else 0
    if pngs < esperados:
        return fallo(f"MAESTRO_SIN_RENDER({pngs}/{esperados})")
    estado("MAESTRO_OK")

    idioma = "en" if os.environ.get("MOLCY_IDIOMA") == "en" else "es"
    try:
        cierre_s = float(acta.get("formato", {}).get("cierre_s") or 0.0)
    except (TypeError, ValueError):
        cierre_s = 0.0
    if cierre_s < 3.0:
        return fallo("SIN_CIERRE")

    base_cache = os.environ.get("MOLCY_BRAND_CACHE_DIR")
    if base_cache:
        cierre_dir = Path(base_cache) / f"{args.formato}_{args.renderizador}_{idioma}"
    else:
        cierre_dir = root / "moldesign" / "assets" / "marca" / "cierre" / f"{args.formato}_{args.renderizador}_{idioma}"
    cmd_cierre = [
        args.blender, "-b", "--factory-startup", "--python", str(cierre_py), "--",
        "--formato", args.formato, "--renderizador", args.renderizador,
        "--salida", str(cierre_dir), "--si-falta",
    ]
    _rc_cierre, nuevas = _ejecutar_y_registrar(cmd_cierre, log_path)
    if not CIERRE_OK.search(nuevas):
        return fallo("CIERRE_FALLO")
    cierre_manifiesto = cierre_dir / "manifiesto.json"
    estado("CIERRE_OK")

    args_codificar = [str(render_dir), str(mp4), str(fps), "0", "0"]
    if over_dir.is_dir() and any(over_dir.glob("*.png")):
        rc_contraste, _ = _ejecutar_y_registrar([args.python, str(contraste), str(over_dir), str(build)], log_path)
        if rc_contraste != 0:
            return fallo("CONTRASTE_FALLO")
        args_codificar.append(str(over_dir))
    else:
        log("SIN_CAPA_TITULO")

    args_codificar.extend(["--cierre", str(cierre_dir)])
    cmd_codificar = [args.blender, "-b", "--factory-startup", "--python", str(codificar), "--", *args_codificar]
    rc_codificar, nuevas = _ejecutar_y_registrar(cmd_codificar, log_path)
    if rc_codificar != 0:
        return fallo(f"CODIFICAR_EXIT_{rc_codificar}")
    if ERROR_CODIFICAR.search(nuevas):
        return fallo("CODIFICAR_FALLO")
    if not mp4.is_file():
        return fallo("SIN_MP4")
    if "ENCODE_VERIFICADO" not in nuevas:
        return fallo("ENCODE_SIN_VERIFICAR")
    estado("ENCODE_OK")

    cmd_sellar = [args.python, str(sellar), str(mp4), str(build), "--cierre", str(cierre_manifiesto)]
    rc_sellar, _ = _ejecutar_y_registrar(cmd_sellar, log_path)
    if rc_sellar != 0:
        return fallo(f"SELLAR_EXIT_{rc_sellar}")
    if Path(f"{mp4}.sha256").is_file():
        log("SELLO_OK")
    else:
        return fallo("SELLO_FALLO")

    cuadro = 60
    capa = acta.get("capa_titulo") or {}
    if isinstance(capa, dict):
        if capa.get("cuadro_nitidez"):
            cuadro = int(capa["cuadro_nitidez"])
        elif isinstance(capa.get("ventana"), list) and len(capa["ventana"]) >= 2:
            cuadro = int((capa["ventana"][0] + capa["ventana"][1]) / 2)
    cmd_post = [args.blender, "-b", "--factory-startup", "--python", str(postcheck), "--",
                str(mp4), str(cuadro), str(ancho), str(alto)]
    _ejecutar_y_registrar(cmd_post, log_path)
    log("RUN_DONE")
    estado("OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

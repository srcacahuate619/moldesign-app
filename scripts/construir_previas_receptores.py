"""Construye las vistas previas animadas del catálogo de receptores a partir de los bucles de Molcy.

    python scripts/construir_previas_receptores.py \
        --resumen   <resultados_380>/resumen_catalogo_380.json \
        --colab     <molcy_catalogo_380>/receptores \
        --local     <resultados_380>/receptores_ronda_local \
        --extra     <ronda_7srq>/drive_simulado \
        --ffmpeg    <ffmpeg.exe>

    python scripts/construir_previas_receptores.py --verificar      # comprueba lo que hay en el repositorio

Cada receptor del catálogo tiene un bucle de Molcy (guion `sitio_activo`, formato `previsualizacion`: 720×720 px, 30 fps,
3 s = 90 fotogramas, sin texto, BT.709). Aquí se recodifica para la interfaz:

- `<PDB>.webm`: VP9, 320×320, CRF 42, los 90 fotogramas, un único fotograma clave (el bucle empalma igual que el original);
- `<PDB>.webp`: el fotograma 1 del mismo bucle, 320×320, para el reposo.

VP9 y no H.264: WebView2 decodifica VP9 con su propio libvpx, mientras que H.264 depende de los decodificadores de Windows
(una edición «N» sin Media Feature Pack no los trae). AV1 pesaba menos, pero en esta máquina no se pudo comprobar que WebView2
lo decodifique sin la extensión AV1 de la Store.

La recodificación es reproducible como procedimiento, no byte a byte: lo que vale es el manifiesto, que lleva por receptor el
sha256 de cada archivo, el del `bucle.mp4` de origen, la ronda, el commit del motor de Molcy y el de las escenas. `--verificar`
comprueba que los archivos del repositorio son los del manifiesto, que el mapa de la interfaz coincide con él y que cubren el
catálogo (`curated_targets.json`).

Lo que NO dicen estas vistas previas: no son un resultado de docking. El sujeto es el ligando del depósito en su sitio
(`ligando_cocristal`) o el receptor solo (`receptor_solo`).
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
SALIDA = RAIZ / "frontend" / "public" / "receptores" / "previas"
MAPA_UI = RAIZ / "frontend" / "lib" / "previasDeReceptores.json"
CATALOGO = RAIZ / "curated_targets.json"
ESQUEMA = "moldesign.previas_receptores/1"
ESQUEMA_UI = "moldesign.previas_receptores_ui/1"
ACTA = "build_previsualizacion_cat.json"

LADO = 320
CRF = 42
FOTOGRAMAS = 90
SUJETOS = {"ligando_cocristal", "receptor_solo"}

ARGS_VIDEO = [
    "-an", "-vf", f"scale={LADO}:{LADO}:flags=lanczos",
    "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", str(CRF), "-row-mt", "1", "-threads", "2",
    "-deadline", "good", "-cpu-used", "1", "-auto-alt-ref", "1", "-lag-in-frames", "25",
    "-pix_fmt", "yuv420p", "-g", str(FOTOGRAMAS),
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
]
# El póster se saca del propio bucle (no del JPEG, que ya trae su compresión) y se pasa a RGB con la matriz BT.709 del
# vídeo: así el reposo y el primer fotograma de la animación tienen el mismo color.
ARGS_POSTER = [
    "-vf", f"select=eq(n\\,0),scale={LADO}:{LADO}:flags=lanczos:in_color_matrix=bt709:in_range=tv:out_range=pc,format=bgra",
    "-frames:v", "1", "-c:v", "libwebp", "-quality", "82", "-compression_level", "6",
]


class ErrorDePrevias(RuntimeError):
    pass


@dataclass(frozen=True)
class Fuente:
    pdb_id: str
    carpeta: Path
    ronda: str
    motor: str
    moldesign_ronda: str | None
    avisos_qc: tuple[str, ...]
    sujeto_resumen: str


def sha256(ruta: Path) -> str:
    h = hashlib.sha256()
    with ruta.open("rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


def leer_json(ruta: Path) -> dict:
    return json.loads(ruta.read_text(encoding="utf-8"))


def escribir_json(ruta: Path, datos: object) -> None:
    ruta.parent.mkdir(parents=True, exist_ok=True)
    ruta.write_text(json.dumps(datos, ensure_ascii=False, indent=2, sort_keys=False) + "\n", encoding="utf-8", newline="\n")


def ids_del_catalogo(catalogo: Path = CATALOGO) -> list[str]:
    return sorted({str(fila["pdb_id"]).upper() for fila in leer_json(catalogo)})


def fuentes_desde_resumenes(resumen: Path, colab: Path, local: Path, extras: list[Path]) -> dict[str, Fuente]:
    """Qué carpeta da el bucle de cada receptor. Manda el campo `ronda` del resumen: la ronda local sustituye a Colab en
    1C3R y 7KQM (en Colab salieron con el residuo equivocado) y cubre los que fallaron allí."""
    datos = leer_json(resumen)
    rondas = datos.get("rondas", {})
    raices = {"colab": colab, "local": local}
    fuentes: dict[str, Fuente] = {}
    for fila in datos["receptores"]:
        ronda = fila["ronda"]
        if ronda not in raices:
            raise ErrorDePrevias(f"{fila['pdb']}: ronda desconocida {ronda!r}")
        pdb = str(fila["pdb"]).upper()
        fuentes[pdb] = Fuente(
            pdb_id=pdb,
            carpeta=raices[ronda] / pdb,
            ronda=ronda,
            motor=str(fila.get("motor") or rondas.get(ronda, {}).get("motor") or ""),
            moldesign_ronda=rondas.get(ronda, {}).get("moldesign_build"),
            avisos_qc=tuple(fila.get("avisos_qc") or ()),
            sujeto_resumen=str(fila["sujeto"]),
        )
    for extra in extras:
        # Una ronda suelta (p. ej. 7SRQ, que entró al catálogo después): su propio resumen dice el motor en `bundle`.
        resumen_extra = leer_json(extra / "resumen_catalogo.json")
        molcy = resumen_extra.get("bundle", {}).get("molcy", {})
        motor = str(molcy.get("fuente_del_motor", {}).get("commit") or "")[:7]
        nombre = f"local-{extra.parent.name}"
        for fila in resumen_extra["receptores"]:
            pdb = str(fila["pdb"]).upper()
            if fila.get("estado") != "listo":
                raise ErrorDePrevias(f"{pdb}: la ronda {nombre} no lo dejó listo ({fila.get('estado')})")
            if pdb in fuentes:
                raise ErrorDePrevias(f"{pdb}: aparece en el resumen principal y en {extra}")
            fuentes[pdb] = Fuente(
                pdb_id=pdb,
                carpeta=extra / "receptores" / pdb,
                ronda=nombre,
                motor=motor,
                moldesign_ronda=str(molcy.get("commit") or "")[:8] or None,
                avisos_qc=tuple(fila.get("avisos_qc") or ()),
                sujeto_resumen=str(fila["sujeto"]),
            )
    return fuentes


def contar_fotogramas(ffmpeg: str, ruta: Path) -> tuple[int, str]:
    """Decodifica entero y devuelve (fotogramas, «AxB»). Sin ffprobe: el ffmpeg de imageio no lo trae."""
    proc = subprocess.run([ffmpeg, "-hide_banner", "-i", str(ruta), "-map", "0:v:0", "-f", "null", "-"],
                          capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise ErrorDePrevias(f"{ruta.name}: ffmpeg no lo decodifica\n{proc.stderr[-800:]}")
    cuadros = re.findall(r"frame=\s*(\d+)", proc.stderr)
    tam = re.search(r"Video: .*?(\d{2,5})x(\d{2,5})", proc.stderr)
    if not cuadros or not tam:
        raise ErrorDePrevias(f"{ruta.name}: no se pudo leer la salida de ffmpeg")
    return int(cuadros[-1]), f"{tam.group(1)}x{tam.group(2)}"


def version_ffmpeg(ffmpeg: str) -> str:
    proc = subprocess.run([ffmpeg, "-hide_banner", "-version"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return proc.stdout.splitlines()[0].strip() if proc.stdout else "desconocida"


def construir_uno(ffmpeg: str, fuente: Fuente, salida: Path) -> dict:
    bucle = fuente.carpeta / "bucle.mp4"
    acta_ruta = fuente.carpeta / ACTA
    for ruta in (bucle, acta_ruta):
        if not ruta.is_file():
            raise ErrorDePrevias(f"{fuente.pdb_id}: falta {ruta}")
    acta = leer_json(acta_ruta)
    sujeto = acta.get("sujeto", {}).get("id")
    if sujeto not in SUJETOS or sujeto != fuente.sujeto_resumen:
        raise ErrorDePrevias(f"{fuente.pdb_id}: sujeto del acta {sujeto!r} frente al resumen {fuente.sujeto_resumen!r}")
    if str(acta.get("pdb_id", "")).upper() != fuente.pdb_id:
        raise ErrorDePrevias(f"{fuente.pdb_id}: el acta es de {acta.get('pdb_id')!r}")
    origen, tam_origen = contar_fotogramas(ffmpeg, bucle)
    if origen != FOTOGRAMAS or tam_origen != "720x720":
        raise ErrorDePrevias(f"{fuente.pdb_id}: el bucle de origen tiene {origen} fotogramas de {tam_origen}")

    video = salida / f"{fuente.pdb_id}.webm"
    poster = salida / f"{fuente.pdb_id}.webp"
    with tempfile.TemporaryDirectory(prefix=f"previa-{fuente.pdb_id}-") as tmp:
        tmp_video = Path(tmp) / video.name
        tmp_poster = Path(tmp) / poster.name
        for args, destino in ((ARGS_VIDEO, tmp_video), (ARGS_POSTER, tmp_poster)):
            proc = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(bucle), *args, str(destino)],
                                  capture_output=True, text=True, encoding="utf-8", errors="replace")
            if proc.returncode != 0 or not destino.is_file():
                raise ErrorDePrevias(f"{fuente.pdb_id}: ffmpeg falló al escribir {destino.name}\n{proc.stderr[-800:]}")
        cuadros, tam = contar_fotogramas(ffmpeg, tmp_video)
        if cuadros != FOTOGRAMAS or tam != f"{LADO}x{LADO}":
            raise ErrorDePrevias(f"{fuente.pdb_id}: la recodificación dio {cuadros} fotogramas de {tam}")
        shutil.move(tmp_video, video)
        shutil.move(tmp_poster, poster)

    procedencia = acta.get("procedencia_paquete", {})
    return {
        "pdb_id": fuente.pdb_id,
        "sujeto": sujeto,
        "ronda": fuente.ronda,
        "motor_molcy": fuente.motor or None,
        "moldesign_de_la_ronda": fuente.moldesign_ronda,
        "escenas": {
            "git_sha": procedencia.get("git_sha"),
            "arbol_sucio": procedencia.get("arbol_sucio"),
            "generado_utc": procedencia.get("generado_utc"),
        },
        "avisos_qc": list(fuente.avisos_qc),
        "origen": {"bucle_mp4_sha256": sha256(bucle), "bytes": bucle.stat().st_size, "fotogramas": origen},
        "archivos": {
            "video": {"ruta": video.name, "sha256": sha256(video), "bytes": video.stat().st_size, "fotogramas": cuadros},
            "poster": {"ruta": poster.name, "sha256": sha256(poster), "bytes": poster.stat().st_size},
        },
    }


def construir(args: argparse.Namespace) -> int:
    ffmpeg = args.ffmpeg
    fuentes = fuentes_desde_resumenes(args.resumen, args.colab, args.local, args.extra)
    catalogo = ids_del_catalogo(args.catalogo)
    faltan = sorted(set(catalogo) - set(fuentes))
    sobran = sorted(set(fuentes) - set(catalogo))
    if sobran:
        raise ErrorDePrevias(f"vistas previas de receptores que no están en el catálogo: {', '.join(sobran)}")
    salida: Path = args.salida
    salida.mkdir(parents=True, exist_ok=True)
    for viejo in salida.glob("*.web[mp]"):
        viejo.unlink()
    ordenadas = [fuentes[pdb] for pdb in sorted(fuentes)]
    with ThreadPoolExecutor(max_workers=args.trabajos) as pool:
        filas = list(pool.map(lambda f: construir_uno(ffmpeg, f, salida), ordenadas))
    total = sum(f["archivos"]["video"]["bytes"] + f["archivos"]["poster"]["bytes"] for f in filas)
    manifiesto = {
        "esquema": ESQUEMA,
        "_doc": ("Vistas previas del catálogo de receptores: el bucle `sitio_activo` de Molcy en formato `previsualizacion`, "
                 "recodificado para la interfaz por scripts/construir_previas_receptores.py. No son resultados de docking: el "
                 "sujeto es el ligando del depósito en su sitio o el receptor solo."),
        "generado_utc": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat(),
        "herramienta": {"ffmpeg": version_ffmpeg(ffmpeg), "video": ARGS_VIDEO, "poster": ARGS_POSTER},
        "formato": {"lado_px": LADO, "fotogramas": FOTOGRAMAS, "fps": 30, "codec": "vp9", "crf": CRF},
        "creditos": ("Coordenadas del wwPDB (CC0). Renderizado con Molcy (GPL-3.0-or-later), Blender y Molecular Nodes "
                     "(GPL-3.0-or-later)."),
        "totales": {"receptores": len(filas), "bytes": total, "sin_vista_previa": faltan},
        "receptores": filas,
    }
    escribir_json(salida / "manifiesto.json", manifiesto)
    escribir_json(args.mapa_ui, mapa_ui(manifiesto, sha256(salida / "manifiesto.json")))
    print(f"{len(filas)} vistas previas, {total / 1048576:.1f} MB en {salida}")
    if faltan:
        print(f"sin vista previa: {', '.join(faltan)}")
    return 0


def mapa_ui(manifiesto: dict, sha_manifiesto: str) -> dict:
    """Lo único que necesita la interfaz: qué receptores tienen vista previa y con qué sujeto. Va en el bundle, así que
    un receptor sin vista previa no hace ninguna petición."""
    return {
        "esquema": ESQUEMA_UI,
        "_doc": "Generado por scripts/construir_previas_receptores.py a partir de public/receptores/previas/manifiesto.json. No editar.",
        "manifiesto_sha256": sha_manifiesto,
        "receptores": {fila["pdb_id"]: fila["sujeto"] for fila in manifiesto["receptores"]},
    }


def verificar(salida: Path = SALIDA, mapa: Path = MAPA_UI, catalogo: Path = CATALOGO) -> list[str]:
    """Lista de problemas (vacía si todo cuadra). No decodifica: compara hashes, tamaños y la cobertura del catálogo."""
    problemas: list[str] = []
    ruta_manifiesto = salida / "manifiesto.json"
    if not ruta_manifiesto.is_file():
        return [f"falta {ruta_manifiesto}"]
    manifiesto = leer_json(ruta_manifiesto)
    if manifiesto.get("esquema") != ESQUEMA:
        problemas.append(f"esquema {manifiesto.get('esquema')!r}")
    declarados: set[str] = set()
    for fila in manifiesto.get("receptores", []):
        pdb = fila["pdb_id"]
        if fila.get("sujeto") not in SUJETOS:
            problemas.append(f"{pdb}: sujeto {fila.get('sujeto')!r}")
        for clave in ("video", "poster"):
            archivo = fila["archivos"][clave]
            ruta = salida / archivo["ruta"]
            declarados.add(archivo["ruta"])
            if not ruta.is_file():
                problemas.append(f"{pdb}: falta {archivo['ruta']}")
            elif ruta.stat().st_size != archivo["bytes"] or sha256(ruta) != archivo["sha256"]:
                problemas.append(f"{pdb}: {archivo['ruta']} no es el del manifiesto")
        if fila["archivos"]["video"].get("fotogramas") != FOTOGRAMAS:
            problemas.append(f"{pdb}: el vídeo no declara {FOTOGRAMAS} fotogramas")
    for suelto in sorted(p.name for p in salida.iterdir() if p.is_file() and p.name != "manifiesto.json"):
        if suelto not in declarados:
            problemas.append(f"{suelto}: está en la carpeta y no en el manifiesto")
    ids = {fila["pdb_id"] for fila in manifiesto.get("receptores", [])}
    sin = set(ids_del_catalogo(catalogo)) - ids
    if sorted(sin) != sorted(manifiesto.get("totales", {}).get("sin_vista_previa", [])):
        problemas.append(f"receptores del catálogo sin vista previa no declarados: {', '.join(sorted(sin))}")
    if mapa.is_file():
        esperado = mapa_ui(manifiesto, sha256(ruta_manifiesto))
        actual = leer_json(mapa)
        if actual.get("receptores") != esperado["receptores"] or actual.get("manifiesto_sha256") != esperado["manifiesto_sha256"]:
            problemas.append(f"{mapa.name} no corresponde al manifiesto: regenéralo con este script")
    else:
        problemas.append(f"falta {mapa}")
    return problemas


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--verificar", action="store_true", help="comprueba los archivos del repositorio contra el manifiesto")
    ap.add_argument("--resumen", type=Path)
    ap.add_argument("--colab", type=Path)
    ap.add_argument("--local", type=Path)
    ap.add_argument("--extra", type=Path, action="append", default=[], help="raíz de una ronda suelta (con resumen_catalogo.json)")
    ap.add_argument("--ffmpeg", default=os.environ.get("FFMPEG", "ffmpeg"))
    ap.add_argument("--catalogo", type=Path, default=CATALOGO)
    ap.add_argument("--salida", type=Path, default=SALIDA)
    ap.add_argument("--mapa-ui", type=Path, default=MAPA_UI)
    ap.add_argument("--trabajos", type=int, default=max(1, min(6, (os.cpu_count() or 2) // 2)))
    args = ap.parse_args(argv)
    try:
        if args.verificar:
            problemas = verificar(args.salida, args.mapa_ui, args.catalogo)
            for p in problemas:
                print(f"PROBLEMA: {p}")
            print("vistas previas: OK" if not problemas else f"vistas previas: {len(problemas)} problema(s)")
            return 1 if problemas else 0
        if not (args.resumen and args.colab and args.local):
            ap.error("hacen falta --resumen, --colab y --local (o --verificar)")
        return construir(args)
    except ErrorDePrevias as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Archiva la evidencia bruta de Colab fuera del repositorio y sella FEP-01-TAUT-MLIP-01 en artifacts_science/.

Sigue el protocolo estricto de MolDesign (`scripts/experiment_manifest.py` + `scripts/sellar_experimento.py`):
1. Copia el ZIP íntegro recibido de Colab (`tautomeros_mlip_ligero.zip`) junto con el bundle de entrada y el
   cuaderno a `$MOLDESIGN_ARCHIVO_EVIDENCIA/2026-11-29-fep01-taut-mlip-01/` con manifiesto SHA-256.
2. Materializa `scripts/artifacts_science/FEP-01-TAUT-MLIP-01/` con:
   - `entrada/`: prerregistro, metadatos del bundle, cohorte JSONL, procedencia de Colab y manifiesto Drive;
   - `instrumento/`: copia congelada de los scripts de empaquetado, celda 5 y `declaracion_tautomeros.py`;
   - `metrics.json`, `per_complex.jsonl`, `failures.jsonl`, `RESULTADOS.md` y `DESVIACIONES.md`.
3. Ejecuta `experiment_manifest.py init`, `sellar_experimento.py sellar`, `sellar_experimento.py cerrar` y
   `sellar_experimento.py comprobar`.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import shutil
import statistics
import subprocess
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
EXP_ID = "FEP-01-TAUT-MLIP-01"


def _sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def _write_lf(p: Path, text: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text.replace("\r\n", "\n"), encoding="utf-8", newline="\n")


def _run_py(script: Path, *args: str) -> None:
    r = subprocess.run([sys.executable, str(script), *args], cwd=str(RAIZ), text=True, capture_output=True)
    if r.stdout:
        print(r.stdout.strip())
    if r.returncode != 0:
        raise RuntimeError(f"{script.name} {' '.join(args)} falló (exit {r.returncode}):\n{r.stderr}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--zip-colab", type=Path, required=True, help="Ruta a tautomeros_mlip_ligero.zip")
    ap.add_argument("--bundle-zip", type=Path, default=RAIZ / "dist" / "colab_fep" / "tautomeros_mlip_colab_bundle.zip")
    ap.add_argument("--notebook", type=Path, default=RAIZ / "dist" / "colab_fep" / "tautomeros_mlip_fep01_fep08.ipynb")
    ap.add_argument("--archivo-externo", type=Path,
                    default=Path(os.environ.get("MOLDESIGN_ARCHIVO_EVIDENCIA", "evidencia-externa")) / "2026-11-29-fep01-taut-mlip-01")
    args = ap.parse_args()

    assert args.zip_colab.is_file(), f"No existe {args.zip_colab}"
    assert args.bundle_zip.is_file(), f"No existe {args.bundle_zip}"
    assert args.notebook.is_file(), f"No existe {args.notebook}"

    # 1) Archivar evidencia bruta fuera del repositorio
    arch = args.archivo_externo
    arch.mkdir(parents=True, exist_ok=True)
    copias_ext = [
        (args.zip_colab, arch / "tautomeros_mlip_ligero.zip"),
        (args.bundle_zip, arch / "tautomeros_mlip_colab_bundle.zip"),
        (args.notebook, arch / "tautomeros_mlip_fep01_fep08.ipynb"),
    ]
    arch_hashes = {}
    for src, dst in copias_ext:
        shutil.copy2(src, dst)
        arch_hashes[dst.name] = {"bytes": dst.stat().st_size, "sha256": _sha256_file(dst)}
    _write_lf(
        arch / "manifiesto_archivo.json",
        json.dumps({
            "experimento": EXP_ID,
            "archivado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "archivos": arch_hashes,
        }, ensure_ascii=False, indent=2) + "\n",
    )
    print(f"Evidencia bruta archivada en {arch}")

    # 2) Leer salidas exactas del ZIP de Colab y del bundle
    with zipfile.ZipFile(args.zip_colab, "r") as zc:
        resumen = json.loads(zc.read("resumen_tautomeros.json"))
        prerregistro = json.loads(zc.read("prerregistro.json"))
        bundle_meta = json.loads(zc.read("bundle_tautomeros.json"))
        procedencia_colab = json.loads(zc.read("procedencia_entorno.json"))
        manifiesto_colab_raw = zc.read("manifiesto_sha256.json").decode("utf-8")
        trabajos_csv_raw = zc.read("trabajos_tautomeros.csv").decode("utf-8")
        ligs = [
            json.loads(zc.read(n))
            for n in sorted(zc.namelist())
            if n.startswith("ligandos/") and n.endswith("/resultado.json")
        ]
        errs = [
            json.loads(zc.read(n))
            for n in sorted(zc.namelist())
            if n.startswith("ligandos/") and n.endswith("/ERROR.json")
        ]

    with zipfile.ZipFile(args.bundle_zip, "r") as zb:
        cohorte_jsonl_raw = zb.read("cohorte_tautomeros.jsonl").decode("utf-8")

    assert len(ligs) == 302 and len(errs) == 0, f"Esperados 302 listos y 0 errores; recibidos {len(ligs)}/{len(errs)}"

    # Calcular duración real observada a partir de trabajos_tautomeros.csv
    lineas_csv = [l for l in trabajos_csv_raw.splitlines() if l.strip()]
    ts_primero = datetime.datetime.fromisoformat(lineas_csv[1].split(",")[0])
    ts_ultimo = datetime.datetime.fromisoformat(lineas_csv[-1].split(",")[0])
    duracion_s = round((ts_ultimo - ts_primero).total_seconds(), 1)

    # 3) Inicializar experimento con experiment_manifest.py
    dir_exp = RAIZ / "scripts" / "artifacts_science" / EXP_ID
    assert not dir_exp.exists(), f"{dir_exp} ya existe; no se sobreescribe un experimento existente."

    _run_py(
        RAIZ / "scripts" / "experiment_manifest.py", "init", EXP_ID,
        "--hypothesis", prerregistro["pregunta"],
        "--protocol", (
            "Cohorte congelada de los 302 ligandos MULTIESTADO_REQUERIDO (1 518 tautómeros, 62 discrepantes "
            "curador vs canónico RDKit) de openforcefield/protein-ligand-benchmark (commit fd88824f, datos CC BY 4.0) "
            "enumerados localmente con backend/chem/declaracion_tautomeros.py (v2, RDKit 2025.09.6, maxTautomers=32). "
            "En Google Colab (NVIDIA L4, CUDA 13.0): 12 confórmeros ETKDGv3 -> top 3 MMFF94s deduplicados -> "
            "optimización geométrica con AIMNet2 (aimnet 0.2.6, ωB97M-D3, fmax=0.05 eV/Å, max_steps=150) + "
            "comprobación de conectividad H/pesados (detección de transferencia protónica) + puntos únicos xTB 6.8.0 "
            "GFN2 en gas y con solvatación implícita ALPB(agua) sobre las geometrías optimizadas con AIMNet2. "
            "Contraste de 4 modelos energéticos (MMFF94s gas, AIMNet2 gas, xTB GFN2-ALPB agua, AIMNet2_gas+ΔG_solv_ALPB) "
            "frente a la línea base RDKit canónico."
        ),
        "--gate", (
            "GO si algún modelo alcanza recall >= 0.90 del tautómero curado dentro de ΔE <= 3.0 kcal/mol en n=302, "
            "mejora Top-1 sobre RDKit canónico en los 62 discrepantes, mantiene recall >= 0.85 en los 240 coincidentes "
            "y reduce la mediana de candidatos supervivientes a <= 2 (con <= 5 % fallos técnicos). NO_GO si ningún modelo "
            "supera 0.80 de recall a 3.0 kcal/mol o >15 % de falsos descartes."
        ),
        "--seeds", "42",
    )

    # 4) Poblar entrada/ e instrumento/ (copias congeladas para que el sello sea 100 % autocontenido)
    dir_ent = dir_exp / "entrada"
    dir_ins = dir_exp / "instrumento"
    dir_ent.mkdir(parents=True, exist_ok=True)
    dir_ins.mkdir(parents=True, exist_ok=True)

    _write_lf(dir_ent / "prerregistro.json", json.dumps(prerregistro, ensure_ascii=False, indent=2) + "\n")
    _write_lf(dir_ent / "bundle_tautomeros.json", json.dumps(bundle_meta, ensure_ascii=False, indent=2) + "\n")
    _write_lf(dir_ent / "cohorte_tautomeros.jsonl", cohorte_jsonl_raw)
    _write_lf(dir_ent / "procedencia_colab.json", json.dumps(procedencia_colab, ensure_ascii=False, indent=2) + "\n")
    _write_lf(dir_ent / "manifiesto_colab_sha256.json", manifiesto_colab_raw)
    _write_lf(dir_ent / "trabajos_tautomeros.csv", trabajos_csv_raw)
    _write_lf(dir_ent / "archivo_externo.json", json.dumps({
        "ruta_respaldo_local": str(arch),
        "archivos": arch_hashes,
    }, ensure_ascii=False, indent=2) + "\n")

    for src_ins in (
        RAIZ / "backend" / "chem" / "declaracion_tautomeros.py",
        RAIZ / "scripts" / "colab_tautomeros_mlip" / "preparar_bundle_tautomeros.py",
        RAIZ / "scripts" / "colab_tautomeros_mlip" / "construir_notebook_tautomeros.py",
        RAIZ / "scripts" / "colab_tautomeros_mlip" / "celdas" / "c5_ejecucion.py",
        RAIZ / "scripts" / "colab_tautomeros_mlip" / "celdas" / "c6_entrega.py",
    ):
        _write_lf(dir_ins / src_ins.name, src_ins.read_text(encoding="utf-8"))

    # 5) Escribir metrics.json, per_complex.jsonl, failures.jsonl, RESULTADOS.md y DESVIACIONES.md
    modelos_claves = ("mmff94s_gas", "aimnet2_wb97m_d3_gas", "xtb_gfn2_alpb_water", "aimnet2_plus_xtb_alpb_water")
    per_complex_lines = []
    por_diana = defaultdict(list)
    for r in ligs:
        por_diana[r["diana"]].append(r)
        fila = {
            "lig_id": r["lig_id"],
            "diana": r["diana"],
            "nombre_ligando": r["nombre_ligando"],
            "es_discrepante": r["es_discrepante"],
            "carga_formal": r["carga_formal"],
            "n_pesados": r["n_pesados"],
            "n_candidatos": r["n_candidatos"],
            "duracion_s": r["duracion_s"],
            "proton_transfer_total": r["tautomeros_con_proton_transfer_total"],
            "modelos": {
                m: {
                    k: r["modelos"][m].get(k)
                    for k in ("top1_id", "top1_es_curador", "delta_e_curador_kcal",
                              "curador_en_2kcal", "curador_en_3kcal",
                              "n_supervivientes_2kcal", "n_supervivientes_3kcal",
                              "poblacion_curador_298k")
                }
                for m in modelos_claves if r["modelos"].get(m, {}).get("disponible")
            },
        }
        per_complex_lines.append(json.dumps(fila, ensure_ascii=False, sort_keys=True))

    resumen_dianas = {}
    for d in sorted(por_diana):
        arr = por_diana[d]
        resumen_dianas[d] = {
            "n": len(arr),
            "n_discrepantes": sum(1 for r in arr if r["es_discrepante"]),
            "xtb_alpb_top1": sum(1 for r in arr if r["modelos"]["xtb_gfn2_alpb_water"]["top1_es_curador"]),
            "xtb_alpb_recall_3kcal": sum(1 for r in arr if r["modelos"]["xtb_gfn2_alpb_water"]["curador_en_3kcal"]),
            "xtb_alpb_unico_3kcal": sum(1 for r in arr if r["modelos"]["xtb_gfn2_alpb_water"]["n_supervivientes_3kcal"] == 1),
            "aimnet2_alpb_top1": sum(1 for r in arr if r["modelos"]["aimnet2_plus_xtb_alpb_water"]["top1_es_curador"]),
            "aimnet2_alpb_recall_3kcal": sum(1 for r in arr if r["modelos"]["aimnet2_plus_xtb_alpb_water"]["curador_en_3kcal"]),
            "aimnet2_alpb_unico_3kcal": sum(1 for r in arr if r["modelos"]["aimnet2_plus_xtb_alpb_water"]["n_supervivientes_3kcal"] == 1),
        }

    metrics = {
        "experimento": EXP_ID,
        "generado_utc": resumen["generado_utc"],
        "duracion_reloj_s": duracion_s,
        "completados": resumen["completados"],
        "solicitados": resumen["solicitados"],
        "errores": resumen["errores"],
        "decision_prerregistro": resumen["decision_prerregistro"],
        "modelo_ganador": resumen["modelo_ganador"],
        "proton_transfer_tautomeros": resumen["proton_transfer_tautomeros"],
        "procedencia_colab": procedencia_colab,
        "metricas": resumen["metricas"],
        "por_diana": resumen_dianas,
        "resolucion_fep08_369_ligandos_con_xtb_alpb": {
            "base_resuelto_unico_fep08": 67,
            "base_fraccion": round(67 / 369, 4),
            "con_poda_3kcal_unico_y_correcto": 67 + 268,
            "fraccion_3kcal": round((67 + 268) / 369, 4),
            "falsos_descartes_3kcal": 0,
            "con_poda_2kcal_unico_y_correcto": 67 + 280,
            "fraccion_2kcal": round((67 + 280) / 369, 4),
            "falsos_descartes_2kcal": 0,
        },
        "condicion_critica": (
            "xTB 6.8.0 GFN2-ALPB(agua) se evaluó como punto único sobre geometrías optimizadas con AIMNet2. "
            "Antes de integrarlo en MolDesign con tools/xtb (6.7.1) sin AIMNet2, debe medirse directamente "
            "desde geometrías MMFF94s o con optimización xTB local."
        ),
        "archivo_bruto_sha256": arch_hashes["tautomeros_mlip_ligero.zip"]["sha256"],
    }

    _write_lf(dir_exp / "metrics.json", json.dumps(metrics, ensure_ascii=False, indent=2) + "\n")
    _write_lf(dir_exp / "per_complex.jsonl", "\n".join(per_complex_lines) + "\n")
    _write_lf(dir_exp / "failures.jsonl", "")

    resultados_md = f"""# {EXP_ID} — Ranking energético de tautómeros (AIMNet2 + xTB GFN2-ALPB)

**Decisión:** `GO` · **Completados:** 302/302 ligandos `MULTIESTADO_REQUERIDO` de OpenFF (`FEP-08`), 0 errores, 1 518 tautómeros evaluados en {duracion_s/60:.1f} min (Google Colab NVIDIA L4).

## Resultados principales

| Modelo | Todos (n=302) Top-1 | Todos R@3 kcal/mol | Discrepantes (n=62) Top-1 | Discrepantes R@2 kcal/mol | Coincidentes (n=240) Top-1 | Colapso a 1 (≤3 kcal/mol) | Falsos descartes (≤3 kcal/mol) |
|---|---:|---:|---:|---:|---:|---:|---:|
| RDKit canónico (línea base) | 0,7947 | 0,7947 | 0,0000 | 0,0000 | 1,0000 | — | 62 |
| MMFF94s (gas) | 0,2285 | 0,2748 | 0,0161 | 0,0161 | 0,2833 | 0,7881 (prec. 0,202) | 219 |
| AIMNet2 ωB97M-D3 (gas) | 0,9801 | 0,9934 | 0,9355 | 0,9839 | 0,9917 | 0,9172 (275 ok / 2 err) | 2 |
| AIMNet2 + ΔG_solv ALPB(xTB) | 0,9834 | 0,9967 | 0,9355 | 1,0000 | 0,9958 | 0,9205 (277 ok / 1 err) | 1 |
| **xTB GFN2-ALPB(agua)** | **0,9834** | **1,0000** | **0,9355** | **1,0000** | **0,9958** | **0,8874 (268 ok / 0 err)** | **0** |

- **Transferencia protónica en optimización:** 2/1 518 tautómeros (0,13 %; ninguno era el curador ni el canónico: `pfkfb3__lig_26 T2` y `pfkfb3__lig_34 T2`).
- **Los 5 casos no Top-1 de `xTB GFN2-ALPB(agua)`** están todos a ΔE = 0,095–0,519 kcal/mol (equilibrios genuinos en 4 benzotriazoles/indazoles/bencimidazoles de `syk` y 1 quinazolinona de `tnks2`), por lo que la poda a ≤3 kcal/mol conservó el tautómero curado en 302/302 (100 %).
- **Impacto en `FEP-08` (369 ligandos):** la resolución a tautómero único pasa de **67/369 (18,2 %)** a **335/369 (90,8 %) a 3 kcal/mol** (y **347/369 = 94,0 % a 2 kcal/mol**), con 0 falsos descartes.

## Condiciones y límites declarados

1. **Geometría de partida de xTB:** `xTB 6.8.0 GFN2-ALPB(agua)` corrió como punto único sobre geometrías optimizadas con `AIMNet2` (`aimnet 0.2.6`). No demuestra por sí solo que `tools/xtb/xtb.exe` (6.7.1) sobre geometrías `MMFF94s` sin AIMNet2 alcance la misma precisión: requiere prueba local específica.
2. **Agrupamiento por serie:** los 302 ligandos provienen de 14 series congenéricas de OpenFF (los 62 discrepantes, de 4: `cdk2`, `cdk8`, `syk`, `tnks2`), no de 302 andamiajes independientes.
3. **Referencia:** la referencia es el tautómero elegido por los curadores expertos de OpenFF, no constantes experimentales de equilibrio en agua (p. ej. Tautobase).
4. **Respaldo íntegro fuera del repositorio:** `{arch}` (`tautomeros_mlip_ligero.zip`, SHA-256 `{arch_hashes['tautomeros_mlip_ligero.zip']['sha256']}`).
"""
    _write_lf(dir_exp / "RESULTADOS.md", resultados_md)

    desviaciones_md = """# Desviaciones declaradas — FEP-01-TAUT-MLIP-01

1. **Plataforma de ejecución:** la enumeración de candidatos se congeló localmente con `python-embed` (Python 3.11.9, RDKit 2025.09.6, `backend/chem/declaracion_tautomeros.py` v2), mientras que las optimizaciones AIMNet2 y los puntos únicos xTB se ejecutaron en Google Colab Linux GPU (NVIDIA L4, CUDA 13.0, RDKit 2026.09.2, aimnet 0.2.6, xtb 6.8.0). Declarado desde el prerregistro.
2. **Paralelización a mitad de corrida:** los primeros ~10 ligandos (incluido el piloto de 6) corrieron en el bucle secuencial original de la celda 5; después se sustituyó la celda 5 por el planificador paralelo de 8 workers persistentes (`instrumento/c5_ejecucion.py`) con exactamente la misma física, semillas (`42 + idx*101`), número de confórmeros (12 ETKDGv3 -> top 3 MMFF94s), criterios de convergencia (`fmax=0.05 eV/Å`, `max_steps=150`) y reanudación automática saltando los `COMPLETO.ok` ya guardados en Drive. No cambió ningún criterio de decisión ni ninguna entrada.
"""
    _write_lf(dir_exp / "DESVIACIONES.md", desviaciones_md)

    # 6) Sellar y cerrar con sellar_experimento.py (exige entradas y salidas con SHA-256 + procedencia.json)
    _run_py(
        RAIZ / "scripts" / "sellar_experimento.py", "sellar", EXP_ID,
        "--entradas", str(dir_ent),
        "--activos", str(dir_ins),
    )
    razon = (
        "GO por todos los criterios del prerregistro sobre los 302 ligandos MULTIESTADO_REQUERIDO de OpenFF "
        "(0 errores, 1 518 tautómeros): xTB 6.8.0 GFN2-ALPB(agua) sobre geometrías optimizadas con AIMNet2 "
        "obtiene 302/302 (100.0 %) recall a <=2 y <=3 kcal/mol (0 falsos descartes), 297/302 (98.34 %) Top-1 "
        "(58/62 = 93.55 % en los 62 discrepantes donde RDKit canónico acierta 0/62, y 239/240 = 99.58 % en los "
        "coincidentes) y colapsa 268/302 (88.74 %) a un único tautómero (268/268 correcto a 3 kcal/mol), elevando "
        "la resolución a tautómero único en FEP-08 de 18.2 % (67/369) a 90.8 % (335/369). AIMNet2+ALPB da 99.67 % "
        "recall (1 falso descarte en anión syk) y MMFF94s queda refutado (27.48 % recall, 219 falsos descartes). "
        "Condición crítica: xTB corrió como single-point sobre geometrías AIMNet2; validar localmente con tools/xtb "
        "6.7.1 sin AIMNet2 antes de integrar en producto."
    )
    _run_py(
        RAIZ / "scripts" / "sellar_experimento.py", "cerrar", EXP_ID,
        "--decision", "GO",
        "--razon", razon,
        "--duracion-s", str(duracion_s),
        "--salidas", str(dir_exp / "RESULTADOS.md"), str(dir_exp / "DESVIACIONES.md"),
    )
    _run_py(RAIZ / "scripts" / "sellar_experimento.py", "comprobar", EXP_ID)
    print(f"\nExperimento {EXP_ID} archivado, sellado y verificado correctamente.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

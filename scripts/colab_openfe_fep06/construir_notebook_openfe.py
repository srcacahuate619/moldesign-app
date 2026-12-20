#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Construye `dist/colab_fep/openfe_fep06_tyk2.ipynb` a partir de `celdas/`.

Sigue el mismo patrón modular de Molcy (`construir_notebook_catalogo.py`): cada celda vive como
archivo `.py` independiente y se ensambla en un notebook limpio con metadatos GPU A100 (o L4).

Uso:
    python-embed/python.exe scripts/colab_openfe_fep06/construir_notebook_openfe.py
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[1]

CABECERA = """# MolDesign · Dry-run técnico de transferencia a OpenFE (`FEP-06-OPENFE-TYK2-DRYRUN-01`)

Primera ejecución real de energía libre relativa (**OpenFE + OpenMM CUDA**, `RelativeHybridTopologyProtocol`)
partiendo de **4 paquetes reproducibles reales exportados por MolDesign** sobre el ciclo termodinámico cerrado
de **TYK2 (4GIH)**: `lig_jmc_23`, `lig_jmc_27`, `lig_jmc_28`, `lig_ejm_46` (4 aristas, rango ΔΔG_exp de 4,43 kcal/mol).

- **Qué mide:**
  1. **Auditoría de transferencia independiente (celda 4):** verifica los 4 ZIP de MolDesign desde cero sin importar
     MolDesign, extrae `inputs/*_source.pdb` + `outputs/poses.sdf`, registra **cada fricción o adaptación requerida**
     en `informe_friccion_transferencia.json` y valida los mapeos `LomapAtomMapper`.
  2. **Contraste de dos brazos:**
     - `moldesign_export`: receptor y poses extraídos exclusivamente de los 4 ZIP verificados de MolDesign.
     - `openff_control`: control positivo con las poses cristalográficas curadas de OpenFF.
  3. **Cierre de ciclo termodinámico + RMSE/MAE** frente a ΔΔG experimental publicado.
- **Protección ante fallos y resiliencia para corridas desatendidas de 8+ h:**
  - **Sin reiniciar el kernel:** OpenFE + OpenMM CUDA PME + AmberTools se instalan con `micromamba` en `/content/openfe_env` y cada leg
    corre en subproceso aislado.
  - **Precarga AM1-BCC única (celda 4):** calcula las cargas parciales una sola vez por ligando único (en vez de 64–96 veces en los workers).
  - **Concurrencia inteligente (`auto_gpu`):** evita mezclar `complex` con `solvent` en la misma GPU (1 `complex` en exclusiva, hasta 2 `solvent` en A100/H100; 1 leg a la vez en L4/T4).
  - **Nunca detiene la corrida por un fallo aislado (`CONTINUAR_SI_FALLA_UN_LEG = True`):** reintenta fallos numéricos con minimización reforzada, baja concurrencia ante OOM, guarda `ERROR.json` y pasa al siguiente leg.
  - **Orden round-robin por réplica (`rep0` completo -> `rep1` -> `rep2`):** asegura al menos un ciclo cerrado de 4 aristas a salvo en Drive aunque la sesión corte antes.
  - **Guardado atómico en Drive con reintentos ante cortes FUSE + respaldo local** tras CADA leg individual y resumen incremental `progreso_resumen.json`.

> El bundle **`openfe_fep06_colab_bundle.zip`** ya se carga por defecto desde `/content/drive/MyDrive/openfe_fep06_colab_bundle.zip` (`USE_DRIVE_INPUT = True`), con respaldo a subida manual si no existe. Recomendado: **GPU A100** (o **L4**) y **Entorno de ejecución → Ejecutar todas**.
"""

CELDAS_ORDEN = (
    "c1_entorno.py",
    "c2_bundle.py",
    "c3_instalacion.py",
    "c4_auditoria_y_cola.py",
    "c5_ejecucion.py",
    "c6_entrega.py",
)


def _lineas(texto: str) -> list[str]:
    partes = texto.split("\n")
    return [p + "\n" for p in partes[:-1]] + ([partes[-1]] if partes[-1] else [])


def _celda_codigo(texto: str) -> dict:
    return {
        "cell_type": "code",
        "execution_count": None,
        "metadata": {"cellView": "form"},
        "outputs": [],
        "source": _lineas(texto.rstrip("\n") + "\n"),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--salida", type=Path, default=RAIZ / "dist" / "colab_fep" / "openfe_fep06_tyk2.ipynb")
    args = ap.parse_args()

    celdas = [{"cell_type": "markdown", "metadata": {}, "source": _lineas(CABECERA.rstrip("\n") + "\n")}]
    for nombre in CELDAS_ORDEN:
        ruta = AQUI / "celdas" / nombre
        assert ruta.is_file(), f"Falta la celda {ruta}"
        celdas.append(_celda_codigo(ruta.read_text(encoding="utf-8")))

    notebook = {
        "nbformat": 4,
        "nbformat_minor": 0,
        "metadata": {
            "colab": {
                "name": args.salida.name,
                "provenance": [],
                "gpuType": "A100",
            },
            "kernelspec": {"name": "python3", "display_name": "Python 3"},
            "language_info": {"name": "python"},
            "accelerator": "GPU",
        },
        "cells": celdas,
    }

    args.salida.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.salida.with_suffix(".ipynb.parcial")
    tmp.write_text(json.dumps(notebook, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, args.salida)
    print(f"Notebook listo: {args.salida} ({len(celdas)} celdas)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

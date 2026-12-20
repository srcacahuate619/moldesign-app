#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Construye `dist/colab_fep/tautomeros_mlip_fep01_fep08.ipynb` a partir de `celdas/`.

Sigue exactamente el patrón modular de `catalogo/construir_notebook_catalogo.py` de Molcy:
cada celda vive como archivo Python independiente en `celdas/` (comprobable con Ruff/AST/tests)
y este script ensambla el `.ipynb` limpio con metadatos de Colab GPU (L4).

Uso:
    python-embed/python.exe scripts/colab_tautomeros_mlip/construir_notebook_tautomeros.py
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[1]

CABECERA = """# MolDesign · Ranking energético de tautómeros con MLIP + xTB-ALPB (`FEP-01-TAUT-MLIP-01`)

Evalúa si un modelo energético en GPU (**AIMNet2 ωB97M-D3**, **xTB GFN2-ALPB en agua** y el compuesto
**AIMNet2_gas + ΔG_solv_ALPB**) recupera el tautómero elegido por los curadores de OpenFF (`FEP-08`) en los
**302 ligandos `MULTIESTADO_REQUERIDO`** (1 518 tautómeros, incluidos los **62 discrepantes** donde el canónico de
RDKit difiere del curador) y permite podar candidatos fuera de 2–3 kcal/mol para destrabar el 19 % de `FEP-01-DECL`.

- **Replicando la lógica probada del catálogo Molcy:**
  - **Piloto primero (6 ligandos diversos):** si fallan más de `DETENER_SI_FALLAN_EN_PILOTO` (1) o salen 0 listos,
    la tanda se detiene antes de gastar más créditos.
  - **Orden prioritario:** tras el piloto se ejecutan primero los **62 discrepantes** (en ~25–35 min ya están
    todos a salvo en Drive) y luego los 240 coincidentes.
  - **Guardado atómico doble en Drive:** cada **tautómero** se registra en `tautomeros_parciales.jsonl` con
    `fsync`, y al completar cada **ligando** se escriben `resultado.json`, `geometrias_minimas.sdf` y
    `COMPLETO.ok` por archivo temporal + `os.replace`.
  - **Reanudación automática:** si Colab se desconecta, vuelve a ejecutar las celdas 1–5; todo ligando con
    `COMPLETO.ok` (y todo tautómero en `tautomeros_parciales.jsonl`) se salta.
  - **Control físico de proton-transfer:** detecta si durante la optimización MLIP un hidrógeno saltó de átomo
    pesado (tautomerización espontánea) y lo declara explícitamente.

> Sube **`tautomeros_mlip_colab_bundle.zip`** (generado por `scripts/colab_tautomeros_mlip/preparar_bundle_tautomeros.py`)
> en la celda 2, o súbelo a Drive y activa `USE_DRIVE_INPUT`. Recomendado: **GPU L4** (o **T4**) y `SAVE_TO_DRIVE = True`.
"""

CELDAS_ORDEN = (
    "c1_entorno.py",
    "c2_bundle.py",
    "c3_instalacion.py",
    "c4_inventario.py",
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
    ap.add_argument("--salida", type=Path, default=RAIZ / "dist" / "colab_fep" / "tautomeros_mlip_fep01_fep08.ipynb")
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
                "gpuType": "L4",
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

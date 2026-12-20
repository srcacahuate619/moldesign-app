#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Prueba local rápida con el xTB empaquetado en MolDesign (`tools/xtb/xtb-6.7.1/bin/xtb.exe`, SIN AIMNet2 ni GPU).

Responde la pregunta de producto abierta por `FEP-01-TAUT-MLIP-01`:
¿Mantiene `xTB 6.7.1 GFN2-ALPB(agua)` (que ya viaja en el instalador de Windows) su ~100 % de recall
y colapso a tautómero único cuando parte directamente de geometrías MMFF94s sin AIMNet2?

Compara dos brazos locales pareados sobre la misma cohorte exacta de 302 ligandos (1 518 tautómeros):
- `xtb_sp_sobre_mmff`: punto único `xtb --gfn 2 --alpb water` directo sobre los top 3 confórmeros MMFF94s.
- `xtb_opt_crude_alpb`: optimización rápida `xtb --gfn 2 --alpb water --opt crude` con comprobación de
  conectividad (detección de transferencia protónica en `xtbopt.xyz`).

Uso:
    python-embed/python.exe scripts/colab_tautomeros_mlip/prueba_xtb_local_sin_aimnet.py [--limite N] [--workers 8]
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import statistics
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

RAIZ = Path(__file__).resolve().parents[2]
XTB_BIN = RAIZ / "tools" / "xtb" / "xtb-6.7.1" / "bin" / "xtb.exe"
XTB_SHARE = RAIZ / "tools" / "xtb" / "xtb-6.7.1" / "share" / "xtb"
COHORTE_PATH = RAIZ / "scripts" / "artifacts_science" / "FEP-01-TAUT-MLIP-01" / "entrada" / "cohorte_tautomeros.jsonl"

EH_A_KCAL = 627.5094740631
RT_298_KCAL = 0.00198720425864083 * 298.15
_RE_TOT = re.compile(r"TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh")


def _padres_h_y_pesados(mol_h):
    padres_h = {}
    enlaces_pesados = []
    for atom in mol_h.GetAtoms():
        idx = atom.GetIdx()
        if atom.GetAtomicNum() == 1:
            vecinos = [n.GetIdx() for n in atom.GetNeighbors() if n.GetAtomicNum() > 1]
            if len(vecinos) == 1:
                padres_h[idx] = vecinos[0]
    for b in mol_h.GetBonds():
        i, j = b.GetBeginAtomIdx(), b.GetEndAtomIdx()
        if mol_h.GetAtomWithIdx(i).GetAtomicNum() > 1 and mol_h.GetAtomWithIdx(j).GetAtomicNum() > 1:
            enlaces_pesados.append((i, j))
    pesados = [a.GetIdx() for a in mol_h.GetAtoms() if a.GetAtomicNum() > 1]
    return padres_h, enlaces_pesados, pesados


def _comprobar_conectividad(coords: np.ndarray, padres_h: dict, enlaces_pesados: list, pesados: list) -> tuple[bool, bool]:
    pesados_arr = np.asarray(pesados, dtype=np.int64)
    pos_pesados = coords[pesados_arr]
    pt = False
    for h_idx, padre_orig in padres_h.items():
        dists = np.linalg.norm(pos_pesados - coords[h_idx], axis=1)
        k = int(np.argmin(dists))
        if int(pesados_arr[k]) != padre_orig or float(dists[k]) > 1.55:
            pt = True
            break
    roto = False
    for i, j in enlaces_pesados:
        if float(np.linalg.norm(coords[i] - coords[j])) > 2.35:
            roto = True
            break
    return (not pt and not roto), pt


def _leer_xyz_coords(ruta: Path) -> np.ndarray | None:
    if not ruta.is_file():
        return None
    lineas = ruta.read_text(encoding="utf-8", errors="replace").splitlines()
    if len(lineas) < 3:
        return None
    n = int(lineas[0].strip())
    coords = []
    for ln in lineas[2:2 + n]:
        partes = ln.split()
        coords.append([float(partes[1]), float(partes[2]), float(partes[3])])
    return np.asarray(coords, dtype=np.float64)


def _correr_xtb(xyz_txt: str, carga: int, opt_level: str | None) -> tuple[float | None, np.ndarray | None]:
    env = {
        **os.environ,
        "XTBPATH": str(XTB_SHARE),
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
    }
    with tempfile.TemporaryDirectory(prefix="xtbloc_") as td:
        td_p = Path(td)
        p_in = td_p / "mol.xyz"
        p_in.write_text(xyz_txt, encoding="utf-8")
        cmd = [str(XTB_BIN), str(p_in), "--gfn", "2", "--alpb", "water", "--chrg", str(carga)]
        if opt_level:
            cmd += ["--opt", opt_level]
        r = subprocess.run(
            cmd, cwd=td, env=env, text=True, encoding="utf-8", errors="replace",
            capture_output=True, timeout=90,
        )
        if r.returncode != 0:
            return None, None
        m = _RE_TOT.findall(r.stdout)
        e_kcal = float(m[-1]) * EH_A_KCAL if m else None
        coords_opt = _leer_xyz_coords(td_p / "xtbopt.xyz") if opt_level else None
        return e_kcal, coords_opt


def _evaluar_ligando(reg: dict) -> dict:
    from rdkit import Chem, RDLogger
    from rdkit.Chem import AllChem, rdMolAlign

    RDLogger.DisableLog("rdApp.*")
    t0 = time.time()
    t_sp_tot = 0.0
    t_opt_tot = 0.0
    carga = int(reg["carga_formal"])
    tauts_out = []

    for idx_c, cand in enumerate(reg["candidatos"]):
        mol = Chem.MolFromSmiles(cand["smiles"])
        mol_h = Chem.AddHs(mol)
        params = AllChem.ETKDGv3()
        params.randomSeed = 42 + idx_c * 101
        params.pruneRmsThresh = 0.35
        params.numThreads = 1
        cids = list(AllChem.EmbedMultipleConfs(mol_h, numConfs=12, params=params))
        if not cids:
            params.useRandomCoords = True
            cids = list(AllChem.EmbedMultipleConfs(mol_h, numConfs=6, params=params))

        props = AllChem.MMFFGetMoleculeProperties(mol_h, mmffVariant="MMFF94s")
        scored = []
        for cid in cids:
            e_m = None
            if props is not None:
                ff = AllChem.MMFFGetMoleculeForceField(mol_h, props, confId=cid)
                if ff is not None:
                    ff.Minimize(maxIts=500)
                    e_m = float(ff.CalcEnergy())
            if e_m is None:
                uff = AllChem.UFFGetMoleculeForceField(mol_h, confId=cid)
                if uff is not None:
                    uff.Minimize(maxIts=500)
                    e_m = float(uff.CalcEnergy())
                else:
                    e_m = 0.0
            scored.append((e_m, cid))
        scored.sort(key=lambda x: x[0])

        sel = []
        mol_no_h = Chem.RemoveHs(mol_h)
        for e_m, cid in scored:
            dup = False
            for e_p, cid_p in sel:
                if abs(e_m - e_p) < 0.05:
                    try:
                        if rdMolAlign.GetBestRMS(mol_no_h, mol_no_h, prbId=cid, refId=cid_p) < 0.35:
                            dup = True
                            break
                    except Exception:
                        pass
            if not dup:
                sel.append((e_m, cid))
            if len(sel) >= 3:
                break
        if not sel:
            sel = scored[:3]

        padres_h, enlaces_pesados, pesados = _padres_h_y_pesados(mol_h)
        syms = [a.GetSymbol() for a in mol_h.GetAtoms()]

        e_sp_vals = []
        e_opt_valid = []
        e_opt_all = []
        pt_hits = 0

        for _, cid in sel:
            conf = mol_h.GetConformer(cid)
            lines = [str(len(syms)), "mmff"] + [
                f"{syms[i]} {conf.GetAtomPosition(i).x:.6f} {conf.GetAtomPosition(i).y:.6f} {conf.GetAtomPosition(i).z:.6f}"
                for i in range(len(syms))
            ]
            xyz_txt = "\n".join(lines) + "\n"

            t1 = time.time()
            e_sp, _ = _correr_xtb(xyz_txt, carga, None)
            t_sp_tot += time.time() - t1
            if e_sp is not None:
                e_sp_vals.append(e_sp)

            t2 = time.time()
            e_opt, c_opt = _correr_xtb(xyz_txt, carga, "crude")
            t_opt_tot += time.time() - t2
            if e_opt is not None:
                e_opt_all.append(e_opt)
                if c_opt is not None:
                    ok_c, pt = _comprobar_conectividad(c_opt, padres_h, enlaces_pesados, pesados)
                    if pt:
                        pt_hits += 1
                    if ok_c:
                        e_opt_valid.append(e_opt)
                else:
                    e_opt_valid.append(e_opt)

        tauts_out.append({
            "tautomer_id": cand["id"],
            "es_entrada": cand["es_entrada"],
            "es_canonico": cand["es_canonico"],
            "min_sp_mmff_kcal": round(min(e_sp_vals), 4) if e_sp_vals else None,
            "min_opt_crude_kcal": round(min(e_opt_valid), 4) if e_opt_valid else (round(min(e_opt_all), 4) if e_opt_all else None),
            "conectividad_ok_opt": bool(e_opt_valid),
            "pt_en_todos_opt": (len(e_opt_valid) == 0 and pt_hits > 0),
        })

    def _resumen(clave: str, filtrar_conect: bool) -> dict:
        validos = [t for t in tauts_out if t.get(clave) is not None and (not filtrar_conect or t.get("conectividad_ok_opt", True))]
        if not validos:
            validos = [t for t in tauts_out if t.get(clave) is not None]
        if not validos:
            return {"disponible": False}
        e_min = min(t[clave] for t in validos)
        deltas = {t["tautomer_id"]: round(t[clave] - e_min, 4) for t in validos}
        orden = sorted(validos, key=lambda t: (t[clave], t["tautomer_id"]))
        top1 = orden[0]
        cur = next((t for t in tauts_out if t["es_entrada"]), None)
        cur_de = deltas.get(cur["tautomer_id"]) if cur else None
        return {
            "disponible": True,
            "top1_id": top1["tautomer_id"],
            "top1_es_curador": bool(top1["es_entrada"]),
            "delta_e_curador_kcal": cur_de,
            "curador_en_2kcal": (cur_de is not None and cur_de <= 2.0),
            "curador_en_3kcal": (cur_de is not None and cur_de <= 3.0),
            "n_supervivientes_2kcal": sum(1 for d in deltas.values() if d <= 2.0),
            "n_supervivientes_3kcal": sum(1 for d in deltas.values() if d <= 3.0),
        }

    return {
        "lig_id": reg["lig_id"],
        "diana": reg["diana"],
        "es_discrepante": reg["es_discrepante"],
        "carga_formal": carga,
        "n_candidatos": reg["n_candidatos"],
        "dur_total_s": round(time.time() - t0, 2),
        "dur_sp_s": round(t_sp_tot, 2),
        "dur_opt_s": round(t_opt_tot, 2),
        "pt_tauts_opt": sum(1 for t in tauts_out if t["pt_en_todos_opt"]),
        "modelos": {
            "xtb671_sp_sobre_mmff": _resumen("min_sp_mmff_kcal", False),
            "xtb671_opt_crude_alpb": _resumen("min_opt_crude_kcal", True),
        },
    }


def _imprimir_tabla(resultados: list[dict], etiqueta: str):
    n = len(resultados)
    if not n:
        return
    print(f"\n=== {etiqueta} (n={n}) ===")
    for mod in ("xtb671_sp_sobre_mmff", "xtb671_opt_crude_alpb"):
        ev = [r["modelos"][mod] for r in resultados if r["modelos"][mod].get("disponible")]
        ne = len(ev)
        t1 = sum(1 for m in ev if m["top1_es_curador"])
        r2 = sum(1 for m in ev if m["curador_en_2kcal"])
        r3 = sum(1 for m in ev if m["curador_en_3kcal"])
        u3_ok = sum(1 for m in ev if m["n_supervivientes_3kcal"] == 1 and m["curador_en_3kcal"])
        u3_err = sum(1 for m in ev if m["n_supervivientes_3kcal"] == 1 and not m["curador_en_3kcal"])
        med3 = statistics.median(m["n_supervivientes_3kcal"] for m in ev)
        print(
            f"  {mod:24s} | Top1={t1/ne:.4f} ({t1}/{ne}) | R@2={r2/ne:.4f} ({r2}/{ne}) | "
            f"R@3={r3/ne:.4f} ({r3}/{ne}) | falsos_desc@3={ne-r3} | uniq@3={u3_ok} ok / {u3_err} err (med={med3})"
        )


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--limite", type=int, default=0)
    ap.add_argument("--solo-discrepantes", action="store_true")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--salida", type=Path, default=RAIZ / "dist" / "colab_fep" / "prueba_xtb_local_671.json")
    args = ap.parse_args()

    assert XTB_BIN.is_file(), f"No existe {XTB_BIN}"
    cohorte = [json.loads(l) for l in COHORTE_PATH.read_text(encoding="utf-8").splitlines() if l.strip()]
    if args.solo_discrepantes:
        cohorte = [r for r in cohorte if r["es_discrepante"]]
    if args.limite > 0:
        cohorte = cohorte[:args.limite]

    t0 = time.time()
    print(f"Lanzando xTB 6.7.1 local ({XTB_BIN.name}) sobre {len(cohorte)} ligandos con {args.workers} workers...")
    resultados = []
    with ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(_evaluar_ligando, r): r["lig_id"] for r in cohorte}
        for i, fut in enumerate(as_completed(futs), 1):
            res = fut.result()
            resultados.append(res)
            if i % 30 == 0 or i == len(cohorte):
                print(f"  [{time.time()-t0:5.1f}s] {i}/{len(cohorte)} completados", flush=True)

    resultados.sort(key=lambda r: r["lig_id"])
    dur_reloj = round(time.time() - t0, 1)

    _imprimir_tabla(resultados, "TODOS")
    _imprimir_tabla([r for r in resultados if r["es_discrepante"]], "DISCREPANTES (62)")
    _imprimir_tabla([r for r in resultados if not r["es_discrepante"]], "COINCIDENTES (240)")

    durs_sp = [r["dur_sp_s"] for r in resultados]
    durs_opt = [r["dur_opt_s"] for r in resultados]
    pt_tot = sum(r["pt_tauts_opt"] for r in resultados)
    print(f"\nTiempo reloj total: {dur_reloj:.1f} s ({dur_reloj/60:.2f} min) con {args.workers} workers")
    print(f"Latencia por ligando (1 hilo): SP mediana={statistics.median(durs_sp):.2f}s (p90={sorted(durs_sp)[int(0.9*len(durs_sp))]:.2f}s) | "
          f"OPT_CRUDE mediana={statistics.median(durs_opt):.2f}s (p90={sorted(durs_opt)[int(0.9*len(durs_opt))]:.2f}s)")
    print(f"Tautómeros con proton-transfer total en opt_crude: {pt_tot}")

    for mod in ("xtb671_sp_sobre_mmff", "xtb671_opt_crude_alpb"):
        fallos = [r for r in resultados if not r["modelos"][mod].get("curador_en_3kcal")]
        if fallos:
            print(f"\nFalsos descartes @3kcal de {mod} ({len(fallos)}):")
            for r in fallos[:10]:
                m = r["modelos"][mod]
                print(f"  {r['lig_id']:28s} disc={r['es_discrepante']} q={r['carga_formal']:+d} dE={m.get('delta_e_curador_kcal')} surv3={m.get('n_supervivientes_3kcal')}")

    args.salida.parent.mkdir(parents=True, exist_ok=True)
    args.salida.write_text(json.dumps({
        "generado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "xtb_bin": str(XTB_BIN),
        "n_ligandos": len(resultados),
        "workers": args.workers,
        "duracion_reloj_s": dur_reloj,
        "resultados": resultados,
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\nGuardado en {args.salida}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#@title 6. Cierre de ciclo termodinámico, RMSE/MAE vs ΔΔG_exp, informe de transferencia FEP-06 y ZIP ligero (rescatable con parciales)
import csv, datetime, hashlib, json, math, os, statistics, zipfile
from collections import defaultdict
from pathlib import Path

DEST_TRABAJOS = STORE_DIR / "trabajos"
ARISTAS_META = {a["edge_id"]: a for a in BUNDLE["aristas"]}

# Recolectar todos los legs terminados en Drive (funciona incluso en corridas parciales)
legs_por_brazo_arista = defaultdict(lambda: {"solvent": [], "complex": []})
n_listos, n_err, n_pend = 0, 0, 0
for t in TRABAJOS:
    d = DEST_TRABAJOS / t["job_id"]
    if (d / "COMPLETO.ok").is_file() and (d / "resultado.json").is_file():
        res = json.loads((d / "resultado.json").read_text(encoding="utf-8"))
        legs_por_brazo_arista[(t["brazo"], t["edge_id"])][t["leg"]].append(res)
        n_listos += 1
    elif (d / "ERROR.json").is_file():
        n_err += 1
    else:
        n_pend += 1

print(f"Estado en Drive -> completados: {n_listos}/{len(TRABAJOS)} | errores: {n_err} | pendientes: {n_pend}")

def _media_y_sem(vals: list[float], uncs: list[float]):
    media = sum(vals) / len(vals)
    if len(vals) >= 2:
        sem = statistics.stdev(vals) / math.sqrt(len(vals))
    else:
        sem = uncs[0] if uncs else 0.0
    return media, sem

brazos_presentes = sorted({b for b, _ in legs_por_brazo_arista.keys()})
resumen_brazos = {}
filas_csv = []

for brazo in brazos_presentes:
    aristas_calc = {}
    for ar in BUNDLE["aristas"]:
        eid = ar["edge_id"]
        sol = legs_por_brazo_arista[(brazo, eid)]["solvent"]
        cmp = legs_por_brazo_arista[(brazo, eid)]["complex"]
        fila = {
            "brazo": brazo, "edge_id": eid,
            "ligand_a": ar["ligand_a"], "ligand_b": ar["ligand_b"],
            "ddg_exp_kcal": ar["ddg_exp_kcal"],
            "n_rep_solvent": len(sol), "n_rep_complex": len(cmp),
            "ddg_calc_kcal": None, "ddg_sem_kcal": None, "error_vs_exp_kcal": None,
            "min_overlap_obs": None,
        }
        overlaps = [
            (r.get("diagnosticos_mbar") or {}).get("mbar_min_adjacent_overlap")
            for r in (sol + cmp)
            if (r.get("diagnosticos_mbar") or {}).get("mbar_min_adjacent_overlap") is not None
        ]
        if overlaps:
            fila["min_overlap_obs"] = round(min(overlaps), 4)
        if sol and cmp:
            dg_s, sem_s = _media_y_sem([r["estimate_kcal_mol"] for r in sol], [r["uncertainty_kcal_mol"] for r in sol])
            dg_c, sem_c = _media_y_sem([r["estimate_kcal_mol"] for r in cmp], [r["uncertainty_kcal_mol"] for r in cmp])
            ddg = dg_c - dg_s
            sem = math.sqrt(sem_c**2 + sem_s**2)
            fila.update(
                dg_solvent_kcal=round(dg_s, 4),
                dg_complex_kcal=round(dg_c, 4),
                ddg_calc_kcal=round(ddg, 4),
                ddg_sem_kcal=round(sem, 4),
                error_vs_exp_kcal=round(ddg - ar["ddg_exp_kcal"], 4),
            )
            aristas_calc[eid] = fila
        filas_csv.append(fila)

    # Cierre del ciclo cerrado: (23->27) + (27->46) + (46->28) - (23->28)
    ciclo_eids = (
        "edge_lig_jmc_23_lig_jmc_27",
        "edge_lig_jmc_27_lig_ejm_46",
        "edge_lig_ejm_46_lig_jmc_28",
        "edge_lig_jmc_23_lig_jmc_28",
    )
    cierre = None
    if all(e in aristas_calc for e in ciclo_eids):
        cierre = round(
            aristas_calc[ciclo_eids[0]]["ddg_calc_kcal"]
            + aristas_calc[ciclo_eids[1]]["ddg_calc_kcal"]
            + aristas_calc[ciclo_eids[2]]["ddg_calc_kcal"]
            - aristas_calc[ciclo_eids[3]]["ddg_calc_kcal"],
            4,
        )

    errs = [v["error_vs_exp_kcal"] for v in aristas_calc.values()]
    rmse = round(math.sqrt(sum(e**2 for e in errs) / len(errs)), 4) if errs else None
    mae = round(sum(abs(e) for e in errs) / len(errs), 4) if errs else None
    resumen_brazos[brazo] = {
        "aristas_completas": len(aristas_calc),
        "aristas_totales": len(BUNDLE["aristas"]),
        "error_cierre_ciclo_kcal": cierre,
        "rmse_vs_exp_kcal": rmse,
        "mae_vs_exp_kcal": mae,
        "aristas": aristas_calc,
    }

print("\n=== RESULTADOS OPENFE RBFE SOBRE CICLO TYK2 ===")
for brazo, rb in resumen_brazos.items():
    print(f"\nBrazo: {brazo} ({rb['aristas_completas']}/{rb['aristas_totales']} aristas completas)")
    print(f"  Error de cierre de ciclo: {rb['error_cierre_ciclo_kcal']} kcal/mol | RMSE: {rb['rmse_vs_exp_kcal']} | MAE: {rb['mae_vs_exp_kcal']} kcal/mol")
    for ar in BUNDLE["aristas"]:
        eid = ar["edge_id"]
        f = rb["aristas"].get(eid)
        if f:
            print(
                f"  - {eid:30s}  exp={f['ddg_exp_kcal']:+6.2f}  calc={f['ddg_calc_kcal']:+6.2f} ± {f['ddg_sem_kcal']:.2f}  "
                f"err={f['error_vs_exp_kcal']:+6.2f}  (sol={f['n_rep_solvent']}, cmp={f['n_rep_complex']}, min_ov={f['min_overlap_obs']})"
            )
        else:
            sol_n = len(legs_por_brazo_arista[(brazo, eid)]["solvent"])
            cmp_n = len(legs_por_brazo_arista[(brazo, eid)]["complex"])
            print(f"  - {eid:30s}  INCOMPLETA (sol={sol_n}, cmp={cmp_n})")

if n_err:
    print(f"\nResumen de legs con error ({n_err}):")
    for t in TRABAJOS:
        p_err = DEST_TRABAJOS / t["job_id"] / "ERROR.json"
        if p_err.is_file() and not (DEST_TRABAJOS / t["job_id"] / "COMPLETO.ok").is_file():
            try:
                ed = json.loads(p_err.read_text(encoding="utf-8"))
                et = ed.get("etiqueta") or (ed.get("motivo") or "").splitlines()[0]
                print(f"  - {t['job_id']}: {et}")
            except Exception:
                print(f"  - {t['job_id']}: ERROR.json ilegible")

# Guardar CSV y resumen JSON atómicamente
csv_path = STORE_DIR / "aristas_openfe.csv"
tmp_c = csv_path.with_name(csv_path.name + ".parcial")
with open(tmp_c, "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(["brazo", "edge_id", "ligand_a", "ligand_b", "ddg_exp_kcal", "n_rep_solvent", "n_rep_complex",
                "ddg_calc_kcal", "ddg_sem_kcal", "error_vs_exp_kcal", "min_overlap_obs"])
    for f in filas_csv:
        w.writerow([f[k] for k in ("brazo", "edge_id", "ligand_a", "ligand_b", "ddg_exp_kcal", "n_rep_solvent",
                                   "n_rep_complex", "ddg_calc_kcal", "ddg_sem_kcal", "error_vs_exp_kcal", "min_overlap_obs")])
os.replace(tmp_c, csv_path)

# Gráfico comparativo si hay al menos 1 arista calculada
plot_path = STORE_DIR / "resumen_openfe_fep06.png"
try:
    import matplotlib.pyplot as plt
    from IPython.display import Image as IPyImage, display
    fig, ax = plt.subplots(figsize=(6.5, 5.5), dpi=130)
    xs_all = [a["ddg_exp_kcal"] for a in BUNDLE["aristas"]]
    lo, hi = min(xs_all) - 1.5, max(xs_all) + 1.5
    ax.plot([lo, hi], [lo, hi], "k--", lw=1, label="y = x")
    ax.fill_between([lo, hi], [lo - 1, hi - 1], [lo + 1, hi + 1], color="#d9e8ff", alpha=0.5, label="±1 kcal/mol")
    colores = {"moldesign_export": "#d95f02", "openff_control": "#1b9e77"}
    plotted = False
    for brazo, rb in resumen_brazos.items():
        if not rb["aristas"]:
            continue
        xs = [v["ddg_exp_kcal"] for v in rb["aristas"].values()]
        ys = [v["ddg_calc_kcal"] for v in rb["aristas"].values()]
        es = [v["ddg_sem_kcal"] for v in rb["aristas"].values()]
        ax.errorbar(xs, ys, yerr=es, fmt="o", capsize=4, color=colores.get(brazo, "#333"),
                    label=f"{brazo} (RMSE={rb['rmse_vs_exp_kcal']}, cierre={rb['error_cierre_ciclo_kcal']})")
        plotted = True
    if plotted:
        ax.set_xlabel("ΔΔG experimental (kcal/mol)")
        ax.set_ylabel("ΔΔG OpenFE calculado (kcal/mol)")
        ax.set_title(f"FEP-06 Dry-run TYK2 ({MODO_PROTOCOLO})")
        ax.legend(fontsize=8)
        ax.grid(True, alpha=0.25)
        tmp_png = plot_path.with_name(plot_path.name + ".parcial.png")
        fig.tight_layout()
        fig.savefig(tmp_png)
        plt.close(fig)
        os.replace(tmp_png, plot_path)
        display(IPyImage(filename=str(plot_path), width=600))
    else:
        plt.close(fig)
except Exception as exc:
    print("No se generó gráfico:", exc)

resumen = {
    "schema": "moldesign.resumen_openfe_fep06/1",
    "generado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "bundle": BUNDLE,
    "procedencia_openfe": PROCEDENCIA_OPENFE,
    "informe_friccion_transferencia": INFORME_FRICCION,
    "modo_protocolo": MODO_PROTOCOLO,
    "pose_moldesign": POSE_MOLDESIGN,
    "trabajos_totales": len(TRABAJOS),
    "completados": n_listos,
    "errores": n_err,
    "pendientes": n_pend,
    "parcial": n_pend > 0,
    "brazos": resumen_brazos,
}
resumen_path = STORE_DIR / "resumen_openfe_fep06.json"
tmp_r = resumen_path.with_name(resumen_path.name + ".parcial")
tmp_r.write_text(json.dumps(resumen, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
os.replace(tmp_r, resumen_path)

# Manifiesto SHA-256 de Drive (excluyendo trayectorias .nc grandes si las hubiera)
manif = {}
for p in sorted(STORE_DIR.rglob("*")):
    if p.is_file() and p.name not in ("manifiesto_sha256.json", "openfe_fep06_ligero.zip") and not p.name.endswith(".parcial") and p.suffix != ".nc":
        rel = p.relative_to(STORE_DIR).as_posix()
        manif[rel] = {"bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
manif_path = STORE_DIR / "manifiesto_sha256.json"
tmp_m = manif_path.with_name(manif_path.name + ".parcial")
tmp_m.write_text(json.dumps({"archivos": manif, "total": len(manif)}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
os.replace(tmp_m, manif_path)

zip_ligero = STORE_DIR / "openfe_fep06_ligero.zip"
tmp_z = zip_ligero.with_name(zip_ligero.name + ".parcial")
with zipfile.ZipFile(tmp_z, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for p in (resumen_path, csv_path, manif_path, plot_path,
              STORE_DIR / "procedencia_openfe.json",
              STORE_DIR / "informe_friccion_transferencia.json",
              STORE_DIR / "verificacion_local.json",
              STORE_DIR / "bundle_openfe_fep06.json",
              STORE_DIR / "prerregistro.json",
              STORE_DIR / "trabajos_openfe.csv",
              STORE_DIR / "recursos_openfe.csv"):
        if p.is_file():
            zf.write(p, arcname=p.name)
    for t in TRABAJOS:
        d = DEST_TRABAJOS / t["job_id"]
        for fn in ("resultado.json", "ERROR.json", "worker.log"):
            if (d / fn).is_file():
                zf.write(d / fn, arcname=f"trabajos/{t['job_id']}/{fn}")
os.replace(tmp_z, zip_ligero)
print(f"\nZIP ligero listo en Drive: {zip_ligero} ({zip_ligero.stat().st_size/1e6:.2f} MB)")

try:
    from google.colab import files
    files.download(str(zip_ligero))
except Exception as exc:
    print(f"Descarga automática omitida (el ZIP ya está a salvo en Drive: {zip_ligero}): {exc}")

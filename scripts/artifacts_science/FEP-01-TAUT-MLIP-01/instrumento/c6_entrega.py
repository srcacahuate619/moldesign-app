#@title 6. Resumen científico, evaluación de criterios (GO/NO_GO), manifiesto SHA-256 y ZIP ligero (funciona también con parciales)
import csv, datetime, hashlib, json, os, statistics, zipfile
from collections import Counter
from pathlib import Path

DEST_LIGANDOS = STORE_DIR / "ligandos"
MODELOS = (
    "mmff94s_gas",
    "aimnet2_wb97m_d3_gas",
    "xtb_gfn2_alpb_water",
    "aimnet2_plus_xtb_alpb_water",
)

resultados = []
faltantes = []
con_error = []

for t in TRABAJOS:
    d = DEST_LIGANDOS / t["lig_id"]
    if (d / "COMPLETO.ok").is_file() and (d / "resultado.json").is_file():
        resultados.append(json.loads((d / "resultado.json").read_text(encoding="utf-8")))
    elif (d / "ERROR.json").is_file():
        con_error.append(json.loads((d / "ERROR.json").read_text(encoding="utf-8")))
    else:
        faltantes.append(t["lig_id"])

print(f"Estado en Drive -> completados: {len(resultados)} / {len(TRABAJOS)} | errores: {len(con_error)} | pendientes: {len(faltantes)}")

def _metricas_subconjunto(filas: list[dict], etiqueta: str) -> dict:
    n = len(filas)
    out = {"subconjunto": etiqueta, "n": n, "modelos": {}}
    if n == 0:
        return out
    # Línea base RDKit canónico
    rdkit_ok = sum(1 for r in filas if not r["es_discrepante"])
    out["modelos"]["rdkit_canonico_baseline"] = {
        "n_evaluables": n,
        "top1_aciertos": rdkit_ok,
        "top1_tasa": round(rdkit_ok / n, 4),
        "recall_2kcal": round(rdkit_ok / n, 4),
        "recall_3kcal": round(rdkit_ok / n, 4),
        "mediana_supervivientes_2kcal": 1.0,
        "mediana_supervivientes_3kcal": 1.0,
        "tasa_colapso_unico_2kcal": 1.0,
        "tasa_colapso_unico_3kcal": 1.0,
    }
    for mod in MODELOS:
        ev = [r["modelos"][mod] for r in filas if r.get("modelos", {}).get(mod, {}).get("disponible")]
        ne = len(ev)
        if ne == 0:
            out["modelos"][mod] = {"n_evaluables": 0}
            continue
        top1 = sum(1 for m in ev if m.get("top1_es_curador"))
        rec2 = sum(1 for m in ev if m.get("curador_en_2kcal"))
        rec3 = sum(1 for m in ev if m.get("curador_en_3kcal"))
        s2 = [m["n_supervivientes_2kcal"] for m in ev]
        s3 = [m["n_supervivientes_3kcal"] for m in ev]
        col2 = sum(1 for x in s2 if x == 1)
        col3 = sum(1 for x in s3 if x == 1)
        col3_y_ok = sum(1 for m in ev if m["n_supervivientes_3kcal"] == 1 and m.get("curador_en_3kcal"))
        out["modelos"][mod] = {
            "n_evaluables": ne,
            "top1_aciertos": top1,
            "top1_tasa": round(top1 / ne, 4),
            "recall_2kcal": round(rec2 / ne, 4),
            "recall_3kcal": round(rec3 / ne, 4),
            "falso_descarte_3kcal": round(1.0 - rec3 / ne, 4),
            "mediana_supervivientes_2kcal": float(statistics.median(s2)),
            "mediana_supervivientes_3kcal": float(statistics.median(s3)),
            "tasa_colapso_unico_2kcal": round(col2 / ne, 4),
            "tasa_colapso_unico_3kcal": round(col3 / ne, 4),
            "tasa_resuelto_unico_y_correcto_3kcal": round(col3_y_ok / ne, 4),
        }
    return out

disc = [r for r in resultados if r["es_discrepante"]]
coin = [r for r in resultados if not r["es_discrepante"]]

metricas = {
    "todos_completados": _metricas_subconjunto(resultados, "todos_completados"),
    "discrepantes": _metricas_subconjunto(disc, "discrepantes"),
    "coincidentes": _metricas_subconjunto(coin, "coincidentes"),
}

# Tasa de transferencia protónica durante la optimización MLIP
tot_tauts_eval = sum(len(r["tautomeros"]) for r in resultados)
pt_tauts = sum(r.get("tautomeros_con_proton_transfer_total", 0) for r in resultados)

# Lectura automática contra el prerregistro (sólo confirmatoria si está completa la cohorte)
parcial = len(faltantes) > 0 or len(TRABAJOS) < BUNDLE["n_ligandos"]
tasa_fallo = len(con_error) / max(1, len(TRABAJOS))
decision = "PARCIAL_EN_CURSO" if parcial else "INCONCLUSIVE"
ganador = None
if not parcial and tasa_fallo <= 0.05:
    cumplen_go = []
    alguno_sobre_080 = False
    for mod in MODELOS:
        m_all = metricas["todos_completados"]["modelos"].get(mod, {})
        m_d = metricas["discrepantes"]["modelos"].get(mod, {})
        m_c = metricas["coincidentes"]["modelos"].get(mod, {})
        if m_all.get("n_evaluables", 0) == 0:
            continue
        if m_all.get("recall_3kcal", 0) >= 0.80:
            alguno_sobre_080 = True
        if (
            m_all.get("recall_3kcal", 0) >= 0.90
            and m_d.get("top1_tasa", 0) > 0.0
            and m_c.get("recall_3kcal", 0) >= 0.85
            and m_all.get("mediana_supervivientes_3kcal", 99) <= 2.0
        ):
            cumplen_go.append((m_all["top1_tasa"], m_all["recall_3kcal"], mod))
    if cumplen_go:
        cumplen_go.sort(reverse=True)
        decision, ganador = "GO", cumplen_go[0][2]
    elif not alguno_sobre_080:
        decision = "NO_GO"

print("\n=== TABLA COMPARATIVA DE MODELOS ===")
header = f"{'Modelo':30s} | {'All Top1':>8s} {'All R@3':>8s} {'MedS3':>5s} | {'Disc Top1':>9s} {'Disc R@3':>8s} | {'Coin R@3':>8s}"
print(header)
print("-" * len(header))
for mod in ("rdkit_canonico_baseline", *MODELOS):
    a = metricas["todos_completados"]["modelos"].get(mod, {})
    d = metricas["discrepantes"]["modelos"].get(mod, {})
    c = metricas["coincidentes"]["modelos"].get(mod, {})
    if not a.get("n_evaluables"):
        continue
    print(
        f"{mod:30s} | {a['top1_tasa']:8.3f} {a['recall_3kcal']:8.3f} {a['mediana_supervivientes_3kcal']:5.1f} | "
        f"{d.get('top1_tasa', 0):9.3f} {d.get('recall_3kcal', 0):8.3f} | {c.get('recall_3kcal', 0):8.3f}"
    )
print(f"\nTransferencia protónica en optimización: {pt_tauts}/{tot_tauts_eval} tautómeros "
      f"({(100*pt_tauts/max(1,tot_tauts_eval)):.1f} %)")
print(f"Lectura prerregistro -> {decision}" + (f" (mejor: {ganador})" if ganador else ""))

# Guardar CSV de métricas y resumen JSON atómicamente
csv_path = STORE_DIR / "metricas_modelos.csv"
with open(csv_path.with_name(csv_path.name + ".parcial"), "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(["subconjunto", "modelo", "n_evaluables", "top1_tasa", "recall_2kcal", "recall_3kcal",
                "mediana_surv_2kcal", "mediana_surv_3kcal", "tasa_colapso_unico_3kcal"])
    for sub, data in metricas.items():
        for mod, m in data["modelos"].items():
            if not m.get("n_evaluables"):
                continue
            w.writerow([sub, mod, m["n_evaluables"], m["top1_tasa"], m["recall_2kcal"], m["recall_3kcal"],
                        m["mediana_supervivientes_2kcal"], m["mediana_supervivientes_3kcal"], m["tasa_colapso_unico_3kcal"]])
os.replace(csv_path.with_name(csv_path.name + ".parcial"), csv_path)

resumen = {
    "schema": "moldesign.resumen_tautomeros_mlip/1",
    "generado_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "bundle": BUNDLE,
    "procedencia": PROCEDENCIA,
    "subconjunto_configurado": SUBCONJUNTO,
    "completados": len(resultados),
    "solicitados": len(TRABAJOS),
    "errores": len(con_error),
    "pendientes": len(faltantes),
    "parcial": parcial,
    "decision_prerregistro": decision,
    "modelo_ganador": ganador,
    "proton_transfer_tautomeros": {"con_pt_total": pt_tauts, "evaluados": tot_tauts_eval},
    "metricas": metricas,
}
resumen_path = STORE_DIR / "resumen_tautomeros.json"
tmp_r = resumen_path.with_name(resumen_path.name + ".parcial")
tmp_r.write_text(json.dumps(resumen, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
os.replace(tmp_r, resumen_path)

# Manifiesto SHA-256 de entregables en Drive
manif = {}
for p in sorted(STORE_DIR.rglob("*")):
    if p.is_file() and p.name not in ("manifiesto_sha256.json", "tautomeros_mlip_ligero.zip") and not p.name.endswith(".parcial"):
        rel = p.relative_to(STORE_DIR).as_posix()
        manif[rel] = {"bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
manif_path = STORE_DIR / "manifiesto_sha256.json"
tmp_m = manif_path.with_name(manif_path.name + ".parcial")
tmp_m.write_text(json.dumps({"archivos": manif, "total": len(manif)}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
os.replace(tmp_m, manif_path)

# ZIP ligero descargable (todos los JSON/CSV/manifiestos; sin los SDF pesados que quedan en Drive)
zip_ligero = STORE_DIR / "tautomeros_mlip_ligero.zip"
tmp_z = zip_ligero.with_name(zip_ligero.name + ".parcial")
with zipfile.ZipFile(tmp_z, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for p in (resumen_path, csv_path, manif_path, STORE_DIR / "procedencia_entorno.json",
              STORE_DIR / "bundle_tautomeros.json", STORE_DIR / "prerregistro.json",
              STORE_DIR / "trabajos_tautomeros.csv", STORE_DIR / "recursos_tautomeros.csv"):
        if p.is_file():
            zf.write(p, arcname=p.name)
    for t in TRABAJOS:
        d = DEST_LIGANDOS / t["lig_id"]
        for fn in ("resultado.json", "ERROR.json"):
            if (d / fn).is_file():
                zf.write(d / fn, arcname=f"ligandos/{t['lig_id']}/{fn}")
os.replace(tmp_z, zip_ligero)
print(f"\nZIP ligero listo en Drive: {zip_ligero} ({zip_ligero.stat().st_size/1e6:.2f} MB)")

from google.colab import files
files.download(str(zip_ligero))

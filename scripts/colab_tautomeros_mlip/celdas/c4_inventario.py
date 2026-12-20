#@title 4. Inventario, selección de cohorte y configuración (el piloto va primero; discrepantes antes que coincidentes)
SUBCONJUNTO = "todos_302"  #@param ["todos_302", "discrepantes_62"]
PILOTO = ""  #@param {type:"string"}
SOLO_PILOTO = False  #@param {type:"boolean"}
LIMITE = 0  #@param {type:"integer"}
N_CONF_GENERAR = 12  #@param {type:"integer"}
N_CONF_OPTIMIZAR = 3  #@param {type:"slider", min:1, max:8, step:1}
MAX_PASOS_OPT = 150  #@param {type:"integer"}
FMAX_EV_A = 0.05  #@param {type:"number"}
EJECUTAR_XTB_ALPB = True  #@param {type:"boolean"}

# SUBCONJUNTO:
#   - "todos_302": los 302 ligandos MULTIESTADO_REQUERIDO de OpenFF (1 518 tautómeros).
#                  Se ordenan así: PILOTO (6) -> los demás discrepantes (58) -> los 238 coincidentes.
#                  Así, en los primeros ~25-35 min ya tienes TODOS los 62 discrepantes a salvo en Drive.
#   - "discrepantes_62": sólo los 62 ligandos donde los curadores de OpenFF eligieron un tautómero
#                        distinto al canónico de RDKit (394 tautómeros).
# PILOTO vacío = usa el piloto diverso sugerido en bundle_tautomeros.json (6 ligandos: 4 discrepantes + 2 coincidentes).

import json
from collections import Counter

COHORTE_COMPLETA = [
    json.loads(linea)
    for linea in (BUNDLE_DIR / "cohorte_tautomeros.jsonl").read_text(encoding="utf-8").splitlines()
    if linea.strip()
]
assert len(COHORTE_COMPLETA) == BUNDLE["n_ligandos"], "El JSONL no coincide con bundle_tautomeros.json"

if SUBCONJUNTO == "discrepantes_62":
    base = [r for r in COHORTE_COMPLETA if r["es_discrepante"]]
else:
    base = list(COHORTE_COMPLETA)

por_id = {r["lig_id"]: r for r in base}
if PILOTO.strip():
    piloto_ids = [x.strip() for x in PILOTO.split(",") if x.strip()]
else:
    piloto_ids = [p for p in BUNDLE["piloto_sugerido"] if p in por_id]

faltan = [p for p in piloto_ids if p not in por_id]
assert not faltan, f"El piloto pide ligandos fuera del subconjunto {SUBCONJUNTO}: {faltan}"

# Tras el piloto: primero discrepantes (más candidatos primero), luego coincidentes (más candidatos primero)
resto = [r for r in base if r["lig_id"] not in set(piloto_ids)]
resto.sort(key=lambda r: (0 if r["es_discrepante"] else 1, -r["n_candidatos"], -r["n_pesados"], r["lig_id"]))

TRABAJOS = [dict(por_id[p], piloto=True) for p in piloto_ids] + [dict(r, piloto=False) for r in resto]
if SOLO_PILOTO:
    TRABAJOS = TRABAJOS[:len(piloto_ids)]
elif LIMITE > 0:
    TRABAJOS = TRABAJOS[:max(LIMITE, len(piloto_ids))]

n_disc = sum(1 for t in TRABAJOS if t["es_discrepante"])
n_cand = sum(t["n_candidatos"] for t in TRABAJOS)
n_conf_est = n_cand * N_CONF_OPTIMIZAR

print(
    f"Corrida configurada -> {len(TRABAJOS)} ligandos ({n_disc} discrepantes, {len(TRABAJOS) - n_disc} coincidentes) | "
    f"{n_cand} tautómeros | hasta {n_conf_est} conformaciones a optimizar con AIMNet2"
)
print("Dianas:", ", ".join(f"{d}:{n}" for d, n in Counter(t["diana"] for t in TRABAJOS).most_common()))
print("Piloto:", ", ".join(f"{p} ({por_id[p]['n_candidatos']} taut, q={por_id[p]['carga_formal']}, disc={por_id[p]['es_discrepante']})" for p in piloto_ids))
print(f"Parámetros -> ETKDGv3={N_CONF_GENERAR} -> top {N_CONF_OPTIMIZAR} MMFF94s -> AIMNet2 (fmax={FMAX_EV_A}, max_steps={MAX_PASOS_OPT}) | xTB-ALPB={'sí' if EJECUTAR_XTB_ALPB and XTB_BIN else 'no'}")
print(f"Destino permanente: {STORE_DIR}")

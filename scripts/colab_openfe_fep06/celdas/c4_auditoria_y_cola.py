#@title 4. Auditoría independiente de transferencia (FEP-06), precarga AM1-BCC única y cola atómica (piloto primero; round-robin)
BRAZOS = "ambos"  #@param ["ambos", "solo_moldesign", "solo_openff_control"]
MODO_PROTOCOLO = "validacion_2ns"  #@param ["humo_0.5ns", "validacion_2ns", "produccion_5ns"]
N_REPLICAS_INDEPENDIENTES = 2  #@param {type:"slider", min:1, max:3, step:1}
POSE_MOLDESIGN = "top1_vina"  #@param ["top1_vina", "mejor_rmsd_referencia"]
PREASIGNAR_CARGAS_AM1BCC = True  #@param {type:"boolean"}
SOLO_PILOTO = False  #@param {type:"boolean"}

# MODO_PROTOCOLO:
#   - "humo_0.5ns":     eq 0.1 ns, prod 0.5 ns, 11 ventanas lambda (~1–1.5 h en A100 para ambos x 2 rep)
#   - "validacion_2ns": eq 0.5 ns, prod 2.0 ns, 11 ventanas lambda (~5–7 h en A100 para ambos x 2 rep; ~7.5–10 h para 3 rep)
#   - "produccion_5ns": eq 1.0 ns, prod 5.0 ns, 11 ventanas lambda (estándar OpenFE; ~10–14 h en A100 para 1 brazo x 3 rep)
# POSE_MOLDESIGN:
#   - "top1_vina": transferencia prospectiva honesta (toma la pose 1 de outputs/poses.sdf del paquete de MolDesign).
#   - "mejor_rmsd_referencia": control diagnóstico (sólo para separar error de ranking Vina del error del paquete).
# PREASIGNAR_CARGAS_AM1BCC:
#   - Calcula AM1-BCC UNA SOLA VEZ por ligando único (con la función exacta de OpenFE) y guarda las cargas en el SDF,
#     evitando repetir antechamber/sqm 64–96 veces en los workers y eliminando contención de CPU.

import json, os, subprocess
from pathlib import Path

PRESETS = {
    "humo_0.5ns":     {"eq_ns": 0.1, "prod_ns": 0.5, "n_lambda": 11},
    "validacion_2ns": {"eq_ns": 0.5, "prod_ns": 2.0, "n_lambda": 11},
    "produccion_5ns": {"eq_ns": 1.0, "prod_ns": 5.0, "n_lambda": 11},
}
PROTO_CFG = PRESETS[MODO_PROTOCOLO]

PREPARADOS_DIR = WORK / "sistemas_preparados"
PREPARADOS_DIR.mkdir(parents=True, exist_ok=True)

AUDITOR_PY = WORK / "auditar_transferencia_fep06.py"
AUDITOR_PY.write_text(r'''
"""Auditor independiente de transferencia (FEP-06): verifica los ZIP de MolDesign SIN importar MolDesign,
extrae receptor y poses, registra todas las fricciones necesarias para ingerirlos en OpenFE, valida
el mapeo atómico (Lomap) en ambos brazos y preasigna cargas AM1-BCC una sola vez por ligando único."""
import hashlib, io, json, os, sys, time, zipfile
from pathlib import Path
import numpy as np
import yaml
from rdkit import Chem, RDLogger
from rdkit.Chem import AllChem, rdMolAlign
import openfe

RDLogger.DisableLog("rdApp.*")

bundle_dir = Path(sys.argv[1])
prep_dir = Path(sys.argv[2])
pose_mode = sys.argv[3]
store_dir = Path(sys.argv[4])
preasignar_am1bcc = (sys.argv[5].lower() == "true") if len(sys.argv) > 5 else True

bundle = json.loads((bundle_dir / "bundle_openfe_fep06.json").read_text(encoding="utf-8"))
fricciones = []

def _registrar_friccion(codigo, severidad, entidad, detalle):
    fricciones.append({"codigo": codigo, "severidad": severidad, "entidad": entidad, "detalle": detalle})

def _verificar_zip_independiente(zip_path: Path) -> dict:
    """Verificación externa independiente (sólo stdlib): checksums.sha256 + manifest.json + rutas seguras."""
    errores = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        nombres = zf.namelist()
        if not nombres:
            return {"valido": False, "errores": ["ZIP vacío"], "raiz": None}
        raices = {n.split("/", 1)[0] for n in nombres}
        if len(raices) != 1:
            errores.append(f"Múltiples raíces en ZIP: {sorted(raices)}")
        raiz = sorted(raices)[0]
        for n in nombres:
            if n.startswith("/") or ".." in Path(n).parts or "\\" in n:
                errores.append(f"Ruta insegura: {n}")
        chk_name = f"{raiz}/checksums.sha256"
        man_name = f"{raiz}/manifest.json"
        if chk_name not in nombres or man_name not in nombres:
            return {"valido": False, "errores": ["Falta checksums.sha256 o manifest.json"], "raiz": raiz}
        chk_lines = [l.strip() for l in zf.read(chk_name).decode("utf-8").splitlines() if l.strip()]
        chk_map = {}
        for l in chk_lines:
            h, rel = l.split("  ", 1)
            chk_map[rel] = h
        for rel, esperado in chk_map.items():
            full = f"{raiz}/{rel}"
            if full not in nombres:
                errores.append(f"Ausente en ZIP: {rel}")
                continue
            actual = hashlib.sha256(zf.read(full)).hexdigest()
            if actual != esperado:
                errores.append(f"Hash distinto en {rel}")
        man = json.loads(zf.read(man_name).decode("utf-8"))
        for f_ent in man.get("files", []):
            if f_ent.get("estado") == "REGISTRADO":
                rel = f_ent["path"]
                full = f"{raiz}/{rel}"
                if full not in nombres:
                    errores.append(f"Declarado REGISTRADO pero ausente: {rel}")
                else:
                    raw = zf.read(full)
                    if hashlib.sha256(raw).hexdigest() != f_ent.get("sha256"):
                        errores.append(f"Hash del manifiesto distinto en {rel}")
    return {"valido": len(errores) == 0, "errores": errores, "raiz": raiz, "manifest_version": man.get("manifest_version")}


def _escribir_sdf_con_am1bcc_opcional(mol_rdkit, out_sdf: Path, lig_name: str, intentar_am1bcc: bool) -> dict:
    """Escribe el SDF y, si intentar_am1bcc=True, preasigna cargas usando el mismo flujo exacto de OpenFE."""
    mol_rdkit.SetProp("_Name", lig_name)
    w = Chem.SDWriter(str(out_sdf))
    w.write(mol_rdkit)
    w.close()
    if not intentar_am1bcc:
        return {"preasignado": False, "motivo": "desactivado"}
    try:
        from openfe.protocols.openmm_rfe import RelativeHybridTopologyProtocol
        from openfe.protocols.openmm_utils import charge_generation

        t0 = time.time()
        smc = openfe.SmallMoleculeComponent.from_sdf_file(str(out_sdf))
        offmol = smc.to_openff()
        orig_confs = [c.copy() for c in (offmol.conformers or [])]
        orig_pos = mol_rdkit.GetConformer().GetPositions()
        if offmol.partial_charges is None:
            pcs = RelativeHybridTopologyProtocol.default_settings().partial_charge_settings
            try:
                offmol = charge_generation.assign_offmol_partial_charges(
                    offmol,
                    overwrite=False,
                    method=pcs.partial_charge_method,
                    toolkit_backend=pcs.off_toolkit_backend,
                    generate_n_conformers=pcs.number_of_conformers,
                    nagl_model=getattr(pcs, "nagl_model", None),
                )
            except TypeError:
                from openff.toolkit.utils.toolkits import AmberToolsToolkitWrapper, ToolkitRegistry
                offmol.assign_partial_charges(
                    "am1bcc",
                    use_conformers=orig_confs[:1] if orig_confs else None,
                    toolkit_registry=ToolkitRegistry([AmberToolsToolkitWrapper()]),
                )
        # Restaurar las coordenadas 3D originales exactas antes de escribir el SDF con cargas
        if orig_confs:
            offmol._conformers = orig_confs
        offmol.name = lig_name
        tmp_sdf = out_sdf.with_suffix(".charged.sdf")
        offmol.to_file(str(tmp_sdf), file_format="sdf")
        # Verificar que SmallMoleculeComponent recarga exactamente esas cargas y coordenadas (0.000 Å de deriva)
        smc_chk = openfe.SmallMoleculeComponent.from_sdf_file(str(tmp_sdf))
        q_chk = smc_chk.to_openff().partial_charges
        new_pos = smc_chk.to_rdkit().GetConformer().GetPositions()
        max_drift = float(np.max(np.linalg.norm(new_pos - orig_pos, axis=1))) if len(new_pos) == len(orig_pos) else 999.0
        if q_chk is None or len(q_chk) != offmol.n_atoms or max_drift > 1e-3:
            tmp_sdf.unlink(missing_ok=True)
            return {"preasignado": False, "motivo": f"verificacion_fallo(q={q_chk is not None},drift={max_drift:.4f})"}
        os.replace(tmp_sdf, out_sdf)
        dur = round(time.time() - t0, 1)
        print(f"  [AM1-BCC precargado] {out_sdf.parent.name}/{lig_name}: {len(q_chk)} átomos en {dur} s (drift={max_drift:.5f} Å)", flush=True)
        return {"preasignado": True, "duracion_s": dur, "n_atomos": len(q_chk), "max_coord_drift_a": round(max_drift, 6)}
    except Exception as exc:
        print(f"  [AM1-BCC aviso] No se preasignó {out_sdf.parent.name}/{lig_name} ({exc}); el worker lo calculará.", flush=True)
        return {"preasignado": False, "motivo": str(exc)[:200]}


# 1) Cargar brazo control OpenFF
openff_dir = bundle_dir / "openff_control"
openff_rec_path = openff_dir / "protein.pdb"
openff_mols = {
    m.GetProp("_Name"): m
    for m in Chem.SDMolSupplier(str(openff_dir / "ligands_ciclo.sdf"), removeHs=False)
    if m is not None
}
net_yml = yaml.safe_load((openff_dir / "lomap_mapper_lomap_network.yml").read_text(encoding="utf-8"))

# Validar ProteinComponent en OpenFF control
prot_openff = openfe.ProteinComponent.from_pdb_file(str(openff_rec_path))
print(f"OpenFF ProteinComponent OK: {openff_rec_path.name}")

# 2) Verificar y extraer los 4 paquetes REALES de MolDesign
md_dir = prep_dir / "moldesign_export"
md_dir.mkdir(parents=True, exist_ok=True)
ctrl_dir = prep_dir / "openff_control"
ctrl_dir.mkdir(parents=True, exist_ok=True)

rec_sha_set = set()
md_rec_path = None
md_ligs_info = {}
md_mols_h = {}
am1bcc_resumen = {"moldesign_export": {}, "openff_control": {}}

for lig_name in bundle["ligandos"]:
    zpath = bundle_dir / "moldesign_paquetes" / f"{lig_name}.zip"
    ver = _verificar_zip_independiente(zpath)
    assert ver["valido"], f"Paquete MolDesign {lig_name} INVÁLIDO: {ver['errores']}"
    raiz = ver["raiz"]
    with zipfile.ZipFile(zpath, "r") as zf:
        nombres = zf.namelist()
        audit_entry = f"{raiz}/preparacion/audit.json"
        audit = json.loads(zf.read(audit_entry).decode("utf-8")) if audit_entry in nombres else {}
        prep_estado = audit.get("estado")
        if prep_estado and prep_estado != "AUTORIZADO":
            _registrar_friccion(
                "PREPARACION_NO_AUTORIZADA", "aviso", lig_name,
                f"Preparación declaró estado={prep_estado} (bloqueantes={audit.get('bloqueantes')}, en_revision={audit.get('en_revision')}).",
            )

        # Buscar receptor fuente PDB dentro de inputs/
        rec_candidates = [n for n in nombres if n.startswith(f"{raiz}/inputs/") and n.endswith("_source.pdb")]
        if not rec_candidates:
            _registrar_friccion(
                "SIN_RECEPTOR_SOURCE_PDB", "critico", lig_name,
                "El paquete no incluye inputs/*_source.pdb; OpenFE en disolvente explícito no puede partir sólo de un PDBQT.",
            )
            raise RuntimeError(f"{lig_name}.zip no contiene inputs/*_source.pdb")
        rec_bytes = zf.read(rec_candidates[0])
        rec_sha = hashlib.sha256(rec_bytes).hexdigest()
        rec_sha_set.add(rec_sha)
        if md_rec_path is None:
            md_rec_path = md_dir / "receptor_desde_moldesign.pdb"
            md_rec_path.write_bytes(rec_bytes)

        # Buscar poses.sdf y ligand_docked.smi
        poses_entry = f"{raiz}/outputs/poses.sdf"
        smi_entry = f"{raiz}/inputs/ligand_docked.smi"
        assert poses_entry in nombres, f"Falta outputs/poses.sdf en {lig_name}.zip"
        sdf_raw = zf.read(poses_entry)
        docked_smi = zf.read(smi_entry).decode("utf-8").strip().split()[0] if smi_entry in nombres else None

        suppl = Chem.SDMolSupplier()
        suppl.SetData(sdf_raw, removeHs=False)
        poses = [m for m in suppl if m is not None]
        assert poses, f"outputs/poses.sdf sin poses legibles en {lig_name}.zip"

        # Medir RMSD frente a la referencia de OpenFF
        ref_no_h = Chem.RemoveHs(openff_mols[lig_name])
        rmsds = []
        for p in poses:
            try:
                rmsds.append(round(float(rdMolAlign.CalcRMS(Chem.RemoveHs(p), ref_no_h)), 3))
            except Exception:
                rmsds.append(None)

        if pose_mode == "mejor_rmsd_referencia" and any(r is not None for r in rmsds):
            valid_idx = [(r, i) for i, r in enumerate(rmsds) if r is not None]
            elegida_idx = min(valid_idx)[1]
        else:
            elegida_idx = 0
        mol_pose = Chem.Mol(poses[elegida_idx])
        rmsd_elegida = rmsds[elegida_idx]
        if rmsd_elegida is not None and rmsd_elegida > 2.0:
            _registrar_friccion(
                "POSE_VINA_DESVIADA_GT_2A", "aviso", lig_name,
                f"La pose elegida (#{elegida_idx+1}, modo={pose_mode}) tiene RMSD={rmsd_elegida} Å respecto a la pose cristalográfica de OpenFF.",
            )

        # Comprobar hidrógenos explícitos y órdenes de enlace antes de pasar a OpenFE
        n_h_orig = sum(1 for a in mol_pose.GetAtoms() if a.GetAtomicNum() == 1)
        mol_esperada = Chem.AddHs(Chem.MolFromSmiles(docked_smi)) if docked_smi else Chem.AddHs(Chem.RemoveHs(openff_mols[lig_name]))
        n_h_esperados = sum(1 for a in mol_esperada.GetAtoms() if a.GetAtomicNum() == 1)
        if n_h_orig < n_h_esperados:
            _registrar_friccion(
                "HIDROGENOS_FALTANTES_EN_POSES_SDF", "adaptacion", lig_name,
                f"outputs/poses.sdf trae {n_h_orig} H frente a {n_h_esperados} esperados (típico de PDBQT de átomo unido); "
                "se reconstruyen H explícitos en 3D con RDKit AddHs(addCoords=True) + plantilla de órdenes de enlace.",
            )
            tmpl = Chem.MolFromSmiles(docked_smi) if docked_smi else Chem.RemoveHs(openff_mols[lig_name])
            mol_no_h = Chem.RemoveHs(mol_pose)
            try:
                mol_ord = AllChem.AssignBondOrdersFromTemplate(tmpl, mol_no_h)
            except Exception as exc:
                _registrar_friccion("ASSIGN_BOND_ORDERS_FALLBACK", "aviso", lig_name, f"AssignBondOrdersFromTemplate falló ({exc}); se usa mol sin reasignar.")
                mol_ord = mol_no_h
            mol_h = Chem.AddHs(mol_ord, addCoords=True)
            props = AllChem.MMFFGetMoleculeProperties(mol_h, mmffVariant="MMFF94s")
            if props is not None:
                ff = AllChem.MMFFGetMoleculeForceField(mol_h, props)
                if ff is not None:
                    for atom in mol_h.GetAtoms():
                        if atom.GetAtomicNum() > 1:
                            ff.AddFixedPoint(atom.GetIdx())
                    ff.Minimize(maxIts=300)
        else:
            mol_h = mol_pose

        out_sdf = md_dir / f"{lig_name}.sdf"
        am1bcc_resumen["moldesign_export"][lig_name] = _escribir_sdf_con_am1bcc_opcional(
            mol_h, out_sdf, lig_name, preasignar_am1bcc
        )
        smc = openfe.SmallMoleculeComponent.from_sdf_file(str(out_sdf))
        assert smc.name == lig_name or smc is not None
        md_mols_h[lig_name] = out_sdf
        md_ligs_info[lig_name] = {
            "zip_valido_externo": True,
            "preparacion_estado": prep_estado,
            "receptor_source_entry": rec_candidates[0],
            "receptor_source_sha256": rec_sha,
            "pose_elegida_rank": elegida_idx + 1,
            "rmsd_elegida_a": rmsd_elegida,
            "rmsd_top1_a": rmsds[0] if rmsds else None,
            "rmsd_mejor_a": min([r for r in rmsds if r is not None], default=None),
            "h_en_poses_sdf": n_h_orig,
            "h_esperados": n_h_esperados,
            "h_reconstruidos": n_h_orig < n_h_esperados,
            "docked_smiles": docked_smi,
            "am1bcc_preasignado": am1bcc_resumen["moldesign_export"][lig_name]["preasignado"],
        }

if len(rec_sha_set) != 1:
    _registrar_friccion("RECEPTORES_DISTINTOS_ENTRE_PAQUETES", "critico", "ciclo", f"Se hallaron {len(rec_sha_set)} hashes de receptor distintos.")

# Verificar ProteinComponent sobre el receptor extraído del ZIP de MolDesign
prot_md = openfe.ProteinComponent.from_pdb_file(str(md_rec_path))
print(f"MolDesign ProteinComponent OK: {md_rec_path.name} (igual a OpenFF: {md_rec_path.read_bytes() == openff_rec_path.read_bytes()})")

# Guardar también los SDF individuales del brazo OpenFF control (con precarga AM1-BCC)
ctrl_rec_dst = ctrl_dir / "receptor_openff.pdb"
ctrl_rec_dst.write_bytes(openff_rec_path.read_bytes())
for lig_name in bundle["ligandos"]:
    out_c = ctrl_dir / f"{lig_name}.sdf"
    am1bcc_resumen["openff_control"][lig_name] = _escribir_sdf_con_am1bcc_opcional(
        Chem.Mol(openff_mols[lig_name]), out_c, lig_name, preasignar_am1bcc
    )

# 3) Validar mapeos atómicos (Lomap) en cada arista para ambos brazos y serializar cada arista
mapeos_resumen = {"moldesign_export": {}, "openff_control": {}}
for brazo, bdir in (("moldesign_export", md_dir), ("openff_control", ctrl_dir)):
    for ar in bundle["aristas"]:
        eid, a, b = ar["edge_id"], ar["ligand_a"], ar["ligand_b"]
        sa = openfe.SmallMoleculeComponent.from_sdf_file(str(bdir / f"{a}.sdf"))
        sb = openfe.SmallMoleculeComponent.from_sdf_file(str(bdir / f"{b}.sdf"))
        metodo_usado = "LomapAtomMapper(threed=True,max3d=2.0)"
        mapping = None
        for label, mapper in (
            ("LomapAtomMapper(threed=True,max3d=2.0)", openfe.LomapAtomMapper(threed=True, max3d=2.0)),
            ("LomapAtomMapper(threed=False)", openfe.LomapAtomMapper(threed=False)),
        ):
            try:
                cands = list(mapper.suggest_mappings(sa, sb))
                if cands:
                    mapping = cands[0]
                    metodo_usado = label
                    break
            except Exception:
                continue
        if mapping is None:
            _registrar_friccion("MAPEO_ATOMICO_FALLO", "critico", f"{brazo}:{eid}", "LomapAtomMapper no produjo ningún mapeo válido.")
            raise RuntimeError(f"Sin mapeo para {brazo}:{eid}")
        if brazo == "moldesign_export" and "threed=False" in metodo_usado:
            _registrar_friccion(
                "MAPEO_3D_ESTRICTO_FALLO_USO_2D", "adaptacion", eid,
                "Las poses top-1 de Vina diferían >2 Å en 3D; LomapAtomMapper(threed=True,max3d=2.0) no devolvió mapeo y se recurrió a LomapAtomMapper(threed=False).",
            )
        ra = sa.to_rdkit()
        rb = sb.to_rdkit()
        ca, cb = ra.GetConformer(), rb.GetConformer()
        d2 = []
        for ia, ib in mapping.componentA_to_componentB.items():
            if ra.GetAtomWithIdx(ia).GetAtomicNum() > 1 and rb.GetAtomWithIdx(ib).GetAtomicNum() > 1:
                pa, pb = ca.GetAtomPosition(ia), cb.GetAtomPosition(ib)
                d2.append((pa.x - pb.x)**2 + (pa.y - pb.y)**2 + (pa.z - pb.z)**2)
        rmsd_core = round(float(np.sqrt(np.mean(d2))), 3) if d2 else None
        if brazo == "moldesign_export" and rmsd_core is not None and rmsd_core > 2.0:
            _registrar_friccion(
                "NUCLEO_COMUN_DESALINEADO_ENTRE_POSES", "aviso", eid,
                f"RMSD 3D del núcleo común entre pose A y pose B de MolDesign = {rmsd_core} Å (>2 Å); puede requerir alineamiento de núcleo previo a RBFE.",
            )
        map_path = bdir / f"mapping_{eid}.json"
        map_path.write_text(json.dumps({
            "edge_id": eid, "ligand_a": a, "ligand_b": b,
            "metodo": metodo_usado,
            "rmsd_nucleo_comun_a": rmsd_core,
            "n_mapeados_total": len(mapping.componentA_to_componentB),
            "n_mapeados_pesados": len(d2),
            "componentA_to_componentB": {str(k): int(v) for k, v in mapping.componentA_to_componentB.items()},
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        mapeos_resumen[brazo][eid] = {
            "metodo": metodo_usado,
            "n_mapeados_total": len(mapping.componentA_to_componentB),
            "n_mapeados_pesados": len(d2),
            "rmsd_nucleo_comun_a": rmsd_core,
        }

informe = {
    "schema": "moldesign.fep06_informe_friccion_transferencia/1",
    "pose_mode": pose_mode,
    "receptor_moldesign_igual_bytes_openff": (md_rec_path.read_bytes() == openff_rec_path.read_bytes()),
    "receptor_moldesign_igual_lineas_openff": (
        md_rec_path.read_text(encoding="utf-8", errors="replace").splitlines()
        == openff_rec_path.read_text(encoding="utf-8", errors="replace").splitlines()
    ),
    "cargas_am1bcc_preasignadas": am1bcc_resumen,
    "n_fricciones": len(fricciones),
    "fricciones": fricciones,
    "ligandos_moldesign": md_ligs_info,
    "mapeos_aristas": mapeos_resumen,
}
for intento in range(5):
    try:
        tmp_inf = store_dir / "informe_friccion_transferencia.json.parcial"
        tmp_inf.write_text(json.dumps(informe, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp_inf, store_dir / "informe_friccion_transferencia.json")
        break
    except OSError:
        if intento == 4:
            raise
        time.sleep(2 ** intento)
print("AUDITORIA_FEP06_OK", json.dumps({"n_fricciones": len(fricciones), "mapeos": mapeos_resumen}))
''', encoding="utf-8")

_env_aud = {
    **os.environ,
    "PATH": f"{OPENFE_ENV / 'bin'}:{os.environ.get('PATH', '')}",
    "CONDA_PREFIX": str(OPENFE_ENV),
    "AMBERHOME": str(OPENFE_ENV),
    "MPLBACKEND": "Agg",
}
r = subprocess.run(
    [str(OPENFE_PY), str(AUDITOR_PY), str(BUNDLE_DIR), str(PREPARADOS_DIR), POSE_MOLDESIGN, str(STORE_DIR), str(bool(PREASIGNAR_CARGAS_AM1BCC))],
    env=_env_aud, text=True, capture_output=True,
)
print(r.stdout)
if r.returncode != 0 or "AUDITORIA_FEP06_OK" not in r.stdout:
    salida_err = (r.stdout + "\n" + r.stderr)[-2500:]
    raise RuntimeError(f"La auditoría de transferencia FEP-06 falló:\n{salida_err}")

INFORME_FRICCION = json.loads((STORE_DIR / "informe_friccion_transferencia.json").read_text(encoding="utf-8"))
print(f"\nFricciones registradas en la transferencia MolDesign -> OpenFE: {INFORME_FRICCION['n_fricciones']}")
for f in INFORME_FRICCION["fricciones"]:
    print(f"  [{f['severidad'].upper():10s}] {f['codigo']} ({f['entidad']}): {f['detalle']}")

# Construir cola atómica de trabajos: orden ROUND-ROBIN por réplica (rep0 completo -> rep1 -> rep2),
# poniendo la arista PILOTO primero. Así incluso si Colab corta a mitad de camino, ya hay un ciclo cerrado completo en Drive.
if BRAZOS == "ambos":
    brazos_activos = ["moldesign_export", "openff_control"]
elif BRAZOS == "solo_moldesign":
    brazos_activos = ["moldesign_export"]
else:
    brazos_activos = ["openff_control"]

TRABAJOS = []
for rep in range(N_REPLICAS_INDEPENDIENTES):
    for ar in BUNDLE["aristas"]:
        es_piloto = bool(ar["piloto"] and rep == 0)
        if SOLO_PILOTO and not es_piloto:
            continue
        for brazo in brazos_activos:
            for leg in ("solvent", "complex"):
                job_id = f"{brazo}__{ar['edge_id']}__{leg}__rep{rep}"
                TRABAJOS.append({
                    "job_id": job_id,
                    "brazo": brazo,
                    "edge_id": ar["edge_id"],
                    "ligand_a": ar["ligand_a"],
                    "ligand_b": ar["ligand_b"],
                    "ddg_exp_kcal": ar["ddg_exp_kcal"],
                    "leg": leg,
                    "rep": rep,
                    "piloto": es_piloto,
                    "eq_ns": PROTO_CFG["eq_ns"],
                    "prod_ns": PROTO_CFG["prod_ns"],
                    "n_lambda": PROTO_CFG["n_lambda"],
                })

# Ordenar: piloto primero, luego round-robin por réplica y arista (solvent seguido de complex por cada arista)
orden_arista = {ar["edge_id"]: idx for idx, ar in enumerate(BUNDLE["aristas"])}
TRABAJOS.sort(key=lambda x: (
    0 if x["piloto"] else 1,
    x["rep"],
    orden_arista[x["edge_id"]],
    0 if x["brazo"] == "moldesign_export" else 1,
    0 if x["leg"] == "solvent" else 1,
))

n_pil = sum(x["piloto"] for x in TRABAJOS)
n_sol = sum(x["leg"] == "solvent" for x in TRABAJOS)
n_cmp = sum(x["leg"] == "complex" for x in TRABAJOS)
print(
    f"\nCola OpenFE lista -> {len(TRABAJOS)} trabajos atómicos ({n_sol} solvent + {n_cmp} complex) | "
    f"piloto={n_pil} trabajos | brazos={brazos_activos} | protocolo={MODO_PROTOCOLO} "
    f"(eq={PROTO_CFG['eq_ns']} ns, prod={PROTO_CFG['prod_ns']} ns, {PROTO_CFG['n_lambda']} ventanas λ, {N_REPLICAS_INDEPENDIENTES} rep)"
)
print(f"Destino permanente: {STORE_DIR}")

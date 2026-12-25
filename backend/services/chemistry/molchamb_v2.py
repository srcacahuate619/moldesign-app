"""
MolChamb v2.0 — Motor MM-GBSA legacy con plantillas de residuo XML.

RETIRADO DE PRODUCCIÓN (fase 6, 2026-09-25; ver `docs/molchamb_v2.md` y
`services/chemistry/mmgbsa_contrato.py::MMGBSA_NO_DISPONIBLE`). Las rutas
públicas y el pipeline mantienen la guardia dura `MMGBSA_CONDICION` hasta que
un experimento `GO` sellado valide un protocolo de reemplazo contra datos
experimentales.

Nota técnica (cierre C3): este módulo exige `ELEMENTOS_PARAMETRIZABLES`
(`C, H, O, N, S`, sin fósforo), mapea las cargas parciales por isomorfismo de
grafo (incluyendo hidrógenos) al XML del residuo para mantener coherencia entre
Nonbonded, excepciones 1-4 y GBn2, distingue `charge_source` (`gfn2-xtb` vs
`gasteiger`) y evalúa los subsistemas aislados en single-trajectory sin
re-minimización asimétrica. Corregir la fontanería NO valida científicamente el
campo de fuerzas de proteína aplicado a ligandos orgánicos.
"""

from __future__ import annotations

import math
import os
import sys
import tempfile
import time
from pathlib import Path

from services.chemistry.mmgbsa_contrato import ELEMENTOS_PARAMETRIZABLES
from utils.logger import get_logger

log = get_logger(__name__)

from rdkit import Chem, RDLogger

RDLogger.logger().setLevel(RDLogger.ERROR)

from openmm import Platform
from openmm import unit
from openmm.app import ForceField, Modeller, PDBFile, Simulation, NoCutoff, HBonds
from openmm import NonbondedForce, LangevinMiddleIntegrator
from openmm.vec3 import Vec3
from pdbfixer import PDBFixer

# MolChamb
_SCRIPTS_DIR = str(Path(__file__).resolve().parent.parent.parent.parent / "scripts")
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)
from compute_quantum_features import compute_xtb_features


# ══════════════════════════════════════════════════════════════════════
# Protein preparation
# ══════════════════════════════════════════════════════════════════════

def prepare_protein(protein_pdb: str, output_pdb: str, ph: float = 7.4) -> str:
    fixer = PDBFixer(filename=protein_pdb)
    fixer.findMissingResidues()
    fixer.findNonstandardResidues()
    fixer.replaceNonstandardResidues()
    fixer.removeHeterogens(keepWater=False)
    fixer.findMissingAtoms()
    fixer.addMissingAtoms()
    fixer.addMissingHydrogens(ph)
    with open(output_pdb, "w") as f:
        PDBFile.writeFile(fixer.topology, fixer.positions, f)
    return output_pdb


# ══════════════════════════════════════════════════════════════════════
# Ligand custom residue template (XML for OpenMM ForceField)
# ══════════════════════════════════════════════════════════════════════

def _amber_atom_type(mol: Chem.Mol, atom) -> str:
    """Map RDKit atom to amber14-all.xml atom type (protein-* namespace)."""
    elem = atom.GetSymbol()
    i = atom.GetIdx()
    if elem == "C":
        is_carbonyl = any(
            n.GetSymbol() == "O"
            and mol.GetBondBetweenAtoms(i, n.GetIdx()).GetBondType() == Chem.BondType.DOUBLE
            for n in atom.GetNeighbors()
        )
        if atom.GetIsAromatic():
            return "protein-CA"
        elif is_carbonyl:
            return "protein-C"
        else:
            return "protein-CT"
    elif elem == "O":
        is_carbonyl = any(
            n.GetSymbol() == "C"
            and mol.GetBondBetweenAtoms(i, n.GetIdx()).GetBondType() == Chem.BondType.DOUBLE
            for n in atom.GetNeighbors()
        )
        if any(n.GetSymbol() == "H" for n in atom.GetNeighbors()):
            return "protein-OH"
        elif is_carbonyl:
            return "protein-O"
        else:
            return "protein-OH"  # ether = hydroxyl (closest protein type avail)
    elif elem == "N":
        if atom.GetIsAromatic():
            return "protein-NB"
        elif atom.GetHybridization() == Chem.HybridizationType.SP2:
            return "protein-N"
        else:
            return "protein-N3"
    elif elem == "S":
        return "protein-S"
    elif elem == "H":
        return "protein-HC"
    else:
        raise ValueError(
            f"Elemento sin tipo AMBER14 de proteína en MolChamb v2: {elem!r}. "
            f"Permitidos: {sorted(ELEMENTOS_PARAMETRIZABLES)}."
        )


def _map_charges_by_graph(
    source_mol_h: Chem.Mol,
    source_charges: list[float],
    target_mol_h: Chem.Mol,
    *,
    charge_tol: float = 0.05,
) -> list[float]:
    """Mapea cargas parciales (incluidos H) desde `source_mol_h` a `target_mol_h` por grafo.

    Nunca asigna por posición de índice: verifica igualdad de conteo atómico,
    finitud, conservación de carga formal y correspondencia biyectiva átomo a
    átomo con coincidencia exacta de símbolo químico.
    """
    n_src = source_mol_h.GetNumAtoms()
    n_tgt = target_mol_h.GetNumAtoms()
    if n_src == 0 or n_src != n_tgt:
        raise ValueError(
            f"Conteo atómico incompatible al mapear cargas: origen={n_src}, destino={n_tgt}."
        )
    if len(source_charges) != n_src:
        raise ValueError(
            f"Número de cargas ({len(source_charges)}) distinto del número de átomos ({n_src})."
        )
    parsed: list[float] = []
    for idx, val in enumerate(source_charges):
        fval = float(val)
        if not math.isfinite(fval):
            raise ValueError(f"Carga parcial no finita en índice {idx}: {val!r}.")
        parsed.append(fval)

    expected_charge = float(Chem.GetFormalCharge(source_mol_h))
    total_charge = sum(parsed)
    if abs(total_charge - expected_charge) > charge_tol:
        raise ValueError(
            f"Suma de cargas parciales ({total_charge:.4f} e) incompatible con la "
            f"carga formal esperada ({expected_charge:.4f} e; tol={charge_tol})."
        )

    match = target_mol_h.GetSubstructMatch(source_mol_h)
    if len(match) != n_src:
        # El SDF de la pose puede llegar con sanitize=False: intentar sobre copias saneadas.
        src_copy = Chem.Mol(source_mol_h)
        tgt_copy = Chem.Mol(target_mol_h)
        try:
            Chem.SanitizeMol(src_copy)
            Chem.SanitizeMol(tgt_copy)
            match = tgt_copy.GetSubstructMatch(src_copy)
        except Exception:
            match = ()

    if len(match) != n_src or len(set(match)) != n_src:
        raise ValueError(
            "No se encontró isomorfismo de grafo exacto entre la topología de cargas "
            "y la topología de la pose del ligando."
        )

    mapped = [0.0] * n_tgt
    for src_idx, tgt_idx in enumerate(match):
        src_sym = source_mol_h.GetAtomWithIdx(src_idx).GetSymbol()
        tgt_sym = target_mol_h.GetAtomWithIdx(tgt_idx).GetSymbol()
        if src_sym != tgt_sym:
            raise ValueError(
                f"Discrepancia de elemento al mapear cargas: origen[{src_idx}]={src_sym} "
                f"vs destino[{tgt_idx}]={tgt_sym}."
            )
        mapped[tgt_idx] = parsed[src_idx]
    return mapped


def _register_ligand_template(
    ff: ForceField,
    mol: Chem.Mol,
    name: str = "LIG",
    charges: list[float] | None = None,
):
    """Register a custom Amber ResidueTemplate via XML temp file.

    Cuando ``charges`` se proporciona, las cargas por átomo (incluyendo H) se
    escriben directamente en el XML del residuo para que OpenMM construya
    NonbondedForce, excepciones 1-4 y CustomGBForce de forma consistente.
    """
    if charges is not None and len(charges) != mol.GetNumAtoms():
        raise ValueError(
            f"Número de cargas ({len(charges)}) distinto de los átomos de la plantilla ({mol.GetNumAtoms()})."
        )
    lines = [
        "<ForceField>",
        "  <Residues>",
        f'    <Residue name="{name}">',
    ]
    for atom in mol.GetAtoms():
        idx = atom.GetIdx()
        a_name = f"{atom.GetSymbol()}{idx + 1}"
        a_type = _amber_atom_type(mol, atom)
        q = float(charges[idx]) if charges is not None else 0.0
        if not math.isfinite(q):
            raise ValueError(f"Carga no finita para el átomo {a_name}: {q!r}.")
        lines.append(f'      <Atom name="{a_name}" type="{a_type}" charge="{q:.8f}"/>')

    for bond in mol.GetBonds():
        i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        lines.append(f'      <Bond from="{i}" to="{j}"/>')

    lines.append("    </Residue>")
    lines.append("  </Residues>")
    lines.append("</ForceField>")

    xml = "\n".join(lines)
    with tempfile.NamedTemporaryFile(mode="w", suffix=".xml", delete=False) as f:
        f.write(xml)
        tmp = f.name
    try:
        ff.loadFile(tmp)
    finally:
        os.unlink(tmp)


# ══════════════════════════════════════════════════════════════════════
# Ligand 3D + charges
# ══════════════════════════════════════════════════════════════════════

def _parameterize_ligand(smiles: str) -> dict:
    from rdkit.Chem import AllChem

    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        raise ValueError(f"Invalid SMILES: {smiles}")
    mol = Chem.AddHs(mol)
    AllChem.EmbedMolecule(mol, randomSeed=42)
    AllChem.MMFFOptimizeMolecule(mol)

    charges = None
    charge_source = "gasteiger"
    try:
        xtb = compute_xtb_features(smiles)
        cand = xtb.get("xtb_charges", None) if isinstance(xtb, dict) else None
        if cand and len(cand) == mol.GetNumAtoms():
            charges = [float(c) for c in cand]
            charge_source = "gfn2-xtb"
    except Exception:
        pass
    if not charges:
        AllChem.ComputeGasteigerCharges(mol)
        charges = [float(a.GetProp("_GasteigerCharge")) for a in mol.GetAtoms()]
        charge_source = "gasteiger"

    return {
        "mol": mol,
        "charges": charges,
        "charge_source": charge_source,
        "n_atoms": mol.GetNumAtoms(),
    }


# ══════════════════════════════════════════════════════════════════════
# PDB helpers
# ══════════════════════════════════════════════════════════════════════

def _write_ligand_pdb(mol: Chem.Mol, out: str, start_serial: int = 1):
    conf = mol.GetConformer()
    with open(out, "w") as f:
        for i, atom in enumerate(mol.GetAtoms()):
            pos = conf.GetAtomPosition(i)
            name = f"{atom.GetSymbol()}{i + 1}"
            f.write(
                f"HETATM{start_serial + i:5d} {name:>4s} LIG L 999    "
                f"{pos.x:8.3f}{pos.y:8.3f}{pos.z:8.3f}"
                f"  1.00  0.00          {atom.GetSymbol():>2s}  \n"
            )
        for bond in mol.GetBonds():
            i = start_serial + bond.GetBeginAtomIdx()
            j = start_serial + bond.GetEndAtomIdx()
            f.write(f"CONECT{i:5d}{j:5d}\n")
        f.write("END\n")


def _merge_pdb(prot: str, lig: str, out: str):
    with open(out, "w") as f:
        with open(prot) as fp:
            for line in fp:
                if not line.startswith("END"):
                    f.write(line)
        f.write("TER\n")
        with open(lig) as fl:
            for line in fl:
                if line.startswith("HETATM"):
                    f.write(line)
        f.write("END\n")


def _find_ligand_atoms(topology) -> list[int]:
    standard = {
        "ALA", "ARG", "ASN", "ASP", "CYS", "CYX", "GLN", "GLU", "GLY",
        "HIS", "HID", "HIE", "HIP", "ILE", "LEU", "LYS", "MET", "PHE",
        "PRO", "SER", "THR", "TRP", "TYR", "VAL",
        "ASH", "GLH", "LYN", "CYM", "HOH", "WAT", "NA", "CL",
    }
    lig = []
    for i, a in enumerate(topology.atoms()):
        if a.residue.name not in standard:
            lig.append(i)
    return lig


def _override_charges(system, atom_ids: list[int], charges: list[float]):
    if len(atom_ids) != len(charges):
        raise ValueError(
            f"_override_charges requiere longitudes iguales: atom_ids={len(atom_ids)}, charges={len(charges)}."
        )
    nb = None
    for f in system.getForces():
        if isinstance(f, NonbondedForce):
            nb = f
            break
    if nb is None:
        raise ValueError("El sistema OpenMM no contiene NonbondedForce.")
    n_particles = system.getNumParticles()
    for idx, chg in zip(atom_ids, charges):
        if idx < 0 or idx >= n_particles:
            raise ValueError(f"Índice de partícula fuera de rango: {idx} (total={n_particles}).")
        fchg = float(chg)
        if not math.isfinite(fchg):
            raise ValueError(f"Carga no finita en partícula {idx}: {chg!r}.")
        _, sigma, epsilon = nb.getParticleParameters(idx)
        nb.setParticleParameters(idx, fchg * unit.elementary_charge, sigma, epsilon)


def _compute_isolated(modeller, positions, ff, lig_ids, which, max_iter, charges=None):
    """FIX 2026-08-04: topología reducida (misma lógica que _compute_isolated_fast).
    Envuelve a la variante fast con platform CPU."""
    return _compute_isolated_fast(
        modeller, positions, ff, lig_ids, which, max_iter,
        Platform.getPlatformByName("CPU"), charges=charges,
    )


# ══════════════════════════════════════════════════════════════════════
# Main API
# ══════════════════════════════════════════════════════════════════════

def compute_mmgbsa(protein_pdb: str, ligand_smiles: str, max_iter: int = 500) -> dict:
    t0 = time.time()

    # 1. Prepare protein
    with tempfile.NamedTemporaryFile(suffix=".pdb", delete=False) as f:
        prep_pdb = f.name
    prepare_protein(protein_pdb, prep_pdb)

    # 2. Ligand
    lig_data = _parameterize_ligand(ligand_smiles)
    lig_mol = lig_data["mol"]
    charges = lig_data["charges"]
    charge_source = lig_data["charge_source"]
    unsupported = {a.GetSymbol() for a in lig_mol.GetAtoms()} - ELEMENTOS_PARAMETRIZABLES
    if unsupported:
        os.unlink(prep_pdb)
        raise ValueError(f"Elementos no parametrizables en MolChamb v2: {sorted(unsupported)}")

    # 3. Build complex in memory (Modeller.add, not PDB merge)
    from openmm.app.topology import Topology
    from openmm.app.element import Element

    # Load prepared protein
    prot_pdb = PDBFile(prep_pdb)
    modeller = Modeller(prot_pdb.topology, prot_pdb.positions)

    # Build ligand topology with bonds
    lig_top = Topology()
    lig_chain = lig_top.addChain("L")
    lig_res = lig_top.addResidue("LIG", lig_chain)
    lig_atoms = []

    conf = lig_mol.GetConformer()
    lig_positions = []
    for i, atom in enumerate(lig_mol.GetAtoms()):
        elem = Element.getBySymbol(atom.GetSymbol())
        a = lig_top.addAtom(f"{atom.GetSymbol()}{i + 1}", elem, lig_res)
        lig_atoms.append(a)
        pos = conf.GetAtomPosition(i)
        lig_positions.append(Vec3(pos.x, pos.y, pos.z) * unit.angstrom)

    for bond in lig_mol.GetBonds():
        lig_top.addBond(lig_atoms[bond.GetBeginAtomIdx()], lig_atoms[bond.GetEndAtomIdx()])

    # Add ligand to complex
    modeller.add(lig_top, lig_positions)

    # 4. OpenMM system (cargas completas en el XML: Nonbonded, 1-4 y GBn2 coherentes)
    mapped_charges = _map_charges_by_graph(lig_mol, charges, lig_mol)
    ff = ForceField("amber14-all.xml", "implicit/gbn2.xml")
    _register_ligand_template(ff, lig_mol, name="LIG", charges=mapped_charges)

    system = ff.createSystem(
        modeller.topology, nonbondedMethod=NoCutoff,
        constraints=HBonds, hydrogenMass=1.5 * unit.amu,
    )

    lig_ids = _find_ligand_atoms(modeller.topology)
    has_molchamb = charge_source == "gfn2-xtb"

    from services.chemistry.mmgbsa_integrity import validate_ligand_system
    try:
        validate_ligand_system(system, modeller.topology, lig_ids)
    except ValueError:
        try:
            os.unlink(prep_pdb)
        except OSError as exc:
            log.warning("cleanup_failed", stage="mmgbsa_integrity", error=str(exc))
        raise

    # 5. Minimize con verificación de convergencia
    integrator = LangevinMiddleIntegrator(300 * unit.kelvin, 1.0 / unit.picosecond, 0.002 * unit.picoseconds)
    platform = Platform.getPlatformByName("CPU")
    sim = Simulation(modeller.topology, system, integrator, platform)
    sim.context.setPositions(modeller.positions)

    # Capturar energía inicial para verificar convergencia
    e0 = sim.context.getState(getEnergy=True).getPotentialEnergy().value_in_unit(unit.kilocalories_per_mole)
    sim.minimizeEnergy(maxIterations=max_iter)
    e_final = sim.context.getState(getEnergy=True).getPotentialEnergy().value_in_unit(unit.kilocalories_per_mole)
    energy_change = abs(e0 - e_final)

    # Si la energía cambió menos de 0.01 kcal/mol, la minimización no progresó
    # Posibles causas: estructura ya minimizada, topología incorrecta, o ligando no acoplado
    if energy_change < 0.01 and max_iter > 100:
        log.warning("mmgbsa_no_convergence", e0=round(e0, 2), e_final=round(e_final, 2))
        return {
            "mmgbsa": None,
            "energy_change": round(energy_change, 4),
            "time_sec": round(time.time() - t0, 2),
            "has_molchamb": False,
            "platform": platform.getName(),
            "warning": "MM-GBSA no convergió — energía virtualmente sin cambio",
        }

    g_complex = sim.context.getState(getEnergy=True, getPositions=True).getPotentialEnergy().value_in_unit(unit.kilocalories_per_mole)
    min_pos = sim.context.getState(getPositions=True).getPositions()

    g_protein = _compute_isolated(modeller, min_pos, ff, lig_ids, "protein", max_iter)
    g_ligand = _compute_isolated(modeller, min_pos, ff, lig_ids, "ligand", max_iter)

    # Cleanup
    for f in [prep_pdb]:
        try:
            os.unlink(f)
        except OSError as e:
            log.warning("cleanup_failed", file=f, error=str(e))

    return {
        "g_complex": round(g_complex, 3),
        "g_protein": round(g_protein, 3),
        "g_ligand": round(g_ligand, 3),
        "mmgbsa": round(g_complex - g_protein - g_ligand, 3),
        "energy_change": round(energy_change, 4),
        "time_sec": round(time.time() - t0, 2),
        "has_molchamb": has_molchamb,
        "charge_source": charge_source,
        "platform": platform.getName(),
    }


# ══════════════════════════════════════════════════════════════════════
# GPU Auto-detect + Pose-based API
# ══════════════════════════════════════════════════════════════════════

def _get_best_platform() -> Platform:
    """Auto-detect best OpenMM platform: CUDA > OpenCL > CPU."""
    for name in ["CUDA", "OpenCL", "CPU"]:
        try:
            p = Platform.getPlatformByName(name)
            if name == "CUDA":
                print(f"  [MolChamb] Using GPU: {p.getPropertyValue('CudaDeviceName') or 'CUDA'}")
            return p
        except Exception:
            continue
    return Platform.getPlatformByName("CPU")


def compute_mmgbsa_from_pose(
    protein_pdb: str,
    ligand_smiles: str,
    pose_coordinates: list[tuple[float, float, float]],
    max_iter: int = 50,
    ligand_sdf_path: str | None = None,
) -> dict:
    """
    Compute MM-GBSA using a pre-docked ligand pose (from Vina, etc.).
    Much faster than SMILES-based because we skip conformer generation.

    Args:
        protein_pdb: Path to protein PDB file (raw, will be auto-prepared)
        ligand_smiles: SMILES of the ligand
        pose_coordinates: List of (x, y, z) tuples in Angstroms for each atom
        max_iter: Minimization iterations (50 = fast, 200 = accurate)
        ligand_sdf_path: (FIX 2026-08-04) SDF de la pose de Vina — fuente de
            la topología con coordenadas REALES. Si se provee, se usa su
            conformador para posiciones y se agregan H con addCoords=True
            (los H NO se ponen en la última posición — bug del NaN).

    Returns:
        dict with potential energies (GBn2+ACE, kcal/mol), platform and status.
        La diferencia de energías no incluye entropía ni es ΔG de unión.
    """
    t0 = time.time()
    platform = _get_best_platform()

    # 1. Prepare protein
    with tempfile.NamedTemporaryFile(suffix=".pdb", delete=False) as f:
        prep_pdb = f.name
    try:
        prepare_protein(protein_pdb, prep_pdb)

        # 2. Ligand charges from MolChamb
        mol = Chem.MolFromSmiles(ligand_smiles)
        if mol is None:
            raise ValueError(f"Invalid SMILES: {ligand_smiles}")

        # ── FIX 2026-08-04 (NaN): si viene el SDF de la pose real, construir la
        # topología DESDE el SDF (que tiene el conformador 3D de Vina), agregando
        # H con coordenadas calculadas. Antes se hacía AddHs() SIN coordenadas y
        # los H extra caían todos en la última posición del pose → colapso estérico
        # → energía infinita → "Energy or force at minimization starting point is
        # infinite or NaN".
        mol_with_h = None
        if ligand_sdf_path:
            try:
                from rdkit import Chem as _Chem
                suppl = _Chem.SDMolSupplier(str(ligand_sdf_path), sanitize=False, removeHs=False)
                pose_mol = next(iter(suppl), None)
                if pose_mol is not None and pose_mol.GetNumConformers() > 0:
                    # Los H se agregan CON coordenadas calculadas (no a 0,0,0)
                    mol_with_h = _Chem.AddHs(pose_mol, addCoords=True)
                    log.info("mmgbsa_pose_sdf_used", n_atoms=mol_with_h.GetNumAtoms(),
                             has_conf=mol_with_h.GetConformer() is not None)
            except Exception as e:
                log.warning("mmgbsa_pose_sdf_invalid", error=str(e)[:200])
                mol_with_h = None

        if mol_with_h is None:
            # Sin la topología y coordenadas de la pose no se calcula desde SMILES.
            try:
                os.unlink(prep_pdb)
            except OSError:
                pass
            return {
                "mmgbsa": None, "status": "not_evaluated", "used_pose": False,
                "platform": platform.getName(),
                "error": "No se dispone de una pose acoplada válida; MM-GBSA no evaluado.",
            }

        # Cargas sobre la topología completa con H (nunca zip ciego por posición).
        source_mol_h = Chem.AddHs(mol)
        charges = None
        charge_source = "gasteiger"
        try:
            xtb = compute_xtb_features(ligand_smiles)
            cand = xtb.get("xtb_charges", None) if isinstance(xtb, dict) else None
            if cand and len(cand) == source_mol_h.GetNumAtoms():
                charges = [float(c) for c in cand]
                charge_source = "gfn2-xtb"
        except Exception:
            pass
        if not charges:
            from rdkit.Chem import AllChem
            AllChem.ComputeGasteigerCharges(source_mol_h)
            charges = [float(a.GetProp("_GasteigerCharge")) for a in source_mol_h.GetAtoms()]
            charge_source = "gasteiger"
        has_molchamb = charge_source == "gfn2-xtb"

        # 3. Build ligand topology (with pose coordinates from mol_with_h)
        from openmm.app.topology import Topology
        from openmm.app.element import Element

        lig_top = Topology()
        lig_chain = lig_top.addChain("L")
        lig_res = lig_top.addResidue("LIG", lig_chain)
        lig_atoms = []
        lig_positions = []

        # Si tenemos el mol con H y conformador real → usar SUS posiciones.
        # Si no → usar pose_coordinates (pero el conteo debe coincidir con mol_with_h).
        conf = mol_with_h.GetConformer() if mol_with_h.GetNumConformers() > 0 else None
        n_mol = mol_with_h.GetNumAtoms()

        if conf is not None:
            for i in range(n_mol):
                atom = mol_with_h.GetAtomWithIdx(i)
                elem = Element.getBySymbol(atom.GetSymbol())
                a = lig_top.addAtom(f"{atom.GetSymbol()}{i + 1}", elem, lig_res)
                lig_atoms.append(a)
                pos = conf.GetAtomPosition(i)
                lig_positions.append(Vec3(pos.x, pos.y, pos.z) * unit.angstrom)
        else:
            n_pose = len(pose_coordinates)
            for i in range(min(n_pose, n_mol)):
                atom = mol_with_h.GetAtomWithIdx(i)
                elem = Element.getBySymbol(atom.GetSymbol())
                a = lig_top.addAtom(f"{atom.GetSymbol()}{i + 1}", elem, lig_res)
                lig_atoms.append(a)
                x, y, z = pose_coordinates[i]
                lig_positions.append(Vec3(x, y, z) * unit.angstrom)
            # Add remaining atoms at last pose position (degradación)
            if n_mol > n_pose:
                last = pose_coordinates[-1] if pose_coordinates else (0, 0, 0)
                for i in range(n_pose, n_mol):
                    atom = mol_with_h.GetAtomWithIdx(i)
                    elem = Element.getBySymbol(atom.GetSymbol())
                    a = lig_top.addAtom(f"{atom.GetSymbol()}{i + 1}", elem, lig_res)
                    lig_atoms.append(a)
                    lig_positions.append(Vec3(last[0], last[1], last[2]) * unit.angstrom)

        for bond in mol_with_h.GetBonds():
            i, j = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
            if i < len(lig_atoms) and j < len(lig_atoms):
                lig_top.addBond(lig_atoms[i], lig_atoms[j])

        # 4. Build complex
        prot_pdb = PDBFile(prep_pdb)
        modeller = Modeller(prot_pdb.topology, prot_pdb.positions)
        modeller.add(lig_top, lig_positions)

        # 5. OpenMM system with custom template (skip if unsupported atoms)
        ligand_elements = {a.GetSymbol() for a in mol_with_h.GetAtoms()}
        unsupported = ligand_elements - ELEMENTOS_PARAMETRIZABLES
        if unsupported:
            # Fallback: skip MM-GBSA for molecules with halogens/phosphorus/metals
            try:
                os.unlink(prep_pdb)
            except OSError as e:
                log.warning("cleanup_failed", stage="unsupported_elements", error=str(e))
            return {
                "g_complex": 0.0, "g_protein": 0.0, "g_ligand": 0.0,
                "mmgbsa": None,
                "time_sec": 0.0,
                "has_molchamb": False,
                "charge_source": None,
                "platform": platform.getName(),
                "error": f"Unsupported elements: {sorted(unsupported)}",
            }

        try:
            mapped_charges = _map_charges_by_graph(source_mol_h, charges, mol_with_h)
        except ValueError as map_err:
            return {
                "g_complex": 0.0, "g_protein": 0.0, "g_ligand": 0.0,
                "mmgbsa": None,
                "status": "not_evaluated",
                "time_sec": round(time.time() - t0, 2),
                "has_molchamb": False,
                "charge_source": charge_source,
                "platform": platform.getName(),
                "error": f"MM-GBSA no evaluado: {map_err}",
            }

        ff = ForceField("amber14-all.xml", "implicit/gbn2.xml")
        _register_ligand_template(ff, mol_with_h, name="LIG", charges=mapped_charges)

        system = ff.createSystem(
            modeller.topology, nonbondedMethod=NoCutoff,
            constraints=HBonds, hydrogenMass=1.5 * unit.amu,
        )

        # 6. Verificar integridad electrostática/GB/1-4 sobre el ligando
        lig_ids = _find_ligand_atoms(modeller.topology)
        from services.chemistry.mmgbsa_integrity import validate_ligand_system
        validate_ligand_system(system, modeller.topology, lig_ids)

        # 7. Minimize with best platform
        integrator = LangevinMiddleIntegrator(300 * unit.kelvin, 1.0 / unit.picosecond, 0.002 * unit.picoseconds)
        sim = Simulation(modeller.topology, system, integrator, platform)
        sim.context.setPositions(modeller.positions)
        sim.minimizeEnergy(maxIterations=max_iter)
        state = sim.context.getState(getEnergy=True, getPositions=True)
        g_complex = state.getPotentialEnergy().value_in_unit(unit.kilocalories_per_mole)
        min_pos = state.getPositions()

        # 8. Protein only + Ligand only (single-trajectory, sin re-minimización asimétrica)
        g_protein = _compute_isolated_fast(modeller, min_pos, ff, lig_ids, "protein", max_iter, platform)
        g_ligand = _compute_isolated_fast(modeller, min_pos, ff, lig_ids, "ligand", max_iter, platform)

        # Cleanup
        try:
            os.unlink(prep_pdb)
        except OSError as e:
            log.warning("cleanup_failed", stage="compute_mmgbsa_from_pose", error=str(e))

        return {
            "g_complex": round(g_complex, 3),
            "g_protein": round(g_protein, 3),
            "g_ligand": round(g_ligand, 3),
            "mmgbsa": round(g_complex - g_protein - g_ligand, 3),
            "time_sec": round(time.time() - t0, 2),
            "has_molchamb": has_molchamb,
            "charge_source": charge_source,
            "platform": platform.getName(),
        }
    finally:
        try:
            os.unlink(prep_pdb)
        except FileNotFoundError:
            pass
        except OSError as exc:
            log.warning("cleanup_failed", stage="compute_mmgbsa_from_pose", error=str(exc))


def _compute_isolated_fast(
    modeller,
    positions,
    ff,
    lig_ids,
    which,
    max_iter,
    platform,
    charges=None,
    *,
    minimize: bool = False,
):
    """Energía de un subsistema aislado (proteína o ligando) en protocolo single-trajectory.

    Usa las mismas coordenadas del complejo minimizado (``minimize=False`` por
    defecto) para que los términos internos se cancelen consistentemente en
    ``ΔE = E(complejo) - E(proteína) - E(ligando)``. Cuando ``which == 'ligand'``,
    las cargas ya viven en la plantilla XML de ``ff`` y se valida la integridad
    del subsistema igual que en el complejo.
    """
    from openmm.app import Modeller as _Modeller

    lig_set = set(lig_ids)
    all_atoms = list(modeller.topology.atoms())

    try:
        if which == "ligand":
            # Eliminar proteína → queda solo el ligando
            to_delete = [a for i, a in enumerate(all_atoms) if i not in lig_set]
            sub = _Modeller(modeller.topology, positions)
            sub.delete(to_delete)
            sub_top, sub_pos = sub.topology, sub.positions
        else:  # protein
            # Eliminar ligando → queda solo la proteína
            to_delete = [all_atoms[i] for i in lig_set if i < len(all_atoms)]
            sub = _Modeller(modeller.topology, positions)
            sub.delete(to_delete)
            sub_top, sub_pos = sub.topology, sub.positions
    except Exception as e:
        log.warning("isolated_modeller_delete_failed", which=which, error=str(e)[:200])
        raise ValueError(f"MM-GBSA no evaluado: fallo del subsistema {which}: {e}") from e

    # Crear sistema sobre la topología reducida (templates AMBER con cargas ya incrustadas)
    try:
        system = ff.createSystem(
            sub_top, nonbondedMethod=NoCutoff, constraints=HBonds,
            hydrogenMass=1.5 * unit.amu,
        )
    except Exception as e:
        log.warning("isolated_system_failed", which=which, error=str(e)[:200])
        raise ValueError(f"MM-GBSA no evaluado: fallo del subsistema {which}: {e}") from e

    if which == "ligand":
        from services.chemistry.mmgbsa_integrity import validate_ligand_system
        validate_ligand_system(system, sub_top, list(range(sub_top.getNumAtoms())))

    integrator = LangevinMiddleIntegrator(300 * unit.kelvin, 1.0 / unit.picosecond, 0.002 * unit.picoseconds)
    sim = Simulation(sub_top, system, integrator, platform)
    sim.context.setPositions(sub_pos)
    if minimize and max_iter > 0:
        sim.minimizeEnergy(maxIterations=max_iter)
    return sim.context.getState(getEnergy=True).getPotentialEnergy().value_in_unit(unit.kilocalories_per_mole)

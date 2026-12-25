"""Pruebas de cierre científico Ola 4B.1 (C3 MM-GBSA, caja Vina, distancias, abstención ADMET).

Cada cierre lleva su prueba positiva y su control negativo:
1. C3 (`molchamb_v2.py` + `mmgbsa_contrato.py`):
   - El fósforo (P) y los halógenos se rechazan en `_amber_atom_type` (nunca caen en `protein-CT`).
   - `_map_charges_by_graph` mapea correctamente cargas de un SMILES a un SDF con
     orden atómico permutado (incluidos todos los hidrógenos), y falla con `ValueError`
     ante grafo incompatible, elemento distinto o suma de carga neta inconsistente.
   - `_register_ligand_template` incrusta las cargas en el XML del residuo de modo
     que OpenMM genera `NonbondedForce`, excepciones 1-4 y `CustomGBForce` coherentes
     que pasan `validate_ligand_system`.
2. Caja de Vina (`vina_service.validar_caja_vina` y `preflight._geometria_caja_receptor`):
   - `validar_caja_vina` rechaza NaN, Inf, lados <= 0 o > 120 Å y centros fuera de rango.
   - `_geometria_caja_receptor` detecta espacio vacío dentro de la caja envolvente (AABB)
     de un receptor en forma de L (mide distancia al átomo más cercano).
3. Distancia de interacción (`interactions/analyzer.py`):
   - `_estimate_distance` devuelve `None` (nunca `0.0`) si fallan las coordenadas.
4. Camino explícito de abstención ADMET (`chem/blood_viability.py`):
   - `aplicar_politica_abstencion_admet` anula `hERG` y `hERG_prob` a `None` y registra
     `abstained_endpoints` cuando el endpoint figura abstenido por un experimento `NO_GO`.
"""

from __future__ import annotations

import math
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from chem import blood_viability
from services.chemistry import molchamb_v2
from services.chemistry.mmgbsa_contrato import ELEMENTOS_PARAMETRIZABLES
from services.docking import preflight as pf
from services.docking.vina_service import validar_caja_vina
from services.interactions.analyzer import _estimate_distance


# ── 1. C3: MM-GBSA tipado, mapeo por grafo y consistencia OpenMM ──────────


def test_c3_amber_atom_type_rechaza_fosforo_y_halogenos():
    assert "P" not in ELEMENTOS_PARAMETRIZABLES
    for smiles, esperado in [("OP(=O)(O)O", "P"), ("CCCl", "Cl"), ("CCF", "F")]:
        mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
        atomo_malo = next(a for a in mol.GetAtoms() if a.GetSymbol() == esperado)
        with pytest.raises(ValueError, match=esperado):
            molchamb_v2._amber_atom_type(mol, atomo_malo)


def test_c3_map_charges_by_graph_soporta_orden_permutado_e_incluye_hidrogenos():
    """Orden de átomos distinto entre SMILES (origen xTB) y SDF (pose Vina)."""
    smiles = "CC(=O)O"  # ácido acético: C, C, O, O + 4 H = 8 átomos
    src = Chem.AddHs(Chem.MolFromSmiles(smiles))
    AllChem.ComputeGasteigerCharges(src)
    src_charges = [float(a.GetProp("_GasteigerCharge")) for a in src.GetAtoms()]
    # Ajustar residual de redondeo de Gasteiger para carga formal exacta 0.0
    delta = sum(src_charges) / len(src_charges)
    src_charges = [c - delta for c in src_charges]

    # Permutar el orden de los átomos (p. ej. invertir completamente el orden)
    n = src.GetNumAtoms()
    perm = list(reversed(range(n)))
    tgt = Chem.RenumberAtoms(src, perm)

    mapped = molchamb_v2._map_charges_by_graph(src, src_charges, tgt)
    assert len(mapped) == n
    assert sum(mapped) == pytest.approx(0.0, abs=1e-6)

    # Verificar que los oxígenos conservan exactamente las cargas de oxígeno
    # (antes, un zip posicional habría asignado cargas de C a los O y 0.0 a los H).
    src_o_charges = sorted(
        src_charges[i] for i in range(n) if src.GetAtomWithIdx(i).GetSymbol() == "O"
    )
    tgt_o_charges = sorted(
        mapped[i] for i in range(n) if tgt.GetAtomWithIdx(i).GetSymbol() == "O"
    )
    assert tgt_o_charges == pytest.approx(src_o_charges, abs=1e-8)

    # Los hidrógenos NO quedan en 0.0
    tgt_h_charges = [
        mapped[i] for i in range(n) if tgt.GetAtomWithIdx(i).GetSymbol() == "H"
    ]
    assert any(abs(q) > 0.01 for q in tgt_h_charges)


def test_c3_map_charges_by_graph_control_negativo_rechaza_desajuste():
    etanol = Chem.AddHs(Chem.MolFromSmiles("CCO"))
    dimetil_eter = Chem.AddHs(Chem.MolFromSmiles("COC"))  # mismo conteo (9), grafo distinto
    cargas_cero = [0.0] * etanol.GetNumAtoms()

    with pytest.raises(ValueError, match="isomorfismo"):
        molchamb_v2._map_charges_by_graph(etanol, cargas_cero, dimetil_eter)

    # Carga neta rota (p. ej. si se perdieron las cargas de H → suma != 0)
    cargas_rotas = [0.5] + [0.0] * (etanol.GetNumAtoms() - 1)
    with pytest.raises(ValueError, match="carga formal"):
        molchamb_v2._map_charges_by_graph(etanol, cargas_rotas, etanol)

    # Carga NaN
    cargas_nan = [float("nan")] + [0.0] * (etanol.GetNumAtoms() - 1)
    with pytest.raises(ValueError, match="no finita"):
        molchamb_v2._map_charges_by_graph(etanol, cargas_nan, etanol)


def test_c3_plantilla_xml_con_cargas_pasa_integridad_openmm_nonbonded_y_gb():
    """Las cargas en el XML dejan NonbondedForce, excepciones 1-4 y CustomGBForce coherentes."""
    from openmm import CustomGBForce, NonbondedForce, unit
    from openmm.app import ForceField, HBonds, NoCutoff
    from openmm.app.element import Element
    from openmm.app.topology import Topology
    from services.chemistry.mmgbsa_integrity import MMGBSAIntegrityError, validate_ligand_system

    def _build_system(smiles: str):
        mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
        AllChem.ComputeGasteigerCharges(mol)
        charges = [float(a.GetProp("_GasteigerCharge")) for a in mol.GetAtoms()]
        delta = sum(charges) / len(charges)
        charges = [c - delta for c in charges]

        top = Topology()
        chain = top.addChain("L")
        res = top.addResidue("LIG", chain)
        atoms = [
            top.addAtom(f"{a.GetSymbol()}{i + 1}", Element.getBySymbol(a.GetSymbol()), res)
            for i, a in enumerate(mol.GetAtoms())
        ]
        for b in mol.GetBonds():
            top.addBond(atoms[b.GetBeginAtomIdx()], atoms[b.GetEndAtomIdx()])

        ff = ForceField("amber14-all.xml", "implicit/gbn2.xml")
        molchamb_v2._register_ligand_template(ff, mol, name="LIG", charges=charges)
        system = ff.createSystem(top, nonbondedMethod=NoCutoff, constraints=HBonds)
        return system, top, charges

    # 1) Propano (CT/HC presentes en AMBER14): pasa validate_ligand_system íntegro
    # (Nonbonded == CustomGB == excepciones 1-4, incluidos los hidrógenos).
    sys_ccc, top_ccc, q_ccc = _build_system("CCC")
    lig_ids = list(range(top_ccc.getNumAtoms()))
    validate_ligand_system(sys_ccc, top_ccc, lig_ids)

    nb = next(f for f in sys_ccc.getForces() if isinstance(f, NonbondedForce))
    gb = next(f for f in sys_ccc.getForces() if isinstance(f, CustomGBForce))
    gb_names = [gb.getPerParticleParameterName(i) for i in range(gb.getNumPerParticleParameters())]
    q_idx = gb_names.index("charge")
    for i, expected_q in enumerate(q_ccc):
        got_nb = nb.getParticleParameters(i)[0].value_in_unit(unit.elementary_charge)
        got_gb = gb.getParticleParameters(i)[q_idx]
        assert got_nb == pytest.approx(expected_q, abs=1e-6)
        assert got_gb == pytest.approx(expected_q, abs=1e-6)

    # 2) Etanol (CCO): las cargas Nonbonded/GB/1-4 ya son coherentes, pero la
    # biblioteca de proteína AMBER14 sigue sin términos enlazantes OH-HC; por eso
    # la guardia dura de producción (MMGBSA_CONDICION) debe permanecer activa.
    sys_cco, top_cco, _ = _build_system("CCO")
    with pytest.raises(MMGBSAIntegrityError) as exc_info:
        validate_ligand_system(sys_cco, top_cco, list(range(top_cco.getNumAtoms())))
    msg = str(exc_info.value)
    assert "cargas electrostáticas y GB inconsistentes" not in msg
    assert "excepciones electrostáticas sin actualizar" not in msg
    assert "enlaces sin parámetro" in msg or "ángulos sin parámetro" in msg


# ── 2. Caja de Vina y geometría por átomo más cercano ─────────────────────


def test_validar_caja_vina_acepta_caja_valida_y_rechaza_degeneradas():
    c, s = validar_caja_vina((10.0, 20.0, 30.0), (22.0, 22.0, 22.0))
    assert c == (10.0, 20.0, 30.0)
    assert s == (22.0, 22.0, 22.0)

    with pytest.raises(ValueError, match="Tamaño"):
        validar_caja_vina((0.0, 0.0, 0.0), (0.0, 20.0, 20.0))
    with pytest.raises(ValueError, match="Tamaño"):
        validar_caja_vina((0.0, 0.0, 0.0), (-5.0, 20.0, 20.0))
    with pytest.raises(ValueError, match="Tamaño"):
        validar_caja_vina((0.0, 0.0, 0.0), (250.0, 20.0, 20.0))
    with pytest.raises(ValueError, match="Centro"):
        validar_caja_vina((math.nan, 0.0, 0.0), (20.0, 20.0, 20.0))
    with pytest.raises(ValueError, match="Centro"):
        validar_caja_vina((math.inf, 0.0, 0.0), (20.0, 20.0, 20.0))


def test_geometria_caja_receptor_detecta_vacio_dentro_de_aabb_en_l():
    """Un receptor en L deja un cuadrante vacío dentro de su AABB; debe reportar separación > 0."""
    receptor_en_l = "\n".join(
        [
            "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C",
            "ATOM      2  CA  ALA A   2       0.000  50.000   0.000  1.00 20.00           C",
            "ATOM      3  CA  ALA A   3      50.000   0.000   0.000  1.00 20.00           C",
            "END",
        ]
    )
    # Caja en (40, 40, 0) de lado 10 → x∈[35,45], y∈[35,45]: DENTRO del AABB [0,50]x[0,50]
    # pero a 35 Å del átomo más cercano (0,50,0) o (50,0,0)!
    ext, sep = pf._geometria_caja_receptor((40.0, 40.0, 0.0), (10.0, 10.0, 10.0), receptor_en_l)
    assert ext is not None
    assert sep is not None
    assert sep > 30.0


# ── 3. Distancia de interacción no fabrica 0.0 Å ──────────────────────────


def test_estimate_distance_devuelve_none_cuando_fallan_coordenadas():
    assert _estimate_distance({}, "missing", {}, "missing") is None


# ── 4. Política explícita de abstención ADMET/hERG ────────────────────────


def test_politica_abstencion_admet_anula_endpoint_y_probabilidad_sin_fabricar_cero():
    salida = {
        "Solubility": -2.1,
        "BBB": 1,
        "BBB_prob": 0.78,
        "hERG": 1,
        "hERG_prob": 0.84,
        "CYP3A4_Inh": 0,
    }
    # Sin abstenciones: salida intacta, sin claves extra
    sin_cambios = blood_viability.aplicar_politica_abstencion_admet(salida, {})
    assert sin_cambios == salida
    assert "abstained_endpoints" not in sin_cambios

    # Con hERG abstenido por experimento NO_GO: hERG y hERG_prob → None, resto preservado
    abstenido = blood_viability.aplicar_politica_abstencion_admet(
        salida,
        {"hERG": {"experimento": "ADMET-HERG-01", "motivo": "ROC-AUC bajo umbral en holdout TDC"}},
    )
    assert abstenido["hERG"] is None
    assert abstenido["hERG_prob"] is None
    assert abstenido["BBB"] == 1
    assert abstenido["abstained_endpoints"]["hERG"]["status"] == "abstained"
    assert abstenido["abstained_endpoints"]["hERG"]["experimento"] == "ADMET-HERG-01"

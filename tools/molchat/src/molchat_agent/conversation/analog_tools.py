"""Local RDKit analog validator & medicinal chemistry filter (#5).

LLMs frequently hallucinate broken SMILES, valence errors, or subtle PAINS/Brenk
alerts when proposing structural modifications. This tool validates every
candidate locally with RDKit BEFORE the assistant presents it, returning
canonical SMILES, physicochemical descriptors, deltas vs parent, Morgan r=2
Tanimoto similarity, stereocenter ambiguity count, and PAINS + Brenk alerts.
"""

from __future__ import annotations

import asyncio
from typing import Any

from .tool_loop import Tool

MAX_CANDIDATES = 12


def _build_filter_catalogs():
    from rdkit.Chem import FilterCatalog

    pains_params = FilterCatalog.FilterCatalogParams()
    pains_params.AddCatalog(FilterCatalog.FilterCatalogParams.FilterCatalogs.PAINS)
    pains_cat = FilterCatalog.FilterCatalog(pains_params)

    brenk_params = FilterCatalog.FilterCatalogParams()
    brenk_params.AddCatalog(FilterCatalog.FilterCatalogParams.FilterCatalogs.BRENK)
    brenk_cat = FilterCatalog.FilterCatalog(brenk_params)
    return pains_cat, brenk_cat


def _morgan_fp(mol: Any):
    """Huella circular Morgan r=2, 1024 bits (ECFP4), alineada con MolDesign GET /sar."""
    try:
        from rdkit.Chem import rdFingerprintGenerator

        gen = rdFingerprintGenerator.GetMorganGenerator(radius=2, fpSize=1024)
        return gen.GetFingerprint(mol)
    except Exception:
        from rdkit.Chem import AllChem

        return AllChem.GetMorganFingerprintAsBitVect(mol, 2, nBits=1024)


def _describe_mol(mol: Any, pains_cat: Any, brenk_cat: Any) -> dict[str, Any]:
    from rdkit import Chem
    from rdkit.Chem import Crippen, Descriptors, Lipinski, QED, rdMolDescriptors

    canonical = Chem.MolToSmiles(mol, canonical=True, isomericSmiles=True)
    formula = str(rdMolDescriptors.CalcMolFormula(mol))
    mw = round(float(Descriptors.MolWt(mol)), 2)
    logp = round(float(Crippen.MolLogP(mol)), 2)
    tpsa = round(float(rdMolDescriptors.CalcTPSA(mol, includeSandP=False)), 2)
    hbd = int(Lipinski.NHOHCount(mol))
    hba = int(Lipinski.NOCount(mol))
    rot_bonds = int(Lipinski.NumRotatableBonds(mol))
    rings = int(rdMolDescriptors.CalcNumRings(mol))
    heavy_atoms = int(mol.GetNumHeavyAtoms())
    qed = round(float(QED.qed(mol)), 3)

    lipinski_violations = sum([mw > 500.0, logp > 5.0, hbd > 5, hba > 10])
    chiral = Chem.FindMolChiralCenters(mol, includeUnassigned=True)
    unspecified_stereo = sum(1 for _, label in chiral if label == "?")

    pains_alerts = sorted({entry.GetDescription() for entry in pains_cat.GetMatches(mol)})
    brenk_alerts = sorted({entry.GetDescription() for entry in brenk_cat.GetMatches(mol)})

    return {
        "canonical_smiles": canonical,
        "formula": formula,
        "mw": mw,
        "logp": logp,
        "tpsa": tpsa,
        "hbd": hbd,
        "hba": hba,
        "rot_bonds": rot_bonds,
        "rings": rings,
        "heavy_atoms": heavy_atoms,
        "qed": qed,
        "lipinski_violations": lipinski_violations,
        "lipinski_pass": lipinski_violations <= 1,
        "unspecified_chiral_centers": unspecified_stereo,
        "pains_alerts": pains_alerts,
        "brenk_alerts": brenk_alerts,
        "clean_alerts": len(pains_alerts) == 0 and len(brenk_alerts) == 0,
    }


def _evaluate_analogs_sync(
    candidates: list[dict[str, Any]],
    parent_smiles: str | None = None,
) -> dict[str, Any]:
    try:
        from rdkit import Chem, DataStructs, rdBase
    except ImportError:
        return {"status": "unavailable", "message": "RDKit no está disponible en este entorno."}

    pains_cat, brenk_cat = _build_filter_catalogs()

    parent_info: dict[str, Any] | None = None
    parent_fp = None
    parent_canon: str | None = None
    if parent_smiles and parent_smiles.strip():
        parent_mol = Chem.MolFromSmiles(parent_smiles.strip())
        if parent_mol is None:
            return {
                "status": "invalid_parent",
                "message": "El SMILES de la molécula padre no es válido en RDKit.",
            }
        parent_info = _describe_mol(parent_mol, pains_cat, brenk_cat)
        parent_fp = _morgan_fp(parent_mol)
        parent_canon = parent_info["canonical_smiles"]

    seen_canons: dict[str, str] = {}
    results: list[dict[str, Any]] = []
    valid_count = 0
    invalid_count = 0
    clean_count = 0

    for idx, item in enumerate(candidates[:MAX_CANDIDATES], start=1):
        name = str(item.get("name") or f"analog-{idx}").strip()[:80]
        raw_smiles = str(item.get("smiles") or "").strip()
        rationale = str(item.get("rationale") or "").strip()[:200]
        mol = Chem.MolFromSmiles(raw_smiles) if raw_smiles else None
        if mol is None:
            invalid_count += 1
            results.append({
                "name": name,
                "input_smiles": raw_smiles,
                "status": "invalid_smiles",
                "message": "SMILES inválido según RDKit; descartado.",
            })
            continue

        desc = _describe_mol(mol, pains_cat, brenk_cat)
        valid_count += 1
        if desc["clean_alerts"]:
            clean_count += 1

        entry: dict[str, Any] = {
            "name": name,
            "status": "valid",
            **desc,
        }
        if rationale:
            entry["rationale"] = rationale

        canon = desc["canonical_smiles"]
        if parent_canon is not None and canon == parent_canon:
            entry["duplicate_of_parent"] = True
        elif canon in seen_canons:
            entry["duplicate_of"] = seen_canons[canon]
        else:
            seen_canons[canon] = name

        if parent_fp is not None and parent_info is not None:
            fp = _morgan_fp(mol)
            entry["tanimoto_vs_parent"] = round(float(DataStructs.TanimotoSimilarity(parent_fp, fp)), 3)
            entry["same_formula_as_parent"] = desc["formula"] == parent_info["formula"]
            entry["delta_vs_parent"] = {
                "mw": round(desc["mw"] - parent_info["mw"], 2),
                "logp": round(desc["logp"] - parent_info["logp"], 2),
                "tpsa": round(desc["tpsa"] - parent_info["tpsa"], 2),
                "qed": round(desc["qed"] - parent_info["qed"], 3),
            }

        results.append(entry)

    return {
        "status": "ok",
        "source": f"RDKit {rdBase.rdkitVersion} (cálculo local: SMILES canónico, fórmula, Crippen LogP, Ertl TPSA sin S/P, PAINS, Brenk, Morgan r=2 1024 bits)",
        "fingerprint_params": {"kind": "Morgan", "radius": 2, "bits": 1024, "use_chirality": False},
        "lipinski_thresholds": {"mw_max": 500, "logp_max": 5, "hbd_max": 5, "hba_max": 10},
        "parent": parent_info,
        "summary": {
            "submitted": min(len(candidates), MAX_CANDIDATES),
            "valid": valid_count,
            "invalid": invalid_count,
            "clean_alerts": clean_count,
        },
        "candidates": results,
        "note": (
            "Estas son métricas fisicoquímicas y filtros estructurales calculados por RDKit, no predicciones de actividad ni de afinidad. "
            "Verifica siempre `formula` y `same_formula_as_parent` antes de afirmar que un candidato es isómero del padre. "
            "Para evaluar afinidad estructural contra un receptor, proponlos en un plan de iteración o lote."
        ),
    }


def validate_analog_candidates_tool() -> Tool:
    """Validate up to 12 proposed analog SMILES locally with RDKit + PAINS/Brenk + Tanimoto."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        candidates = args.get("candidates")
        if not isinstance(candidates, list) or not (1 <= len(candidates) <= MAX_CANDIDATES):
            return {"status": "invalid", "message": f"Indica entre 1 y {MAX_CANDIDATES} candidatos."}
        parent_smiles = args.get("parent_smiles")
        if parent_smiles is not None and not isinstance(parent_smiles, str):
            return {"status": "invalid", "message": "parent_smiles debe ser texto."}
        return await asyncio.to_thread(_evaluate_analogs_sync, candidates, parent_smiles)

    schema = {
        "type": "object",
        "properties": {
            "parent_smiles": {"type": "string", "maxLength": 2000},
            "candidates": {
                "type": "array",
                "minItems": 1,
                "maxItems": MAX_CANDIDATES,
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string", "maxLength": 80},
                        "smiles": {"type": "string", "maxLength": 2000},
                        "rationale": {"type": "string", "maxLength": 200},
                    },
                    "required": ["name", "smiles"],
                    "additionalProperties": False,
                },
            },
        },
        "required": ["candidates"],
        "additionalProperties": False,
    }
    return Tool(
        "validate_analog_candidates",
        "Cálculo local con RDKit. SIEMPRE úsala antes de proponer SMILES de análogos o modificaciones químicas al usuario: "
        "valida cada SMILES, canoniza, calcula MW/LogP/TPSA/HBD/HBA/QED, detecta alertas PAINS y Brenk, cuenta centros "
        "quirales sin asignar y, si pasas parent_smiles, calcula similitud Tanimoto (Morgan r=2) y deltas respecto al padre. "
        "Descarta cualquier candidato inválido antes de presentarlo.",
        schema,
        run,
    )

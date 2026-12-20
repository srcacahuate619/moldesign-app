"""Opt-in external scientific lookups gated by MolDesign's per-account network consent.

Covers:
  #9  ChEMBL bioactivity lookup (`chembl_lookup` -> `chembl@www.ebi.ac.uk`)
  #10 RCSB PDB metadata lookup (`pdb_lookup` -> `rcsb-datos@data.rcsb.org`)

Strict policy:
  - Both destinations are ALREADY declared in MolDesign's `services/red.py`.
  - Default DENIED. Neither tool makes ANY network call until `authorize()` confirms
    the account explicitly authorized that exact `servicio@host` AND offline mode is off.
  - Hard response size limits, no redirects, no invented values.
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

import httpx

from ..bridge import BridgeError, MolDesignBridge
from .tool_loop import Tool

CHEMBL_SERVICE = "chembl"
CHEMBL_HOST = "www.ebi.ac.uk"
CHEMBL_BASE = "https://www.ebi.ac.uk/chembl/api/data"

RCSB_DATA_SERVICE = "rcsb-datos"
RCSB_DATA_HOST = "data.rcsb.org"
RCSB_DATA_BASE = "https://data.rcsb.org/rest/v1/core"

_POLYMERS_SHOWN = 3
_LIGANDS_SHOWN = 6
_CHEMBL_ID_RE = re.compile(r"^CHEMBL\d{1,12}$", re.I)
_PDB_ID_RE = re.compile(r"^[0-9][A-Za-z0-9]{3}$")
_MAX_EXTERNAL_BYTES = 2_000_000
#: Una sola página de ChEMBL, la mayor que admite. ChEMBL no deja filtrar las
#: actividades por nombre de diana, así que se filtra aquí y se dice cuánto se miró.
_CHEMBL_PAGE = 1000
_CHEMBL_SHOWN = 12
_CHEMBL_FIELDS = (
    "target_pref_name,target_organism,standard_type,standard_relation,standard_value,"
    "standard_units,assay_type,assay_chembl_id,document_chembl_id,pchembl_value"
)


async def _fetch_external_json(
    client: httpx.AsyncClient,
    url: str,
    *,
    params: dict[str, Any] | None = None,
    timeout: float = 12.0,
) -> tuple[int, Any]:
    try:
        resp = await client.get(
            url,
            params=params,
            timeout=timeout,
            follow_redirects=False,
            headers={"Accept": "application/json", "User-Agent": "MolChat/1.0"},
        )
    except httpx.RequestError:
        return 0, None
    if len(resp.content) > _MAX_EXTERNAL_BYTES:
        return resp.status_code, None
    try:
        return resp.status_code, resp.json()
    except ValueError:
        return resp.status_code, None


# ── #9: ChEMBL experimental bioactivity lookup ───────────────────────────────


def chembl_tool(bridge: MolDesignBridge, client: httpx.AsyncClient) -> Tool:
    """Query ChEMBL for experimental Ki/IC50/EC50/Kd measurements (requires explicit consent)."""
    async def lookup(args: dict[str, Any]) -> dict[str, Any]:
        query = args["query"].strip()
        if not query:
            return {"status": "invalid", "message": "Indica un nombre de compuesto o un ChEMBL ID (ej. CHEMBL1201247)."}
        target_filter = (args.get("target_name") or "").strip()

        try:
            await bridge.authorize_destination(CHEMBL_SERVICE, CHEMBL_HOST)
        except PermissionError:
            return {
                "status": "permission_denied",
                "service": CHEMBL_SERVICE,
                "host": CHEMBL_HOST,
                "message": "ChEMBL está desautorizado o en modo sin red; no se pudieron consultar valores experimentales (Ki, IC50, EC50, Kd). El usuario puede autorizarlo en Ajustes → Fronteras de red.",
            }
        except BridgeError:
            return {"status": "unavailable", "message": "No se pudo verificar el permiso de red para ChEMBL."}

        mol_entry: dict[str, Any] | None = None
        chembl_id: str | None = None

        matched_by = "chembl_id"
        if _CHEMBL_ID_RE.fullmatch(query):
            chembl_id = query.upper()
            code, data = await _fetch_external_json(client, f"{CHEMBL_BASE}/molecule/{chembl_id}.json")
            if code == 200 and isinstance(data, dict):
                mol_entry = data
            elif code == 404:
                return {"status": "not_found", "query": query, "message": f"No se encontró {chembl_id} en ChEMBL."}
            else:
                return {"status": "unavailable", "message": "No se pudo consultar ChEMBL en este momento."}
        else:
            code, data = await _fetch_external_json(
                client,
                f"{CHEMBL_BASE}/molecule/search.json",
                params={"q": query, "limit": 5},
            )
            if code != 200 or not isinstance(data, dict):
                detail = f" (HTTP {code})" if code else ""
                return {"status": "unavailable", "message": f"El servicio externo ChEMBL (www.ebi.ac.uk) no respondió con datos en este momento{detail}."}
            molecules = data.get("molecules") if isinstance(data.get("molecules"), list) else []
            if not molecules:
                return {"status": "not_found", "query": query, "message": f"ChEMBL no devolvió compuestos para «{query}»."}
            q_low = query.casefold()
            exact = next(
                (m for m in molecules if isinstance(m, dict) and str(m.get("pref_name") or "").casefold() == q_low),
                None,
            )
            matched_by = "exact_name" if exact is not None else "first_search_result"
            mol_entry = exact if exact is not None else molecules[0]
            if not isinstance(mol_entry, dict) or not isinstance(mol_entry.get("molecule_chembl_id"), str):
                return {"status": "not_found", "query": query}
            chembl_id = mol_entry["molecule_chembl_id"]

        assert chembl_id is not None and mol_entry is not None
        structures = mol_entry.get("molecule_structures") if isinstance(mol_entry.get("molecule_structures"), dict) else {}
        props = mol_entry.get("molecule_properties") if isinstance(mol_entry.get("molecule_properties"), dict) else {}

        act_params: dict[str, Any] = {
            "molecule_chembl_id": chembl_id,
            "standard_type__in": "Ki,IC50,EC50,Kd",
            "limit": _CHEMBL_PAGE,
            "only": _CHEMBL_FIELDS,
        }
        a_code, a_data = await _fetch_external_json(client, f"{CHEMBL_BASE}/activity.json", params=act_params)
        if not (a_code == 200 and isinstance(a_data, dict) and isinstance(a_data.get("activities"), list)):
            # Sin respuesta no hay «cero actividades»: no se sabe.
            return {
                "status": "unavailable", "chembl_id": chembl_id,
                "message": f"ChEMBL identificó {chembl_id} pero no entregó sus actividades; no se sabe si existen.",
            }
        raw_acts = a_data["activities"]
        page_meta = a_data.get("page_meta") if isinstance(a_data.get("page_meta"), dict) else {}
        total = page_meta.get("total_count") if isinstance(page_meta.get("total_count"), int) else None
        search_complete = total is not None and total <= len(raw_acts)

        activities: list[dict[str, Any]] = []
        matched = 0
        tf_low = target_filter.casefold()
        for act in raw_acts:
            if not isinstance(act, dict):
                continue
            val = act.get("standard_value")
            units = act.get("standard_units")
            if val is None or not units:
                continue
            tname = str(act.get("target_pref_name") or "")
            if tf_low and tf_low not in tname.casefold():
                continue
            try:
                num_val = float(val)
            except (TypeError, ValueError):
                continue
            row: dict[str, Any] = {
                "target": tname[:120],
                "target_organism": str(act.get("target_organism") or "")[:80],
                "type": str(act.get("standard_type") or ""),
                "relation": str(act.get("standard_relation") or "="),
                "value": num_val,
                "units": str(units)[:20],
                "assay_type": str(act.get("assay_type") or ""),
                "assay_chembl_id": str(act.get("assay_chembl_id") or ""),
                "document_chembl_id": str(act.get("document_chembl_id") or ""),
            }
            if act.get("pchembl_value") is not None:
                try:
                    row["pchembl_value"] = float(act["pchembl_value"])
                except (TypeError, ValueError):
                    pass
            matched += 1
            if len(activities) < _CHEMBL_SHOWN:
                activities.append(row)

        warnings: list[str] = []
        if matched_by == "first_search_result":
            warnings.append(
                f"Ningún compuesto de ChEMBL se llama exactamente «{query}»: estos datos son del primer "
                f"resultado de la búsqueda ({mol_entry.get('pref_name') or chembl_id}). Confirma que es el compuesto.")
        if not search_complete:
            warnings.append(
                f"Sólo se revisaron {len(raw_acts)} actividades"
                + (f" de {total}" if total is not None else "")
                + ": que no aparezca un dato no significa que ChEMBL no lo tenga.")

        return {
            "status": "ok",
            "matched_by": matched_by,
            "warnings": warnings,
            "source": f"ChEMBL (https://www.ebi.ac.uk/chembl/compound_report_card/{chembl_id}/)",
            "chembl_id": chembl_id,
            "pref_name": mol_entry.get("pref_name"),
            "max_phase": mol_entry.get("max_phase"),
            "molecule_type": mol_entry.get("molecule_type"),
            "canonical_smiles": structures.get("canonical_smiles"),
            "molecular_weight": props.get("full_mwt"),
            "alogp": props.get("alogp"),
            "activities_in_chembl": total,
            "activities_reviewed": len(raw_acts),
            "activities_matched": matched,
            "activities_shown": len(activities),
            "search_complete": search_complete,
            "target_filter": target_filter or None,
            "activities": activities,
            "note": (
                "Los valores Ki/IC50/EC50/Kd provienen de ensayos publicados en ChEMBL (distintos laboratorios y condiciones). "
                "Son contexto experimental externo, no comparables directamente con kcal/mol de Vina."
            ),
        }

    schema = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "maxLength": 120},
            "target_name": {"type": "string", "maxLength": 100},
        },
        "required": ["query"],
        "additionalProperties": False,
    }
    return Tool(
        "chembl_lookup",
        "Recuperación externa opcional (requiere permiso de ChEMBL en Ajustes). Consulta datos experimentales publicados en "
        "ChEMBL (Ki, IC50, EC50, Kd, fase clínica, SMILES) para un compuesto por nombre o ChEMBL ID, con filtro opcional de diana.",
        schema,
        lookup,
    )


# ── #10: RCSB PDB crystallographic / cryo-EM metadata lookup ─────────────────


def pdb_lookup_tool(bridge: MolDesignBridge, client: httpx.AsyncClient) -> Tool:
    """Query RCSB PDB Data API for experimental metadata of a 4-char PDB ID (requires explicit consent)."""
    async def lookup(args: dict[str, Any]) -> dict[str, Any]:
        pdb_id = args["pdb_id"].strip().upper()
        if not _PDB_ID_RE.fullmatch(pdb_id):
            return {"status": "invalid", "message": "El PDB ID debe tener exactamente 4 caracteres alfanuméricos (ej. 8T69)."}

        try:
            await bridge.authorize_destination(RCSB_DATA_SERVICE, RCSB_DATA_HOST)
        except PermissionError:
            return {
                "status": "permission_denied",
                "service": RCSB_DATA_SERVICE,
                "host": RCSB_DATA_HOST,
                "message": "RCSB PDB está desautorizado o en modo sin red. El usuario puede autorizarlo en Ajustes → Fronteras de red.",
            }
        except BridgeError:
            return {"status": "unavailable", "message": "No se pudo verificar el permiso de red para RCSB PDB."}

        code, entry = await _fetch_external_json(client, f"{RCSB_DATA_BASE}/entry/{quote(pdb_id)}")
        if code == 404:
            return {"status": "not_found", "pdb_id": pdb_id, "message": f"No existe la entrada {pdb_id} en RCSB PDB."}
        if code != 200 or not isinstance(entry, dict):
            return {"status": "unavailable", "message": "No se pudo consultar RCSB PDB en este momento."}

        struct = entry.get("struct") if isinstance(entry.get("struct"), dict) else {}
        exptl = entry.get("exptl") if isinstance(entry.get("exptl"), list) else []
        methods = [str(m.get("method")) for m in exptl if isinstance(m, dict) and m.get("method")]
        info = entry.get("rcsb_entry_info") if isinstance(entry.get("rcsb_entry_info"), dict) else {}
        acc = entry.get("rcsb_accession_info") if isinstance(entry.get("rcsb_accession_info"), dict) else {}
        cids = entry.get("rcsb_entry_container_identifiers") if isinstance(entry.get("rcsb_entry_container_identifiers"), dict) else {}

        res_list = info.get("resolution_combined")
        resolution_A = None
        if isinstance(res_list, list) and res_list and isinstance(res_list[0], (int, float)):
            resolution_A = round(float(res_list[0]), 2)

        polymers: list[dict[str, Any]] = []
        poly_ids = cids.get("polymer_entity_ids") if isinstance(cids.get("polymer_entity_ids"), list) else []
        for eid in poly_ids[:_POLYMERS_SHOWN]:
            p_code, p_data = await _fetch_external_json(
                client, f"{RCSB_DATA_BASE}/polymer_entity/{quote(pdb_id)}/{quote(str(eid))}", timeout=8.0
            )
            if p_code != 200 or not isinstance(p_data, dict):
                continue
            p_desc = p_data.get("rcsb_polymer_entity") if isinstance(p_data.get("rcsb_polymer_entity"), dict) else {}
            p_cids = p_data.get("rcsb_polymer_entity_container_identifiers") if isinstance(p_data.get("rcsb_polymer_entity_container_identifiers"), dict) else {}
            p_poly = p_data.get("entity_poly") if isinstance(p_data.get("entity_poly"), dict) else {}
            orgs = p_data.get("rcsb_entity_source_organism") if isinstance(p_data.get("rcsb_entity_source_organism"), list) else []
            org_names = [str(o.get("scientific_name")) for o in orgs if isinstance(o, dict) and o.get("scientific_name")]
            polymers.append({
                "entity_id": str(eid),
                "description": str(p_desc.get("pdbx_description") or "")[:140],
                "chains": p_cids.get("auth_asym_ids") or [],
                "uniprot_ids": p_cids.get("uniprot_ids") or [],
                "mutations": p_desc.get("pdbx_mutation"),
                "mutation_count": p_poly.get("rcsb_mutation_count"),
                "organisms": org_names[:2],
            })

        ligands: list[dict[str, Any]] = []
        nonpoly_ids = cids.get("non_polymer_entity_ids") if isinstance(cids.get("non_polymer_entity_ids"), list) else []
        for nid in nonpoly_ids[:_LIGANDS_SHOWN]:
            n_code, n_data = await _fetch_external_json(
                client, f"{RCSB_DATA_BASE}/nonpolymer_entity/{quote(pdb_id)}/{quote(str(nid))}", timeout=8.0
            )
            if n_code != 200 or not isinstance(n_data, dict):
                continue
            n_comp = n_data.get("pdbx_entity_nonpoly") if isinstance(n_data.get("pdbx_entity_nonpoly"), dict) else {}
            comp_id = n_comp.get("comp_id")
            if comp_id:
                ligands.append({
                    "comp_id": str(comp_id),
                    "name": str(n_comp.get("name") or "")[:120],
                })

        return {
            "status": "ok",
            "source": f"RCSB PDB (https://www.rcsb.org/structure/{pdb_id})",
            "pdb_id": pdb_id,
            "title": str(struct.get("title") or "")[:240],
            "experimental_methods": methods,
            "resolution_A": resolution_A,
            "deposit_date": acc.get("deposit_date"),
            "release_date": acc.get("initial_release_date"),
            "polymer_entity_count": info.get("polymer_entity_count"),
            "nonpolymer_entity_count": info.get("nonpolymer_entity_count"),
            "polymers": polymers,
            "co_crystallized_ligands": ligands,
            # Lo que no se consultó o no contestó se declara: una lista corta no es la lista completa.
            "polymers_omitted": len(poly_ids) - len(polymers),
            "ligands_omitted": len(nonpoly_ids) - len(ligands),
            "note": "Metadatos del depósito en RCSB PDB; para preparar y auditar el receptor en MolDesign usa el catálogo o súbelo a Tus receptores.",
        }

    schema = {
        "type": "object",
        "properties": {"pdb_id": {"type": "string", "maxLength": 4}},
        "required": ["pdb_id"],
        "additionalProperties": False,
    }
    return Tool(
        "pdb_lookup",
        "Recuperación externa opcional (requiere permiso de RCSB PDB en Ajustes). Consulta metadatos experimentales de un "
        "depósito en RCSB PDB (4 caracteres, ej. 8T69): método, resolución (Å), fechas, organismo, cadenas, UniProt, mutaciones y ligandos co-cristalizados.",
        schema,
        lookup,
    )

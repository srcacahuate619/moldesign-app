"""Read-only laboratory inspection tools backed by MolDesign's real HTTP contracts.

Covers:
  #1 Workspace & Moldex awareness (`list_cases`, `list_evaluations`, `get_run_receipt`)
  #2 Ligand-receptor PLIF interactions (`inspect_interactions`)
  #3 Receptor readiness & preflight audit (`check_receptor_readiness`)
  #4 SAR series & cohorts (`inspect_sar`)
  #11 Runtime resources, hardware & installed engines (`check_runtime_resources`)

Every tool is strictly read-only, account-scoped via the caller's Bearer token,
and never fabricates values: missing data or upstream errors return explicit
abstention payloads.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
import asyncio
import re
from typing import Any
import uuid

import httpx

from ..bridge import MolDesignBridge
from .harness_tools import fetch_job
from .tool_loop import Tool

_TASK_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_PDB_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _normalize_uuid(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    try:
        return str(uuid.UUID(text))
    except (ValueError, AttributeError, TypeError):
        return None

LAB_TOOLS_GUIDANCE = (
    "Dispones de herramientas de solo lectura sobre el laboratorio real de MolDesign: "
    "usa list_cases para ver los casos del usuario; list_evaluations para listar sus corridas y saber cuáles están en Moldex "
    "sin pedir UUIDs manualmente; get_run_receipt para comprobar la procedencia y recibo de una corrida; "
    "inspect_interactions para citar contactos reales ligando-receptor (residuos y distancias en Å) de una pose; "
    "check_receptor_readiness para auditar si un receptor está listo, qué avisos/metales/calibración tiene y ejecutar preflight sin docking; "
    "audit_case_preparation para ejecutar la auditoría completa de 5 bloques de la pestaña Preparación (estado BLOQUEADO/REVISION/TRANSFERIBLE, bloqueantes, revisiones e incertidumbres) sobre una corrida terminada; "
    "inspect_sar para leer la tabla SAR real con Tanimoto (Morgan r=2, 1024 bits) y abstenciones de comparabilidad; "
    "validate_analog_candidates para verificar con RDKit cualquier análogo antes de proponer SMILES (validez, PAINS/Brenk, propiedades y Tanimoto); "
    "list_anti_targets para ver el panel de anti-dianas; "
    "check_runtime_resources para consultar motores instalados, CPU/RAM/GPU y disponibilidad de Molcy/Blender antes de proponer cálculos costosos; "
    "search_external_receptors para buscar estructuras experimentales en RCSB PDB por nombre de proteína cuando el receptor no está en el catálogo local; "
    "chembl_lookup (bioactividad experimental publicada) y pdb_lookup (metadatos RCSB PDB) solo cuando la cuenta los haya autorizado en Ajustes. "
    "No inventes interacciones, Ki, IC50, SMILES, coordenadas de caja ni métricas que no haya devuelto una herramienta. "
)


async def _get_json(
    bridge: MolDesignBridge,
    path: str,
    *,
    params: dict[str, Any] | None = None,
    timeout: float = 30.0,
) -> tuple[int, Any]:
    if not getattr(bridge, "token", None):
        return 0, None
    try:
        resp = await bridge.client.get(
            path,
            params=params,
            timeout=timeout,
            follow_redirects=False,
            headers={"Authorization": f"Bearer {bridge.token}", "Accept": "application/json"},
        )
    except httpx.RequestError:
        return 0, None
    if len(resp.content) > 5_000_000:
        return resp.status_code, None
    try:
        return resp.status_code, resp.json()
    except ValueError:
        return resp.status_code, None


async def _post_json(
    bridge: MolDesignBridge,
    path: str,
    body: dict[str, Any],
    *,
    timeout: float = 60.0,
) -> tuple[int, Any]:
    if not getattr(bridge, "token", None):
        return 0, None
    try:
        resp = await bridge.client.post(
            path,
            json=body,
            timeout=timeout,
            follow_redirects=False,
            headers={"Authorization": f"Bearer {bridge.token}", "Accept": "application/json"},
        )
    except httpx.RequestError:
        return 0, None
    if len(resp.content) > 5_000_000:
        return resp.status_code, None
    try:
        return resp.status_code, resp.json()
    except ValueError:
        return resp.status_code, None


async def resolve_molecule_id(
    bridge: MolDesignBridge,
    *,
    molecule_id: str | None = None,
    task_id: str | None = None,
) -> tuple[str | None, str | None, dict[str, Any] | None]:
    """Return ``(molecule_id, task_id, abstention)`` validating IDs and resolving task_id when needed."""
    raw_mid = (molecule_id or "").strip()
    tid = (task_id or "").strip()
    if raw_mid:
        mid = _normalize_uuid(raw_mid)
        if mid is None:
            return None, None, {"status": "invalid", "message": "molecule_id debe ser un UUID válido."}
        if tid and not _TASK_RE.fullmatch(tid):
            return None, None, {"status": "invalid", "message": "task_id no válido."}
        return mid, tid or None, None
    if tid:
        job, abstention = await fetch_job(bridge, tid)
        if abstention is not None:
            return None, None, abstention
        result = job.get("result") if isinstance(job, dict) else None
        resolved = _normalize_uuid(result.get("molecule_id") if isinstance(result, dict) else None)
        if resolved is None:
            return None, None, {
                "status": "not_ready",
                "task_id": tid,
                "task_status": job.get("status") if isinstance(job, dict) else "unknown",
                "message": "Esa tarea todavía no tiene un molecule_id con resultado persistido.",
            }
        return resolved, tid, None
    return None, None, {"status": "invalid", "message": "Indica molecule_id o task_id (puedes obtenerlos con list_evaluations)."}


# ── #1: Workspace & Moldex awareness ─────────────────────────────────────────


def list_cases_tool(request_cases: Callable[[], Awaitable[dict[str, Any]]]) -> Tool:
    """Ask the MolDesign desktop host for the current account's active cases (read-only)."""
    async def run(_args: dict[str, Any]) -> dict[str, Any]:
        result = await request_cases()
        if not isinstance(result, dict) or result.get("status") != "ok":
            return {
                "status": "unavailable",
                "message": "No se pudo leer la lista de casos desde la ventana de MolDesign (disponible cuando MolChat corre embebido en MolDesign).",
            }
        raw = result.get("cases")
        if not isinstance(raw, list):
            return {"status": "unavailable", "message": "Respuesta de casos incompatible."}
        cases = [
            {"id": str(item["id"])[:120], "name": str(item["name"])[:100]}
            for item in raw[:200]
            if isinstance(item, dict) and isinstance(item.get("id"), str) and isinstance(item.get("name"), str)
        ]
        return {
            "status": "ok",
            "source": "Espacio de casos de MolDesign",
            "total": len(cases),
            "cases": cases,
        }

    schema = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}
    return Tool(
        "list_cases",
        "Solo lectura. Lista los casos activos de la cuenta actual en MolDesign (nombre e ID). "
        "Úsala cuando el usuario pregunte qué casos tiene o para elegir un caso existente sin adivinar su nombre.",
        schema,
        run,
    )


def list_evaluations_tool(bridge: MolDesignBridge) -> Tool:
    """List evaluations from MolDesign's history + Moldex saved flag."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        if not getattr(bridge, "token", None):
            return {"status": "unavailable", "message": "Se necesita una sesión de MolDesign."}
        page = args.get("page", 1)
        page_size = args.get("page_size", 15)
        params: dict[str, Any] = {
            "page": page,
            "page_size": page_size,
            "sort_by": args.get("sort_by", "created_at"),
            "sort_order": args.get("sort_order", "desc"),
        }
        for key in ("target_pdb_id", "name_contains", "smiles_contains", "status"):
            val = args.get(key)
            if isinstance(val, str) and val.strip():
                params[key] = val.strip()
        if isinstance(args.get("min_affinity"), (int, float)) and not isinstance(args.get("min_affinity"), bool):
            params["min_affinity"] = float(args["min_affinity"])
        if isinstance(args.get("lipinski_pass"), bool):
            params["lipinski_pass"] = args["lipinski_pass"]
        if isinstance(args.get("is_pains"), bool):
            params["is_pains"] = args["is_pains"]

        code, data = await _get_json(bridge, "/history/evaluations", params=params)
        if code in (401, 403):
            return {"status": "unavailable", "message": "Sesión de MolDesign no autorizada para leer historial."}
        if code != 200 or not isinstance(data, dict) or not isinstance(data.get("items"), list):
            return {"status": "unavailable", "message": "No se pudo consultar el historial de evaluaciones en MolDesign."}

        moldex_ids: set[tuple[str, str]] = set()
        moldex_mol_ids: set[str] = set()
        m_code, m_data = await _get_json(bridge, "/molcy/fuentes")
        if m_code == 200 and isinstance(m_data, dict) and isinstance(m_data.get("moldex"), list):
            for entry in m_data["moldex"]:
                if isinstance(entry, dict) and isinstance(entry.get("id"), str):
                    moldex_mol_ids.add(entry["id"])
                    if isinstance(entry.get("task_id"), str):
                        moldex_ids.add((entry["id"], entry["task_id"]))

        only_moldex = bool(args.get("only_moldex", False))
        items: list[dict[str, Any]] = []
        keep = (
            "molecule_id", "task_id", "name", "smiles", "target_pdb_id", "target_name",
            "status", "affinity_kcal", "molecular_weight", "log_p", "tpsa", "qed",
            "lipinski_pass", "is_pains", "is_saved", "created_at", "protocolo_vigente",
        )
        for row in data["items"]:
            if not isinstance(row, dict):
                continue
            mid = str(row.get("molecule_id") or "")
            tid = str(row.get("task_id") or "")
            in_moldex = bool(row.get("is_saved")) or (mid, tid) in moldex_ids or mid in moldex_mol_ids
            if only_moldex and not in_moldex:
                continue
            cleaned = {k: row.get(k) for k in keep if row.get(k) is not None}
            cleaned["in_moldex"] = in_moldex
            items.append(cleaned)

        total_count = int(data.get("total", len(items)))
        eff_page_size = max(1, int(data.get("page_size", page_size)))
        return {
            "status": "ok",
            "source": "MolDesign GET /history/evaluations",
            "page": int(data.get("page", page)),
            "page_size": eff_page_size,
            "total_pages": max(1, (total_count + eff_page_size - 1) // eff_page_size),
            "total": total_count,
            "has_next": bool(data.get("has_next", False)),
            "only_moldex": only_moldex,
            "evaluations": items,
            "note": "affinity_kcal es la energía de docking de Vina (kcal/mol, más negativo = mejor pose estimada), no una energía libre experimental ni un Ki.",
        }

    schema = {
        "type": "object",
        "properties": {
            "target_pdb_id": {"type": "string", "maxLength": 64},
            "name_contains": {"type": "string", "maxLength": 100},
            "smiles_contains": {"type": "string", "maxLength": 200},
            # Los estados de MoleculeStatus del backend; otro valor da HTTP 422.
            "status": {"type": "string", "enum": ["pending", "validated", "docking", "evaluated", "failed"]},
            "sort_by": {
                "type": "string",
                "enum": ["created_at", "affinity_kcal", "molecular_weight", "log_p", "tpsa", "qed"],
            },
            "sort_order": {"type": "string", "enum": ["asc", "desc"]},
            "min_affinity": {"type": "number"},
            "lipinski_pass": {"type": "boolean"},
            "is_pains": {"type": "boolean"},
            "only_moldex": {"type": "boolean"},
            "page": {"type": "integer", "minimum": 1, "maximum": 100},
            "page_size": {"type": "integer", "minimum": 1, "maximum": 30},
        },
        "required": [],
        "additionalProperties": False,
    }
    return Tool(
        "list_evaluations",
        "Solo lectura. Lista las evaluaciones recientes o filtradas de la cuenta en MolDesign (con molecule_id, task_id, "
        "receptor, afinidad Vina, propiedades RDKit y si está guardada en Moldex). Úsala antes de pedir UUIDs al usuario; "
        "para ordenar por mejor afinidad de Vina usa sort_by='affinity_kcal' y sort_order='asc'.",
        schema,
        run,
    )


def get_run_receipt_tool(bridge: MolDesignBridge) -> Tool:
    """Check provenance & official PDF receipt availability for a run without dumping raw PDF bytes."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        task_id = args["task_id"].strip()
        if not _TASK_RE.fullmatch(task_id):
            return {"status": "invalid", "message": "Identificador de tarea no válido."}
        job, abstention = await fetch_job(bridge, task_id)
        if abstention is not None:
            return abstention
        code, receipt = await _get_json(bridge, f"/history/receipts/{task_id}", timeout=45.0)
        result = job.get("result") if isinstance(job, dict) and isinstance(job.get("result"), dict) else {}
        out: dict[str, Any] = {
            "status": "ok",
            "source": "MolDesign GET /history/receipts + /evaluation/status",
            "task_id": task_id,
            "task_status": job.get("status"),
            "molecule_id": result.get("molecule_id"),
            "target_name": result.get("target_name"),
            "affinity_kcal": result.get("affinity_kcal"),
            "vina_version": result.get("vina_version"),
            "vina_random_seed": result.get("vina_random_seed"),
            "receptor_sha256": result.get("receptor_sha256"),
            "target_calibracion": result.get("target_calibracion"),
            "receipt_available": code == 200 and isinstance(receipt, dict) and bool(receipt.get("pdf_base64")),
        }
        if isinstance(cal := out.get("target_calibracion"), dict) and cal.get("ic_95") is not None:
            out["ci_confidence_pct"] = 95
        if out["receipt_available"] and isinstance(receipt, dict):
            out["receipt_filename"] = str(receipt.get("filename") or "")[:140]
            out["receipt_pdf_bytes_approx"] = int(len(str(receipt.get("pdf_base64") or "")) * 3 / 4)
        elif code == 404:
            out["receipt_note"] = "No hay recibo PDF persistido para esta tarea en el historial."
        return out

    schema = {
        "type": "object",
        "properties": {"task_id": {"type": "string", "maxLength": 128}},
        "required": ["task_id"],
        "additionalProperties": False,
    }
    return Tool(
        "get_run_receipt",
        "Solo lectura. Verifica la procedencia (versión de Vina, semilla, calibración) y si existe el recibo PDF conservado "
        "de una corrida concreta (task_id). No modifica datos.",
        schema,
        run,
    )


# ── #2: Real Ligand-Receptor Interactions (PLIF) ─────────────────────────────


def inspect_interactions_tool(bridge: MolDesignBridge) -> Tool:
    """Fetch real measured PLIF interactions (residues, types, distances in Å) for a docked pose."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        mol_id, task_id, abstention = await resolve_molecule_id(
            bridge, molecule_id=args.get("molecule_id"), task_id=args.get("task_id")
        )
        if abstention is not None or mol_id is None:
            return abstention or {"status": "invalid", "message": "Identificador no válido."}
        pose_rank = int(args.get("pose_rank", 1))
        params: dict[str, Any] = {"pose_rank": pose_rank}
        if task_id:
            params["task_id"] = task_id
        code, data = await _get_json(bridge, f"/evaluation/interactions/{mol_id}", params=params, timeout=60.0)
        if code in (403, 404):
            return {"status": "not_found", "molecule_id": mol_id, "message": "No se encontró esa evaluación o falta su pose/receptor preparado."}
        if code == 409:
            detail = data.get("detail") if isinstance(data, dict) else None
            return {"status": "unavailable", "molecule_id": mol_id, "message": str(detail or "No se pudo verificar la identidad del receptor/pose para analizar contactos.")[:300]}
        if code != 200 or not isinstance(data, dict):
            return {"status": "unavailable", "message": "No se pudieron calcular las interacciones ligando-receptor."}

        raw_list = data.get("interactions") if isinstance(data.get("interactions"), list) else []
        compact: list[dict[str, Any]] = []
        for item in raw_list[:40]:
            if not isinstance(item, dict):
                continue
            row: dict[str, Any] = {}
            for key in (
                "type", "interaction_type", "residue", "residue_name", "residue_number", "chain",
                "distance", "distance_angstrom", "angle", "ligand_atom", "protein_atom",
            ):
                if item.get(key) is not None:
                    row[key] = item[key]
            if row:
                compact.append(row)

        return {
            "status": "ok",
            "source": "MolDesign GET /evaluation/interactions (PLIF sobre receptor preparado y pose verificada)",
            "molecule_id": mol_id,
            "task_id": task_id,
            "pose_rank": int(data.get("pose_rank", pose_rank)),
            "total_interactions": int(data.get("total_interactions", len(compact))),
            "summary": data.get("summary") if isinstance(data.get("summary"), dict) else {},
            "contact_coverage": data.get("contact_coverage"),
            "receptor_chemistry": data.get("receptor_chemistry"),
            "pose_identity_verification": data.get("pose_identity_verification"),
            "hydrogen_model": data.get("hydrogen_model"),
            "interactions": compact,
            "truncated": len(raw_list) > 40,
            "note": "Los contactos describen la geometría de la pose acoplada en el receptor preparado; no demuestran unión experimental.",
        }

    schema = {
        "type": "object",
        "properties": {
            "molecule_id": {"type": "string", "maxLength": 64},
            "task_id": {"type": "string", "maxLength": 128},
            "pose_rank": {"type": "integer", "minimum": 1, "maximum": 100},
        },
        "required": [],
        "additionalProperties": False,
    }
    return Tool(
        "inspect_interactions",
        "Solo lectura. Analiza las interacciones reales ligando-receptor (PLIF: puentes de hidrógeno, contactos hidrofóbicos, "
        "π-stacking, puentes salinos, catión-π y halógenos) con residuos y distancias exactas en Å para una evaluación terminada "
        "(pasa molecule_id o task_id, y opcionalmente pose_rank).",
        schema,
        run,
    )


# ── #3: Receptor Readiness & Preflight Audit ─────────────────────────────────


def check_receptor_readiness_tool(bridge: MolDesignBridge) -> Tool:
    """Audit receptor catalog status, calibration, warnings, and real preflight without running docking."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        pdb_id = args["pdb_id"].strip().upper()
        if not _PDB_RE.fullmatch(pdb_id):
            return {"status": "invalid", "message": "Identificador de receptor no válido."}
        smiles = (args.get("smiles") or "").strip()
        ligand_supplied = bool(smiles)

        t_code, t_data = await _get_json(bridge, "/targets/", timeout=60.0)
        catalog_entry: dict[str, Any] | None = None
        if t_code == 200 and isinstance(t_data, list):
            for row in t_data:
                if isinstance(row, dict) and str(row.get("pdb_id") or "").upper() == pdb_id:
                    catalog_entry = row
                    break

        probe_smiles = smiles or "CCO"
        p_code, preflight = await _post_json(
            bridge,
            "/evaluation/preflight",
            {"smiles": probe_smiles, "target_pdb_id": pdb_id},
            timeout=60.0,
        )

        if catalog_entry is None and (p_code != 200 or not isinstance(preflight, dict)):
            return {
                "status": "not_found",
                "pdb_id": pdb_id,
                "message": "No encontré ese receptor en el catálogo accesible ni pude ejecutar la comprobación previa.",
            }

        result: dict[str, Any] = {
            "status": "ok",
            "source": "MolDesign GET /targets + POST /evaluation/preflight (sin docking)",
            "pdb_id": pdb_id,
            "ligand_checked": ligand_supplied,
        }
        if catalog_entry is not None:
            keys = (
                "name", "organism", "chain", "resolution", "structural_family", "is_private",
                "disponible", "motivo_no_disponible", "seccion_catalogo", "calibracion",
                "avisos_catalogo", "site_chains", "site_ligand", "is_prepared",
            )
            result["catalog"] = {k: catalog_entry.get(k) for k in keys if catalog_entry.get(k) is not None}

        if p_code == 200 and isinstance(preflight, dict):
            controls = preflight.get("controls") or preflight.get("controles") or []
            filtered_controls: list[dict[str, Any]] = []
            if isinstance(controls, list):
                for ctrl in controls:
                    if not isinstance(ctrl, dict):
                        continue
                    code_val = str(ctrl.get("code") or "").upper()
                    if not ligand_supplied and (
                        "LIGANDO" in code_val or "SMILES" in code_val or "ROTABLES" in code_val
                    ):
                        continue
                    filtered_controls.append({
                        k: ctrl.get(k)
                        for k in ("code", "state", "title", "observation", "reason", "provenance")
                        if ctrl.get(k) is not None
                    })
            blocking = sum(1 for c in filtered_controls if c.get("state") == "bloquea")
            warning = sum(1 for c in filtered_controls if c.get("state") == "advertencia")
            not_eval = sum(1 for c in filtered_controls if c.get("state") == "no_evaluado")
            passed = sum(1 for c in filtered_controls if c.get("state") in {"ok", "pasa", "pass"})
            derived_status = "bloquea" if blocking else ("advertencia" if warning else "pasa")
            result["preflight"] = {
                "overall_status": (
                    preflight.get("status")
                    or preflight.get("estado")
                    or preflight.get("verdict")
                    or derived_status
                ),
                "passed_count": passed,
                "blocking_count": blocking,
                "warning_count": warning,
                "not_evaluated_count": not_eval,
                "total_controls": len(filtered_controls),
                "controls": filtered_controls[:25],
            }
            receptor_meta = preflight.get("receptor")
            if isinstance(receptor_meta, dict):
                if receptor_meta.get("calibracion") is not None:
                    result["preflight"]["calibracion"] = receptor_meta["calibracion"]
                    if isinstance(receptor_meta["calibracion"], dict) and receptor_meta["calibracion"].get("ic_95") is not None:
                        result["preflight"]["ci_confidence_pct"] = 95
                if receptor_meta.get("site_ligand_removed") is not None:
                    result["preflight"]["site_ligand_removed"] = receptor_meta["site_ligand_removed"]
                if receptor_meta.get("modo_de_preparacion") is not None:
                    result["preflight"]["modo_de_preparacion"] = receptor_meta["modo_de_preparacion"]
            for extra_key in ("summary", "resumen", "species", "especies", "docking_box", "caja", "preparation_diff"):
                if preflight.get(extra_key) is not None:
                    result["preflight"][extra_key] = preflight[extra_key]

        result["note"] = (
            "Disponible en el catálogo no significa calibrado ni exento de problemas estructurales; "
            "conserva la sección (verificado vs demostración), los avisos de metales/huecos y el dictamen del preflight."
        )
        return result

    schema = {
        "type": "object",
        "properties": {
            "pdb_id": {"type": "string", "maxLength": 64},
            "smiles": {"type": "string", "maxLength": 2000},
        },
        "required": ["pdb_id"],
        "additionalProperties": False,
    }
    return Tool(
        "check_receptor_readiness",
        "Solo lectura (no ejecuta docking). Audita la preparación y aptitud de un receptor del catálogo o propio: "
        "sección (Verificado vs Demostración), calibración medida, avisos estructurales (metales retirados, huecos, cadenas, pLDDT) "
        "y comprobación previa (preflight). Opcionalmente recibe smiles para comprobar también el ligando.",
        schema,
        run,
    )


# ── #4: SAR Series & Cohorts ─────────────────────────────────────────────────


def inspect_sar_tool(bridge: MolDesignBridge) -> Tool:
    """Inspect real SAR table (Tanimoto + strict comparability/abstention) and optionally list saved cohorts."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        mol_id_arg = args.get("molecule_id")
        task_id_arg = args.get("task_id")

        if not mol_id_arg and not task_id_arg:
            c_code, c_data = await _get_json(bridge, "/evaluation/cohorts")
            if c_code != 200:
                return {"status": "invalid", "message": "Indica molecule_id o task_id para consultar la tabla SAR."}
            cohorts = c_data if isinstance(c_data, list) else (c_data.get("cohorts") if isinstance(c_data, dict) else [])
            return {
                "status": "ok",
                "source": "MolDesign GET /evaluation/cohorts",
                "total_cohorts": len(cohorts) if isinstance(cohorts, list) else 0,
                "cohorts": (cohorts[:20] if isinstance(cohorts, list) else []),
            }

        mol_id, task_id, abstention = await resolve_molecule_id(
            bridge, molecule_id=mol_id_arg, task_id=task_id_arg
        )
        if abstention is not None or mol_id is None:
            return abstention or {"status": "invalid", "message": "Identificador no válido."}
        params: dict[str, Any] = {}
        if task_id:
            params["task_id"] = task_id
        code, data = await _get_json(bridge, f"/sar/{mol_id}", params=params, timeout=45.0)
        if code in (403, 404):
            return {"status": "not_found", "molecule_id": mol_id, "message": "No se encontró esa molécula o no tiene evaluaciones comparables en SAR."}
        if code == 409:
            detail = data.get("detail") if isinstance(data, dict) else None
            return {"status": "unavailable", "molecule_id": mol_id, "message": str(detail or "La evaluación base no conserva un receptor verificable para SAR.")[:300]}
        if code != 200 or not isinstance(data, dict):
            return {"status": "unavailable", "message": "No se pudo consultar la tabla SAR en MolDesign."}

        raw_rows = data.get("results") or data.get("analogs") or []
        compact_rows: list[dict[str, Any]] = []
        abstained_count = 0
        comparable_count = 0
        if isinstance(raw_rows, list):
            for row in raw_rows[:25]:
                if not isinstance(row, dict):
                    continue
                comp = row.get("comparacion") if isinstance(row.get("comparacion"), dict) else {}
                comp_state = row.get("comparison_state") or comp.get("state") or comp.get("estado")
                if comp_state == "abstained":
                    abstained_count += 1
                elif not row.get("is_base"):
                    comparable_count += 1
                keep = (
                    "molecule_id", "task_id", "name", "smiles", "is_base",
                    "tanimoto", "tanimoto_similarity", "similarity",
                    "affinity_kcal", "delta_affinity", "affinity_delta",
                    "comparison_state", "comparison_reason", "abstention_reason",
                    "structural_change", "highlight", "comparacion", "cambio",
                    "molecular_weight", "log_p", "tpsa", "qed", "is_pains",
                )
                compact_rows.append({k: row.get(k) for k in keep if row.get(k) is not None})

        return {
            "status": "ok",
            "source": "MolDesign GET /sar (Tanimoto Morgan r=2 1024 bits; abstención ante protocolos distintos)",
            "fingerprint_params": {"kind": "Morgan", "radius": 2, "bits": 1024, "use_chirality": False},
            "molecule_id": mol_id,
            "task_id": task_id,
            "target_pdb_id": data.get("target_pdb_id"),
            "target_name": data.get("target_name"),
            "base_affinity": data.get("base_affinity"),
            "selection": data.get("selection"),
            "cohort": data.get("cohort"),
            "total_analogs": data.get("total_analogs", len(compact_rows)),
            "comparable_analogs": comparable_count,
            "abstained_analogs": abstained_count,
            "rows": compact_rows,
            "note": "Solo cita delta de afinidad cuando la comparación NO se abstuvo (comparable). Si se abstuvo, conserva el motivo exacto.",
        }

    schema = {
        "type": "object",
        "properties": {
            "molecule_id": {"type": "string", "maxLength": 64},
            "task_id": {"type": "string", "maxLength": 128},
        },
        "required": [],
        "additionalProperties": False,
    }
    return Tool(
        "inspect_sar",
        "Solo lectura. Consulta la tabla SAR real de MolDesign para una molécula evaluada (análogos del mismo receptor ordenados "
        "por similitud Tanimoto Morgan, afinidades de Vina y abstención explícita si cambia el protocolo/pH/semilla). "
        "Sin argumentos, lista las cohortes congeladas de la cuenta.",
        schema,
        run,
    )


# ── #11: Machine, Hardware & Engine Diagnostics ──────────────────────────────


def check_runtime_resources_tool(bridge: MolDesignBridge) -> Tool:
    """Report honestly what engines, CPU/RAM/GPU, rescoring, and Molcy/Blender capabilities exist on this machine."""
    async def run(_args: dict[str, Any]) -> dict[str, Any]:
        if not getattr(bridge, "token", None):
            return {"status": "unavailable", "message": "Se necesita una sesión de MolDesign."}

        (eng_code, eng_data), (hw_code, hw_data), (ram_code, ram_data), (molcy_code, molcy_data) = await asyncio.gather(
            _get_json(bridge, "/evaluation/engines", timeout=20.0),
            _get_json(bridge, "/hardware", timeout=20.0),
            _get_json(bridge, "/rescoring/ram", timeout=15.0),
            _get_json(bridge, "/molcy/renderizador", timeout=60.0),
        )

        engines_summary: dict[str, Any] = {}
        if eng_code == 200 and isinstance(eng_data, dict):
            for group in ("docking", "peptido"):
                rows = eng_data.get(group)
                if isinstance(rows, list):
                    engines_summary[group] = [
                        {
                            k: item.get(k)
                            for k in ("id", "nombre", "disponible", "estado", "motivo", "version")
                            if item.get(k) is not None
                        }
                        for item in rows
                        if isinstance(item, dict)
                    ]

        out: dict[str, Any] = {
            "status": "ok",
            "source": "MolDesign GET /evaluation/engines + /hardware + /rescoring/ram + /molcy/renderizador",
            "engines": engines_summary if engines_summary else "unavailable",
            "hardware": hw_data if (hw_code == 200 and isinstance(hw_data, dict)) else "unavailable",
            "backend_ram_mb": (
                ram_data.get("process_ram_mb")
                if (ram_code == 200 and isinstance(ram_data, dict))
                else None
            ),
            "molcy_renderer": (
                {
                    **{
                        k: molcy_data.get(k)
                        for k in (
                            "disponible", "motivo", "gpu_disponible", "motivo_gpu",
                            "foto_disponible", "foto_gpu_disponible", "motivo_foto_gpu",
                            "blender_version",
                        )
                        if molcy_data.get(k) is not None
                    },
                    "video_eevee_gpu_disponible": bool(molcy_data.get("gpu_disponible")),
                    "foto_cpu_disponible": bool(molcy_data.get("foto_disponible")),
                    "foto_cycles_gpu_disponible": bool(molcy_data.get("foto_gpu_disponible")),
                    "nota_gpu": (
                        "gpu_disponible indica si Blender EEVEE puede renderizar vídeo en la GPU (incluidas GPU integradas con OpenGL/Vulkan); "
                        "foto_gpu_disponible indica aceleración Cycles GPU (CUDA/OpenCL/HIP); foto_disponible indica que Estudio de fotos funciona en CPU."
                    ),
                }
                if (molcy_code == 200 and isinstance(molcy_data, dict))
                else "unavailable"
            ),
        }
        return out

    schema = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}
    return Tool(
        "check_runtime_resources",
        "Solo lectura. Diagnostica los recursos reales de esta máquina y qué motores están instalados y listos en MolDesign: "
        "AutoDock Vina, ESMFold, CPU, RAM libre, GPU/VRAM/CUDA y disponibilidad de Blender para vídeos (GPU) y Estudio de fotos (CPU o GPU) en Molcy.",
        schema,
        run,
    )


def audit_case_preparation_tool(bridge: MolDesignBridge) -> Tool:
    """Read-only: run MolDesign's 5-block Preparation readiness audit on a finished run."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        mid, tid, abstention = await resolve_molecule_id(
            bridge,
            molecule_id=args.get("molecule_id"),
            task_id=args.get("task_id"),
        )
        if abstention is not None or mid is None:
            return abstention or {"status": "invalid", "message": "Indica molecule_id o task_id."}

        case_name = str(args.get("case_name") or "").strip()[:120] or f"Corrida {(tid or mid)[:8]}"
        case_id = str(args.get("case_id") or "").strip()[:120] or f"audit-{(tid or mid)[:12]}"
        projection: dict[str, Any] = {
            "projection_version": 1,
            "case_id": case_id,
            "name": case_name,
            **({"run": {"task_id": tid}} if tid else {}),
        }
        code, data = await _post_json(
            bridge, f"/evaluation/dossier/{mid}/preparacion", projection, timeout=60.0
        )
        if code in (401, 403):
            return {"status": "unavailable", "message": "Sesión de MolDesign no autorizada para auditar Preparación."}
        if code == 404:
            return {"status": "not_found", "molecule_id": mid, "task_id": tid,
                    "message": "No se encontró esa corrida para auditar en Preparación."}
        if code == 409:
            detail = data.get("detail") if isinstance(data, dict) else None
            return {"status": "not_auditable", "molecule_id": mid, "task_id": tid,
                    "message": str(detail or "La corrida aún no es auditable en Preparación.")[:300]}
        if code != 200 or not isinstance(data, dict):
            return {"status": "unavailable", "message": "No se pudo obtener la auditoría de Preparación en MolDesign."}

        _BLOCK_TITLES = {
            "receptor": "Receptor",
            "ligando": "Ligando",
            "pose": "Pose",
            "entorno": "Entorno",
            "procedencia": "Procedencia",
        }
        compact_blocks: list[dict[str, Any]] = []
        raw_blocks = data.get("bloques") if isinstance(data.get("bloques"), list) else []
        total_requisitos = 0
        for blk in raw_blocks[:8]:
            if not isinstance(blk, dict):
                continue
            blk_id = blk.get("id") or blk.get("clave")
            # MolDesign 1.0.4 returns `bloques[*].requisitos`; accept legacy `controles` as fallback.
            raw_reqs = blk.get("requisitos") if isinstance(blk.get("requisitos"), list) else (
                blk.get("controles") if isinstance(blk.get("controles"), list) else []
            )
            compact_reqs: list[dict[str, Any]] = []
            for req in raw_reqs[:25]:
                if not isinstance(req, dict):
                    continue
                entry: dict[str, Any] = {}
                for k in (
                    "clave", "codigo", "etiqueta", "titulo", "valor", "estado",
                    "razon", "resumen", "motivo", "imprescindible", "accion_recomendada",
                    "fuente", "severidad",
                ):
                    if req.get(k) is not None:
                        entry[k] = req.get(k)
                if isinstance(req.get("rutinaria"), dict) and req["rutinaria"].get("motivo"):
                    entry["rutinaria"] = req["rutinaria"]["motivo"]
                if isinstance(req.get("decision"), dict):
                    entry["decision"] = req["decision"]
                if entry:
                    compact_reqs.append(entry)
            total_requisitos += len(compact_reqs)
            compact_blocks.append({
                "id": blk_id,
                "titulo": blk.get("titulo") or blk.get("nombre") or _BLOCK_TITLES.get(str(blk_id or "").lower(), blk_id),
                "estado": blk.get("estado"),
                "solo_rutinaria": blk.get("solo_rutinaria"),
                "total_requisitos": len(raw_reqs),
                "requisitos": compact_reqs,
            })

        en_revision = data.get("en_revision") if isinstance(data.get("en_revision"), list) else (
            data.get("revisiones") if isinstance(data.get("revisiones"), list) else []
        )
        en_revision_rutinaria = (
            data.get("en_revision_rutinaria") if isinstance(data.get("en_revision_rutinaria"), list) else []
        )
        decididos = data.get("decididos") if isinstance(data.get("decididos"), list) else []
        razon_global = data.get("razon") or data.get("resumen")

        return {
            "status": "ok",
            "source": "MolDesign POST /evaluation/dossier/{molecule_id}/preparacion (5 bloques de Preparación)",
            "molecule_id": mid,
            "task_id": tid,
            "estado": data.get("estado"),
            "razon": razon_global,
            "resumen": razon_global,
            "alcance": data.get("alcance"),
            "transferencia_fep_demostrada": data.get("transferencia_fep_demostrada"),
            "bloqueantes": data.get("bloqueantes") if isinstance(data.get("bloqueantes"), list) else [],
            "en_revision": en_revision,
            "en_revision_rutinaria": en_revision_rutinaria,
            "solo_rutinaria": data.get("solo_rutinaria"),
            "decididos": decididos,
            "revisiones": en_revision,
            "total_requisitos": total_requisitos,
            "corrida": data.get("corrida") if isinstance(data.get("corrida"), dict) else None,
            "paquete": data.get("paquete") if isinstance(data.get("paquete"), dict) else None,
            "bloques": compact_blocks,
            "note": (
                "La abstención (BLOQUEADO o REVISION) es una salida científica válida. "
                "Distingue bloqueantes, revisiones propias del caso y revisiones rutinarias (`en_revision_rutinaria`). "
                "Nunca ocultes un bloqueante ni afirmes que un paquete está certificado por un proveedor externo."
            ),
        }

    schema = {
        "type": "object",
        "properties": {
            "molecule_id": {"type": "string", "maxLength": 64},
            "task_id": {"type": "string", "maxLength": 128},
            "case_name": {"type": "string", "maxLength": 120},
            "case_id": {"type": "string", "maxLength": 120},
        },
        "required": [],
        "additionalProperties": False,
    }
    return Tool(
        "audit_case_preparation",
        "Solo lectura. Ejecuta la auditoría completa de 5 bloques de la pestaña Preparación sobre una corrida terminada "
        "(pasa task_id o molecule_id, y opcionalmente case_name). Devuelve el estado real (BLOQUEADO, REVISION o TRANSFERIBLE), "
        "bloqueantes, revisiones e incertidumbres estructurales. No guarda ni modifica nada.",
        schema,
        run,
    )


def search_external_receptors_tool(bridge: MolDesignBridge) -> Tool:
    """Read-only: search RCSB PDB experimental structures by protein name via MolDesign backend."""
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        query = str(args.get("query") or "").strip()
        if len(query) < 2:
            return {"status": "invalid", "message": "Indica un nombre de proteína o consulta de al menos 2 caracteres."}
        max_results = int(args.get("max_results") or 8)
        max_results = max(1, min(15, max_results))
        code, data = await _post_json(
            bridge,
            "/targets/resolve-name",
            {"query": query[:120], "max_results": max_results},
            timeout=30.0,
        )
        if code == 403:
            return {
                "status": "permission_denied",
                "message": (
                    "La cuenta no ha autorizado la búsqueda en RCSB PDB (search.rcsb.org / data.rcsb.org) o "
                    "MolDesign está en modo sin conexión. Autoriza ambos destinos en Ajustes → Fronteras de red."
                ),
            }
        if code != 200 or not isinstance(data, dict) or not isinstance(data.get("results"), list):
            return {"status": "unavailable", "message": "No se pudo consultar RCSB PDB desde MolDesign."}
        hits = [
            {
                k: row.get(k)
                for k in ("pdb_id", "title", "method", "resolution", "organism")
                if row.get(k) is not None
            }
            for row in data["results"][:max_results]
            if isinstance(row, dict) and isinstance(row.get("pdb_id"), str)
        ]
        return {
            "status": "ok",
            "source": "MolDesign POST /targets/resolve-name (RCSB PDB Search API v2)",
            "query": query,
            "total": len(hits),
            "results": hits,
            "note": (
                "Estos resultados proceden de RCSB PDB externo y NO están calibrados ni verificados en MolDesign. "
                "Para importarlos como receptor privado en «Tus receptores», usa la propuesta de importación externa."
            ),
        }

    schema = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "minLength": 2, "maxLength": 120},
            "max_results": {"type": "integer", "minimum": 1, "maximum": 15},
        },
        "required": ["query"],
        "additionalProperties": False,
    }
    return Tool(
        "search_external_receptors",
        "Solo lectura. Busca estructuras experimentales en RCSB PDB por nombre de proteína (p. ej. EGFR, CDK4, VMAT2) "
        "a través del backend de MolDesign (requiere permiso de red RCSB). No descarga ni importa nada.",
        schema,
        run,
    )

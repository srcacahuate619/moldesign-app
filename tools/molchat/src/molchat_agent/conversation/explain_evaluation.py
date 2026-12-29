"""Explain a finished evaluation: read-only facts, each with the condition MolDesign declares.

MolChat does not own the science. This reads what the lock already says about a run
(``GET /evaluation/status/{task_id}``) and keeps four facts: the Vina affinity and the
parameters that produced it, the receptor's calibration level, the scientific warnings
and whether the protocol is comparable with today's. Each fact carries its own limit,
taken from the lock's text when the lock has one.

The result is built from an allowlist, never by filtering: a field MolDesign adds later
(a local path, a composite score) does not reach the model until someone decides it
should. A field the lock did not declare is listed under ``absent`` and is never read as
good or as calibrated.
"""
from __future__ import annotations

import math
from typing import Any

from ..bridge import MolDesignBridge
from .harness_tools import fetch_job
from .tool_loop import Tool

#: Appended to the system prompt of the hosted chat. Static: no user data is formatted in.
EXPLAIN_GUIDANCE = (
    "Si el usuario pide explicar, interpretar o entender el resultado de una evaluación terminada, usa "
    "explain_evaluation con su task_id y explica solo con los hechos devueltos. Cita cada valor con su "
    "condición (receptor, versión de Vina, exhaustividad, número de poses, semilla) y con las cifras con que "
    "llega, sin redondear más. Si el nivel de calibración no es «calibrado», dilo antes de interpretar la "
    "afinidad; si lo es, di el n, el intervalo y la condición de la medida. Lee los avisos científicos con su "
    "texto y su severidad. Un campo ausente significa «no declarado», nunca «bueno» ni «calibrado». No "
    "recomiendes sintetizar, descartar ni priorizar una molécula por este resultado. ")

_AFFINITY_LIMIT = ("Energía de la mejor pose según Vina. No es una energía libre, ni un Ki, ni una medida de actividad.")
_RHO_READING = ("La ρ describe cómo ordena el motor una serie de análogos de este receptor; no predice el Ki de una molécula.")
_READING_RULES = (
    "Cita cada valor con su condición.",
    "Si la calibración no es «calibrado», dilo antes de interpretar la afinidad.",
    "Ausente significa no declarado, nunca bueno ni calibrado.",
)


def _number(value: Any) -> float | int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return value


def _text(value: Any, limit: int) -> str | None:
    return value.strip()[:limit] or None if isinstance(value, str) else None


def _condition(result: dict[str, Any]) -> dict[str, Any]:
    protocol = result.get("docking_protocol") if isinstance(result.get("docking_protocol"), dict) else {}
    prov = protocol.get("execution_provenance") if isinstance(protocol.get("execution_provenance"), dict) else {}
    catalogo = result.get("catalogo") if isinstance(result.get("catalogo"), dict) else {}
    condition: dict[str, Any] = {}
    engine = _text(result.get("engine_efectivo") or prov.get("engine") or protocol.get("engine"), 40)
    if engine:
        condition["engine"] = engine
    if (version := _text(result.get("vina_version"), 40)):
        condition["vina_version"] = version
    exh = result.get("exhaustiveness_efectiva") if type(result.get("exhaustiveness_efectiva")) is int else protocol.get("exhaustiveness")
    if type(exh) is int:
        condition["exhaustiveness"] = exh
    nposes = result.get("num_poses_solicitadas") if type(result.get("num_poses_solicitadas")) is int else protocol.get("num_poses")
    if type(nposes) is int:
        condition["num_poses"] = nposes
    seed = result.get("vina_random_seed") if type(result.get("vina_random_seed")) is int else protocol.get("seed")
    if type(seed) is int:
        condition["seed"] = seed
    for box_key in ("grid_center", "grid_size"):
        box_val = protocol.get(box_key) or prov.get(box_key)
        if isinstance(box_val, list) and len(box_val) == 3 and all(_number(v) is not None for v in box_val):
            condition[box_key] = [round(float(v), 3) for v in box_val]
    if isinstance(catalogo.get("difiere_en"), list) and catalogo["difiere_en"]:
        condition["seal_differs_in"] = [str(item)[:60] for item in catalogo["difiere_en"][:8]]
    if (name := _text(result.get("target_name"), 120)):
        condition["receptor"] = name
    return condition


def _calibration(result: dict[str, Any]) -> dict[str, Any]:
    cal = result.get("target_calibracion")
    if not isinstance(cal, dict) or _text(cal.get("nivel"), 40) is None:
        return {"level": None, "note": "La corrida no declara la calibración del receptor; ausente no significa calibrado."}
    entry: dict[str, Any] = {"level": cal["nivel"].strip()[:40], "summary": _text(cal.get("resumen"), 300),
                             "warning": _text(cal.get("advertencia"), 600), "reason": _text(cal.get("motivo"), 300),
                             "backing": None}
    catalogo = result.get("catalogo") if isinstance(result.get("catalogo"), dict) else None
    protocol = result.get("docking_protocol") if isinstance(result.get("docking_protocol"), dict) else {}
    prov = protocol.get("execution_provenance") if isinstance(protocol.get("execution_provenance"), dict) else {}
    run_sha = _text(prov.get("receptor_sha256"), 128)
    backing = cal.get("respaldo")
    valid_shas: set[str] = set()
    if isinstance(backing, dict):
        for sha_key in ("receptor_sha256", "receptor_sha256_lf"):
            sha_val = _text(backing.get(sha_key), 128)
            if sha_val:
                valid_shas.add(sha_val)
        sha_list = backing.get("receptor_sha256_validos")
        if isinstance(sha_list, list):
            for sha_item in sha_list:
                sha_val = _text(sha_item, 128)
                if sha_val:
                    valid_shas.add(sha_val)
    seal_mismatch = (
        (catalogo is not None and catalogo.get("aplica_a_esta_corrida") is False and catalogo.get("seccion") == "verificado")
        or (bool(run_sha) and bool(valid_shas) and run_sha not in valid_shas)
    )
    if seal_mismatch:
        entry["applies_to_this_run"] = False
        mismatch_note = (
            "El receptor es Verificado, pero esta corrida usó otro receptor preparado o parámetros distintos: "
            "la calibración no describe esta corrida."
        )
        entry["warning"] = f"{entry['warning']} {mismatch_note}".strip() if entry.get("warning") else mismatch_note
    elif entry["level"] == "calibrado":
        entry["applies_to_this_run"] = True
    if isinstance(backing, dict) and _number(backing.get("rho")) is not None:
        interval = backing.get("ic95")
        low, high = (interval if isinstance(interval, list) and len(interval) == 2 else (None, None))
        measured: dict[str, Any] = {"spearman_rho": backing["rho"], "n": _number(backing.get("n")),
                                    "panel": _text(backing.get("panel"), 200), "endpoint": _text(backing.get("endpoint"), 200)}
        if _number(low) is not None and _number(high) is not None:
            # The lock names the field ``ic95``: the level is part of the contract, so it is a fact.
            measured["ci95"] = [low, high]
            measured["ci_level_percent"] = 95
            measured["ci_excludes_zero"] = low > 0 or high < 0
        entry["backing"] = measured
        entry["reading"] = _RHO_READING
    elif _number(cal.get("rho_registrada_sin_respaldo")) is not None:
        entry["recorded_rho_without_backing"] = cal["rho_registrada_sin_respaldo"]
        entry["recorded_rho_note"] = "Valor escrito en la fila del receptor, sin n, intervalo ni protocolo. No concede calibración."
    return entry


def _warnings(result: dict[str, Any]) -> dict[str, Any] | None:
    raw = result.get("scientific_warnings")
    if not isinstance(raw, list):
        return None
    items: list[dict[str, Any]] = []
    for warning in raw[:12]:
        if isinstance(warning, dict):
            items.append({"code": _text(warning.get("codigo"), 60), "severity": _text(warning.get("severidad"), 30),
                          "message": _text(warning.get("mensaje"), 300)})
        elif isinstance(warning, str):
            items.append({"code": None, "severity": "heredada", "message": _text(warning, 300)})
    return {"count": len(raw), "shown": len(items), "items": items}


def _protocol(result: dict[str, Any]) -> dict[str, Any] | None:
    protocol = result.get("protocolo")
    if not isinstance(protocol, dict):
        return None
    current = protocol.get("vigente")
    differences = protocol.get("diferencias")
    return {"comparable_with_today": current if isinstance(current, bool) else None,
            "differences": [_text(item, 60) for item in differences[:5] if _text(item, 60)] if isinstance(differences, list) else []}


def _posebusters_summary(result: dict[str, Any]) -> dict[str, Any] | None:
    """Extract PoseBusters / physical validation from `structural_evidence` (1.0.4) or legacy fields."""
    se = result.get("structural_evidence")
    if isinstance(se, dict):
        stage = _text(se.get("stage_status") or se.get("status") or se.get("estado"), 40)
        engine = _text(se.get("validation_engine") or se.get("engine"), 80)
        poses = se.get("poses") if isinstance(se.get("poses"), list) else []
        poses_eval = se.get("poses_evaluated") if type(se.get("poses_evaluated")) is int else (len(poses) if poses else None)
        poses_prod = se.get("poses_produced") if type(se.get("poses_produced")) is int else None
        status_poses = [p for p in poses if isinstance(p, dict) and isinstance(p.get("status"), str) and p["status"].strip()]
        passed_poses = sum(1 for p in status_poses if p["status"].strip().lower() in {"passed", "pass", "ok", "pasa"})
        failed_poses = sum(1 for p in status_poses if p["status"].strip().lower() in {"failed", "fail", "falla"})
        top1_pose = next(
            (p for p in poses if isinstance(p, dict) and (p.get("rank") == 1 or p.get("pose_rank") == 1)),
            poses[0] if poses and isinstance(poses[0], dict) else None,
        )
        top1_checks = None
        if isinstance(top1_pose, dict):
            checks = top1_pose.get("checks")
            if isinstance(checks, dict) and checks:
                ok_c = sum(
                    1 for v in checks.values()
                    if v is True or (isinstance(v, str) and v.strip().lower() in {"pasa", "passed", "pass", "ok"})
                )
                top1_checks = f"{ok_c}/{len(checks)}"
            elif isinstance(checks, list) and checks:
                ok_c = sum(
                    1 for c in checks
                    if isinstance(c, dict) and (
                        c.get("passed") is True
                        or str(c.get("estado") or c.get("status") or "").strip().lower() in {"pasa", "passed", "pass", "ok"}
                    )
                )
                top1_checks = f"{ok_c}/{len(checks)}"
        if stage or engine or poses_eval is not None:
            summary: dict[str, Any] = {}
            if stage:
                summary["status"] = stage
            if engine:
                summary["engine"] = engine
            if poses_eval is not None:
                summary["poses_evaluated"] = poses_eval
            if poses_prod is not None:
                summary["poses_produced"] = poses_prod
            if status_poses:
                summary["poses_passed"] = passed_poses
                summary["poses_failed"] = failed_poses
            if top1_checks:
                summary["top1_checks"] = top1_checks
            return summary
    pb = result.get("posebusters") or result.get("physical_validation")
    if isinstance(pb, dict):
        pb_status = _text(pb.get("status") or pb.get("estado") or pb.get("overall_status"), 40)
        if pb_status:
            return {"status": pb_status}
    return None


def build_evaluation_facts(task_id: str, job: dict[str, Any]) -> dict[str, Any]:
    """The explainable facts of one job, from an allowlist; see the module docstring."""
    out: dict[str, Any] = {"status": "ok", "task_id": task_id, "task_status": job["status"],
                           "source": "MolDesign GET /evaluation/status"}
    result = job.get("result")
    if job["status"] != "SUCCESS" or not isinstance(result, dict):
        out["status"] = "not_ready"
        if type(job.get("progress")) is int:
            out["progress"] = job["progress"]
        if (error := _text(job.get("error"), 300)):
            out["error"] = error
        out["message"] = "La evaluación no terminó con un resultado; no hay nada que explicar todavía."
        return out
    absent: list[str] = []
    affinity = _number(result.get("affinity_kcal"))
    if affinity is None:
        out["affinity"] = None
        absent.append("affinity_kcal")
    else:
        out["affinity"] = {"value": affinity, "unit": "kcal/mol", "scope": "mejor pose", "limit": _AFFINITY_LIMIT,
                           "condition": _condition(result)}
    out["calibration"] = _calibration(result)
    if out["calibration"]["level"] is None:
        absent.append("target_calibracion")
    out["warnings"] = _warnings(result)
    if out["warnings"] is None:
        absent.append("scientific_warnings")
    out["protocol"] = _protocol(result)
    if out["protocol"] is None:
        absent.append("protocolo")
    protocol_raw = result.get("docking_protocol") if isinstance(result.get("docking_protocol"), dict) else {}
    prov_raw = protocol_raw.get("execution_provenance") if isinstance(protocol_raw.get("execution_provenance"), dict) else {}
    provenance_hashes: dict[str, str] = {}
    for src_key, out_key in (
        ("receptor_sha256", "receptor_sha256"),
        ("poses_sha256", "poses_sha256"),
        ("ligand_pdbqt_sha256", "ligand_pdbqt_sha256"),
    ):
        val = _text(prov_raw.get(src_key), 128) or _text(result.get(src_key), 128)
        if val:
            provenance_hashes[out_key] = val
    if provenance_hashes:
        out["provenance_hashes"] = provenance_hashes
    pb_info = _posebusters_summary(result)
    if pb_info:
        out["posebusters"] = pb_info
        if pb_info.get("status"):
            out["posebusters_status"] = pb_info["status"]
    out["absent"] = absent
    out["reading_rules"] = list(_READING_RULES)
    return out


def declared_limits(facts: dict[str, Any]) -> str:
    """The calibration as the lock declares it, for the host to append to the answer.

    A model can call a receptor calibrated when it is not; no check on numbers sees that.
    This is the lock's own sentence, added after the model's text so the two can be read together.
    """
    calibration = facts.get("calibration") or {}
    if calibration.get("level") is None:
        return "Calibración del receptor: MolDesign no la declara en esta corrida; ausente no significa calibrado."
    if calibration.get("applies_to_this_run") is False:
        parts = ["Calibración declarada por MolDesign: el receptor figura como calibrado, pero NO aplica a esta corrida (receptor preparado o parámetros distintos)."]
    else:
        parts = [f"Calibración declarada por MolDesign: {calibration.get('summary') or calibration['level']}."]
    if calibration.get("warning"):
        parts.append(calibration["warning"])
    return " ".join(parts)


def evidence_values(facts: dict[str, Any]) -> dict[str, str]:
    """The short rows the interface shows for these facts."""
    values: dict[str, str] = {}
    affinity = facts.get("affinity")
    if isinstance(affinity, dict):
        values["afinidad Vina (kcal/mol)"] = str(affinity["value"])
        for key, label in (("vina_version", "versión de Vina"), ("exhaustiveness", "exhaustividad"),
                           ("num_poses", "poses"), ("seed", "semilla"), ("receptor", "receptor")):
            if key in affinity["condition"]:
                values[label] = str(affinity["condition"][key])
    calibration = facts.get("calibration") or {}
    values["calibración"] = str(calibration.get("level") or "no declarada")
    if calibration.get("applies_to_this_run") is not None:
        values["aplica a esta corrida"] = "sí" if calibration["applies_to_this_run"] else "no"
    backing = calibration.get("backing")
    if isinstance(backing, dict):
        values["ρ de Spearman"] = str(backing["spearman_rho"])
        if "ci95" in backing:
            values["IC 95 %"] = f"{backing['ci95'][0]} a {backing['ci95'][1]}"
        if backing.get("n") is not None:
            values["n"] = str(backing["n"])
    pb = facts.get("posebusters")
    if isinstance(pb, dict) and pb.get("status"):
        parts = [str(pb["status"])]
        if pb.get("engine"):
            parts.append(str(pb["engine"]))
        if pb.get("poses_evaluated") is not None and pb.get("poses_passed") is not None:
            parts.append(f"{pb['poses_passed']}/{pb['poses_evaluated']} poses")
        elif pb.get("poses_evaluated") is not None:
            parts.append(f"{pb['poses_evaluated']} poses")
        if pb.get("top1_checks"):
            parts.append(f"top-1 {pb['top1_checks']}")
        values["PoseBusters"] = " · ".join(parts)
    elif isinstance(facts.get("posebusters_status"), str):
        values["PoseBusters"] = facts["posebusters_status"]
    hashes = facts.get("provenance_hashes")
    if isinstance(hashes, dict):
        for hkey in ("receptor_sha256", "poses_sha256"):
            if hashes.get(hkey):
                values[hkey] = str(hashes[hkey])
    warnings = facts.get("warnings")
    values["avisos científicos"] = str(warnings["count"]) if isinstance(warnings, dict) else "no declarados"
    protocol = facts.get("protocol")
    if isinstance(protocol, dict):
        comparable = protocol["comparable_with_today"]
        values["protocolo comparable con el vigente"] = "sí" if comparable is True else "no" if comparable is False else "no determinable"
    return values


def explain_evaluation_tool(bridge: MolDesignBridge) -> Tool:
    """Read-only: the lock's own account of a finished run, with its conditions."""
    async def explain(args: dict[str, Any]) -> dict[str, Any]:
        task_id = args["task_id"].strip()
        job, abstention = await fetch_job(bridge, task_id)
        if abstention is not None:
            return abstention
        return build_evaluation_facts(task_id, job)

    schema = {"type": "object", "properties": {"task_id": {"type": "string", "maxLength": 128}},
              "required": ["task_id"], "additionalProperties": False}
    return Tool("explain_evaluation", "Solo lectura. Lee en MolDesign una evaluación terminada (task_id de evaluate_case) y "
                "devuelve sus hechos con las condiciones que MolDesign declara: la afinidad de Vina y con qué parámetros, el nivel "
                "de calibración del receptor, los avisos científicos y si el protocolo es comparable con el vigente. Úsala cuando "
                "el usuario pida explicar o interpretar un resultado. No inicia, cancela, reintenta ni guarda nada.",
                schema, explain)

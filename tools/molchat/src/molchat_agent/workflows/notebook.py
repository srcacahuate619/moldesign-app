"""The agent's notebook: what was asked, what was approved, what each step really did.

It is written by the host from the run's record, never by the model, so it cannot claim a deed that did not
happen. Every number carries the source that produced it (MolDesign's Vina energy, MolDesign's physical controls)
and every step that did not happen says why. The notebook is evidence of the run, not a result of the science.

It is written in the language of the plan (see ``lang``): every label sits here in both languages, side by side.

The PDF needs ``reportlab`` (optional). Without it the notebook is still produced as JSON and Markdown and says
the PDF could not be written; nothing downstream pretends otherwise.
"""
from __future__ import annotations

import copy
import io
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..lang import current, tr, using
from .iteration import SCHEMA, IterationOutcome

NOTEBOOK_SCHEMA = "moldesign.molchat.notebook/1"

_STATUS = {"evaluated": ("evaluada", "docked"), "failed": ("falló", "failed"),
           "timeout": ("sin terminar a tiempo", "did not finish in time"), "unknown": ("sin confirmar", "not confirmed"),
           "skipped": ("no se evaluó", "not docked"), "pending": ("pendiente", "pending")}
_OUTCOME = {"qualifies": ("cumple la regla", "meets the rule"),
            "near": ("energía suficiente, controles físicos no superados", "energy enough, physical checks not passed"),
            "below_threshold": ("no llega al umbral", "does not reach the threshold")}
_OUTCOME_NO_THRESHOLD = {"qualifies": ("evaluada (válida)", "evaluated (valid)"),
                         "near": ("controles físicos no superados", "physical checks not passed"),
                         "below_threshold": ("sin energía de Vina", "no Vina energy")}
# MolDesign's severity codes (services/avisos.py: Severidad) are Spanish words; the label follows the notebook's language.
_SEVERITY = {"positiva": ("positiva", "positive"), "info": ("info", "info"), "precaucion": ("precaución", "caution"),
             "critica": ("crítica", "critical"), "heredada": ("heredada", "legacy")}
_STATE = {"completed":("Terminó: hay una molécula que cumple la regla.", "Finished: one molecule meets the rule."),
          "none_qualified": ("Terminó: ninguna molécula cumplió la regla.", "Finished: no molecule met the rule."),
          "blocked": ("Se detuvo antes de evaluar: el caso no quedó preparado.",
                      "Stopped before docking: the case was not set up."),
          "budget_exhausted": ("Se agotó el tiempo total del plan; lo no evaluado queda declarado.",
                               "The plan's total time ran out; what was not docked is declared.")}
_STATE_NO_THRESHOLD = {
    "completed": ("Terminó: moléculas evaluadas en la pestaña Evaluación.", "Finished: molecules evaluated in the Evaluation tab."),
    "none_qualified": ("Terminó: ninguna molécula superó los controles físicos.", "Finished: no molecule passed the physical checks."),
}
_LIMITS = ("La energía de Vina es la de la mejor pose según Vina: no es una energía libre, ni un Ki, ni una medida de "
           "actividad. Una iteración sobre pocas moléculas no ordena fármacos. Los controles físicos son los de PoseBusters "
           "tal como los declara MolDesign.",
           "The Vina energy is that of Vina's best pose: it is not a free energy, nor a Ki, nor a measure of activity. "
           "An iteration over a few molecules does not rank drugs. The physical checks are PoseBusters' as MolDesign "
           "declares them.")
LIMITS = _LIMITS[0]


def _pick(table: dict[str, tuple[str, str]], key: str | None, default: str) -> str:
    pair = table.get(key or "")
    return tr(*pair) if pair else default


def _fmt(value: Any, unit: str = "") -> str:
    return "—" if value is None else f"{value:g}{unit}"


def _unrecorded() -> str:
    return tr("sin registrar", "not recorded")


def build_notebook(outcome: IterationOutcome, *, approved_at: str | None, finished_at: str | None = None,
                   versions: dict[str, str] | None = None) -> dict[str, Any]:
    """The notebook as data. Same input, same output: the timestamps are arguments, not read from the clock."""
    spec = outcome.spec
    has_threshold = spec.get("threshold_kcal") is not None
    outcome_table = _OUTCOME if has_threshold else _OUTCOME_NO_THRESHOLD
    state_table = _STATE if has_threshold else {**_STATE, **_STATE_NO_THRESHOLD}
    rows = []
    for record in outcome.records:
        rows.append({"n": record.index, "name": record.name, "smiles": record.smiles,
                     "status": _pick(_STATUS, record.status, record.status), "status_code": record.status,
                     "vina_kcal_mol": record.affinity_kcal, "physical_controls": record.physical_status,
                     "reading": _pick(outcome_table, record.outcome, record.reason or ""), "reason": record.reason,
                     "task_id": record.task_id, "seconds": record.seconds,
                     "timing": {"waiting_case_s": record.seconds_waiting_case, "case_state_before": record.case_state_before,
                                "to_start_s": record.seconds_to_start, "to_result_s": record.seconds_to_result},
                     "source": copy.deepcopy(record.source), "run": copy.deepcopy(record.run)})
    selected = next((r for r in outcome.records if r.index == outcome.selected), None)
    runs = [row["run"] for row in rows if isinstance(row["run"], dict)]
    vina = sorted({run["vina_version"] for run in runs if run.get("vina_version")})
    if vina and not versions:
        versions = {"vina": ", ".join(vina)}
    return {
        "schema": NOTEBOOK_SCHEMA, "iteration_schema": SCHEMA, "lang": current(),
        "case": spec["case_name"], "receptor": spec["pdb_id"],
        "request": spec.get("original_request") or "", "approved_at": approved_at, "finished_at": finished_at,
        "plan_digest": outcome.digest, "plan": _plan_lines(spec), "state": outcome.state,
        "state_text": _pick(state_table, outcome.state, outcome.state),
        "rule": {"threshold_kcal_mol": spec["threshold_kcal"], "require_physical": spec["require_physical"],
                 "stop": spec["stop"]},
        "molecules": rows,
        "selected": None if selected is None else {"n": selected.index, "name": selected.name, "task_id": selected.task_id,
                                                   "vina_kcal_mol": selected.affinity_kcal,
                                                   "physical_controls": selected.physical_status},
        "saved": outcome.saved, "video": outcome.video, "preparation": outcome.preparation,
        "deliverable": outcome.deliverable, "notes": list(outcome.notes), "limits": tr(*_LIMITS),
        "comparability": comparability(runs),
        "provenance": tr("Las energías, los controles físicos, el protocolo, los avisos y la especie acoplada los dio "
                         "MolDesign; la identidad de cada molécula, la consulta de PubChem de esta conversación cuyo SMILES "
                         "coincide literalmente. MolChat ordenó las llamadas, anotó lo ocurrido y escribió este cuaderno "
                         "sin intervención del modelo.",
                         "The energies, the physical checks, the protocol, the warnings and the docked species came from "
                         "MolDesign; each molecule's identity, from the PubChem lookup of this conversation whose SMILES "
                         "matches literally. MolChat ordered the calls, recorded what happened and wrote this notebook "
                         "without the model."),
        "versions": versions or {}}


_COMPARED = (("receptor_sha256", ("receptor preparado", "prepared receptor")),
             ("vina_version", ("versión de Vina", "Vina version")))
_COMPARED_PROTOCOL = (("engine", ("motor", "engine")), ("exhaustiveness", ("exhaustividad", "exhaustiveness")),
                      ("num_poses", ("poses", "poses")), ("seed", ("semilla", "seed")),
                      ("box_center", ("centro de la caja", "box center")), ("box_size", ("tamaño de la caja", "box size")))


def comparability(runs: list[dict[str, Any]]) -> dict[str, Any]:
    """Whether the evaluated molecules ran under the same conditions, field by field, from what each run recorded.

    A field a run did not record is «not recorded», never assumed equal: comparing scores is only fair when the
    receptor, the engine and the search were the same, and that is exactly what a reader cannot see in a table.
    """
    if not runs:
        return {"runs": 0, "same": [], "different": [], "not_recorded": []}
    fields = [(key, tr(*label), lambda run, key=key: run.get(key)) for key, label in _COMPARED]
    fields += [(key, tr(*label), lambda run, key=key: (run.get("protocol") or {}).get(key))
               for key, label in _COMPARED_PROTOCOL]
    same, different, missing = [], [], []
    for key, label, read in fields:
        values = [read(run) for run in runs]
        if any(value is None for value in values):
            missing.append(label)
            continue
        distinct = list(dict.fromkeys(json.dumps(value, sort_keys=True) for value in values))  # in the molecules' order
        if len(distinct) == 1:
            same.append({"field": label, "value": values[0]})
        else:
            different.append({"field": label, "values": [json.loads(text) for text in distinct]})
    return {"runs": len(runs), "same": same, "different": different, "not_recorded": missing}


def _plan_lines(spec: dict[str, Any]) -> list[str]:
    from .iteration import IterationSpec
    return IterationSpec.from_dict(spec).card_lines()


_MATCH = {"exact": ("el SMILES coincide con el de PubChem", "the SMILES matches PubChem's"),
          "connectivity_only": ("el SMILES coincide sólo con la conectividad de PubChem: se usó sin su estereoquímica",
                                "the SMILES matches only PubChem's connectivity: it was used without its stereochemistry")}


def source_line(source: dict[str, Any] | None) -> str:
    if not isinstance(source, dict):
        return tr("Procedencia: no registrada (el SMILES no coincide literalmente con ninguna consulta de PubChem de "
                  "esta conversación).",
                  "Source: not recorded (the SMILES does not match literally any PubChem lookup of this conversation).")
    if source.get("match") == "ambiguous":
        cids = ", ".join(map(str, source["cids"]))
        return tr(f"Procedencia: ambigua; el SMILES coincide con varios compuestos de PubChem (CID {cids}).",
                  f"Source: ambiguous; the SMILES matches several PubChem compounds (CID {cids}).")
    name = source.get("name") or tr("sin nombre", "no name")
    query = (tr(f", búsqueda «{source['query']}»", f", search “{source['query']}”") if source.get("query") else "")
    match = _pick(_MATCH, source.get("match"), source.get("match") or "")
    return (tr(f"Procedencia: PubChem CID {source['cid']} («{name}»{query}); ",
               f"Source: PubChem CID {source['cid']} (“{name}”{query}); ")
            + f"{match}." + (f" {source['url']}" if source.get("url") else ""))


def _n(count: Any, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


def _alternatives(count: Any) -> str:
    return _n(count, tr("alternativa", "alternative"), tr("alternativas", "alternatives"))


def run_lines(run: dict[str, Any] | None) -> list[str]:
    """What MolDesign recorded about one run, in plain lines; nothing derived, nothing added."""
    if not isinstance(run, dict):
        return []
    out: list[str] = []
    species = run.get("species") or {}
    written, docked = species.get("input_smiles"), species.get("docked_smiles_3d")
    if written or docked:
        same = written is not None and written == docked
        out.append(tr(f"SMILES de entrada (canónico): {written or 'no registrado'}; especie acoplada (desde el 3D): "
                      f"{docked or 'no registrada'}",
                      f"Input SMILES (canonical): {written or 'not recorded'}; docked species (from the 3D): "
                      f"{docked or 'not recorded'}") + (tr(" (la misma).", " (the same).") if same else "."))
    proton, tauto, stereo = species.get("protonation") or {}, species.get("tautomer") or {}, species.get("stereo") or {}
    alternatives = lambda item: (f", {_alternatives(item['alternatives'])}"  # noqa: E731
                                 if isinstance(item.get("alternatives"), int) else "")
    if proton.get("applied") is True:
        ph = proton.get("ph")
        out.append(tr("Protonación: ", "Protonation: ")
                   + (f"{tr('a', 'at')} pH {ph:g}" if isinstance(ph, (int, float)) else tr("aplicada", "applied"))
                   + alternatives(proton) + ".")
    elif proton.get("applied") is False:
        out.append(tr("Protonación: no aplicada", "Protonation: not applied")
                   + (f" ({proton['reason']})" if proton.get("reason") else "") + ".")
    if tauto.get("applied") is not None:
        out.append(tr("Tautómero: ", "Tautomer: ")
                   + (tr("canonicalizado", "canonicalized") if tauto.get("applied") else tr("el de entrada", "the input one"))
                   + alternatives(tauto) + ".")
    centers, doubles = stereo.get("unassigned_centers"), stereo.get("unassigned_double_bonds")
    if isinstance(centers, int) or isinstance(doubles, int):
        shown_centers = centers if isinstance(centers, int) else "—"
        shown_doubles = doubles if isinstance(doubles, int) else "—"
        out.append(tr(f"Estereoquímica sin asignar en la entrada: {shown_centers} centros y {shown_doubles} dobles enlaces.",
                      f"Unassigned stereochemistry in the input: {shown_centers} centers and {shown_doubles} double bonds."))
    lost = stereo.get("lost_in_docked_species") or {}
    if lost.get("centros") or lost.get("dobles"):
        out.append(tr("La especie acoplada perdió estereoquímica escrita: ",
                      "The docked species lost written stereochemistry: ")
                   + _n(lost.get("centros", 0), tr("centro", "center"), tr("centros", "centers")) + tr(" y ", " and ")
                   + _n(lost.get("dobles", 0), tr("doble enlace", "double bond"), tr("dobles enlaces", "double bonds")) + ".")
    protocol = run.get("protocol") or {}
    if protocol:
        parts = [f"{protocol.get('engine') or tr('motor no registrado', 'engine not recorded')} {run.get('vina_version') or ''}".strip()]
        for key, label in (("exhaustiveness", tr("exhaustividad", "exhaustiveness")), ("num_poses", "poses"),
                           ("seed", tr("semilla", "seed"))):
            parts.append(f"{label} {protocol[key]}" if protocol.get(key) is not None
                         else f"{label} {tr('no registrada', 'not recorded')}")
        if protocol.get("box_center") and protocol.get("box_size"):
            parts.append(tr(f"caja centro {protocol['box_center']} tamaño {protocol['box_size']} Å",
                            f"box center {protocol['box_center']} size {protocol['box_size']} Å"))
        out.append(tr("Protocolo ejecutado: ", "Protocol run: ") + ", ".join(parts) + ".")
        if protocol.get("requested"):
            out.append(tr(f"Se pidió otra cosa y MolDesign ejecutó la de arriba: {protocol['requested']}.",
                          f"Something else was requested and MolDesign ran the one above: {protocol['requested']}."))
    warnings = run.get("warnings")
    if warnings is None:
        out.append(tr("Avisos de la corrida: no registrados.", "Run warnings: not recorded."))
    elif not warnings:
        out.append(tr("Avisos de la corrida: ninguno.", "Run warnings: none."))
    else:
        out.append(tr(f"Avisos de la corrida ({len(warnings)}):", f"Run warnings ({len(warnings)}):"))
        out += [f"  - [{_pick(_SEVERITY, w.get('severity'), w.get('severity') or tr('sin severidad', 'no severity'))}] "
                f"{w['message']}" + (f" ({w['code']})" if w.get("code") else "") for w in warnings]
    return out


def comparability_lines(c: dict[str, Any]) -> list[str]:
    if not c.get("runs"):
        return [tr("Ninguna molécula llegó a evaluarse: no hay condiciones que comparar.",
                   "No molecule was docked: there are no conditions to compare.")]
    out = [tr(f"Sobre las {c['runs']} corridas evaluadas:", f"Across the {c['runs']} docked runs:")]
    if c["same"]:
        out.append(tr("- Iguales en todas: ", "- The same in all: ")
                   + "; ".join(f"{item['field']} {item['value']}" for item in c["same"]) + ".")
    for item in c["different"]:
        values = " / ".join(map(str, item["values"]))
        out.append(tr(f"- Distinto entre corridas: {item['field']} ({values}). "
                      "Las energías no se comparan en las mismas condiciones.",
                      f"- Different between runs: {item['field']} ({values}). "
                      "The energies are not compared under the same conditions."))
    if c["not_recorded"]:
        out.append(tr("- Sin registrar en alguna corrida: ", "- Not recorded in some run: ") + ", ".join(c["not_recorded"])
                   + tr("; no se da por igual.", "; not assumed equal."))
    return out


def _title(nb: dict[str, Any]) -> str:
    return tr(f"Cuaderno del agente — {nb['case']}", f"Agent notebook — {nb['case']}")


def _meta(nb: dict[str, Any]) -> list[str]:
    return [f"Receptor: {nb['receptor']}", tr("Aprobado: ", "Approved: ") + (nb["approved_at"] or _unrecorded()),
            tr("Terminó: ", "Finished: ") + (nb["finished_at"] or _unrecorded())]


def _request(nb: dict[str, Any]) -> str:
    return nb["request"] or tr("(no se guardó el texto original)", "(the original text was not kept)")


def _failed_lines(nb: dict[str, Any]) -> list[str]:
    return [tr(f"Molécula {row['n']} ({row['name']}): {row['reason']}", f"Molecule {row['n']} ({row['name']}): {row['reason']}")
            for row in nb["molecules"] if row["reason"] and row.get("status_code", "evaluated") != "evaluated"]


def _selected_line(nb: dict[str, Any]) -> str:
    sel = nb["selected"]
    if sel is None:
        return tr("Ninguna molécula quedó seleccionada.", "No molecule was selected.")
    physical = sel["physical_controls"] or tr("no evaluados", "not evaluated")
    return tr(f"{sel['name']} (tarea {sel['task_id']}): Vina {_fmt(sel['vina_kcal_mol'], ' kcal/mol')}, "
              f"controles físicos {physical}.",
              f"{sel['name']} (task {sel['task_id']}): Vina {_fmt(sel['vina_kcal_mol'], ' kcal/mol')}, "
              f"physical checks {physical}.")


def _followups() -> tuple[tuple[str, str], ...]:
    return (("Moldex", "saved"), (tr("Vídeo de Molcy", "Molcy video"), "video"), (tr("Preparación", "Preparation"), "preparation"),
            (tr("Entrega", "Delivery"), "deliverable"))


def render_markdown(nb: dict[str, Any]) -> str:
    """In the notebook's own language, whatever the caller's."""
    with using(nb.get("lang", "es")):
        return _render_markdown(nb)


def _render_markdown(nb: dict[str, Any]) -> str:
    out = [f"# {_title(nb)}", ""]
    out += [f"- {line}" for line in _meta(nb)] + [tr("- Huella del plan: ", "- Plan digest: ") + f"`{nb['plan_digest']}`", ""]
    out += [tr("## Lo que se pidió", "## What was asked"), "", _request(nb), ""]
    out += [tr("## Lo que se aprobó", "## What was approved"), ""] + [f"- {line}" for line in nb["plan"]] + [""]
    out += [tr("## Qué ocurrió", "## What happened"), "", nb["state_text"], ""]
    out += [tr("| # | Molécula | Estado | Vina (kcal/mol) | Controles físicos | Lectura |",
               "| # | Molecule | Status | Vina (kcal/mol) | Physical checks | Reading |"), "|---|---|---|---|---|---|"]
    for row in nb["molecules"]:
        out.append(f"| {row['n']} | {row['name']} | {row['status']} | {_fmt(row['vina_kcal_mol'])} | "
                   f"{row['physical_controls'] or '—'} | {row['reading']} |")
    out.append("")
    out += [f"- {line}" for line in _failed_lines(nb)]
    timed = [row for row in nb["molecules"] if any(v is not None for v in (row.get("timing") or {}).values())]
    if timed:
        out += ["", tr("### Tiempos medidos", "### Measured times"), "",
                tr("Espera del caso: hasta que la ventana dijo que la corrida anterior había cerrado. Resultado: desde que "
                   "arrancó la corrida hasta que el backend la dio por terminada con su energía.",
                   "Case wait: until the window said the previous run had closed. Result: from the start of the run until "
                   "the backend declared it finished with its energy."), ""]
        for row in timed:
            t = row["timing"]
            before = t["case_state_before"] or tr("sin respuesta", "no answer")
            out.append(tr(f"- Molécula {row['n']} ({row['name']}): espera del caso {_fmt(t['waiting_case_s'], ' s')} "
                          f"(«{before}»), arranque {_fmt(t['to_start_s'], ' s')}, "
                          f"resultado {_fmt(t['to_result_s'], ' s')}, total {_fmt(row['seconds'], ' s')}.",
                          f"- Molecule {row['n']} ({row['name']}): case wait {_fmt(t['waiting_case_s'], ' s')} "
                          f"(“{before}”), start {_fmt(t['to_start_s'], ' s')}, "
                          f"result {_fmt(t['to_result_s'], ' s')}, total {_fmt(row['seconds'], ' s')}."))
    out += ["", tr("## Condiciones de las corridas", "## Run conditions"), ""] + comparability_lines(nb.get("comparability") or {})
    out += ["", tr("## Registro por molécula", "## Record per molecule"), "",
            tr("Lo que MolDesign registró de cada corrida y de dónde salió cada SMILES, tal cual; nada se interpreta aquí.",
               "What MolDesign recorded about each run and where each SMILES came from, as is; nothing is interpreted here."), ""]
    for row in nb["molecules"]:
        out.append(f"### {row['n']}. {row['name']}")
        out += ["", tr("- SMILES del plan: ", "- SMILES in the plan: ") + f"`{row['smiles']}`", f"- {source_line(row.get('source'))}"]
        out += [f"- {line}" if not line.startswith("  ") else line for line in run_lines(row.get("run"))]
        if row.get("task_id"):
            out.append(tr("- Tarea: ", "- Task: ") + row["task_id"])
        out.append("")
    out += [tr("## Lo que se hizo con la elegida", "## What was done with the chosen one"), "", _selected_line(nb)]
    for label, key in _followups():
        item = nb[key]
        if item is not None:
            out.append(f"- {label}: {_describe(item)}")
    if nb["notes"]:
        out += ["", tr("## Anotaciones", "## Notes"), ""] + [f"- {note}" for note in nb["notes"]]
    out += ["", tr("## Límites y procedencia", "## Limits and provenance"), "", nb["limits"], "", nb["provenance"], ""]
    return "\n".join(out)


def _describe(item: dict[str, Any]) -> str:
    parts = [str(item.get("status") or item.get("final") or item.get("job_state") or tr("sin estado", "no state"))]
    for key in ("message", "job_id", "readiness", "file", "sha256"):
        if item.get(key):
            parts.append(f"{key}: {item[key]}")
    return " · ".join(parts)


def notebook_json(nb: dict[str, Any]) -> bytes:
    return (json.dumps(nb, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


# ── PDF (optional) ──────────────────────────────────────────────────────────────────────────────────

_TRANSLIT = {"≤": "<=", "≥": ">=", "−": "-", "—": "-", "–": "-", "·": "-", "“": '"', "”": '"', "’": "'", "→": "->"}


def _system_fonts() -> tuple[tuple[str, str], ...]:
    """Regular and bold font files to try, in order. The Windows folder comes from the environment, never a literal path."""
    root = os.environ.get("SystemRoot")
    windows = ((str(Path(root) / "Fonts" / "arial.ttf"), str(Path(root) / "Fonts" / "arialbd.ttf")),) if root else ()
    return windows + (("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),)


_FONT_CANDIDATES = _system_fonts()


def pdf_available() -> bool:
    try:
        import reportlab  # noqa: F401
    except ImportError:
        return False
    return True


def render_pdf(nb: dict[str, Any]) -> bytes | None:
    """The notebook as a PDF, or ``None`` when ``reportlab`` is not installed. Deterministic for equal input."""
    with using(nb.get("lang", "es")):
        return _render_pdf(nb)


def _render_pdf(nb: dict[str, Any]) -> bytes | None:
    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import ParagraphStyle
        from reportlab.lib.units import mm
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
        from xml.sax.saxutils import escape
    except ImportError:
        return None

    regular, bold, unicode_ok = "Helvetica", "Helvetica-Bold", False
    for normal_path, bold_path in _FONT_CANDIDATES:
        if Path(normal_path).is_file() and Path(bold_path).is_file():
            try:
                pdfmetrics.registerFont(TTFont("MolChatSans", normal_path))
                pdfmetrics.registerFont(TTFont("MolChatSans-Bold", bold_path))
                regular, bold, unicode_ok = "MolChatSans", "MolChatSans-Bold", True
                break
            except Exception:  # noqa: BLE001 - an unreadable font falls back to the built-in one
                continue

    def text(value: Any) -> str:
        shown = "" if value is None else str(value)
        if not unicode_ok:
            for char, replacement in _TRANSLIT.items():
                shown = shown.replace(char, replacement)
        return escape(shown)

    body = ParagraphStyle("body", fontName=regular, fontSize=9.5, leading=13)
    small = ParagraphStyle("small", parent=body, fontSize=8, leading=10.5)
    h1 = ParagraphStyle("h1", parent=body, fontName=bold, fontSize=16, leading=20, spaceAfter=6)
    h2 = ParagraphStyle("h2", parent=body, fontName=bold, fontSize=11.5, leading=15, spaceBefore=10, spaceAfter=3)

    story: list[Any] = [Paragraph(text(_title(nb)), h1)]
    meta = _meta(nb) + [tr("Huella del plan: ", "Plan digest: ") + nb["plan_digest"]]
    story += [Paragraph(text(line), small) for line in meta]
    story += [Paragraph(text(tr("Lo que se pidió", "What was asked")), h2), Paragraph(text(_request(nb)), body),
              Paragraph(text(tr("Lo que se aprobó", "What was approved")), h2)]
    story += [Paragraph(text("• " + line), body) for line in nb["plan"]]
    story += [Paragraph(text(tr("Qué ocurrió", "What happened")), h2), Paragraph(text(nb["state_text"]), body), Spacer(1, 4)]

    head = ["#", tr("Molécula", "Molecule"), tr("Estado", "Status"), "Vina", tr("Controles", "Checks"),
            tr("Lectura", "Reading")]
    data = [[Paragraph(text(h), ParagraphStyle("th", parent=small, fontName=bold)) for h in head]]
    for row in nb["molecules"]:
        data.append([Paragraph(text(cell), small) for cell in (
            row["n"], row["name"], row["status"], _fmt(row["vina_kcal_mol"]), row["physical_controls"] or "—",
            row["reading"])])
    table = Table(data, colWidths=[8 * mm, 32 * mm, 26 * mm, 16 * mm, 24 * mm, 64 * mm], repeatRows=1)
    table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#999999")),
                               ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8EEF4")),
                               ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story.append(table)
    story += [Paragraph(text(line), small) for line in _failed_lines(nb)]
    story.append(Paragraph(text(tr("Condiciones de las corridas", "Run conditions")), h2))
    story += [Paragraph(text(line), small) for line in comparability_lines(nb.get("comparability") or {})]
    story.append(Paragraph(text(tr("Registro por molécula", "Record per molecule")), h2))
    for row in nb["molecules"]:
        story.append(Paragraph(text(f"{row['n']}. {row['name']}"), ParagraphStyle("h3", parent=body, fontName=bold)))
        lines = [tr("SMILES del plan: ", "SMILES in the plan: ") + row["smiles"], source_line(row.get("source"))] \
            + run_lines(row.get("run"))
        if row.get("task_id"):
            lines.append(tr("Tarea: ", "Task: ") + row["task_id"])
        story += [Paragraph(text(line.strip()), small) for line in lines]
        story.append(Spacer(1, 3))
    story.append(Paragraph(text(tr("Lo que se hizo con la elegida", "What was done with the chosen one")), h2))
    story.append(Paragraph(text(_selected_line(nb)), body))
    for label, key in _followups():
        if nb[key] is not None:
            story.append(Paragraph(text(f"{label}: {_describe(nb[key])}"), body))
    if nb["notes"]:
        story.append(Paragraph(text(tr("Anotaciones", "Notes")), h2))
        story += [Paragraph(text("• " + note), small) for note in nb["notes"]]
    story += [Paragraph(text(tr("Límites y procedencia", "Limits and provenance")), h2), Paragraph(text(nb["limits"]), small),
              Spacer(1, 3), Paragraph(text(nb["provenance"]), small)]

    buffer = io.BytesIO()
    document = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm,
                                 bottomMargin=16 * mm, title=_title(nb), author="MolChat", invariant=1)
    document.build(story)
    return buffer.getvalue()


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


# ── Chat turn notebook (reuses the same Markdown + ReportLab PDF pipeline) ──────────────────────────

def build_turn_notebook(
    *,
    prompt: str,
    answer: str,
    steps: list[dict[str, Any]],
    evidence: list[dict[str, Any]],
    references: list[dict[str, Any]] | None = None,
    latency_ms: int = 0,
    verified_count: int = 0,
    lang: str = "es",
) -> dict[str, Any]:
    """Structured snapshot of a multi-tool chat turn for Markdown / PDF export."""
    return {
        "kind": "chat_turn",
        "lang": lang if lang in ("es", "en") else "es",
        "created_at": now_iso(),
        "prompt": str(prompt or "").strip(),
        "answer": str(answer or "").strip(),
        "steps": [
            {
                "tool": str(step.get("tool") or ""),
                "detail": str(step.get("detail") or ""),
                "status": str(step.get("status") or "ok"),
                "duration_ms": step.get("duration_ms"),
            }
            for step in steps
        ],
        "evidence": [
            {
                "tool": str(ev.get("tool") or ""),
                "label": str(ev.get("label") or ""),
                "epistemic_class": str(ev.get("epistemic_class") or ""),
                "source": str(ev.get("source") or "MolDesign"),
                "values": {str(k): str(v) for k, v in (ev.get("values") or {}).items()},
                "error": ev.get("error"),
            }
            for ev in evidence
        ],
        "references": [
            {
                "name": str(ref.get("name") or ""),
                "cid": ref.get("cid"),
                "source": str(ref.get("source") or ""),
            }
            for ref in (references or [])
            if isinstance(ref, dict)
        ],
        "latency_ms": max(0, int(latency_ms)),
        "verified_count": max(0, int(verified_count)),
        "limits": tr(
            "Este cuaderno recoge únicamente evidencia computacional y registros consultados en MolDesign durante este turno. "
            "No predice actividad biológica ni sustituye validación experimental.",
            "This notebook records only computational evidence and MolDesign records queried during this turn. "
            "It does not predict biological activity or replace experimental validation.",
        ),
    }


def render_turn_markdown(nb: dict[str, Any]) -> str:
    """Render a chat turn notebook as deterministic Markdown."""
    with using(nb.get("lang", "es")):
        title = tr("Cuaderno de análisis — MolChat", "Analysis notebook — MolChat")
        out: list[str] = [f"# {title}", ""]
        out.append(tr("- Fecha (UTC): ", "- Timestamp (UTC): ") + str(nb.get("created_at") or _unrecorded()))
        out.append(tr("- Herramientas ejecutadas: ", "- Tools executed: ") + str(len(nb.get("steps") or [])))
        out.append(tr("- Valores verificados: ", "- Verified values: ") + str(nb.get("verified_count", 0)))
        out.append(tr("- Latencia total: ", "- Total latency: ") + f"{nb.get('latency_ms', 0)} ms")
        out.append("")
        out += [tr("## Consulta", "## Request"), "", nb.get("prompt") or _unrecorded(), ""]
        out += [tr("## Respuesta verificada", "## Verified answer"), "", nb.get("answer") or _unrecorded(), ""]
        steps = nb.get("steps") or []
        if steps:
            out += [
                tr("## Pasos ejecutados", "## Executed steps"),
                "",
                tr("| # | Herramienta | Detalle | Estado | Tiempo |", "| # | Tool | Detail | Status | Time |"),
                "|---|---|---|---|---|",
            ]
            for idx, step in enumerate(steps, 1):
                dur = f"{step['duration_ms']} ms" if isinstance(step.get("duration_ms"), (int, float)) else "—"
                detail = str(step.get("detail") or "—").replace("|", "/").replace("\n", " ")
                out.append(f"| {idx} | `{step.get('tool', '')}` | {detail} | {step.get('status', '')} | {dur} |")
            out.append("")
        evidence = nb.get("evidence") or []
        if evidence:
            out += [tr("## Evidencia registrada", "## Recorded evidence"), ""]
            for ev in evidence:
                header = f"### {ev.get('tool', '')}"
                if ev.get("label"):
                    header += f" — {ev['label']}"
                out.append(header)
                out.append("")
                out.append(f"- {tr('Clase epistémica', 'Epistemic class')}: {ev.get('epistemic_class') or '—'}")
                out.append(f"- {tr('Fuente', 'Source')}: {ev.get('source') or 'MolDesign'}")
                for k, v in (ev.get("values") or {}).items():
                    out.append(f"- {k}: {v}")
                if ev.get("error"):
                    out.append(f"- {tr('Aviso', 'Note')}: {ev['error']}")
                out.append("")
        refs = nb.get("references") or []
        if refs:
            out += [tr("## Referencias externas", "## External references"), ""]
            for ref in refs:
                cid = f" (PubChem CID {ref['cid']})" if ref.get("cid") else ""
                src = f" — {ref['source']}" if ref.get("source") else ""
                out.append(f"- {ref.get('name', '')}{cid}{src}")
            out.append("")
        out += [tr("## Límites y procedencia", "## Limits and provenance"), "", str(nb.get("limits") or ""), ""]
        return "\n".join(out)


def render_turn_pdf(nb: dict[str, Any]) -> bytes | None:
    """Render a chat turn notebook as a human-readable, deterministic PDF via ReportLab, or None if unavailable."""
    with using(nb.get("lang", "es")):
        try:
            import re as _re
            from reportlab.lib import colors
            from reportlab.lib.pagesizes import A4
            from reportlab.lib.styles import ParagraphStyle
            from reportlab.lib.units import mm
            from reportlab.pdfbase import pdfmetrics
            from reportlab.pdfbase.ttfonts import TTFont
            from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
            from xml.sax.saxutils import escape
        except ImportError:
            return None

        regular, bold, unicode_ok = "Helvetica", "Helvetica-Bold", False
        for normal_path, bold_path in _FONT_CANDIDATES:
            if Path(normal_path).is_file() and Path(bold_path).is_file():
                try:
                    pdfmetrics.registerFont(TTFont("MolChatSans", normal_path))
                    pdfmetrics.registerFont(TTFont("MolChatSans-Bold", bold_path))
                    regular, bold, unicode_ok = "MolChatSans", "MolChatSans-Bold", True
                    break
                except Exception:  # noqa: BLE001
                    continue

        _PDF_SYMBOLS = {
            "\ufe0f": "",
            "\ufe0e": "",
            "⚠": "[!]",
            "❓": "[?]",
            "✅": "[OK]",
            "✔": "[OK]",
            "❌": "[X]",
            "⁺": "+",
            "⁻": "-",
        }

        def clean_text(value: Any) -> str:
            shown = "" if value is None else str(value)
            for char, replacement in _PDF_SYMBOLS.items():
                shown = shown.replace(char, replacement)
            if not unicode_ok:
                for char, replacement in _TRANSLIT.items():
                    shown = shown.replace(char, replacement)
            return escape(shown)

        def rich_text(value: Any) -> str:
            """Convert inline markdown (**`code`**, **bold**, *italic*, `code`) to safe ReportLab XML.

            Applies bold/italic ONLY outside ``<font>`` code spans so nested markup such as
            ``**`codigo`**`` or `` `a*b` *c* `` never produces crossed XML tags.
            """
            escaped = clean_text(value)
            # Tokenize **`code`** and `code` first; style only plain text segments between them.
            tokens = _re.split(r"(\*\*`[^`\n]+`\*\*|`[^`\n]+`)", escaped)
            out_parts: list[str] = []
            for tok in tokens:
                if not tok:
                    continue
                if len(tok) > 6 and tok.startswith("**`") and tok.endswith("`**"):
                    out_parts.append(f'<b><font name="Courier" size="8" color="#334155">{tok[3:-3]}</font></b>')
                elif len(tok) >= 2 and tok.startswith("`") and tok.endswith("`"):
                    out_parts.append(f'<font name="Courier" size="8" color="#334155">{tok[1:-1]}</font>')
                else:
                    seg = _re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", tok)
                    seg = _re.sub(r"__([^_]+)__", r"<b>\1</b>", seg)
                    seg = _re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"<i>\1</i>", seg)
                    out_parts.append(seg)
            return "".join(out_parts)

        def safe_para(value: Any, style: ParagraphStyle, *, is_rich: bool = True, prefix: str = "") -> Paragraph:
            """Build a ReportLab Paragraph that never aborts a turn on exotic inline markup."""
            raw_str = "" if value is None else str(value)
            if is_rich:
                try:
                    return Paragraph(f"{prefix}{rich_text(raw_str)}", style)
                except Exception:  # noqa: BLE001
                    return Paragraph(f"{prefix}{clean_text(raw_str)}", style)
            return Paragraph(f"{prefix}{clean_text(raw_str)}", style)

        ink = colors.HexColor("#0F172A")
        muted = colors.HexColor("#475569")
        accent = colors.HexColor("#4338CA")
        header_bg = colors.HexColor("#1E293B")
        zebra_bg = colors.HexColor("#F8FAFC")
        callout_bg = colors.HexColor("#F1F5F9")
        border_col = colors.HexColor("#CBD5E1")

        page_w = A4[0] - 32 * mm  # 16 mm left + 16 mm right margins (~178 mm)

        body = ParagraphStyle("body", fontName=regular, fontSize=9.2, leading=13.2, textColor=ink, spaceAfter=3.5)
        bullet_style = ParagraphStyle("bullet", parent=body, leftIndent=12, firstLineIndent=-8, spaceAfter=2.5)
        callout_style = ParagraphStyle("callout", parent=body, fontSize=8.8, leading=12.4, textColor=colors.HexColor("#1E293B"), spaceAfter=2)
        small = ParagraphStyle("small", parent=body, fontSize=8, leading=10.8, textColor=muted, spaceAfter=2)
        cell_style = ParagraphStyle("cell", fontName=regular, fontSize=7.4, leading=9.8, textColor=ink)
        cell_break = ParagraphStyle("cell_break", parent=cell_style, wordWrap="CJK")
        cell_bold = ParagraphStyle("cell_bold", parent=cell_style, fontName=bold, textColor=colors.white)
        h1 = ParagraphStyle("h1", parent=body, fontName=bold, fontSize=16.5, leading=21, textColor=ink, spaceAfter=2)
        h2 = ParagraphStyle("h2", parent=body, fontName=bold, fontSize=11.5, leading=15, textColor=accent,
                            spaceBefore=11, spaceAfter=4, keepWithNext=True)
        h3 = ParagraphStyle("h3", parent=body, fontName=bold, fontSize=10, leading=13.5, textColor=ink,
                            spaceBefore=8, spaceAfter=3, keepWithNext=True)

        def cell_para(val: Any, normal_st: ParagraphStyle, break_st: ParagraphStyle, *, is_rich: bool = False) -> Paragraph:
            raw_str = "" if val is None else str(val)
            has_long_token = any(len(tok) >= 22 for tok in raw_str.split())
            st = break_st if has_long_token else normal_st
            return safe_para(raw_str, st, is_rich=is_rich)

        def is_table_row(line: str) -> bool:
            s = line.strip()
            return len(s) >= 3 and s.startswith("|") and s.endswith("|") and s.count("|") >= 2

        def is_separator_row(cells: list[str]) -> bool:
            return bool(cells) and all(_re.fullmatch(r":?-{2,}:?", c.strip()) for c in cells)

        def split_row(line: str) -> list[str]:
            inner = line.strip().strip("|")
            return [c.strip() for c in inner.split("|")]

        def build_md_table(raw_lines: list[str]) -> Table | None:
            parsed = [split_row(ln) for ln in raw_lines]
            rows = [r for r in parsed if not is_separator_row(r)]
            if not rows:
                return None
            ncols = max(len(r) for r in rows)
            norm = [r + [""] * (ncols - len(r)) for r in rows]
            # Proportional column widths clamped so wide SMILES/labels get room and tiny columns stay compact
            weights: list[float] = []
            for col in range(ncols):
                header_len = len(norm[0][col])
                body_lens = [len(r[col]) for r in norm[1:]] or [header_len]
                # Use p90-ish length capped so one huge SMILES doesn't crush every other column
                typical = max(header_len * 0.9, min(max(body_lens), 34))
                weights.append(max(typical, 6.0))
            total_w = sum(weights) or 1.0
            col_widths = [page_w * (w / total_w) for w in weights]
            # Adjust font size slightly for very wide tables (e.g. 10-12 columns like RDKit validation)
            t_cell = cell_style if ncols <= 7 else ParagraphStyle("cell_narrow", parent=cell_style, fontSize=6.4, leading=8.4)
            t_break = cell_break if ncols <= 7 else ParagraphStyle("cell_narrow_break", parent=t_cell, wordWrap="CJK")
            t_head = cell_bold if ncols <= 7 else ParagraphStyle("head_narrow", parent=cell_bold, fontSize=6.4, leading=8.4)
            data = [[safe_para(c, t_head, is_rich=True) for c in norm[0]]]
            for r in norm[1:]:
                data.append([cell_para(c, t_cell, t_break, is_rich=True) for c in r])
            tbl = Table(data, colWidths=col_widths, repeatRows=1)
            style_cmds: list[Any] = [
                ("BACKGROUND", (0, 0), (-1, 0), header_bg),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("GRID", (0, 0), (-1, -1), 0.35, border_col),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 3.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
            ]
            for r_idx in range(1, len(data)):
                if r_idx % 2 == 0:
                    style_cmds.append(("BACKGROUND", (0, r_idx), (-1, r_idx), zebra_bg))
            tbl.setStyle(TableStyle(style_cmds))
            return tbl

        title = tr("Cuaderno de análisis — MolChat", "Analysis notebook — MolChat")
        story: list[Any] = [Paragraph(clean_text(title), h1)]

        # Metadata banner
        meta_text = (
            f"<b>{clean_text(tr('Fecha (UTC):', 'Timestamp (UTC):'))}</b> {clean_text(nb.get('created_at') or _unrecorded())}  ·  "
            f"<b>{clean_text(tr('Herramientas:', 'Tools:'))}</b> {len(nb.get('steps') or [])}  ·  "
            f"<b>{clean_text(tr('Valores verificados:', 'Verified values:'))}</b> {nb.get('verified_count', 0)}  ·  "
            f"<b>{clean_text(tr('Tiempo:', 'Time:'))}</b> {round(nb.get('latency_ms', 0) / 1000, 1)} s"
        )
        meta_box = Table([[Paragraph(meta_text, small)]], colWidths=[page_w])
        meta_box.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), callout_bg),
            ("BOX", (0, 0), (-1, -1), 0.5, border_col),
            ("LEFTPADDING", (0, 0), (-1, -1), 8),
            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]))
        story += [Spacer(1, 3), meta_box]

        # Prompt callout with left accent bar
        story.append(Paragraph(clean_text(tr("Consulta", "Request")), h2))
        prompt_paras = [safe_para(p.strip(), callout_style, is_rich=True)
                        for p in str(nb.get("prompt") or _unrecorded()).splitlines() if p.strip()]
        if prompt_paras:
            prompt_box = Table([[prompt_paras]], colWidths=[page_w])
            prompt_box.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, -1), callout_bg),
                ("LINEBEFORE", (0, 0), (0, -1), 2.5, accent),
                ("LEFTPADDING", (0, 0), (-1, -1), 9),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]))
            story.append(prompt_box)

        # Verified answer with real Markdown table, heading, and list rendering
        story.append(Paragraph(clean_text(tr("Respuesta verificada", "Verified answer")), h2))
        answer_lines = str(nb.get("answer") or _unrecorded()).splitlines()
        idx = 0
        while idx < len(answer_lines):
            raw = answer_lines[idx]
            line = raw.strip()
            if not line:
                story.append(Spacer(1, 3))
                idx += 1
                continue
            # Collect contiguous Markdown table block
            if is_table_row(line):
                tbl_lines: list[str] = []
                while idx < len(answer_lines) and is_table_row(answer_lines[idx]):
                    tbl_lines.append(answer_lines[idx])
                    idx += 1
                tbl = build_md_table(tbl_lines)
                if tbl is not None:
                    story += [Spacer(1, 3), tbl, Spacer(1, 5)]
                continue
            if line in ("---", "***", "___"):
                story.append(HRFlowable(width="100%", thickness=0.5, color=border_col, spaceBefore=5, spaceAfter=5))
            elif line.startswith("### "):
                story.append(safe_para(line[4:].strip(), h3))
            elif line.startswith("## "):
                story.append(safe_para(line[3:].strip(), h3))
            elif line.startswith("# "):
                story.append(safe_para(line[2:].strip(), h3))
            elif line.startswith("> "):
                story.append(safe_para(line[2:].strip(), callout_style))
            elif _re.fullmatch(r"\*\*[^*]{3,140}\*\*", line) or _re.match(r"^\d+\)\s+\S", line):
                # Standalone bold section header or numbered major heading ("1) Tu laboratorio...")
                story.append(safe_para(line.strip("*").strip(), h3))
            elif line.startswith(("- ", "• ", "* ")):
                story.append(safe_para(line[2:].strip(), bullet_style, prefix="• "))
            elif _re.match(r"^\d+\.\s+\S", line):
                story.append(safe_para(line, bullet_style))
            else:
                story.append(safe_para(line, body))
            idx += 1

        # Executed steps table
        steps = nb.get("steps") or []
        if steps:
            story.append(HRFlowable(width="100%", thickness=0.5, color=border_col, spaceBefore=8, spaceAfter=2))
            story.append(Paragraph(clean_text(tr("Pasos ejecutados", "Executed steps")), h2))
            head = ["#", tr("Herramienta", "Tool"), tr("Detalle", "Detail"), tr("Estado", "Status"), tr("Tiempo", "Time")]
            data = [[Paragraph(clean_text(h), cell_bold) for h in head]]
            for s_idx, step in enumerate(steps, 1):
                dur = f"{step['duration_ms']} ms" if isinstance(step.get("duration_ms"), (int, float)) else "—"
                data.append([
                    cell_para(s_idx, cell_style, cell_break),
                    cell_para(step.get("tool", ""), cell_style, cell_break),
                    cell_para(step.get("detail") or "—", cell_style, cell_break),
                    cell_para(step.get("status", ""), cell_style, cell_break),
                    cell_para(dur, cell_style, cell_break),
                ])
            step_tbl = Table(data, colWidths=[8 * mm, 44 * mm, 74 * mm, 30 * mm, 22 * mm], repeatRows=1)
            step_style: list[Any] = [
                ("BACKGROUND", (0, 0), (-1, 0), header_bg),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("GRID", (0, 0), (-1, -1), 0.35, border_col),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 3.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
            ]
            for r_idx in range(1, len(data)):
                if r_idx % 2 == 0:
                    step_style.append(("BACKGROUND", (0, r_idx), (-1, r_idx), zebra_bg))
            step_tbl.setStyle(TableStyle(step_style))
            story.append(step_tbl)

        # Recorded evidence
        evidence = nb.get("evidence") or []
        if evidence:
            story.append(Paragraph(clean_text(tr("Evidencia registrada", "Recorded evidence")), h2))
            ev_head = [tr("Herramienta", "Tool"), tr("Clase", "Class"), tr("Fuente", "Source"), tr("Valores clave", "Key values")]
            ev_data = [[Paragraph(clean_text(h), cell_bold) for h in ev_head]]
            for ev in evidence:
                tool_lbl = f"{ev.get('tool', '')}\n{ev.get('label', '')}" if ev.get("label") else str(ev.get("tool", ""))
                vals = [f"{k}: {v}" for k, v in (ev.get("values") or {}).items()]
                if ev.get("error"):
                    vals.append(f"{tr('Aviso', 'Note')}: {ev['error']}")
                ev_data.append([
                    cell_para(tool_lbl, cell_style, cell_break),
                    cell_para(ev.get("epistemic_class") or "—", cell_style, cell_break),
                    cell_para(ev.get("source") or "MolDesign", cell_style, cell_break),
                    cell_para(" · ".join(vals) if vals else "—", cell_style, cell_break),
                ])
            ev_tbl = Table(ev_data, colWidths=[42 * mm, 24 * mm, 44 * mm, 68 * mm], repeatRows=1)
            ev_style: list[Any] = [
                ("BACKGROUND", (0, 0), (-1, 0), header_bg),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("GRID", (0, 0), (-1, -1), 0.35, border_col),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 3.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
            ]
            for r_idx in range(1, len(ev_data)):
                if r_idx % 2 == 0:
                    ev_style.append(("BACKGROUND", (0, r_idx), (-1, r_idx), zebra_bg))
            ev_tbl.setStyle(TableStyle(ev_style))
            story.append(ev_tbl)

        refs = nb.get("references") or []
        if refs:
            story.append(Paragraph(clean_text(tr("Referencias externas", "External references")), h2))
            for ref in refs:
                cid = f" (PubChem CID {ref['cid']})" if ref.get("cid") else ""
                story.append(Paragraph(clean_text(f"• {ref.get('name', '')}{cid} {ref.get('source', '')}".strip()), bullet_style))

        story += [
            Paragraph(clean_text(tr("Límites y procedencia", "Limits and provenance")), h2),
            Paragraph(clean_text(nb.get("limits") or ""), small),
        ]

        footer_label = tr("MolChat · Evidencia computacional — Página ", "MolChat · Computational evidence — Page ")

        def draw_footer(canvas_obj: Any, doc: Any) -> None:
            canvas_obj.saveState()
            canvas_obj.setFont(regular, 7.5)
            canvas_obj.setFillColor(muted)
            canvas_obj.drawRightString(A4[0] - 16 * mm, 10 * mm, f"{footer_label}{doc.page}")
            canvas_obj.restoreState()

        buffer = io.BytesIO()
        document = SimpleDocTemplate(
            buffer, pagesize=A4, leftMargin=16 * mm, rightMargin=16 * mm,
            topMargin=16 * mm, bottomMargin=18 * mm, title=title, author="MolChat", invariant=1,
        )
        document.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer)
        return buffer.getvalue()

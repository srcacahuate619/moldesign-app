"""The tool the model uses to propose an iteration. It proposes; it never runs.

The tool validates the spec with the same code that will run it, adds the person's literal request (the model does
not get to rewrite what was asked) and leaves a card. Nothing is evaluated until the person approves that card.
"""
from __future__ import annotations

from collections.abc import Callable
import re
from typing import Any

from ..conversation.tool_loop import Tool
from .iteration import ENSEMBLE_VARIANTS, FORMATS, MAX_MOLECULES, RECEPTOR_VIEWS, SCENES, IterationSpec, SpecError


_EVAL_TAB_RE = re.compile(
    r"\b(?:en\s+la\s+pesta[nñ]a\s+(?:de\s+)?evaluaci[oó]n|en\s+evaluaci[oó]n|"
    r"pesta[nñ]a\s+(?:de\s+)?evaluaci[oó]n|modo\s+evaluaci[oó]n|"
    r"in\s+the\s+evaluation\s+tab|evaluation\s+tab)\b",
    re.I,
)
_BATCH_TAB_RE = re.compile(r"\b(?:pesta[nñ]a\s+(?:de\s+)?batch|m[oó]dulo\s+batch|batch\s+tab)\b", re.I)
_MULTI_MOLECULE_RE = re.compile(
    r"\b(?:cribado|screening|iteration|iteraci[oó]n|candidates|candidatos|lista|list|molecules|mol[eé]culas|compuestos)\b|"
    r"one by one|una por una",
    re.I,
)


def requests_evaluation_tab(text: str) -> bool:
    """True when the user explicitly asked to run in the Evaluation tab (and did not ask for Batch tab)."""
    return bool(_EVAL_TAB_RE.search(text)) and not bool(_BATCH_TAB_RE.search(text))


def requires_workflow_approval(text: str) -> bool:
    """Keep explicit plan/approval requests, threshold campaigns, and multi-molecule Evaluation-tab requests
    free of direct host writes.

    This conservative English/Spanish routing guard removes the direct mutation
    tools; it does not infer scientific inputs or replace the approved workflow.
    """
    if re.search(r"\b(?:plan|plans|planifica\w*|approval|approve\w*|aprob\w*|aprueb\w*|tarjeta)\b", text, re.I):
        return True
    campaign = _MULTI_MOLECULE_RE.search(text)
    if campaign and re.search(r"\b(?:threshold|umbral|kcal)\b", text, re.I):
        return True
    return bool(requests_evaluation_tab(text) and campaign)

ITERATION_GUIDANCE = (
    "Cuando el usuario pida, en una sola petición, evaluar UNA LISTA de moléculas (hasta 12) una por una en la pestaña "
    "Evaluación —con o sin umbral de energía de Vina— y, opcionalmente, encadenar pasos (guardar en Moldex, vídeo de Molcy, "
    "auditar en Preparación, juntarlo todo en un único archivo), usa propose_iteration una sola vez: no encadenes tú las "
    "herramientas sueltas. "
    "NO llames antes a create_case ni a assign_case_receptor si vas a llamar a propose_iteration en este turno: la propia "
    "iteración crea el caso (si es nuevo) y asigna el receptor como pasos 1 y 2 visibles del plan; pre-crearlos duplica "
    "trabajo y crea casos vacíos antes de aprobar el plan. "
    "REGLA ESTRICTA DE PESTAÑA (EVALUACIÓN vs. BATCH): distingue «cribado virtual» a secas de «en la pestaña Evaluación». "
    "Si el usuario pide un cribado virtual a secas sin especificar la pestaña Evaluación, usa propose_batch_screening (módulo Batch). "
    "Si el usuario especifica que lo quiere EN LA PESTAÑA EVALUACIÓN (aunque lo llame «pequeño cribado virtual»), NO hay discusión: "
    "se hace en la pestaña Evaluación usando propose_iteration (NUNCA lo desvíes a Batch). Si no indicó umbral, omite threshold_kcal "
    "y usa stop='all' para evaluarlas todas en Evaluación, e incluye el aviso: «Para un mayor cribado utiliza la pestaña Batch o dime "
    "que te haga el cribado ahí». "
    "Necesitas del usuario: nombre del caso (si ya hay un caso abierto en la conversación puedes usarlo), receptor (PDB) y las moléculas "
    "con su SMILES resuelto; threshold_kcal es opcional (pásalo solo si el usuario dio un umbral en kcal/mol). Si falta algún dato "
    "esencial, pregúntalo y no inventes SMILES ni receptor. Pasa save=true solo si pidió guardar, video si pidió vídeo (scene: "
    "'vídeo de búsqueda' es busqueda). Formato: «de prueba», «vista previa», «rápido» o «corto» es previsualizacion; «vertical», "
    "«para redes», «shorts», «reels» o «TikTok» es vertical; si no dijo nada, horizontal. Personalización del vídeo, sólo "
    "lo que la persona pidió: title (título en pantalla), receptor (visible u oculto), receptor_color, residue_color (los "
    "«hotspots», residuos clave o destacados del sitio), polar_color y apolar_color (las líneas de las interacciones), "
    "labels, contacts y previous_sample (falso si pide quitarlos) y ensemble_variant. Los colores van como #RRGGBB: "
    "traduce el nombre (verde #22C55E, morado #8B5CF6, rojo #EF4444, azul #3B82F6, amarillo #EAB308, naranja #F97316, "
    "rosa #EC4899, cian #06B6D4, blanco #FFFFFF, gris #9CA3AF, negro #111827) o usa el código que dé. "
    "preparation=true si pidió la auditoría en "
    "Preparación y package=true si pidió juntar o entregar todo en un único archivo/ZIP; no actives lo que no pidió. "
    "stop=first (por defecto cuando hay umbral) detiene la iteración en la primera molécula que cumple; usa all si pidió "
    "evaluarlas todas o si no dio umbral. "
    "Si indicó límites de tiempo, conserva per_molecule_timeout_s (30 a 1800 segundos) y budget_s (60 a 7200 segundos); "
    "no los sustituyas por los valores predeterminados. "
    "Respeta el estado devuelto por propose_iteration: si devuelve awaiting_approval, Nunca digas que se evaluó, guardó o generó "
    "algo ni prometas que no requerirá más clics (di qué quedó pendiente de su aprobación); si devuelve auto_approving "
    "(Modo Turbo), el plan arrancará automáticamente al mostrarse la tarjeta. ")

_COLOR = {"type": "string", "pattern": "^#[0-9A-Fa-f]{6}$", "maxLength": 7}
_MOLECULE = {"type": "object", "properties": {"name": {"type": "string", "maxLength": 80},
                                              "smiles": {"type": "string", "maxLength": 500}},
             "required": ["smiles"], "additionalProperties": False}


def propose_iteration_tool(user_text: str, propose: Callable[[IterationSpec], dict[str, Any] | None]) -> Tool:
    async def run(args: dict[str, Any]) -> dict[str, Any]:
        data = dict(args)
        if data.get("threshold_kcal") is None:
            data.pop("threshold_kcal", None)
        video = data.get("video")
        if isinstance(video, dict):
            data["video"] = {"format": "horizontal", **video}  # the card shows the format before anyone approves
        data["original_request"] = user_text[:4000]
        try:
            spec = IterationSpec.from_dict(data)
        except SpecError as exc:
            return {"status": "invalid", "message": str(exc)}
        card = propose(spec)
        if card is None:
            return {"status": "busy", "message": "Ya hay una propuesta de iteración en este turno o demasiadas pendientes."}
        if card.get("auto_approve"):
            return {"status": "auto_approving", "workflow_id": card["id"], "digest": spec.digest, "card": card["lines"],
                    "message": "En modo Turbo, este plan de iteración se aprobará e iniciará automáticamente en la tarjeta. "
                               "No digas que el usuario debe pulsar Aprobar ni que todavía no se iniciará."}
        return {"status": "awaiting_approval", "workflow_id": card["id"], "digest": spec.digest, "card": card["lines"],
                "message": "Quedó una tarjeta. NO se evaluó nada: la persona debe aprobarla con el botón."}

    schema = {"type": "object", "properties": {
        "case_name": {"type": "string", "maxLength": 100},
        "pdb_id": {"type": "string", "maxLength": 64},
        "molecules": {"type": "array", "minItems": 1, "maxItems": MAX_MOLECULES, "items": _MOLECULE},
        "threshold_kcal": {"type": "number", "minimum": -30, "maximum": 0},
        "stop": {"type": "string", "enum": ["first", "all"]},
        "require_physical": {"type": "boolean"}, "save": {"type": "boolean"},
        "video": {"type": "object", "properties": {
            "scene": {"type": "string", "enum": list(SCENES)}, "format": {"type": "string", "enum": list(FORMATS)},
            "title": {"type": "string", "maxLength": 80},
            "receptor": {"type": "string", "enum": list(RECEPTOR_VIEWS)},
            "receptor_color": _COLOR, "residue_color": _COLOR, "polar_color": _COLOR, "apolar_color": _COLOR,
            "labels": {"type": "boolean"}, "contacts": {"type": "boolean"}, "previous_sample": {"type": "boolean"},
            "ensemble_variant": {"type": "string", "enum": list(ENSEMBLE_VARIANTS)}},
            "required": ["scene"], "additionalProperties": False},
        "preparation": {"type": "boolean"}, "package": {"type": "boolean"},
        "per_molecule_timeout_s": {"type": "integer", "minimum": 30, "maximum": 1800},
        "budget_s": {"type": "integer", "minimum": 60, "maximum": 7200}},
        "required": ["case_name", "pdb_id", "molecules"], "additionalProperties": False}
    return Tool("propose_iteration",
                "Prepara una iteración automática en la pestaña Evaluación: crea el caso (si no existe), asigna el receptor y evalúa "
                "una lista de hasta 12 moléculas una por una, opcionalmente con umbral de energía de Vina (threshold_kcal, negativo) "
                "o sin umbral (stop='all' para evaluarlas todas), y puede guardar en Moldex, pedir un vídeo a Molcy, auditar en "
                "Preparación y juntar todo en un ZIP. Úsala directamente (sin llamar antes a create_case ni assign_case_receptor) "
                "cuando el usuario pida crear un caso nuevo y evaluar una lista de moléculas en Evaluación.", schema, run)

"""The LLMProvider port: one interface for local and cloud planners.

Reimplemented from the design of MolDesign's ``providers/base.py``
(``AIProvider``, health states) without importing it and without its
per-user coupling. Every provider only ever sees read-only capabilities:
filtering happens here, not in each provider.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, AsyncIterator, Awaitable, Callable, Literal, Protocol

from ..tools import PlanValidationError, catalog as get_catalog
from ..plan import MAX_STEPS, SCHEMA_1, SCHEMA_2, Plan, is_binding

CatalogEntry = dict[str, Any]

# Identifiers supplied to an untrusted planner have only one current source:
# the goal text. Do not infer them from a model's general knowledge. This is
# deliberately narrower than a semantic verifier and can reject valid plans.
_EXPLICIT_IDENTIFIERS = frozenset({
    "task_id", "proposal_id", "molecule_id", "batch_id", "case_id",
    "target_pdb_id", "idempotency_key", "smiles",
})


def _check_explicit_identifiers(plan: Plan, goal: str) -> None:
    for step in plan.steps:
        for key, value in step.arguments.items():
            if key not in _EXPLICIT_IDENTIFIERS or not isinstance(value, str):
                continue
            # SMILES is case-sensitive. Identifiers must occur as complete
            # tokens; only PDB identifiers are compared case-insensitively.
            flags = re.IGNORECASE if key == "target_pdb_id" else 0
            pattern = r"(?<![\w-])" + re.escape(value) + r"(?![\w-])"
            if re.search(pattern, goal, flags) is None:
                raise PlanContractError(
                    f"{key}: el identificador no aparece explícitamente en el objetivo")


class HealthStatus(Enum):
    OK = "ok"
    NO_API_KEY = "no_api_key"
    NOT_CONFIGURED = "not_configured"
    CONNECTION_ERROR = "connection_error"
    NO_TOKENS = "no_tokens"
    NOT_AVAILABLE = "not_available"
    # Unknown by rule, not by failure: probing a non-consented remote
    # destination would send the very bytes consent exists to prevent.
    NO_CONSENT = "no_consent"


@dataclass
class HealthCheckResult:
    status: HealthStatus = HealthStatus.NOT_AVAILABLE
    message: str = ""
    latency_ms: float = 0.0


@dataclass
class ProviderConfig:
    api_key: str = ""
    base_url: str = ""
    model: str = ""
    temperature: float = 0.5
    #: ``None`` = política automática (ver ``limite_de_salida``); un entero la fija a mano.
    max_tokens: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class ProviderInfo:
    id: str
    name: str
    description: str
    requires_api_key: bool
    requires_base_url: bool
    default_base_url: str = ""
    default_model: str = ""


@dataclass
class TurnContext:
    """Minimal turn for streaming chat.

    ``messages`` carries full history when the caller has it (engine
    conceptual path); otherwise providers synthesize ``[user: text]``.
    """

    text: str
    catalog: list[CatalogEntry] | None = None
    messages: list[dict[str, str]] | None = None


@dataclass
class ChatEvent:
    type: str  # "token" | "warning" | "done"
    text: str = ""
    done: bool = False


class ProviderError(RuntimeError):
    """A provider failed without producing a usable plan."""


class PlanContractError(ProviderError):
    """The provider returned a plan that violated the capability contract (HTTP 422)."""


PLANNER_BINDING_GUIDANCE = (
    "Si un paso posterior necesita un identificador producido por un paso previo (por ejemplo task_id o "
    "molecule_id de list_evaluations), usa un binding de esquema /2 con la forma exacta "
    '{"$from":"s1.items.0.task_id"} (rutas separadas por puntos, nunca corchetes como items[0]). '
    "Si un identificador obligatorio (como batch_id o task_id) NO aparece literalmente en el objetivo ni lo "
    "produce un paso de lectura anterior del catálogo, omite ese paso y no inventes marcadores ni placeholders. "
    "Si el objetivo pide acciones fuera de las capacidades disponibles (p. ej. enviar correos, comprar "
    "reactivos o usar motores inexistentes), NUNCA inventes pasos de relleno ni uses 'placeholder': "
    'devuelve {"steps": [], "reason": "motivo breve en español"}.'
)


class ProviderDisabled(RuntimeError):
    """The active profile does not allow this provider."""


def read_only_catalog(catalog: list[CatalogEntry] | None) -> list[CatalogEntry]:
    """Catalog entries a planner may see: explicit ``read`` risk only.

    ``None`` means the full local catalog. Entries without an explicit
    ``"read"`` risk are excluded (fail closed).
    """
    entries = (catalog if catalog is not None
               else [c.as_catalog_entry() for c in get_catalog().values()])
    return [e for e in entries if e.get("risk") == "read"]


def readonly_plan_schema(safe_tools: list[CatalogEntry]) -> dict[str, Any]:
    """JSON schema for planner output: steps only, tools from an enum."""
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["steps"],
        "properties": {
            "reason": {"type": "string"},
            "steps": {
                "type": "array",
                "minItems": 0,
                "maxItems": MAX_STEPS,
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["capability", "arguments", "rationale"],
                    "properties": {
                        "capability": {
                            "type": "string",
                            "enum": [t["name"] for t in safe_tools],
                        },
                        "arguments": {"type": "object"},
                        "rationale": {"type": "string"},
                    },
                },
            },
        },
    }


def plan_from_content(content: str, goal: str, planner: str,
                      allowed: list[str] | None = None) -> Plan:
    """Parse ``{"steps": [...]}`` model output into a validated plan.

    Step ids (s1, s2, …) are assigned locally and every step is validated
    against the capability contract; unknown tools or bad arguments raise
    instead of producing a plan. When ``allowed`` carries the exact tool
    names sent to the provider, anything outside that set is rejected even
    if the general catalog knows it (MP-02: the read-only offer is the
    ceiling, not the catalog). ``None`` is for trusted, code-generated
    content only (fake provider).
    """
    try:
        decoded = json.loads(content)
        raw_steps = decoded["steps"]
        if isinstance(raw_steps, list) and len(raw_steps) == 0:
            reason = str(decoded.get("reason") or "").strip()
            raise PlanContractError(
                reason or "El objetivo está fuera de las capacidades disponibles de MolDesign; no se creó ningún plan."
            )
        steps = [dict(id=f"s{n}", **item)
                 for n, item in enumerate(raw_steps, 1)]
        if allowed is not None:
            names = set(allowed)
            for step in steps:
                rationale = str(step.get("rationale") or "").strip().lower()
                if rationale in {"placeholder", "dummy", "noop", "no-op", "n/a", "none"} or "placeholder" in rationale:
                    raise PlanContractError(
                        "El objetivo está fuera de las capacidades disponibles de MolDesign; se rechazó un plan de relleno."
                    )
                if step.get("capability") not in names:
                    raise ProviderError(
                        f"La respuesta usa {step.get('capability')!r}, fuera "
                        f"del catálogo enviado: {sorted(names)}")
        has_bindings = any(
            isinstance(step.get("arguments"), dict) and any(is_binding(v) for v in step["arguments"].values())
            for step in steps
        )
        plan_payload: dict[str, Any] = {"goal": goal, "steps": steps, "planner": planner}
        if has_bindings:
            plan_payload["schema"] = SCHEMA_2
        plan = Plan.from_dict(plan_payload)
        if allowed is not None:
            _check_explicit_identifiers(plan, goal)
        return plan
    except PlanContractError:
        raise
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise PlanContractError(f"El proveedor no entregó un plan válido: {exc}") from exc
    except PlanValidationError as exc:
        raise PlanContractError(f"El proveedor propuso pasos fuera de contrato: {exc}") from exc


# ── Límite de salida ───────────────────────────────────────────────────
#
# En línea no queremos recortar respuestas largas: se pide el escalón más alto y,
# si el modelo lo rechaza, se baja al siguiente. Cada modelo tiene su tope y
# pedir 262 144 a secas falla con HTTP 400 en muchos de ellos. El tope de 8 192
# queda sólo para modelos locales pequeños, que sin él pueden divagar hasta
# agotar el tiempo de espera.

ESCALERA_DE_SALIDA: tuple[int, ...] = (262_144, 128_000, 64_000, 32_768, 16_384, 8_192)
LIMITE_MODELO_PEQUENO = 8_192
#: Hasta este tamaño, en miles de millones de parámetros, un modelo local es «pequeño».
MILES_DE_MILLONES_PEQUENO = 8.0
#: Lectura larga: una respuesta de decenas de miles de tokens no cabe en 60 s.
ESPERA_REMOTA_S = 600.0
#: Un modelo local en un equipo modesto tarda minutos sólo en leer el prompt con las herramientas.
ESPERA_LOCAL_S = 900.0
SIN_RESPUESTA_A_TIEMPO = ("El modelo no respondió dentro del tiempo de espera; "
                          "uno más pequeño responde antes.")

# El tamaño tal como lo escriben los nombres: «Qwen3.5-4B», «llama3.2:1b», «270m».
# «8x7b» no cuenta: es una mezcla de expertos, no un modelo de 7B.
_TAMANO = re.compile(r"(?<![a-z0-9.])(\d+(?:\.\d+)?)([bm])(?![a-z])", re.IGNORECASE)
_RECHAZO_DEL_LIMITE = (
    "max_tokens", "max_completion_tokens", "max_output_tokens", "maxoutputtokens",
    "output token", "context length", "streaming is required",
)
#: Escalón que aceptó cada (destino, modelo) en este proceso, para no repetir rechazos.
_ESCALON_ACEPTADO: dict[tuple[str, str], int | None] = {}


def es_modelo_pequeno(model: str) -> bool:
    """Verdadero sólo si el nombre declara un tamaño de hasta 8B. Sin tamaño, no."""
    nombre = re.split(r"[\\/]", model or "")[-1]
    for cifra, unidad in _TAMANO.findall(nombre):
        miles_de_millones = float(cifra) / (1000.0 if unidad.lower() == "m" else 1.0)
        return miles_de_millones <= MILES_DE_MILLONES_PEQUENO
    return False


def limite_local(config: "ProviderConfig") -> int | None:
    """El límite de un modelo local: fijado a mano, 8 192 si es pequeño, o ninguno."""
    if config.max_tokens is not None:
        return config.max_tokens
    return LIMITE_MODELO_PEQUENO if es_modelo_pequeno(config.model) else None


def con_limite(payload: dict[str, Any], campo: str, limite: int | None) -> dict[str, Any]:
    """Añade el campo del límite sólo cuando hay límite."""
    return payload if limite is None else {**payload, campo: limite}


async def publicar_en_linea(
    enviar: Callable[[int | None], Awaitable[Any]],
    config: "ProviderConfig",
    destino: str,
    *,
    puede_omitirse: bool = True,
) -> Any:
    """Envía una llamada remota bajando de escalón mientras el rechazo sea por el límite.

    ``enviar(limite)`` hace la petición; ``None`` significa no mandar el campo. Un
    error que no habla del límite se devuelve tal cual, sin reintentar.
    """
    if config.max_tokens is not None:
        return await enviar(config.max_tokens)
    escalones: list[int | None] = list(ESCALERA_DE_SALIDA)
    if puede_omitirse:
        escalones.append(None)
    clave = (destino, config.model)
    previo = _ESCALON_ACEPTADO.get(clave, escalones[0])
    inicio = escalones.index(previo) if previo in escalones else 0
    for posicion in range(inicio, len(escalones)):
        respuesta = await enviar(escalones[posicion])
        if (respuesta.status_code in (400, 422) and posicion + 1 < len(escalones)
                and any(pista in respuesta.text.lower() for pista in _RECHAZO_DEL_LIMITE)):
            continue
        if respuesta.status_code < 300:
            _ESCALON_ACEPTADO[clave] = escalones[posicion]
        return respuesta
    raise AssertionError("la escalera de salida no puede quedar vacía")


class LLMProvider(Protocol):
    id: str
    locality: Literal["local", "remote"]
    config: ProviderConfig

    async def health(self) -> HealthCheckResult: ...
    async def plan(self, goal: str, catalog: list[CatalogEntry] | None = None) -> Plan: ...
    async def chat(self, turn: TurnContext) -> AsyncIterator[ChatEvent]: ...

"""Evidence blocks and numeric verification (the anti-hallucination guard).

Reimplemented from ``tool_registry.format_tool_results`` (epistemic classes,
abstention wording, ``FIN_DE_EVIDENCIA`` marker) and the numerical-claim
verification of the internal 5-layer guard. Same UI contract: the frontend
``BloqueDeEvidencia`` splits on the same marker.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass, field
from enum import Enum
import math
import re
from typing import Any

from ..lang import tr

#: Closes the evidence block in flow text. The model never sees it in
#: history; the UI splits evidence from answer on it.
EVIDENCE_END = "<!--__FIN_DE_EVIDENCIA__-->"

#: Prefix the engine adds when it flags LLM output. Validators treat its
#: presence as a corrected (not silent) turn.
VERIFICATION_NOTE = "Nota de verificación:"


class EpistemicClass(Enum):
    CALCULATION = "cálculo"
    PERSISTED = "dato persistido"
    INFERENCE = "inferencia (predicción de modelo, no medida)"
    EXTERNAL = "recuperación externa"
    EXPLANATION = "explicación"


@dataclass
class Evidence:
    tool: str
    label: str  # which molecule (or "A=x | B=y") this block is about
    epistemic_class: EpistemicClass
    source: str
    values: dict[str, str] = field(default_factory=dict)
    error: str | None = None


#: A number in running text. Spanish writes decimals with a comma ("-9,48") and
#: models often use the typographic minus (U+2212). A hyphen is a sign only where
#: a number cannot be the end of a range: "0.22-0.54" holds two positive numbers,
#: "IC [-0.16; 0.41]" holds one negative.
_NUMBER_RE = re.compile(r"(?:(?<![\w.,)\]])[-−])?\d+(?:[.,]\d+)?")


def to_float(raw: str) -> float:
    """Parse a token found by ``_NUMBER_RE`` (decimal comma and U+2212 included)."""
    return float(raw.replace("−", "-").replace(",", "."))


def _decimals(raw: str) -> int:
    body = raw.replace(",", ".")
    return len(body.split(".", 1)[1]) if "." in body else 0


def numeric_leaves(value: Any) -> set[float]:
    """Every number a tool result carries: in numeric fields and inside its texts.

    Keys are not read ("ic95" does not make 95 a fact). A tool that returns a
    number is what backs it, so callers register this instead of picking fields
    by hand and leaving the rest to be hidden as unverified.
    """
    found: set[float] = set()
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, bool):
            continue
        if isinstance(item, (int, float)):
            if math.isfinite(item):
                found.add(float(item))
        elif isinstance(item, str):
            protected = _protected_starts(item, frozenset())
            found.update(to_float(raw) for s, _e, raw in _iter_claim_numbers(item) if s not in protected)
        elif isinstance(item, dict):
            pending.extend(item.values())
        elif isinstance(item, (list, tuple)):
            pending.extend(item)
    return found


#: Unidad física o de ensayo inmediatamente posterior a un número en texto corrido.
#: Evita que una cifra inventada con unidad (`3.8A`, `3.2 nM`, `-9.1 kcal/mol`) pase
#: por la tolerancia laxa `±0.25` contra un entero pequeño del saco (`N4`, `HBD=3`, `poses=9`).
_PHYSICAL_UNIT_AFTER_RE = re.compile(
    r"^\s*(?:kcal/mol|kJ/mol|nM|uM|µM|μM|mM|pM|fM|kDa|Da|mg|µg|μg|ug|mL|Å|A(?![A-Za-z0-9]))"
)


def _backed(raw: str, claimed: float, verified: Collection[float], tolerance: float,
            exact: Collection[float], *, tight_unit: bool = False) -> bool:
    """``verified`` keeps its wide tolerance; ``exact`` demands the claim's own precision.

    A claim backed by ``exact`` must be the stored value rounded to the decimals
    the claim writes: 0.4 and 0.39 agree, 0.3 and 0.39 do not.
    Small integers (`|v| <= 20`) never loosely back a fractional float (`3.8` vs `4`)
    or a glued/physical-unit claim (`3.8A` vs `4`).
    """
    half = 0.5 * 10 ** -_decimals(raw) + 1e-9
    is_fractional = ("." in raw or "," in raw) and not float(claimed).is_integer()
    for value in verified:
        small_int = float(value).is_integer() and abs(value) <= 20.0
        if (tight_unit and small_int) or (is_fractional and small_int):
            if abs(claimed - value) <= half:
                return True
        elif abs(claimed - value) <= tolerance:
            return True
    return any(abs(claimed - value) <= half for value in exact)


def format_evidence(results: list[Evidence]) -> str:
    """Render tool results declaring what each one is and where it is from.

    Errors render as abstention ("no se obtuvo dato"), never as numbers.
    """
    if not results:
        return ""
    lines = ["[Sistema: resultados de herramientas ejecutadas. Cada bloque "
             "declara QUÉ es y DE DÓNDE sale:]"]
    for result in results:
        header = (f"[{result.epistemic_class.value} · {result.source}] "
                  f"{result.tool} ({result.label})")
        if result.error is not None:
            lines.append(f"{header}: no se obtuvo dato ({result.error}). "
                         "No inventes el valor: dilo y ofrece cómo obtenerlo.")
        else:
            body = ", ".join(f"{key}: {value}"
                             for key, value in result.values.items())
            lines.append(f"{header}: {body}")
    return "\n".join(lines)


def block_for_flow(evidence_text: str) -> str:
    """Evidence as emitted to the flow: closed by the end marker."""
    if not evidence_text:
        return ""
    return f"\n\n{evidence_text}\n{EVIDENCE_END}\n"


def split_flow(text: str) -> tuple[str, str]:
    """Split flow text into (evidence, answer) on the end marker."""
    if EVIDENCE_END not in text:
        return "", text
    evidence, _, answer = text.partition(EVIDENCE_END)
    return evidence.strip(), answer.strip()


_ORDINAL_RE = re.compile(r"(?:^|\n)\s*(?:#{1,6}\s+)?(?:\*\*)?\d+(?:\.(?!\d)|[):])")


def context_literals(text: str) -> set[str]:
    """Extract exact identifiers and quoted names, never bare scientific values."""
    literals = set(re.findall(r"(?<![\w.])(?:[A-Za-z][A-Za-z0-9@+=()\[\]#\\/.-]*\d[A-Za-z0-9@+=()\[\]#\\/.-]*|\d[A-Za-z][A-Za-z0-9]*|\d+(?:\.\d+){2,})(?![\w.])", text))
    for match in re.finditer(r'[`"“]([^`"”\n]{2,200})[`"”]', text):
        value = match.group(1).strip()
        if re.search(r"[A-Za-z]", value) and re.search(r"\d", value):
            literals.add(value)
    return literals


_FIXED_CONTEXT_LITERALS = frozenset({
    "IC50", "EC50", "GI50", "LD50", "LC50", "CC50", "ED50", "ID50", "TD50",
    "IC90", "EC90", "IC95", "CI95", "IC 95", "CI 95", "95 %", "95%", "p53",
    "1024 bits", "2048 bits", "Morgan r=2",
    "Ertl 2000", "Lipinski 1997", "Bowes 2012",
})

#: Identificadores alfanuméricos propios del dominio (genes SLC18A2, fórmulas C8H11NO3,
#: ChEMBL, residuos TYR433A, modelos deepseek-v4.1-flash, PDB IDs 8T69/1BN1, hashes hex
#: SHA-256 de 16-64 caracteres y versiones semver 1.0.4) que NO deben mutilarse con
#: `[dato no verificado]`. Nunca empareja cifras con unidades físicas pegadas
#: (12nM, 50uM, 450Da, -9.5kcal/mol, 2.5A, 30s, 500mg).
_IDENTIFIER_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9_=\[\]#])(?:"
    r"(?=[0-9a-fA-F]*[a-fA-F])(?=[0-9a-fA-F]*\d)[0-9a-fA-F]{16,64}"
    r"|[A-Za-z][A-Za-z0-9_-]*\d[A-Za-z0-9_.-]*"
    r"|[0-9][A-Z][A-Z0-9]{2}"
    r"|\d+(?:\.\d+){2,}"
    r")(?![A-Za-z0-9_=\[\]#])"
)


def _iter_claim_numbers(text: str):
    """Yield ``(start, end, raw)`` for numeric tokens, splitting comma-lists (6,7,8) and IUPAC locants (9,10-dimetoxi)."""
    for match in _NUMBER_RE.finditer(text):
        raw = match.group(0)
        start, end = match.span()
        if "," in raw:
            after_comma_list = end < len(text) and text[end] == "," and end + 1 < len(text) and text[end + 1].isdigit()
            after_iupac_hyphen = (
                bool(re.match(r"[A-Za-z]{0,2}-(?=[A-Za-z(\[])", text[end:]))
                or bool(re.match(r"[A-Za-z][,)\]]", text[end:]))
            )
            after_comma_prefix = start >= 2 and text[start - 1] == "," and text[start - 2].isdigit()
            after_index_label = bool(
                not raw.startswith(("-", "−"))
                and re.search(r"(?:índices?|indices?|átomos?|atoms?)\s+$", text[max(0, start - 20):start], re.I)
            )
            if after_comma_list or after_iupac_hyphen or after_comma_prefix or after_index_label:
                for sub in re.finditer(r"(?:^|(?<=,))[-−]?\d+", raw):
                    yield start + sub.start(), start + sub.end(), sub.group(0)
                continue
        yield start, end, raw


def _protected_starts(text: str, literals: frozenset[str]) -> set[int]:
    starts: set[int] = set()
    for match in _IDENTIFIER_TOKEN_RE.finditer(text):
        starts.update(match.start() + number.start() for number in _NUMBER_RE.finditer(match.group(0)))
    for literal in literals | _FIXED_CONTEXT_LITERALS:
        if not literal:
            continue
        for match in re.finditer(r"(?<!\w)" + re.escape(literal) + r"(?!\w|\.\d)", text):
            starts.update(match.start() + number.start() for number in _NUMBER_RE.finditer(literal))
    return starts


def numbers_in(text: str) -> list[str]:
    """Raw numeric tokens in a text (query quotation detection)."""
    return [match.group(0) for match in _NUMBER_RE.finditer(text)]


_TABLE_SEP_RE = re.compile(r"^\s*\|[\s|:-]+\|\s*$")
_TABLE_ROW_NUM_RE = re.compile(r"^\s*\|\s*(?:\*\*)?#?(\d+)(?:\*\*)?\s*\|")


def _ordinal_starts(text: str) -> set[int]:
    starts: set[int] = set()
    for match in _ORDINAL_RE.finditer(text):
        digits = re.search(r"\d+", match.group(0))
        if digits:
            starts.add(match.start(0) + digits.start(0))
    expected = 0
    pending: list[int] = []
    for line_match in re.finditer(r"[^\n]+", text):
        line = line_match.group(0)
        if _TABLE_SEP_RE.match(line):
            continue
        row_match = _TABLE_ROW_NUM_RE.match(line)
        if row_match:
            val = int(row_match.group(1))
            offset = line_match.start() + row_match.start(1)
            if val == 1:
                if len(pending) >= 2:
                    starts.update(pending)
                pending = [offset]
                expected = 2
                continue
            if pending and val == expected:
                pending.append(offset)
                expected += 1
                continue
        if len(pending) >= 2:
            starts.update(pending)
        pending = []
        expected = 0
    if len(pending) >= 2:
        starts.update(pending)
    return starts


def redact_unverified(text: str, verified: set[float],
                      quotable: frozenset[str] = frozenset(),
                      tolerance: float = 0.25,
                      literals: frozenset[str] = frozenset(),
                      exact: Collection[float] = frozenset()) -> tuple[str, list[str]]:
    """Replace unbacked numbers with a marker; quotable/ordinals survive."""
    problems = verify_numbers(text, verified, tolerance, quotable, literals, exact)
    if not problems:
        return text, []
    ordinal_starts = _ordinal_starts(text) | _protected_starts(text, literals)
    pieces: list[str] = []
    pos = 0
    for start, end, raw in _iter_claim_numbers(text):
        pieces.append(text[pos:start])
        if raw in quotable or start in ordinal_starts:
            pieces.append(raw)
        else:
            try:
                claimed = to_float(raw)
            except ValueError:
                pieces.append(raw)
            else:
                tight_unit = bool(_PHYSICAL_UNIT_AFTER_RE.match(text[end:end + 16]))
                pieces.append(raw if _backed(raw, claimed, verified, tolerance, exact, tight_unit=tight_unit)
                              else tr("[dato no verificado]", "[unverified value]"))
        pos = end
    pieces.append(text[pos:])
    return "".join(pieces), problems


def verify_numbers(text: str, verified: set[float], tolerance: float = 0.25,
                   quotable: frozenset[str] = frozenset(),
                   literals: frozenset[str] = frozenset(),
                   exact: Collection[float] = frozenset()) -> list[str]:
    """Every number in ``text`` must match a verified tool value.

    Two principled exemptions (both observed against Qwen 1.5B):
    - ``quotable``: numbers verbatim in the user query ("que es 12345?" ->
      "12345 es un número") are quotation, not fabrication.
    - list ordinals ("1. Identificar…"): enumeration markers, not claims.
      A value smuggled AS an ordinal ("1802. …") is the accepted residual.
    Returns problem descriptions (empty = clean). Deterministic answers
    never fail this: they are built FROM the verified values.
    """
    problems: list[str] = []
    ordinal_starts = _ordinal_starts(text) | _protected_starts(text, literals)
    for start, end, raw in _iter_claim_numbers(text):
        if raw in quotable:
            continue
        if start in ordinal_starts:
            continue
        try:
            claimed = to_float(raw)
        except ValueError:
            continue
        tight_unit = bool(_PHYSICAL_UNIT_AFTER_RE.match(text[end:end + 16]))
        if not _backed(raw, claimed, verified, tolerance, exact, tight_unit=tight_unit):
            problems.append(f"número {raw} sin herramienta que lo respalde")
    return problems

"""Offline voice post-processing: the deterministic chemical normalizer and nothing else.

Dictated text goes through ``ChemicalNormalizerV2`` on this machine. No provider is
consulted, so the result is the same with or without network and nothing that was said
leaves the computer. ``abstentions`` lists the spans the normalizer left untouched because
two terms tie; there the text keeps what the recognizer heard.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .normalizer import ChemicalNormalizerV2, load_default_normalizer

#: Ties kept per message. They are reported, never resolved by guesswork.
MAX_ABSTENTIONS = 2


@dataclass(frozen=True)
class VoiceNormalizationResult:
    text: str
    raw_text: str
    edits: list[dict[str, Any]] = field(default_factory=list)
    abstentions: list[dict[str, Any]] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "text": self.text,
            "raw_text": self.raw_text,
            "edits": self.edits,
            "abstentions": self.abstentions,
        }


def normalize_voice_text(
    raw_text: str,
    *,
    active_terms: list[str] | None = None,
    assume_domain: bool = True,
    normalizer: ChemicalNormalizerV2 | None = None,
) -> VoiceNormalizationResult:
    """Normalize a transcript offline. Synchronous on purpose: it only touches memory."""
    if not raw_text or not raw_text.strip():
        return VoiceNormalizationResult(text="", raw_text=raw_text or "")
    engine = normalizer or load_default_normalizer()
    normalized, edits, abstentions = engine.normalize(
        raw_text,
        active_terms=active_terms,
        assume_domain=assume_domain,
        max_abstentions=MAX_ABSTENTIONS,
    )
    return VoiceNormalizationResult(
        text=normalized,
        raw_text=raw_text,
        edits=edits,
        abstentions=abstentions,
    )

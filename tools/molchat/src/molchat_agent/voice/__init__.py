"""Voice: speech-to-text and the offline chemical normalizer.

Transcription never executes anything: it returns normalized text into the chat
composer so the user can review/edit or send immediately. Nothing in this package
sends audio or text to a provider.
"""

from .cloud_stt import CloudSTT
from .moldesign_whisper import MolDesignWhisper
from .normalizer import ChemicalNormalizerV2, load_default_glossary, load_default_normalizer
from .postprocess import VoiceNormalizationResult, normalize_voice_text
from .stt import SpeechToText, STTError
from .tinyasr import TinyASRSTT, default_tinyasr_dir, is_tinyasr_ready, missing_tinyasr_assets

__all__ = [
    "ChemicalNormalizerV2",
    "CloudSTT",
    "MolDesignWhisper",
    "SpeechToText",
    "STTError",
    "TinyASRSTT",
    "VoiceNormalizationResult",
    "default_tinyasr_dir",
    "is_tinyasr_ready",
    "load_default_glossary",
    "load_default_normalizer",
    "missing_tinyasr_assets",
    "normalize_voice_text",
]

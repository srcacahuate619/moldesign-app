"""Local offline TinyASR through its native library, so dictation needs neither Node.js nor a browser.

The library is built from the project's C API (``scripts/build_tinyasr_dll.py``) and lives
with the model files in ``MOLCHAT_TINYASR_DIR`` (default ``~/.molchat/tinyasr``). Its
SHA-256 is checked against ``<library>.sha256`` (``tinyasr.dll.sha256`` on Windows,
``libtinyasr.so.sha256`` on Linux, ``libtinyasr.dylib.sha256`` on macOS) before anything
is loaded: a library without that file, or with another hash, is not loaded.

Audio is mono, 16 kHz, float in [-1, 1]. This module accepts 16 kHz Int16 PCM (what the
interface sends) or a 16-bit PCM WAV, which it converts, and nothing else. The library
calls block, so every one of them runs on a single worker thread; ctypes releases the
GIL meanwhile, and the event loop keeps answering.
"""

from __future__ import annotations

import asyncio
import array
import ctypes
import gzip
import hashlib
import json
import os
import struct
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .stt import AUDIO_LIMIT, LANGS, STTError
from .tinyasr import default_tinyasr_dir

def native_library_name(platform: str | None = None) -> str:
    """Platform-specific shared library filename produced by Cargo cdylib."""
    target = platform or sys.platform
    if target == "win32":
        return "tinyasr.dll"
    if target == "darwin":
        return "libtinyasr.dylib"
    return "libtinyasr.so"


LIBRARY_NAME = native_library_name()
LIBRARY_HASH_NAME = f"{LIBRARY_NAME}.sha256"
MODEL_FILES = (("en-es-it-pt.tzf", "en-es-it-pt.tzf.gz"),)
VAD_FILES = (("silero_vad.onnx", "silero_vad.onnx.gz"),)
ERR_SIZE = 512
SAMPLE_RATE = 16000
#: Audio kept for the final full-context pass: 120 s, as in the WebAssembly worker.
MAX_STREAM_SAMPLES = SAMPLE_RATE * 120
_PUSH_SLICE = SAMPLE_RATE  # one second per call keeps the live decode smooth
_FILE_CHUNK = 80_000


# --- integrity and discovery ---------------------------------------------------------------------


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def expected_library_hash(model_dir: Path) -> str | None:
    """Hash recorded next to the library by the build script, or None when there is none."""
    sidecar = model_dir / LIBRARY_HASH_NAME
    if not sidecar.is_file():
        return None
    for token in sidecar.read_text(encoding="utf-8").split():
        if len(token) == 64 and all(c in "0123456789abcdefABCDEF" for c in token):
            return token.lower()
    return None


def missing_native_tinyasr_assets(model_dir: Path | None = None) -> list[str]:
    """What the native backend still needs (empty list means ready)."""
    target = Path(model_dir) if model_dir is not None else default_tinyasr_dir()
    missing: list[str] = []
    if not (target / LIBRARY_NAME).is_file():
        missing.append(LIBRARY_NAME)
    elif expected_library_hash(target) is None:
        missing.append(LIBRARY_HASH_NAME)
    for group in (*MODEL_FILES, *VAD_FILES):
        if not any((target / name).is_file() for name in group):
            missing.append(" o ".join(group))
    return missing


def native_tinyasr_ready(model_dir: Path | None = None) -> bool:
    return not missing_native_tinyasr_assets(model_dir)


def _verify_library(model_dir: Path) -> Path:
    """The library path, only if its recorded hash matches. Raises STTError otherwise."""
    library = model_dir / LIBRARY_NAME
    expected = expected_library_hash(model_dir)
    if expected is None:
        raise STTError(
            f"{LIBRARY_NAME} no tiene su hash ({LIBRARY_HASH_NAME}): no se carga un binario sin "
            "verificar. Ejecuta scripts/build_tinyasr_dll.py para generarlo."
        )
    actual = sha256_file(library)
    if actual != expected:
        raise STTError(
            f"{LIBRARY_NAME} no coincide con su hash registrado ({expected[:12]}… frente a "
            f"{actual[:12]}…): no se carga. Ejecuta scripts/build_tinyasr_dll.py para reconstruirlo."
        )
    return library


# --- audio ---------------------------------------------------------------------------------------


def pcm16_to_float32(raw: bytes) -> array.array:
    """16 kHz mono Int16 little-endian PCM to float samples in [-1, 1]."""
    usable = len(raw) - (len(raw) % 2)
    samples = array.array("h")
    samples.frombytes(raw[:usable])
    if sys.byteorder != "little":
        samples.byteswap()
    return array.array("f", (value / 32768.0 for value in samples))


def wav_to_mono_16k(data: bytes) -> array.array:
    """A 16-bit PCM WAV (any channel count or sample rate) to mono 16 kHz float samples."""
    if len(data) < 12 or data[0:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("audio/wav sin cabecera RIFF/WAVE válida")
    audio_format, channels, sample_rate, bits = 1, 1, SAMPLE_RATE, 16
    offset, data_start, data_len = 12, -1, 0
    while offset + 8 <= len(data):
        chunk_id = data[offset:offset + 4]
        size = int.from_bytes(data[offset + 4:offset + 8], "little")
        if chunk_id == b"fmt " and offset + 24 <= len(data):
            audio_format, channels = struct.unpack_from("<HH", data, offset + 8)
            sample_rate = struct.unpack_from("<I", data, offset + 12)[0]
            bits = struct.unpack_from("<H", data, offset + 22)[0]
        elif chunk_id == b"data":
            data_start = offset + 8
            data_len = min(size, len(data) - data_start)
            break
        offset += 8 + size + (size % 2)
    if data_start < 0:
        raise ValueError("audio/wav sin datos de audio (no tiene el bloque data)")
    if audio_format != 1 or bits != 16 or channels < 1:
        raise ValueError(
            f"audio/wav no admitido (formato={audio_format}, canales={channels}, bits={bits}); "
            "se requiere PCM de 16 bits"
        )
    frame_bytes = channels * 2
    frames = data_len // frame_bytes
    ints = array.array("h")
    ints.frombytes(data[data_start:data_start + frames * frame_bytes])
    if sys.byteorder != "little":
        ints.byteswap()
    scale = channels * 32768.0
    if channels == 1:
        mono = array.array("f", (value / 32768.0 for value in ints))
    else:
        mono = array.array(
            "f",
            (sum(ints[i * channels:(i + 1) * channels]) / scale for i in range(frames)),
        )
    if sample_rate == SAMPLE_RATE or not mono:
        return mono
    if sample_rate <= 0:
        raise ValueError("audio/wav con frecuencia de muestreo no válida")
    return _resample_linear(mono, sample_rate)


def _resample_linear(mono: array.array, sample_rate: int) -> array.array:
    target_len = max(1, round(len(mono) * SAMPLE_RATE / sample_rate))
    ratio = len(mono) / target_len
    last = len(mono) - 1
    out = array.array("f", bytes(4 * target_len))
    for i in range(target_len):
        position = i * ratio
        index = int(position)
        frac = position - index
        s0 = mono[min(index, last)]
        s1 = mono[min(index + 1, last)]
        out[i] = s0 + (s1 - s0) * frac
    return out


def audio_to_mono_16k(audio: bytes, *, is_wav: bool) -> array.array:
    if len(audio) > AUDIO_LIMIT:
        raise ValueError("Audio vacío o superior al límite local de 15 MB")
    if is_wav:
        return wav_to_mono_16k(audio)
    return pcm16_to_float32(audio)


def _concat(chunks: list[array.array], total: int) -> array.array:
    full = array.array("f", bytes(4 * total))
    offset = 0
    for chunk in chunks:
        full[offset:offset + len(chunk)] = chunk
        offset += len(chunk)
    return full


# --- text ----------------------------------------------------------------------------------------


def join_words(words: list[dict]) -> str:
    """Words to text: a space between words unless one asks to join, newlines as they come."""
    text = ""
    for word in words:
        token = str((word or {}).get("text") or "")
        if not token:
            continue
        if token in ("\n", "\n\n"):
            text += token
        elif not text or text.endswith("\n"):
            text += token
        elif word.get("join"):
            text += token
        else:
            text += " " + token
    return text.strip()


def apply_session_events(state: dict, raw_json: str | None) -> None:
    if not raw_json:
        return
    try:
        events = json.loads(raw_json)
    except ValueError:
        return
    if not isinstance(events, list):
        return
    for event in events:
        if not isinstance(event, dict):
            continue
        kind = event.get("type")
        words = event.get("words")
        if kind == "commit" and isinstance(words, list):
            state["committed"].extend(words)
            state["open"], state["tail"] = [], []
        elif kind == "replace" and isinstance(words, list):
            state["committed"] = list(words)
            state["open"], state["tail"] = [], []
        elif kind == "partial":
            state["open"] = list(event.get("open") or [])
            state["tail"] = list(event.get("tail") or [])


def session_snapshot(state: dict) -> dict[str, str]:
    committed = join_words(state["committed"])
    live = [*state["open"], *state["tail"]]
    partial = join_words(live)
    return {
        "committed": committed,
        "partial": partial,
        "text": join_words([*state["committed"], *live]),
    }


# --- the library ---------------------------------------------------------------------------------


def _bind(lib: ctypes.CDLL) -> ctypes.CDLL:
    u8p = ctypes.POINTER(ctypes.c_uint8)
    f32p = ctypes.POINTER(ctypes.c_float)
    err = [ctypes.c_char_p, ctypes.c_size_t]
    lib.tinyasr_version.restype = ctypes.c_uint32
    lib.tinyasr_version.argtypes = []
    lib.tinyasr_load.restype = ctypes.c_void_p
    lib.tinyasr_load.argtypes = [u8p, ctypes.c_size_t, u8p, ctypes.c_size_t, *err]
    lib.tinyasr_load_file.restype = ctypes.c_void_p
    lib.tinyasr_load_file.argtypes = [ctypes.c_char_p, ctypes.c_char_p, *err]
    lib.tinyasr_free.restype = None
    lib.tinyasr_free.argtypes = [ctypes.c_void_p]
    lib.tinyasr_set_threads.restype = None
    lib.tinyasr_set_threads.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    lib.tinyasr_session_new.restype = ctypes.c_void_p
    lib.tinyasr_session_new.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_void_p,
                                        ctypes.c_uint32, ctypes.c_int, *err]
    lib.tinyasr_session_push.restype = ctypes.c_char_p
    lib.tinyasr_session_push.argtypes = [ctypes.c_void_p, f32p, ctypes.c_size_t]
    lib.tinyasr_session_finish.restype = ctypes.c_char_p
    lib.tinyasr_session_finish.argtypes = [ctypes.c_void_p]
    lib.tinyasr_session_free.restype = None
    lib.tinyasr_session_free.argtypes = [ctypes.c_void_p]
    lib.tinyasr_file_new.restype = ctypes.c_void_p
    lib.tinyasr_file_new.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32, *err]
    lib.tinyasr_file_push.restype = None
    lib.tinyasr_file_push.argtypes = [ctypes.c_void_p, f32p, ctypes.c_size_t]
    lib.tinyasr_file_finish.restype = None
    lib.tinyasr_file_finish.argtypes = [ctypes.c_void_p]
    lib.tinyasr_file_next.restype = ctypes.c_char_p
    lib.tinyasr_file_next.argtypes = [ctypes.c_void_p]
    lib.tinyasr_file_free.restype = None
    lib.tinyasr_file_free.argtypes = [ctypes.c_void_p]
    return lib


def _read_model_bytes(model_dir: Path, names: tuple[str, ...]) -> bytes:
    for name in names:
        path = model_dir / name
        if path.is_file():
            data = path.read_bytes()
            return gzip.decompress(data) if name.endswith(".gz") else data
    raise STTError(f"Falta el archivo {' o '.join(names)} en {model_dir}")


def _bytes_pointer(data: bytes) -> ctypes.Array:
    return (ctypes.c_uint8 * len(data)).from_buffer_copy(data) if data else (ctypes.c_uint8 * 1)()


def _float_pointer(samples: array.array) -> ctypes.Array:
    return (ctypes.c_float * len(samples)).from_buffer(samples)


class _Engine:
    """Owns the library handle and the loaded models. Used from one thread only."""

    def __init__(self, model_dir: Path, *, beam: int, threads: int) -> None:
        library = _verify_library(model_dir)
        try:
            self.lib = _bind(ctypes.CDLL(str(library)))
        except (OSError, AttributeError) as exc:
            raise STTError(f"No se pudo cargar {LIBRARY_NAME}: {exc}") from exc
        self.beam = beam
        self.err = ctypes.create_string_buffer(ERR_SIZE)
        asr = _read_model_bytes(model_dir, MODEL_FILES[0])
        vad = _read_model_bytes(model_dir, VAD_FILES[0])
        asr_buf, vad_buf = _bytes_pointer(asr), _bytes_pointer(vad)
        handle = self.lib.tinyasr_load(
            ctypes.cast(asr_buf, ctypes.POINTER(ctypes.c_uint8)), len(asr),
            ctypes.cast(vad_buf, ctypes.POINTER(ctypes.c_uint8)), len(vad),
            self.err, ERR_SIZE,
        )
        if not handle:
            raise STTError(f"TinyASR no pudo cargar el modelo local: {self._error()}")
        self.handle = ctypes.c_void_p(handle)
        self.lib.tinyasr_set_threads(self.handle, threads)

    def _error(self) -> str:
        return self.err.value.decode("utf-8", errors="replace").strip() or "sin detalle"

    def transcribe(self, samples: array.array, lang: str) -> str:
        """The full-context pass over a whole recording."""
        file_handle = self.lib.tinyasr_file_new(self.handle, lang.encode("utf-8"), self.beam,
                                               self.err, ERR_SIZE)
        if not file_handle:
            raise STTError(f"TinyASR no pudo iniciar la transcripción: {self._error()}")
        file_handle = ctypes.c_void_p(file_handle)
        words: list[dict] = []
        try:
            for start in range(0, len(samples), _FILE_CHUNK):
                chunk = samples[start:start + _FILE_CHUNK]
                self.lib.tinyasr_file_push(file_handle, _float_pointer(chunk), len(chunk))
                self._drain_file(file_handle, words)
            self.lib.tinyasr_file_finish(file_handle)
            self._drain_file(file_handle, words)
        finally:
            self.lib.tinyasr_file_free(file_handle)
        return join_words(words)

    def _drain_file(self, file_handle: ctypes.c_void_p, words: list[dict]) -> None:
        while True:
            raw = self.lib.tinyasr_file_next(file_handle)
            if not raw:
                return
            parsed = json.loads(raw.decode("utf-8"))
            if isinstance(parsed, list):
                words.extend(w for w in parsed if isinstance(w, dict))

    def session_new(self, lang: str) -> ctypes.c_void_p:
        handle = self.lib.tinyasr_session_new(self.handle, lang.encode("utf-8"), None,
                                              self.beam, 0, self.err, ERR_SIZE)
        if not handle:
            raise STTError(f"TinyASR no pudo iniciar el dictado en vivo: {self._error()}")
        return ctypes.c_void_p(handle)

    def session_push(self, session: ctypes.c_void_p, samples: array.array) -> list[str]:
        events: list[str] = []
        for start in range(0, len(samples), _PUSH_SLICE):
            slice_ = samples[start:start + _PUSH_SLICE]
            raw = self.lib.tinyasr_session_push(session, _float_pointer(slice_), len(slice_))
            if raw:
                events.append(raw.decode("utf-8"))
        return events

    def session_finish(self, session: ctypes.c_void_p) -> str | None:
        raw = self.lib.tinyasr_session_finish(session)
        return raw.decode("utf-8") if raw else None

    def session_free(self, session: ctypes.c_void_p) -> None:
        self.lib.tinyasr_session_free(session)

    def close(self) -> None:
        handle, self.handle = getattr(self, "handle", None), None
        if handle:
            self.lib.tinyasr_free(handle)

    def version(self) -> int:
        return int(self.lib.tinyasr_version())


class _LiveSession:
    def __init__(self, engine: _Engine, lang: str) -> None:
        self.engine = engine
        self.lang = lang
        self.handle = engine.session_new(lang)
        self.state: dict[str, list] = {"committed": [], "open": [], "tail": []}
        self.chunks: list[array.array] = []
        self.total = 0

    def push(self, samples: array.array) -> dict[str, str]:
        if samples:
            self._keep(samples)
            for raw_events in self.engine.session_push(self.handle, samples):
                apply_session_events(self.state, raw_events)
        return session_snapshot(self.state)

    def _keep(self, samples: array.array) -> None:
        self.total += len(samples)
        if self.total <= MAX_STREAM_SAMPLES:
            self.chunks.append(samples)

    def finish(self, trailing: array.array) -> dict[str, str]:
        try:
            if trailing:
                self._keep(trailing)
            # A full-context pass over everything that was said is more accurate than the live text.
            if self.chunks and self.total <= MAX_STREAM_SAMPLES:
                full_text = self.engine.transcribe(_concat(self.chunks, self.total), self.lang)
                if full_text:
                    return {"committed": full_text, "partial": "", "text": full_text}
            if trailing:
                for raw_events in self.engine.session_push(self.handle, trailing):
                    apply_session_events(self.state, raw_events)
            apply_session_events(self.state, self.engine.session_finish(self.handle))
            return session_snapshot(self.state)
        finally:
            self.release()

    def release(self) -> None:
        handle, self.handle = self.handle, None
        if handle is not None:
            self.engine.session_free(handle)


def _default_threads() -> int:
    try:
        configured = int(os.environ.get("MOLCHAT_TINYASR_THREADS", ""))
    except ValueError:
        configured = 0
    if configured > 0:
        return min(configured, 16)
    return max(1, min(4, os.cpu_count() or 1))


class TinyASRNativeSTT:
    """SpeechToText backed by the native TinyASR library. Same contract as ``TinyASRSTT``."""

    local_tinyasr = True

    def __init__(self, model_dir: Path | None = None, *, beam: int = 4,
                 threads: int | None = None) -> None:
        self._model_dir = Path(model_dir) if model_dir is not None else default_tinyasr_dir()
        self._beam = max(1, min(8, int(beam)))
        self._threads = threads if threads and threads > 0 else _default_threads()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="tinyasr")
        self._engine: _Engine | None = None
        self._sessions: dict[str, _LiveSession] = {}
        self._closed = False

    @property
    def model_dir(self) -> Path:
        return self._model_dir

    @property
    def beam(self) -> int:
        return self._beam

    @property
    def supports_streaming(self) -> bool:
        return True

    async def __aenter__(self) -> "TinyASRNativeSTT":
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    def _run(self, fn, /, *args):
        return asyncio.get_running_loop().run_in_executor(self._executor, fn, *args)

    def _engine_sync(self) -> _Engine:
        if self._closed:
            raise STTError("TinyASR nativo ya está cerrado")
        if self._engine is None:
            missing = missing_native_tinyasr_assets(self._model_dir)
            if missing:
                raise STTError("TinyASR nativo no está listo; faltan: " + ", ".join(missing))
            self._engine = _Engine(self._model_dir, beam=self._beam, threads=self._threads)
        return self._engine

    async def aclose(self) -> None:
        self._closed = True

        def _release() -> None:
            for session in list(self._sessions.values()):
                session.release()
            self._sessions.clear()
            if self._engine is not None:
                self._engine.close()
                self._engine = None

        try:
            await self._run(_release)
        except RuntimeError:
            pass
        self._executor.shutdown(wait=False)

    async def library_version(self) -> int:
        """The loaded library's version (also warms the model)."""
        return await self._run(lambda: self._engine_sync().version())

    @staticmethod
    def _check_lang(lang: str) -> None:
        if lang not in LANGS:
            raise ValueError("Esta primera integración admite es/en")

    async def transcribe(self, audio_bytes: bytes, *, lang: str = "es") -> str:
        if not audio_bytes:
            raise ValueError("Audio vacío o superior al límite local de 15 MB")
        self._check_lang(lang)
        is_wav = audio_bytes[:4] == b"RIFF"
        samples = audio_to_mono_16k(audio_bytes, is_wav=is_wav)
        return (await self._run(lambda: self._engine_sync().transcribe(samples, lang))).strip()

    async def start_stream(self, *, lang: str = "es") -> str:
        self._check_lang(lang)
        session_id = uuid.uuid4().hex[:16]

        def _start() -> None:
            self._sessions[session_id] = _LiveSession(self._engine_sync(), lang)

        try:
            await self._run(_start)
        except STTError:
            self._sessions.pop(session_id, None)
            raise
        return session_id

    def _session(self, session_id: str) -> _LiveSession:
        session = self._sessions.get(session_id)
        if session is None:
            raise STTError(f"Sesión de dictado desconocida: {session_id}")
        return session

    async def push_stream(self, session_id: str, audio_bytes: bytes, *,
                          is_wav: bool = False) -> dict[str, str]:
        if len(audio_bytes) > AUDIO_LIMIT:
            raise ValueError("Fragmento de audio superior al límite local de 15 MB")
        samples = audio_to_mono_16k(audio_bytes, is_wav=is_wav) if audio_bytes else array.array("f")
        return await self._run(lambda: self._session(session_id).push(samples))

    async def finish_stream(self, session_id: str, trailing_bytes: bytes = b"", *,
                            is_wav: bool = False) -> str:
        if len(trailing_bytes) > AUDIO_LIMIT:
            raise ValueError("Fragmento de audio superior al límite local de 15 MB")
        trailing = (audio_to_mono_16k(trailing_bytes, is_wav=is_wav)
                    if trailing_bytes else array.array("f"))

        def _finish() -> str:
            session = self._session(session_id)
            self._sessions.pop(session_id, None)
            return session.finish(trailing)["text"]

        return (await self._run(_finish)).strip()

    async def cancel_stream(self, session_id: str) -> None:
        def _cancel() -> None:
            session = self._sessions.pop(session_id, None)
            if session is not None:
                session.release()

        await self._run(_cancel)

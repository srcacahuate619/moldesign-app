"""Local offline TinyASR speech-to-text backend (WASM via persistent Node worker).

Zero network calls, zero weights committed to git: operators place the
Apache-2.0 TinyASR assets (``en-es-it-pt.tzf.gz``, ``silero_vad.onnx.gz``,
and ``tinyasr-relaxed.wasm`` or ``tinyasr.wasm``) in ``MOLCHAT_TINYASR_DIR``
(defaults to ``~/.molchat/tinyasr``). Both Spanish (``es``) and English
(``en``) run on the same ~32 MB INT4 pack at ~80x real-time on CPU.
"""

from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
import shutil
import uuid

from .stt import AUDIO_LIMIT, LANGS, STTError

WORKER_SCRIPT = Path(__file__).resolve().with_name("tinyasr_worker.mjs")
REQUIRED_MODEL_FILES = (("en-es-it-pt.tzf.gz", "en-es-it-pt.tzf"),)
REQUIRED_VAD_FILES = (("silero_vad.onnx.gz", "silero_vad.onnx"),)
REQUIRED_WASM_FILES = (("tinyasr-relaxed.wasm", "tinyasr.wasm"),)


def default_tinyasr_dir() -> Path:
    """Default operator directory for local TinyASR model assets."""
    return Path.home() / ".molchat" / "tinyasr"


def _has_any(directory: Path, names: tuple[str, ...]) -> bool:
    return any((directory / name).is_file() for name in names)


def missing_tinyasr_assets(model_dir: Path | None = None,
                           *, node_executable: str | None = None) -> list[str]:
    """List missing runtime requirements (empty list means ready)."""
    target = model_dir or default_tinyasr_dir()
    missing: list[str] = []
    node_bin = node_executable or shutil.which("node")
    if not node_bin:
        missing.append("node (Node.js >= 20 en PATH)")
    if not WORKER_SCRIPT.is_file():
        missing.append("tinyasr_worker.mjs")
    if not target.is_dir():
        missing.append(f"directorio de modelos ({target})")
        return missing
    for group in (*REQUIRED_WASM_FILES, *REQUIRED_MODEL_FILES, *REQUIRED_VAD_FILES):
        if not _has_any(target, group):
            missing.append(" o ".join(group))
    return missing


def is_tinyasr_ready(model_dir: Path | None = None,
                     *, node_executable: str | None = None) -> bool:
    """True only when Node.js and all local TinyASR assets are present on disk."""
    return not missing_tinyasr_assets(model_dir, node_executable=node_executable)


class TinyASRSTT:
    """SpeechToText backed by a warm local TinyASR WebAssembly worker."""

    def __init__(
        self,
        model_dir: Path | None = None,
        *,
        beam: int = 4,
        timeout_s: float = 30.0,
        node_executable: str | None = None,
        worker_script: Path | None = None,
    ) -> None:
        self._model_dir = Path(model_dir) if model_dir is not None else default_tinyasr_dir()
        self._beam = max(1, min(8, int(beam)))
        self._timeout_s = float(timeout_s)
        self._node_executable = node_executable
        self._worker_script = worker_script or WORKER_SCRIPT
        self._proc: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()

    @property
    def model_dir(self) -> Path:
        return self._model_dir

    @property
    def beam(self) -> int:
        return self._beam

    async def __aenter__(self) -> "TinyASRSTT":
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        try:
            if proc.stdin is not None and not proc.stdin.is_closing():
                proc.stdin.close()
        except OSError:
            pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=2.0)
        except (asyncio.TimeoutError, ProcessLookupError):
            try:
                proc.kill()
                await proc.wait()
            except ProcessLookupError:
                pass

    async def _ensure_worker(self) -> asyncio.subprocess.Process:
        if self._proc is not None and self._proc.returncode is None:
            return self._proc
        missing = missing_tinyasr_assets(
            self._model_dir, node_executable=self._node_executable
        )
        if missing:
            raise STTError(
                "TinyASR local no está listo; faltan: " + ", ".join(missing)
            )
        node_bin = self._node_executable or shutil.which("node")
        assert node_bin is not None
        proc = await asyncio.create_subprocess_exec(
            node_bin,
            str(self._worker_script),
            "--model-dir",
            str(self._model_dir),
            "--beam",
            str(self._beam),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=4 * 1024 * 1024,
        )
        assert proc.stdout is not None
        try:
            ready_line = await asyncio.wait_for(proc.stdout.readline(), timeout=self._timeout_s)
        except asyncio.TimeoutError as exc:
            await self._terminate_proc(proc)
            raise STTError("TinyASR tardó demasiado en cargar el modelo local") from exc
        if not ready_line:
            err_msg = await self._read_stderr(proc)
            await self._terminate_proc(proc)
            raise STTError(f"TinyASR no pudo iniciar: {err_msg or 'salida inesperada'}")
        try:
            ready = json.loads(ready_line.decode("utf-8"))
        except ValueError as exc:
            await self._terminate_proc(proc)
            raise STTError("Respuesta inicial inválida del worker de TinyASR") from exc
        if not isinstance(ready, dict) or not ready.get("ready"):
            await self._terminate_proc(proc)
            raise STTError("TinyASR no confirmó disponibilidad")
        self._proc = proc
        return proc

    @staticmethod
    async def _read_stderr(proc: asyncio.subprocess.Process) -> str:
        if proc.stderr is None:
            return ""
        try:
            raw = await asyncio.wait_for(proc.stderr.read(2048), timeout=1.0)
            return raw.decode("utf-8", errors="replace").strip()
        except Exception:  # noqa: BLE001
            return ""

    @staticmethod
    async def _terminate_proc(proc: asyncio.subprocess.Process) -> None:
        try:
            proc.kill()
            await proc.wait()
        except ProcessLookupError:
            pass

    @property
    def supports_streaming(self) -> bool:
        return True

    async def _send_request(self, payload: dict[str, object]) -> dict[str, object]:
        async with self._lock:
            proc = await self._ensure_worker()
            assert proc.stdin is not None and proc.stdout is not None
            req_id = uuid.uuid4().hex[:12]
            wire = {"id": req_id, **payload}
            try:
                proc.stdin.write((json.dumps(wire) + "\n").encode("utf-8"))
                await proc.stdin.drain()
                line = await asyncio.wait_for(proc.stdout.readline(), timeout=self._timeout_s)
            except (asyncio.TimeoutError, OSError) as exc:
                await self.aclose()
                raise STTError("TinyASR local no respondió a tiempo") from exc
            if not line:
                err_msg = await self._read_stderr(proc)
                await self.aclose()
                raise STTError(f"TinyASR local se detuvo: {err_msg or 'sin detalle'}")
            try:
                resp = json.loads(line.decode("utf-8"))
            except ValueError as exc:
                await self.aclose()
                raise STTError("Respuesta de TinyASR no válida") from exc
            if not isinstance(resp, dict):
                await self.aclose()
                raise STTError("Respuesta de TinyASR no válida")
            if resp.get("error"):
                raise STTError(f"TinyASR falló: {resp['error']}")
            return resp

    async def transcribe(self, audio_bytes: bytes, *, lang: str = "es") -> str:
        """Transcribe PCM WAV audio offline via local TinyASR WASM."""
        if not audio_bytes or len(audio_bytes) > AUDIO_LIMIT:
            raise ValueError("Audio vacío o superior al límite local de 15 MB")
        if lang not in LANGS:
            raise ValueError("Esta primera integración admite es/en")
        resp = await self._send_request({
            "op": "transcribe",
            "lang": lang,
            "beam": self._beam,
            "wav_b64": base64.b64encode(audio_bytes).decode("ascii"),
        })
        text = resp.get("text", "")
        if not isinstance(text, str):
            raise STTError("Formato de transcripción inesperado en TinyASR")
        return text.strip()

    async def start_stream(self, *, lang: str = "es") -> str:
        """Open a stateful live streaming TinyASR session and return its ID."""
        if lang not in LANGS:
            raise ValueError("Esta primera integración admite es/en")
        session_id = uuid.uuid4().hex[:16]
        await self._send_request({
            "op": "session_start",
            "session_id": session_id,
            "lang": lang,
            "beam": self._beam,
        })
        return session_id

    async def push_stream(
        self,
        session_id: str,
        audio_bytes: bytes,
        *,
        is_wav: bool = False,
    ) -> dict[str, str]:
        """Push a 16 kHz mono Int16 PCM (or WAV) chunk and get the current live transcript."""
        if len(audio_bytes) > AUDIO_LIMIT:
            raise ValueError("Fragmento de audio superior al límite local de 15 MB")
        field = "wav_b64" if is_wav else "pcm_i16_b64"
        payload: dict[str, object] = {
            "op": "session_push",
            "session_id": session_id,
        }
        if audio_bytes:
            payload[field] = base64.b64encode(audio_bytes).decode("ascii")
        resp = await self._send_request(payload)
        return {
            "text": str(resp.get("text") or "").strip(),
            "committed": str(resp.get("committed") or "").strip(),
            "partial": str(resp.get("partial") or "").strip(),
        }

    async def finish_stream(
        self,
        session_id: str,
        trailing_bytes: bytes = b"",
        *,
        is_wav: bool = False,
    ) -> str:
        """Flush trailing audio, close the streaming session, and return the final transcript."""
        if len(trailing_bytes) > AUDIO_LIMIT:
            raise ValueError("Fragmento de audio superior al límite local de 15 MB")
        payload: dict[str, object] = {
            "op": "session_finish",
            "session_id": session_id,
        }
        if trailing_bytes:
            field = "wav_b64" if is_wav else "pcm_i16_b64"
            payload[field] = base64.b64encode(trailing_bytes).decode("ascii")
        resp = await self._send_request(payload)
        return str(resp.get("text") or "").strip()

    async def cancel_stream(self, session_id: str) -> None:
        """Cancel and release a streaming session (best-effort)."""
        if self._proc is None or self._proc.returncode is not None:
            return
        try:
            await self._send_request({
                "op": "session_cancel",
                "session_id": session_id,
            })
        except STTError:
            pass

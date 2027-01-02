"""Settings of this MolChat installation, kept on disk as JSON and written atomically.

They belong to the sidecar, not to the browser: inside MolDesign the sidecar listens on a
different port each launch, so nothing the interface keeps for its own origin survives a
restart. A missing or damaged file yields the defaults; a value of another type than the
default is ignored.
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any

from ..conversation.memory import PersistenciaFallida

DEFAULTS: dict[str, Any] = {
    #: Whether microphone dictation is granted. Off by default (explicit opt-in):
    #: when off, clicking the microphone opens the permission prompt and the server
    #: refuses any audio with 403.
    "voice_enabled": False,
}


class SettingsStore:
    def __init__(self, path: Path | None) -> None:
        self._path = Path(path) if path is not None else None
        self._lock = threading.Lock()
        self._data = self._read()

    def _read(self) -> dict[str, Any]:
        if self._path is None or not self._path.is_file():
            return {}
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(data, dict):
            return {}
        return {key: value for key, value in data.items()
                if key in DEFAULTS and type(value) is type(DEFAULTS[key])}

    def get(self, key: str) -> Any:
        with self._lock:
            return self._data.get(key, DEFAULTS[key])

    def set(self, key: str, value: Any) -> None:
        if key not in DEFAULTS or type(value) is not type(DEFAULTS[key]):
            raise ValueError(f"ajuste no válido: {key!r}")
        with self._lock:
            data = {**self._data, key: value}
            if self._path is not None:
                self._write(data)
            self._data = data

    def _write(self, data: dict[str, Any]) -> None:
        assert self._path is not None
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            descriptor, temporary = tempfile.mkstemp(prefix=".settings-", dir=str(self._path.parent))
            try:
                with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                    json.dump(data, handle, indent=2, ensure_ascii=False)
                    handle.write("\n")
                os.replace(temporary, self._path)
            except BaseException:
                try:
                    os.unlink(temporary)
                except OSError:
                    pass
                raise
        except OSError as exc:
            raise PersistenciaFallida(f"No se pudo guardar el ajuste en {self._path}: {exc}") from exc

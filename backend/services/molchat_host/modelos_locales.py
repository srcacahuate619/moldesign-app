"""Descubrimiento de modelos `.gguf` locales y ciclo de vida de `llama-server` para MolChat.

Permite que un usuario final seleccione cualquier `.gguf` en disco (o lo descubra
automáticamente) y arranque/detenga el binario `tools/llama/llama-server` incluido
en el puerto 8400 (el que declara el catálogo verificado de MolChat), sin tocar
`tools/molchat/`.
"""
from __future__ import annotations

import atexit
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any

import httpx

from core.config import get_settings
from services import provider_config_store as pcs
from services.llm import local_llm as llm_mod
from utils.logger import get_logger

log = get_logger(__name__)

_SKIP_DIRS = frozenset({
    ".git", "node_modules", "target", ".venv", "venv", "__pycache__",
    ".pytest_cache", ".mypy_cache", ".next", "out", "dist", "build",
})
_MAX_FILES = 100
_SCAN_TIMEOUT_S = 2.0
_LLAMA_PORT_FALLBACK = 8400
_OLLAMA_URL = "http://127.0.0.1:11434"

_llama_lock = threading.Lock()
_instancia_llama: llm_mod.LocalLLM | None = None
_ultimo_error: str | None = None
_cache_lock = threading.Lock()
_cache_gguf: list[dict[str, Any]] | None = None


def _detener_al_salir() -> None:
    global _instancia_llama
    inst = _instancia_llama
    _instancia_llama = None
    if inst is not None:
        try:
            inst.unload()
        except Exception:
            pass


atexit.register(_detener_al_salir)


def _raices_gguf(extra_roots: list[Path] | None = None) -> list[tuple[Path, str, int]]:
    home = Path.home()
    raices: list[tuple[Path, str, int]] = [
        (home / "MolDesign" / "models" / "llm", "moldesign", 4),
    ]
    res_dir = os.environ.get("MOLDESIGN_RESOURCES_DIR")
    if res_dir:
        raices.append((Path(res_dir) / "models" / "llm", "moldesign", 3))
    raices.append((Path(__file__).resolve().parents[3] / "models" / "llm", "moldesign", 3))
    raices.extend([
        (home / ".cache" / "lm-studio" / "models", "lm-studio", 4),
        (home / ".lmstudio" / "models", "lm-studio", 4),
        (home / ".cache" / "huggingface" / "hub", "huggingface", 4),
        (home / "Downloads", "descargas", 3),
        (home / "Descargas", "descargas", 3),
        (home / "Models", "modelos", 3),
        (home / "models", "modelos", 3),
        (home / "LLM", "modelos", 3),
        (home / "proyectos", "proyectos", 3),
    ])
    for extra in extra_roots or []:
        raices.append((extra, "personalizado", 3))
    return raices


def buscar_modelos_gguf(extra_roots: list[Path] | None = None) -> list[dict[str, Any]]:
    """Escaneo rápido y acotado de archivos `.gguf` en ubicaciones habituales."""
    deadline = time.monotonic() + _SCAN_TIMEOUT_S
    vistos: set[str] = set()
    encontrados: list[dict[str, Any]] = []

    def recorrer(carpeta: Path, origen: str, profundidad: int) -> None:
        if profundidad < 0 or len(encontrados) >= _MAX_FILES or time.monotonic() >= deadline:
            return
        try:
            with os.scandir(carpeta) as it:
                for entrada in it:
                    if len(encontrados) >= _MAX_FILES or time.monotonic() >= deadline:
                        return
                    try:
                        if entrada.is_dir(follow_symlinks=False):
                            if entrada.name in _SKIP_DIRS:
                                continue
                            recorrer(Path(entrada.path), origen, profundidad - 1)
                        elif entrada.is_file(follow_symlinks=True) and entrada.name.lower().endswith(".gguf"):
                            real = os.path.realpath(entrada.path)
                            if real in vistos:
                                continue
                            stat = os.stat(real)
                            if stat.st_size <= 0:
                                continue
                            vistos.add(real)
                            path_real = Path(real)
                            encontrados.append({
                                "ruta": real,
                                "nombre": path_real.name,
                                "tamano_bytes": int(stat.st_size),
                                "carpeta": str(path_real.parent),
                                "origen": origen,
                            })
                    except OSError:
                        continue
        except OSError:
            return

    for raiz, origen, max_prof in _raices_gguf(extra_roots):
        if len(encontrados) >= _MAX_FILES or time.monotonic() >= deadline:
            break
        if raiz.is_dir():
            recorrer(raiz, origen, max_prof)

    encontrados.sort(key=lambda item: (item["origen"] != "moldesign", item["nombre"].lower(), item["ruta"]))
    with _cache_lock:
        global _cache_gguf
        _cache_gguf = list(encontrados)
    return encontrados


def _servidor_local_vivo(url: str, timeout_s: float = 1.0) -> bool:
    try:
        with httpx.Client(timeout=timeout_s, trust_env=False) as client:
            resp = client.get(url)
        return resp.status_code == 200
    except httpx.RequestError:
        return False


def _llama_binario_disponible() -> bool:
    try:
        llm_mod._resolve_server_executable_static()
        return True
    except FileNotFoundError:
        return False


def _puerto_llama() -> int:
    try:
        return int(get_settings().llama_server_port)
    except Exception:
        return _LLAMA_PORT_FALLBACK


def _validar_gguf(ruta_gguf: str) -> Path:
    path = Path(ruta_gguf or "")
    if not path.is_absolute() or not path.is_file():
        raise ValueError("El modelo local debe ser una ruta absoluta a un archivo .gguf existente.")
    if path.suffix.lower() != ".gguf":
        raise ValueError("El archivo elegido debe tener extensión .gguf.")
    resuelto = path.resolve()
    try:
        if resuelto.stat().st_size <= 0:
            raise ValueError("El archivo .gguf está vacío.")
    except OSError as exc:
        raise ValueError("No se pudo leer el archivo .gguf elegido.") from exc
    return resuelto


def _arrancar_interno(user_id: str, path: Path, *, retry: bool = False) -> tuple[bool, str | None]:
    global _instancia_llama, _ultimo_error
    puerto = _puerto_llama()
    health_url = f"http://127.0.0.1:{puerto}/health"
    modelo_str = str(path)

    with _llama_lock:
        if _instancia_llama is not None and _instancia_llama.is_loaded:
            actual = _instancia_llama._model_path
            if actual and os.path.realpath(actual) == os.path.realpath(modelo_str):
                _ultimo_error = None
                return True, None
            _instancia_llama.unload()
            _instancia_llama = None
        elif _servidor_local_vivo(health_url):
            _ultimo_error = (
                f"El puerto {puerto} ya está ocupado por un servicio externo de llama-server."
            )
            return False, _ultimo_error

        inst = llm_mod.LocalLLM(model_path=path)
        ok = inst.load(retry=retry)
        if not ok:
            _ultimo_error = inst.load_error or "No se pudo iniciar llama-server."
            try:
                inst.unload()
            except Exception:
                pass
            return False, _ultimo_error

        _instancia_llama = inst
        _ultimo_error = None
        return True, None


_PROVEEDORES_LOCALES = frozenset({"llama-server", "ollama"})


def es_local_habilitado(user_id: str, proveedor: str) -> bool:
    """Indica si el usuario mantiene encendido un proveedor local (`True` por omisión)."""
    try:
        cfg = pcs.load_provider_config(proveedor, user_id)
    except Exception:
        return True
    return cfg.get("enabled") is not False


def detener_si_administrado() -> bool:
    """Detiene `llama-server` si MolDesign lo tiene cargado en memoria. Devuelve True si lo detuvo."""
    global _instancia_llama, _ultimo_error
    with _llama_lock:
        if _instancia_llama is None:
            return False
        try:
            _instancia_llama.unload()
        finally:
            _instancia_llama = None
            _ultimo_error = None
    return True


def iniciar_llama_server(user_id: str, ruta_gguf: str, *, activar: bool = True) -> dict[str, Any]:
    """Guarda el `.gguf` elegido, inicia `llama-server` en el puerto local y sincroniza su lista de modelos."""
    path = _validar_gguf(ruta_gguf)
    pcs.save_provider_config(
        "llama-server",
        user_id=user_id,
        model=path.name,
        model_path=str(path),
        enabled=True,
    )
    ok, error = _arrancar_interno(user_id, path, retry=True)
    if not ok:
        raise ValueError(error or "No se pudo iniciar llama-server.")

    from services.molchat_host import proveedores

    if activar:
        try:
            proveedores.elegir_activo(user_id, "llama-server", path.name)
        except Exception as exc:
            log.warning("molchat_activar_llama_failed", error=str(exc)[:160])
    try:
        proveedores.sincronizar_modelos_proveedor(user_id, "llama-server")
    except Exception as exc:
        log.warning("molchat_sync_llama_failed", error=str(exc)[:160])
    return estado_local(user_id, escanear=False)


def detener_llama_server(user_id: str) -> dict[str, Any]:
    """Detiene el proceso `llama-server` gestionado por MolDesign."""
    detener_si_administrado()
    return estado_local(user_id, escanear=False)


def configurar_habilitado_local(user_id: str, proveedor: str, habilitado: bool) -> dict[str, Any]:
    """Enciende o apaga un proveedor local (`llama-server` u `ollama`) para la cuenta.

    Al apagarlo:
    - detiene `llama-server` si MolDesign lo tenía cargado en memoria,
    - libera el proveedor activo si era éste,
    - limpia errores/caché de modelos para evitar avisos falsos y sondas en segundo plano.
    """
    if proveedor not in _PROVEEDORES_LOCALES:
        raise ValueError(f"Proveedor local no reconocido: {proveedor}")
    pcs.save_provider_config(proveedor, user_id=user_id, enabled=bool(habilitado))
    if not habilitado:
        if proveedor == "llama-server":
            detener_si_administrado()
        from services.molchat_host import proveedores

        proveedores._borrar_cache_proveedor(user_id, proveedor)
        if pcs.load_active_provider(user_id) == proveedor:
            pcs.save_active_provider(None, user_id)  # type: ignore[arg-type]
    return estado_local(user_id, escanear=False)


def asegurar_llama_server_si_configurado(user_id: str) -> None:
    """Si la cuenta tiene `llama-server` encendido con un `.gguf` configurado y no responde, intenta arrancarlo."""
    if not es_local_habilitado(user_id, "llama-server"):
        return
    try:
        cfg = pcs.load_provider_config("llama-server", user_id)
    except Exception:
        return
    raw_path = cfg.get("model_path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        return
    puerto = _puerto_llama()
    if _servidor_local_vivo(f"http://127.0.0.1:{puerto}/health", timeout_s=0.5):
        return
    if not _llama_binario_disponible():
        return
    path = Path(raw_path.strip())
    if not path.is_absolute() or not path.is_file() or path.suffix.lower() != ".gguf":
        return
    try:
        _arrancar_interno(user_id, path.resolve(), retry=False)
    except Exception as exc:
        log.warning("molchat_auto_start_llama_failed", error=str(exc)[:160])


def estado_local(user_id: str, *, escanear: bool = False) -> dict[str, Any]:
    """Estado de `llama-server` integrado, Ollama y modelos `.gguf` descubiertos."""
    puerto = _puerto_llama()
    try:
        cfg = pcs.load_provider_config("llama-server", user_id)
    except Exception:
        cfg = {}
    ruta_cfg = cfg.get("model_path") if isinstance(cfg.get("model_path"), str) else None
    llama_habilitado = cfg.get("enabled") is not False
    ollama_habilitado = es_local_habilitado(user_id, "ollama")

    administrado = _instancia_llama is not None and _instancia_llama.is_loaded
    ejecutando = administrado or (
        llama_habilitado and _servidor_local_vivo(f"http://127.0.0.1:{puerto}/health", timeout_s=0.6)
    )
    modelo_cargado = (
        Path(_instancia_llama._model_path).name
        if administrado and _instancia_llama is not None and _instancia_llama._model_path
        else (cfg.get("model") if ejecutando else None)
    )

    ollama_instalado = shutil.which("ollama") is not None
    ollama_ejecutando = (
        ollama_habilitado and _servidor_local_vivo(f"{_OLLAMA_URL}/api/tags", timeout_s=0.6)
    )

    with _cache_lock:
        cache_actual = None if _cache_gguf is None else list(_cache_gguf)
    if escanear or (llama_habilitado and cache_actual is None):
        modelos = buscar_modelos_gguf()
    else:
        modelos = cache_actual or []

    if ruta_cfg and llama_habilitado:
        cfg_path = Path(ruta_cfg)
        if cfg_path.is_file() and all(os.path.realpath(m["ruta"]) != os.path.realpath(ruta_cfg) for m in modelos):
            try:
                stat = cfg_path.stat()
                modelos = [
                    {
                        "ruta": str(cfg_path.resolve()),
                        "nombre": cfg_path.name,
                        "tamano_bytes": int(stat.st_size),
                        "carpeta": str(cfg_path.resolve().parent),
                        "origen": "configurado",
                    },
                    *modelos,
                ]
            except OSError:
                pass

    return {
        "llama_server": {
            "habilitado": llama_habilitado,
            "binario_disponible": _llama_binario_disponible(),
            "ejecutando": ejecutando,
            "administrado": administrado,
            "puerto": puerto,
            "modelo_cargado": modelo_cargado,
            "modelo_ruta": ruta_cfg,
            "error": _ultimo_error if llama_habilitado else None,
        },
        "ollama": {
            "habilitado": ollama_habilitado,
            "instalado": ollama_instalado,
            "ejecutando": ollama_ejecutando,
            "host": "127.0.0.1:11434",
        },
        "modelos_gguf": modelos,
    }

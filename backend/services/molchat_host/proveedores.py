"""Proveedores de IA por cuenta: catálogo verificado, claves cifradas y autorización por destino.

Reparto de responsabilidades (la cerradura y la llave):

- El CATÁLOGO (nombre, familia, URL base, modelos) lo escribe MolChat en
  `src/molchat_agent/providers/catalogo.json`. Viaja en la llave, así que su
  hash está en el manifiesto y MolDesign lo lee sólo de la copia verificada.
- Las CLAVES y las AUTORIZACIONES viven en MolDesign, por cuenta
  (`provider_config_store`, cifrado en reposo). La interfaz de MolDesign las
  introduce; ninguna respuesta de la API devuelve una clave completa.
- El sidecar pide la clave en el momento de llamar. MolDesign sólo la entrega si
  la cuenta tiene la clave, autorizó la huella `proveedor@host` y el host que
  el sidecar va a usar es el del catálogo verificado. Así, cambiar la URL de un
  proveedor en una copia alterada no saca la clave de la cuenta.
"""
from __future__ import annotations

import concurrent.futures
import json
import os
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

import httpx

from services import provider_config_store as pcs
from services import red
from services.molchat_host import launcher

ESQUEMA_CATALOGO = "moldesign.molchat-catalogo/1"
#: Ruta del catálogo dentro de la copia de MolChat vendorizada.
CATALOGO_RELATIVO = Path("src") / "molchat_agent" / "providers" / "catalogo.json"
#: Familias de protocolo que el sidecar sabe hablar. Un catálogo con otra familia no se usa.
FAMILIAS = frozenset({"openai_chat", "anthropic", "gemini", "meta", "llama_server", "ollama"})
_ID = re.compile(r"[a-z0-9][a-z0-9-]{1,31}")
_CLAVE = re.compile(r"\S{8,512}")
_MODELO = re.compile(r"[\w./:+-]+")
_LOOPBACK = frozenset({"127.0.0.1", "localhost", "::1"})
_CACHE_LOCK = threading.Lock()
_CACHE_SCHEMA = 1
_OPENAI_NO_CHAT = (
    "embedding", "whisper", "tts-", "dall-e", "moderation",
    "babbage", "davinci", "sora", "audio-preview", "realtime", "transcribe",
)


class ProveedorError(Exception):
    """Una operación de proveedor no se puede hacer. `estado` es el código HTTP."""

    def __init__(self, estado: int, detalle: Any) -> None:
        super().__init__(str(detalle))
        self.estado = estado
        self.detalle = detalle


def _host(base_url: str) -> str:
    return (urlsplit(base_url).hostname or "").lower()


def leer_catalogo(carpeta: Path) -> list[dict[str, Any]]:
    """Entradas del catálogo de la copia `carpeta`. Lanza ValueError si el catálogo no es válido."""
    try:
        datos = json.loads((carpeta / CATALOGO_RELATIVO).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError("el catálogo de proveedores no se puede leer") from exc
    if not isinstance(datos, dict) or datos.get("schema") != ESQUEMA_CATALOGO:
        raise ValueError("catálogo de proveedores con esquema desconocido")
    entradas = datos.get("proveedores")
    if not isinstance(entradas, list) or not entradas:
        raise ValueError("el catálogo no trae proveedores")
    vistos: set[str] = set()
    limpias: list[dict[str, Any]] = []
    for e in entradas:
        if not isinstance(e, dict):
            raise ValueError("entrada de catálogo no es un objeto")
        pid = str(e.get("id", ""))
        if not _ID.fullmatch(pid) or pid in vistos:
            raise ValueError(f"id de proveedor no válido o repetido: {pid!r}")
        vistos.add(pid)
        familia = e.get("familia")
        if familia not in FAMILIAS:
            raise ValueError(f"{pid}: familia desconocida {familia!r}")
        base = str(e.get("base_url", ""))
        host = _host(base)
        scheme = urlsplit(base).scheme
        remoto = bool(e.get("remoto"))
        if not host:
            raise ValueError(f"{pid}: base_url sin host")
        if remoto and (scheme != "https" or host in _LOOPBACK):
            raise ValueError(f"{pid}: un proveedor remoto debe usar https fuera de la máquina")
        if not remoto and host not in _LOOPBACK:
            raise ValueError(f"{pid}: un proveedor local debe apuntar a la máquina")
        if remoto and not e.get("requiere_clave", True):
            raise ValueError(f"{pid}: un proveedor remoto necesita clave")
        limpias.append({
            "id": pid,
            "nombre": str(e.get("nombre", pid))[:80],
            "familia": familia,
            "base_url": base,
            "host": host,
            "remoto": remoto,
            "requiere_clave": bool(e.get("requiere_clave", True)),
            "modelo_por_defecto": str(e.get("modelo_por_defecto", "")),
            "modelos_ejemplo": [str(m) for m in e.get("modelos_ejemplo", [])][:20],
            "prefijo_clave": str(e.get("prefijo_clave", "")),
            "documentacion": str(e.get("documentacion", "")),
            "que_sale": str(e.get("que_sale", "")),
        })
    return limpias


def catalogo_verificado() -> tuple[list[dict[str, Any]] | None, str]:
    """(entradas, motivo): el catálogo de la copia incluida ya verificada, o None con el motivo."""
    carpeta, motivo = launcher.localizar()
    if carpeta is None:
        return None, motivo
    try:
        return leer_catalogo(carpeta), "ok"
    except ValueError as exc:
        return None, str(exc)


def _entrada(entradas: list[dict[str, Any]], proveedor: str) -> dict[str, Any]:
    for e in entradas:
        if e["id"] == proveedor:
            return e
    raise ProveedorError(404, f"proveedor desconocido: {proveedor}")


def _entradas_o_error() -> list[dict[str, Any]]:
    entradas, motivo = catalogo_verificado()
    if entradas is None:
        raise ProveedorError(503, f"MolChat no disponible: {motivo}")
    return entradas


def _exigir_red(e: dict[str, Any]) -> None:
    """El modo sin red manda sobre cualquier clave y autorización: nada remoto sale de la máquina."""
    if e["remoto"] and red.modo_offline():
        raise ProveedorError(403, {"motivo": "modo_offline"})


def _pista(clave: str) -> str:
    """Lo único de la clave que se muestra: los cuatro últimos caracteres."""
    return f"••••{clave[-4:]}" if len(clave) >= 8 else "••••"


def _cache_file() -> Path:
    """Caché JSON de modelos descubiertos por cuenta (junto al almacén, sin secretos)."""
    return pcs._STORE_DIR / "provider_models_cache.json"


def _leer_cache() -> dict[str, Any]:
    ruta = _cache_file()
    if not ruta.exists():
        return {"__schema__": _CACHE_SCHEMA, "cuentas": {}}
    try:
        datos = json.loads(ruta.read_text(encoding="utf-8"))
        if isinstance(datos, dict) and isinstance(datos.get("cuentas"), dict):
            return datos
    except (OSError, ValueError):
        pass
    return {"__schema__": _CACHE_SCHEMA, "cuentas": {}}


def _escribir_cache(datos: dict[str, Any]) -> None:
    ruta = _cache_file()
    ruta.parent.mkdir(parents=True, exist_ok=True)
    tmp = ruta.with_suffix(".tmp")
    tmp.write_text(json.dumps(datos, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, ruta)


def _cache_cuenta(user_id: str) -> dict[str, dict[str, Any]]:
    cuentas = _leer_cache().get("cuentas", {})
    propios = cuentas.get(user_id, {})
    return propios if isinstance(propios, dict) else {}


def _guardar_cache_modelos(user_id: str, registros: dict[str, dict[str, Any]]) -> None:
    with _CACHE_LOCK:
        datos = _leer_cache()
        cuenta = datos.setdefault("cuentas", {}).setdefault(user_id, {})
        for pid, reg in registros.items():
            cuenta[pid] = reg
        _escribir_cache(datos)


def _borrar_cache_proveedor(user_id: str, proveedor: str) -> None:
    with _CACHE_LOCK:
        datos = _leer_cache()
        cuenta = datos.get("cuentas", {}).get(user_id)
        if isinstance(cuenta, dict) and proveedor in cuenta:
            del cuenta[proveedor]
            _escribir_cache(datos)


def _limpiar_modelos(entrada: dict[str, Any], crudos: list[str]) -> list[str]:
    vistos: set[str] = set()
    salida: list[str] = []
    pid = entrada["id"]
    for raw in crudos:
        modelo = str(raw or "").strip()
        if not modelo or len(modelo) > 120 or not _MODELO.fullmatch(modelo):
            continue
        low = modelo.lower()
        if pid == "meta" and "contributor" in low:
            continue
        if pid == "openai" and any(tok in low for tok in _OPENAI_NO_CHAT):
            continue
        if modelo not in vistos:
            vistos.add(modelo)
            salida.append(modelo)
        if len(salida) >= 1000:
            break
    return salida


def _descubrir_modelos(entrada: dict[str, Any], api_key: str) -> tuple[list[str], str | None]:
    """Consulta el endpoint de modelos del proveedor. Nunca incluye la clave en el error."""
    base = entrada["base_url"].rstrip("/")
    familia = entrada["familia"]
    headers: dict[str, str] = {"Accept": "application/json", "User-Agent": "MolDesign/1.0"}
    if familia == "anthropic":
        url = f"{base}/v1/models"
        headers["x-api-key"] = api_key
        headers["anthropic-version"] = "2023-06-01"
    elif familia == "gemini":
        url = f"{base}/models"
        headers["x-goog-api-key"] = api_key
    elif familia == "ollama":
        url = f"{base}/api/tags"
    else:
        url = f"{base}/models"
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        if entrada["id"] == "opencode-go":
            headers["x-opencode-session"] = "moldesign-model-discovery"

    timeout = httpx.Timeout(4.0 if not entrada["remoto"] else 8.0, connect=2.0 if not entrada["remoto"] else 4.0)
    try:
        with httpx.Client(timeout=timeout, trust_env=False, follow_redirects=False) as cliente:
            resp = cliente.get(url, headers=headers)
    except httpx.RequestError:
        motivo = (f"{entrada['nombre']} no responde en {entrada['host']}"
                  if not entrada["remoto"]
                  else f"No se pudo conectar con {entrada['host']}")
        return [], motivo

    if resp.status_code in (401, 403):
        if entrada["id"] == "openai" and api_key.startswith("vck_"):
            return [], (
                f"Clave rechazada por {entrada['host']} (HTTP {resp.status_code}): "
                "parece una clave de Vercel AI Gateway (vck_); úsala en el proveedor «Vercel AI Gateway»."
            )
        return [], f"Clave rechazada por {entrada['host']} (HTTP {resp.status_code})"
    if resp.status_code >= 400 or resp.is_redirect:
        return [], f"{entrada['host']} devolvió HTTP {resp.status_code}"

    try:
        cuerpo = resp.json()
    except ValueError:
        return [], f"Respuesta no válida de {entrada['host']}"

    crudos: list[str] = []
    if familia == "ollama" and isinstance(cuerpo, dict):
        for item in cuerpo.get("models") or []:
            if isinstance(item, dict) and item.get("name"):
                crudos.append(str(item["name"]))
    elif familia == "gemini" and isinstance(cuerpo, dict):
        for item in cuerpo.get("models") or []:
            if not isinstance(item, dict):
                continue
            metodos = item.get("supportedGenerationMethods")
            if isinstance(metodos, list) and "generateContent" not in metodos:
                continue
            nombre = str(item.get("name") or "")
            if nombre.startswith("models/"):
                nombre = nombre[len("models/"):]
            if nombre:
                crudos.append(nombre)
    elif isinstance(cuerpo, dict):
        lista = cuerpo.get("data") if isinstance(cuerpo.get("data"), list) else cuerpo.get("models")
        if isinstance(lista, list):
            for item in lista:
                if isinstance(item, dict) and item.get("id"):
                    crudos.append(str(item["id"]))
                elif isinstance(item, str):
                    crudos.append(item)

    modelos = _limpiar_modelos(entrada, crudos)
    if not modelos:
        return [], f"{entrada['host']} no devolvió modelos compatibles"
    return modelos, None


def _vista(e: dict[str, Any], cfg: dict[str, Any], autorizados: dict[str, Any],
           activo: str | None, cache: dict[str, Any] | None = None) -> dict[str, Any]:
    clave = cfg.get("api_key") or ""
    if e["requiere_clave"]:
        autorizado = f"{e['id']}@{e['host']}" in autorizados
    else:
        autorizado = None  # un proveedor local no sale de la máquina: no hay nada que autorizar
    reg = cache if isinstance(cache, dict) else {}
    modelos_disp = [str(m) for m in (reg.get("modelos") or []) if isinstance(m, str)]
    return {
        "id": e["id"],
        "nombre": e["nombre"],
        "familia": e["familia"],
        "host": e["host"],
        "remoto": e["remoto"],
        "requiere_clave": e["requiere_clave"],
        "documentacion": e["documentacion"],
        "que_sale": e["que_sale"],
        "modelo": cfg.get("model") or e["modelo_por_defecto"],
        "modelos_ejemplo": e["modelos_ejemplo"],
        "modelos_disponibles": modelos_disp,
        "modelos_actualizado_en": reg.get("actualizado_en"),
        "modelos_error": reg.get("error"),
        "clave": {"configurada": bool(clave), "pista": _pista(clave)} if e["requiere_clave"] else None,
        "autorizado": autorizado,
        "habilitado": True if e["remoto"] else (cfg.get("enabled") is not False),
        "activo": activo == e["id"],
    }


def _activo(entradas: list[dict[str, Any]], user_id: str) -> str | None:
    """El proveedor activo, sólo si el catálogo lo sigue ofreciendo."""
    activo = pcs.load_active_provider(user_id)
    return activo if any(e["id"] == activo for e in entradas) else None


def estado(user_id: str) -> dict[str, Any]:
    """Catálogo verificado + lo que esta cuenta tiene. Nunca incluye una clave."""
    entradas, motivo = catalogo_verificado()
    if entradas is None:
        return {"disponible": False, "motivo": motivo, "activo": None, "proveedores": []}
    activo = _activo(entradas, user_id)
    autorizados = pcs.cargar_consentimientos(user_id)
    cache = _cache_cuenta(user_id)
    filas = [_vista(e, pcs.load_provider_config(e["id"], user_id), autorizados, activo, cache.get(e["id"]))
             for e in entradas]
    return {"disponible": True, "motivo": "ok", "activo": activo, "proveedores": filas}


def _uno(entradas: list[dict[str, Any]], proveedor: str, user_id: str) -> dict[str, Any]:
    e = _entrada(entradas, proveedor)
    return _vista(e, pcs.load_provider_config(proveedor, user_id),
                  pcs.cargar_consentimientos(user_id), pcs.load_active_provider(user_id),
                  _cache_cuenta(user_id).get(proveedor))


def _validar_modelo(e: dict[str, Any], modelo: str | None) -> str | None:
    if modelo is None or modelo == "":
        return None
    if len(modelo) > 120 or not _MODELO.fullmatch(modelo):
        raise ProveedorError(422, "nombre de modelo no válido")
    if e["id"] == "meta" and "contributor" in modelo.lower():
        raise ProveedorError(422, "modelo contributor no permitido")
    return modelo


def guardar_y_autorizar(user_id: str, proveedor: str, api_key: str, host_visto: str,
                        modelo: str | None = None) -> dict[str, Any]:
    """«Guardar y autorizar envío a <host>» en un solo paso.

    `host_visto` es el host que la interfaz mostró antes de pedir la clave. Si el
    catálogo ahora dice otro, no se guarda nada: el usuario debe volver a mirar.
    """
    entradas = _entradas_o_error()
    e = _entrada(entradas, proveedor)
    if not e["requiere_clave"]:
        raise ProveedorError(400, f"{e['nombre']} no usa clave: es local")
    if not _CLAVE.fullmatch(api_key or ""):
        raise ProveedorError(422, "la clave no tiene un formato válido")
    if host_visto != e["host"]:
        raise ProveedorError(409, {"motivo": "destino_cambiado", "destino_actual": e["host"]})
    elegido = _validar_modelo(e, modelo)
    pcs.borrar_consentimientos_de(user_id, proveedor)
    pcs.guardar_consentimiento(user_id, f"{proveedor}@{e['host']}", {
        "proveedor": proveedor,
        "host": e["host"],
        "url": e["base_url"],
        "otorgado_en": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    })
    pcs.save_provider_config(proveedor, user_id=user_id, api_key=api_key, model=elegido)
    return _uno(entradas, proveedor, user_id)


def retirar_clave(user_id: str, proveedor: str) -> dict[str, Any]:
    """Borra la clave de la cuenta, retira sus autorizaciones y limpia su caché de modelos."""
    entradas = _entradas_o_error()
    _entrada(entradas, proveedor)
    pcs.delete_provider_config(proveedor, user_id)
    pcs.borrar_consentimientos_de(user_id, proveedor)
    _borrar_cache_proveedor(user_id, proveedor)
    if pcs.load_active_provider(user_id) == proveedor:
        pcs.save_active_provider(None, user_id)  # type: ignore[arg-type]
    return _uno(entradas, proveedor, user_id)


def elegir_modelo(user_id: str, proveedor: str, modelo: str | None) -> dict[str, Any]:
    """Actualiza sólo el modelo elegido para un proveedor configurado o local."""
    entradas = _entradas_o_error()
    e = _entrada(entradas, proveedor)
    if e["requiere_clave"]:
        cfg = pcs.load_provider_config(proveedor, user_id)
        if not cfg.get("api_key"):
            raise ProveedorError(409, {"motivo": "sin_clave"})
        if f"{proveedor}@{e['host']}" not in pcs.cargar_consentimientos(user_id):
            raise ProveedorError(409, {"motivo": "sin_autorizacion"})
    elegido = _validar_modelo(e, modelo)
    pcs.save_provider_config(proveedor, user_id=user_id, model=elegido or "")
    return _uno(entradas, proveedor, user_id)


FetcherModelos = Callable[[dict[str, Any], str], tuple[list[str], str | None]]


def _ahora_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sincronizar_modelos_proveedor(
    user_id: str,
    proveedor: str,
    *,
    fetcher: FetcherModelos | None = None,
) -> dict[str, Any]:
    """Descubre los modelos disponibles de UN proveedor y los guarda en caché JSON.

    Para proveedores remotos exige red, clave y autorización previa: nunca envía bytes
    sin consentimiento explícito. No cambia el modelo elegido: eso lo decide la persona.
    """
    entradas = _entradas_o_error()
    e = _entrada(entradas, proveedor)
    _exigir_red(e)
    cfg = pcs.load_provider_config(proveedor, user_id)
    clave = cfg.get("api_key") or ""
    if e["requiere_clave"]:
        if not clave:
            raise ProveedorError(409, {"motivo": "sin_clave"})
        if f"{proveedor}@{e['host']}" not in pcs.cargar_consentimientos(user_id):
            raise ProveedorError(409, {"motivo": "sin_autorizacion"})
    elif cfg.get("enabled") is False:
        raise ProveedorError(409, {"motivo": "proveedor_apagado"})
    consulta = fetcher or _descubrir_modelos
    modelos, error = consulta(e, clave)
    previo = _cache_cuenta(user_id).get(proveedor) or {}
    # Si la red falló, conservamos la última lista buena del JSON y anotamos el error.
    finales = modelos if modelos else [str(m) for m in (previo.get("modelos") or []) if isinstance(m, str)]
    _guardar_cache_modelos(user_id, {
        proveedor: {
            "modelos": finales,
            "actualizado_en": _ahora_iso() if modelos else previo.get("actualizado_en"),
            "error": error,
        }
    })
    return _uno(entradas, proveedor, user_id)


def sincronizar_modelos_todos(
    user_id: str,
    *,
    fetcher: FetcherModelos | None = None,
) -> dict[str, Any]:
    """Actualiza la caché JSON de todos los proveedores autorizados y locales de la cuenta."""
    entradas, motivo = catalogo_verificado()
    if entradas is None:
        return {"disponible": False, "motivo": motivo, "activo": None, "proveedores": []}
    autorizados = pcs.cargar_consentimientos(user_id)
    consulta = fetcher or _descubrir_modelos
    sin_red = red.modo_offline()
    objetivos: list[tuple[dict[str, Any], str]] = []
    for e in entradas:
        if e["remoto"] and sin_red:
            continue  # se conserva su última lista; no se consulta
        if not e["requiere_clave"]:
            if pcs.load_provider_config(e["id"], user_id).get("enabled") is False:
                continue  # proveedor local apagado: no se sondea ni arranca
            objetivos.append((e, ""))
        else:
            clave = pcs.load_provider_config(e["id"], user_id).get("api_key") or ""
            if clave and f"{e['id']}@{e['host']}" in autorizados:
                objetivos.append((e, clave))
    if not objetivos:
        return estado(user_id)

    previos = _cache_cuenta(user_id)
    nuevos: dict[str, dict[str, Any]] = {}
    ahora = _ahora_iso()

    def _run(item: tuple[dict[str, Any], str]) -> tuple[str, list[str], str | None]:
        e, clave = item
        modelos, error = consulta(e, clave)
        return e["id"], modelos, error

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(4, len(objetivos))) as pool:
        for pid, modelos, error in pool.map(_run, objetivos):
            prev = previos.get(pid) or {}
            finales = modelos if modelos else [str(m) for m in (prev.get("modelos") or []) if isinstance(m, str)]
            nuevos[pid] = {
                "modelos": finales,
                "actualizado_en": ahora if modelos else prev.get("actualizado_en"),
                "error": error,
            }

    _guardar_cache_modelos(user_id, nuevos)
    return estado(user_id)


def _detener_llama_al_cambiar() -> None:
    """Al dejar de usar `llama-server` (o pasar a un proveedor online), libera su memoria."""
    try:
        from services.molchat_host import modelos_locales
        modelos_locales.detener_si_administrado()
    except Exception:
        pass


def elegir_activo(user_id: str, proveedor: str | None, modelo: str | None = None) -> dict[str, Any]:
    """Proveedor activo de la cuenta (o ninguno). Un remoto exige clave y autorización."""
    entradas = _entradas_o_error()
    if proveedor is None:
        pcs.save_active_provider(None, user_id)  # type: ignore[arg-type]
        _detener_llama_al_cambiar()
        return estado(user_id)
    e = _entrada(entradas, proveedor)
    if e["requiere_clave"]:
        cfg = pcs.load_provider_config(proveedor, user_id)
        if not cfg.get("api_key"):
            raise ProveedorError(409, {"motivo": "sin_clave"})
        if f"{proveedor}@{e['host']}" not in pcs.cargar_consentimientos(user_id):
            raise ProveedorError(409, {"motivo": "sin_autorizacion"})
    elif pcs.load_provider_config(proveedor, user_id).get("enabled") is False:
        raise ProveedorError(409, {"motivo": "proveedor_apagado"})
    elegido = _validar_modelo(e, modelo)
    if elegido is not None:
        pcs.save_provider_config(proveedor, user_id=user_id, model=elegido)
    pcs.save_active_provider(proveedor, user_id)
    if proveedor != "llama-server":
        _detener_llama_al_cambiar()
    return estado(user_id)


def credencial(user_id: str, proveedor: str | None, host: str) -> dict[str, Any]:
    """Lo que el sidecar necesita para llamar: modelo y, si el proveedor lo pide, la clave.

    Sólo se entrega si el host pedido es el del catálogo verificado y la cuenta
    autorizó esa huella. Quien llama no decide a dónde van los datos: MolDesign sí.
    """
    entradas = _entradas_o_error()
    elegido = proveedor or _activo(entradas, user_id)
    if not elegido:
        raise ProveedorError(409, {"motivo": "sin_proveedor_activo"})
    e = _entrada(entradas, elegido)
    if host.lower() != e["host"]:
        raise ProveedorError(403, {"motivo": "destino_distinto"})
    _exigir_red(e)
    cfg = pcs.load_provider_config(elegido, user_id)
    modelo = cfg.get("model") or e["modelo_por_defecto"]
    if not e["requiere_clave"]:
        if cfg.get("enabled") is False:
            raise ProveedorError(409, {"motivo": "proveedor_apagado"})
        if elegido == "llama-server":
            try:
                from services.molchat_host import modelos_locales
                modelos_locales.asegurar_llama_server_si_configurado(user_id)
            except Exception:
                pass
        return {"proveedor": elegido, "modelo": modelo, "api_key": None}
    clave = cfg.get("api_key") or ""
    if not clave:
        raise ProveedorError(403, {"motivo": "sin_clave"})
    if f"{elegido}@{e['host']}" not in pcs.cargar_consentimientos(user_id):
        raise ProveedorError(403, {"motivo": "sin_autorizacion"})
    return {"proveedor": elegido, "modelo": modelo, "api_key": clave}

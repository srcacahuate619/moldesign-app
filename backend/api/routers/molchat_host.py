"""Host mínimo del sidecar MolChat: estado y sesiones.

La UI no habla con el sidecar a ciegas: pregunta aquí si hay sidecar y pide
una sesión (token mh1 con scopes y caducidad corta) atada a SU cuenta. El
primer `/session` levanta el sidecar bajo demanda; un sidecar roto responde
503 con motivo y MolDesign sigue funcionando.
"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from api.dependencies import get_current_user
from core.config import get_settings
from core.models import UserORM
from services.molchat_host import launcher, modelos_locales, proveedores, sesion

router = APIRouter(prefix="/molchat-host", tags=["MolChatHost"])

#: La UI de escritorio es el cliente completo del panel. Incluye «transcribe» para el dictado
#: local offline con TinyASR empaquetado (`tools/tinyasr/`): en modo alojado el sidecar nunca
#: activa `faster-whisper`, y `POST /ai/speech-to-text` sigue deshabilitado, así que nada
#: descarga modelos de Hugging Face sin pedirlo.
PERMISOS_DE_UI = frozenset({"read", "chat", "plan", "approve", "cancel", "transcribe"})
CONTRATO = "moldesign.molchat/1"


def _url_backend(request: Request) -> str:
    # ASGI expone el puerto del socket, no la cabecera Host que controla el cliente.
    server = request.scope.get("server")
    if server and isinstance(server[1], int) and 0 < server[1] < 65536:
        return f"http://127.0.0.1:{server[1]}"
    return get_settings().molchat_moldesign_url


class PropiedadesSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    smiles: str = Field(min_length=1, max_length=2000)


@router.get("/contract")
def contrato(user: UserORM = Depends(get_current_user)) -> dict:
    """Versión y capacidades explícitas; no implica paridad de todo el catálogo."""
    return {"contract": CONTRATO, "capabilities": ["properties/1", "platform-actions/1"]}


@router.post("/properties")
async def propiedades(payload: PropiedadesSolicitud,
                       user: UserORM = Depends(get_current_user)) -> dict:
    """Descriptores reales del producto; se abstiene si la validación falla."""
    def calcular() -> dict:
        from chem.validator import validate_smiles
        from chem.properties import calculate_properties, calculate_reference_variants

        validacion = validate_smiles(payload.smiles)
        if not validacion.is_valid or not validacion.canonical_smiles:
            raise HTTPException(422, detail={"errors": validacion.errors})
        props = calculate_properties(validacion.canonical_smiles, run_admet_ai=False)
        return {
            "contract": "properties/1",
            "canonical_smiles": validacion.canonical_smiles,
            "source": f"MolDesign / {validacion.motor_canonico}",
            "warnings": validacion.warnings,
            "methods": {
                "mw": "RDKit Descriptors.MolWt (masa molecular promedio)",
                "logp": "RDKit Crippen.MolLogP (contribuciones atómicas)",
                "tpsa": "RDKit rdMolDescriptors.CalcTPSA (Ertl 2000) con includeSandP=False: suma sólo N y O; "
                        "el azufre y el fósforo no cuentan",
                "hbd": "RDKit Lipinski.NHOHCount (enlaces N-H y O-H)",
                "hba": "RDKit Lipinski.NOCount (número de átomos de N y O)",
                "qed": "RDKit QED.qed (estimación cuantitativa de drug-likeness, 0 a 1)",
                "lipinski": "Regla de Lipinski (1997): MW <= 500 Da, LogP <= 5, HBD <= 5, HBA <= 10 (se tolera 1 violación)",
            },
            # Los mismos descriptores con las definiciones de otras fuentes (PubChem: TPSA con S y P, aceptores
            # por patrones). No sustituyen a `properties`; permiten explicar una diferencia con un cálculo.
            "variants": calculate_reference_variants(validacion.canonical_smiles),
            "lipinski_thresholds": {"mw_max": 500, "logp_max": 5, "hbd_max": 5, "hba_max": 10},
            "lipinski_pass": props.lipinski_pass,
            "properties": {
                "mw": props.molecular_weight, "logp": props.log_p,
                "tpsa": props.tpsa, "hbd": props.hbd, "hba": props.hba,
                "rot_bonds": props.rotatable_bonds,
                "heavy_atoms": props.heavy_atom_count, "rings": props.ring_count,
                "qed": props.qed,
            },
        }
    return await asyncio.to_thread(calcular)


class SesionRespuesta(BaseModel):
    model_config = {"extra": "forbid"}

    token: str = Field(description="Sesión mh1 para el sidecar (Bearer, corta vida)")
    url: str = Field(description="URL loopback del sidecar (el puerto varía)")
    expira_en_s: int = Field(description="Segundos de vida del token")
    scopes: list[str] = Field(description="Permisos concedidos")


@router.get("/status")
def estado(request: Request) -> dict:
    """¿Hay sidecar? ¿Cuál? ¿En marcha? Sin autenticar: no expone datos."""
    return launcher.obtener_lanzador(_url_backend(request)).estado()


@router.post("/session", response_model=SesionRespuesta)
def sesion_nueva(request: Request, user: UserORM = Depends(get_current_user)) -> SesionRespuesta:
    """Levanta el sidecar si duerme y acuña una sesión para esta cuenta."""
    ajustes = get_settings()
    lanzador = launcher.obtener_lanzador(_url_backend(request))
    try:
        url = lanzador.arrancar()
    except launcher.LanzadorError as exc:
        raise HTTPException(503, str(exc)) from exc
    try:
        token = sesion.acunar(str(user.id), PERMISOS_DE_UI, ajustes.molchat_ttl_s)
    except sesion.SesionMolChatError as exc:
        raise HTTPException(503, str(exc)) from exc
    return SesionRespuesta(token=token, url=url,
                           expira_en_s=ajustes.molchat_ttl_s,
                           scopes=sorted(PERMISOS_DE_UI))


# ── Proveedores de IA por cuenta ─────────────────────────────────────────
# La clave la introduce la interfaz de MolDesign y se guarda por cuenta. Ninguna
# respuesta devuelve una clave completa; sólo `credencial` la entrega, y sólo al
# sidecar (sesión mh1), y sólo si la cuenta autorizó el host del catálogo.


class ClaveSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    api_key: str = Field(min_length=8, max_length=512)
    host_visto: str = Field(min_length=1, max_length=255,
                            description="Host que la interfaz mostró antes de pedir la clave")
    modelo: str | None = Field(default=None, max_length=120)


class ActivoSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    proveedor: str | None = Field(default=None, max_length=32)
    modelo: str | None = Field(default=None, max_length=120)


class ModeloSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    modelo: str | None = Field(default=None, max_length=120)


class CredencialSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    proveedor: str | None = Field(default=None, max_length=32)
    host: str = Field(min_length=1, max_length=255)


def _responder(operacion):
    try:
        return operacion()
    except proveedores.ProveedorError as exc:
        raise HTTPException(exc.estado, exc.detalle) from exc


def _extraer_bearer_mh1(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if not auth.startswith("Bearer mh1."):
        return None
    return auth[len("Bearer "):].strip()


def _cabeceras_de_navegador(request: Request) -> bool:
    """Las peticiones desde el navegador/WebView/iframe llevan cabeceras prohibidas
    por Fetch que el JS no puede eliminar (`Origin`, `Sec-Fetch-*`, `Referer`);
    el cliente httpx del sidecar Python no envía ninguna de ellas (A4)."""
    for cabecera in ("origin", "referer", "sec-fetch-mode", "sec-fetch-site", "sec-fetch-dest"):
        if request.headers.get(cabecera):
            return True
    return False


def _sesion_autorizada_para_credencial(request: Request, user: UserORM) -> bool:
    """Verifica A4: nunca desde navegador/iframe, token mh1 firmado y vigente con
    scope `credential` o `chat` (excluye tokens de sólo lectura `read`) y mismo `sub`.

    Contrato real con el sidecar vendorizado (revisión 2026-12-24, hallazgo #9):
    `tools/molchat/src/molchat_agent/bridge.py:214-244` reenvía a `/credencial` el
    mismo token `mh1` de la sesión del usuario (acuñado con `PERMISOS_DE_UI`, que
    incluye `chat` y excluye `credential`). Por eso se acepta `chat` aquí mientras
    el sidecar upstream no emita un token exclusivo `credential`: la barrera efectiva
    frente al navegador/WebView/iframe es `_cabeceras_de_navegador` (cabeceras
    prohibidas por Fetch) más la validación de `proveedor@host` contra catálogo."""
    if _cabeceras_de_navegador(request):
        return False
    token = _extraer_bearer_mh1(request)
    if not token:
        return False
    claims = sesion.verificar_para_plataforma(token)
    if claims is None:
        return False
    if claims.get("sub") != str(user.id):
        return False
    scopes = set(claims.get("scopes") or [])
    return bool(scopes & {"credential", "chat"})


class RevocarSesionSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str | None = Field(default=None, max_length=2048)


@router.post("/session/revoke")
def revocar_sesion(
    request: Request,
    payload: RevocarSesionSolicitud | None = None,
    user: UserORM = Depends(get_current_user),
) -> dict:
    """A5 (auditoría 1.0.4): revoca una sesión mh1 también en la plataforma."""
    candidato = (payload.token if payload and payload.token else None) or _extraer_bearer_mh1(request)
    if not candidato:
        raise HTTPException(400, "se requiere una sesión mh1 para revocar")
    claims = sesion.verificar_para_plataforma(candidato)
    if claims is None:
        # Idempotente si ya caducó o ya estaba revocado, sin filtrar identidad ajena.
        return {"revoked": True}
    if claims.get("sub") != str(user.id):
        raise HTTPException(403, "no puedes revocar una sesión de otra cuenta")
    sesion.revocar_jti(claims["jti"], claims["exp"])
    return {"revoked": True, "jti": claims["jti"]}


@router.get("/proveedores")
def proveedores_de_cuenta(user: UserORM = Depends(get_current_user)) -> dict:
    """Catálogo verificado de MolChat y el estado de esta cuenta. Sin claves."""
    return proveedores.estado(str(user.id))


@router.put("/proveedores/{proveedor}/clave")
def guardar_clave(proveedor: str, payload: ClaveSolicitud,
                  user: UserORM = Depends(get_current_user)) -> dict:
    """«Guardar y autorizar envío a <host>»: clave cifrada por cuenta y autorización del destino."""
    return _responder(lambda: proveedores.guardar_y_autorizar(
        str(user.id), proveedor, payload.api_key, payload.host_visto, payload.modelo))


@router.delete("/proveedores/{proveedor}/clave")
def retirar_clave(proveedor: str, user: UserORM = Depends(get_current_user)) -> dict:
    return _responder(lambda: proveedores.retirar_clave(str(user.id), proveedor))


@router.put("/proveedores/activo")
def elegir_activo(payload: ActivoSolicitud, user: UserORM = Depends(get_current_user)) -> dict:
    return _responder(lambda: proveedores.elegir_activo(str(user.id), payload.proveedor, payload.modelo))


@router.put("/proveedores/{proveedor}/modelo")
def elegir_modelo(proveedor: str, payload: ModeloSolicitud,
                  user: UserORM = Depends(get_current_user)) -> dict:
    return _responder(lambda: proveedores.elegir_modelo(str(user.id), proveedor, payload.modelo))


@router.post("/proveedores/modelos/sincronizar")
def sincronizar_todos_modelos(user: UserORM = Depends(get_current_user)) -> dict:
    """Actualiza la caché JSON de modelos de todos los proveedores autorizados y locales."""
    return _responder(lambda: proveedores.sincronizar_modelos_todos(str(user.id)))


@router.post("/proveedores/{proveedor}/modelos/sincronizar")
def sincronizar_modelos_de_proveedor(proveedor: str, user: UserORM = Depends(get_current_user)) -> dict:
    """Consulta y cachea la lista de modelos de un proveedor autorizado o local."""
    return _responder(lambda: proveedores.sincronizar_modelos_proveedor(str(user.id), proveedor))


@router.post("/credencial")
def credencial(payload: CredencialSolicitud, request: Request,
               user: UserORM = Depends(get_current_user)) -> dict:
    """Clave y modelo para una llamada del sidecar. Sólo con sesión mh1 verificada del sidecar; nunca desde la interfaz ni con scope de sólo lectura."""
    if not _sesion_autorizada_para_credencial(request, user):
        raise HTTPException(403, "las credenciales sólo se entregan al sidecar")
    return _responder(lambda: proveedores.credencial(str(user.id), payload.proveedor, payload.host))


class ConfigLocalModelSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ruta_modelo: str = Field(min_length=1, max_length=2048)
    activar: bool = True


@router.get("/local/estado")
def local_estado(escanear: bool = False, user: UserORM = Depends(get_current_user)) -> dict:
    """Estado de `llama-server` integrado, Ollama y modelos `.gguf` encontrados en esta máquina."""
    return modelos_locales.estado_local(str(user.id), escanear=escanear)


@router.post("/local/buscar")
def local_buscar(user: UserORM = Depends(get_current_user)) -> dict:
    """Re-escanea el equipo en busca de archivos `.gguf` locales."""
    return modelos_locales.estado_local(str(user.id), escanear=True)


@router.post("/local/llama-server/iniciar")
def local_llama_iniciar(payload: ConfigLocalModelSolicitud,
                        user: UserORM = Depends(get_current_user)) -> dict:
    """Arranca `llama-server` en el puerto local con el `.gguf` elegido por el usuario."""
    try:
        return modelos_locales.iniciar_llama_server(str(user.id), payload.ruta_modelo, activar=payload.activar)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


class ToggleLocalProveedorSolicitud(BaseModel):
    model_config = ConfigDict(extra="forbid")
    habilitado: bool


@router.put("/local/{proveedor}/habilitado")
def local_toggle_habilitado(
    proveedor: str,
    payload: ToggleLocalProveedorSolicitud,
    user: UserORM = Depends(get_current_user),
) -> dict:
    """Enciende o apaga un proveedor local (`llama-server` u `ollama`) para esta cuenta."""
    try:
        return modelos_locales.configurar_habilitado_local(str(user.id), proveedor, payload.habilitado)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/local/llama-server/detener")
def local_llama_detener(user: UserORM = Depends(get_current_user)) -> dict:
    """Detiene el proceso `llama-server` gestionado por MolDesign."""
    return modelos_locales.detener_llama_server(str(user.id))

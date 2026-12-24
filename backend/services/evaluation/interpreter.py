"""
services/evaluation/interpreter.py

Interpretacion narrativa de resultados usando IA.

Proveedores (en orden de fallback):
  1. Local LLM (llama-server.exe, Qwen2.5 1.5B) — default, offline, gratis
  2. Ollama (si esta instalado) — mas rapido, mas modelos
  3. Claude (Anthropic API) — mejor calidad
  4. Gemini (Google API)
  5. OpenAI-compatible (configurable)

Regla: la IA no calcula quimica ni altera numeros. Solo transforma
resultados ya calculados en una explicacion computacional objetiva y prudente,
sin afirmar actividad biologica, eficacia ni seguridad.

Los cuatro escalones de arriba son cuatro destinos, y tres de ellos pueden estar
fuera de esta máquina. Hasta MOLCHAT-NET-006 ninguno pasaba por la puerta de
`services/consent.py`: el reporte IA era el tercer camino a la red —después
del turno de MolChat y de las herramientas de `services/red.py`— y el único
sin autorizar. Lo que salía por él no es poco: el SMILES de la molécula, el
receptor, la afinidad y, cuando la cuenta tiene memoria, un extracto de sus
evaluaciones anteriores.
"""

from __future__ import annotations

import httpx
import anthropic

from core.config import get_settings
from core.models import AIReportRequest
from utils.logger import get_logger

settings = get_settings()
log = get_logger(__name__)

import json


class ReporteBloqueado(RuntimeError):
    """El reporte habría salido de esta máquina sin que la cuenta lo autorizara.

    Se distingue de «no disponible» a propósito. Devolver `None` aquí sería el
    mismo error que ya costó cuatro componentes en este árbol: un fallo con
    causa accionable convertido en un hueco silencioso.

    Y sobre todo: lo que se responde por este camino **no se persiste**. El
    reporte se cachea en `ai_report` y se sirve desde ahí para siempre; guardar
    un aviso de consentimiento en ese campo dejaría a la molécula sin reporte
    incluso después de autorizar el destino.
    """


def _bloqueo(provider_id: str, base_url: str | None, user_id: str | None) -> str:
    """Qué impide mandar este reporte hacia ese proveedor, o `""` si nada.

    Misma puerta que el turno de MolChat, y el destino se calcula igual que
    allí: `ollama` apuntado a otra máquina sale de aquí, y apuntado a
    `localhost` —que es el valor por defecto— no. Así el camino local, que es el
    que el §8 pide inequívoco, sigue sin fricción.
    """
    from services.consent import destino_propuesto, motivo_de_bloqueo

    return motivo_de_bloqueo(destino_propuesto(provider_id, base_url), user_id)

def build_ai_messages(request: AIReportRequest) -> list[dict]:
    smiles = request.molecule_smiles
    receptor = request.target_name
    score_breakdown = request.score_breakdown
    total_score = getattr(score_breakdown, "total_score", None) if score_breakdown is not None else None
    score = round(total_score, 1) if total_score is not None else "N/A"
    afinidad = round(request.affinity_kcal, 2)
    le_val = getattr(score_breakdown, "ligand_efficiency", None) if score_breakdown is not None else None
    le = round(le_val, 3) if le_val is not None else "N/A"
    lle_val = getattr(score_breakdown, "lipophilic_efficiency", None) if score_breakdown is not None else None
    lle = round(lle_val, 2) if lle_val is not None else "N/A"
    sa_score = round(request.properties.sa_score, 2)
    hotspots = request.hotspots_hit if request.hotspots_hit else []

    # ── Memoria de cuenta ─────────────────────────────────────────
    # Antes se inyectaba contexto de `memory_store` (la memoria del asistente
    # interno). Con el corte (Fase 6.6) ese almacén ya no existe: el reporte
    # describe sólo esta evaluación, sin extractos de otras.
    memory_context = ""

    system_prompt = f"""Eres un asistente de análisis computacional estructural. Escribe un único párrafo describiendo objetivamente qué muestran y qué NO muestran estas salidas computadas contra el receptor {receptor}, basándote ESTRICTAMENTE en el JSON proporcionado.
REGLAS CRÍTICAS:
1. NUNCA inventes números. Usa exactamente los valores del JSON.
2. Si la lista "residuos_clave_alcanzados" está vacía ([]), DEBES decir explícitamente que la molécula no alcanzó los hotspots en esta corrida.
3. No uses saludos, viñetas ni títulos. Escribe un solo párrafo continuo.
4. "indice_compuesto_heredado_0_100" es un indice historico de MolDesign, no una medida del potencial: no juzgues la molecula por el y, si lo citas, llamalo indice compuesto heredado.
5. REGLA CRÍTICA: PROHIBIDO afirmar o sugerir actividad biológica, eficacia terapéutica, unión confirmada al receptor, seguridad ni idoneidad como candidato a fármaco. No afirmes que el compuesto sea activo, eficaz, seguro ni un candidato a fármaco: nada en estas salidas computadas sostiene esa clase de conclusión.
6. Describe también lo que estas salidas NO muestran: la afinidad de Vina es una señal computada de ranking, no una medida experimental de energía libre ni una concentración activa."""
    # La regla de comparar con evaluaciones previas sólo tiene sentido si llega ese contexto. Desde el corte de la
    # memoria de cuenta (Fase 6.6) nunca llega, y la regla invitaba a citar comparaciones que el modelo no tenía
    # (segunda opinión, 2026-11-15).
    if memory_context:
        system_prompt += "\n7. Puedes comparar con evaluaciones previas del usuario si estan disponibles abajo."

    # El índice compuesto (`total_score`) no ordena mejor que la afinidad de Vina (SUP-02, NO_GO) y la interfaz lo
    # rotula «índice compuesto heredado»; antes viajaba al modelo como «score general sobre 100» y el párrafo lo
    # presentaba como la nota de la molécula (D-07 de la investigación de 1.0.4).
    data = {
        "molecula": smiles,
        "indice_compuesto_heredado_0_100": score,
        "afinidad_kcal_mol": afinidad,
        "eficiencia_ligando_LE": le,
        # La LLE se define con pKi/pIC50 medidos; ésta sale de la afinidad de Vina, y el
        # nombre de la clave lo dice para que el párrafo no la presente como la medida.
        "LLE_aparente_proxy_de_Vina": lle,
        "accesibilidad_sintetica_SA": sa_score,
        "residuos_clave_alcanzados": hotspots,
    }

    user_prompt = f"```json\n{json.dumps(data, indent=2)}\n```"
    if memory_context:
        user_prompt = memory_context + "\n\n---\n\n" + user_prompt

    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]

def build_ai_prompt(request: AIReportRequest) -> str:
    messages = build_ai_messages(request)
    return messages[0]["content"] + "\n\n" + messages[1]["content"]

async def generate_claude_report(request: AIReportRequest) -> str | None:
    """Genera reporte usando Claude (Anthropic)."""
    if not settings.anthropic_api_key:
        return None
    falta = _bloqueo("claude", None, request.user_id)
    if falta:
        raise ReporteBloqueado(falta)
    try:
        client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key)
        response = await client.messages.create(
            model=settings.anthropic_model,
            max_tokens=800,
            temperature=0.5,
            messages=[{"role": "user", "content": build_ai_prompt(request)}]
        )
        return response.content[0].text.strip()
    except Exception as e:
        log.warning("Fallo en Anthropic (posible falta de saldo)", error=str(e))
        return None

async def generate_gemini_report(request: AIReportRequest) -> str | None:
    """Genera reporte usando Google Gemini 1.5 Flash vía REST API."""
    if not settings.gemini_api_key:
        log.error("Clave de API de Gemini no configurada.")
        return None

    falta = _bloqueo("gemini", None, request.user_id)
    if falta:
        raise ReporteBloqueado(falta)

    url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent"
    headers = {"x-goog-api-key": settings.gemini_api_key}
    payload = {
        "contents": [{
            "parts": [{"text": build_ai_prompt(request)}]
        }],
        "generationConfig": {
            "temperature": 0.5,
            "maxOutputTokens": 800
        }
    }

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            res = await client.post(url, json=payload, headers=headers)
            if res.status_code != 200:
                log.error("Error en Gemini API", status=res.status_code, body=res.text)
                return None

            data = res.json()
            return data['candidates'][0]['content']['parts'][0]['text'].strip()
    except Exception as e:
        log.error("Excepción en Gemini API", error=str(e))
        return None

async def generate_local_report(request: AIReportRequest) -> str | None:
    """Genera reporte usando el LLM local Qwen2.5 (llama-server.exe, sin Ollama)."""
    try:
        from services.llm.local_llm import get_local_llm, is_local_llm_available
        if not is_local_llm_available():
            return None

        llm = get_local_llm()
        if llm is None or not llm.load():
            return None

        # Multi-turno nativo: pasamos messages directo al wrapper.
        # ANTES: aplanaba en system+user y llamaba `generate_with_cache` (MÉTODO
        # QUE NUNCA EXISTIÓ → AttributeError silencioso涝aba el path del reporte
        # local desde la migration a llama-server).
        # AHORA: llama a `generate(messages=...)` que manda directo a
        # /v1/chat/completions con la estructura de turnos preservada.
        messages = build_ai_messages(request)
        if not messages:
            return None

        result = llm.generate(messages=messages, max_tokens=512, temperature=0.1)
        return result or None
    except ImportError:
        return None
    except Exception as e:
        log.warning("local_llm_failed", error=str(e))
        return None


async def generate_ollama_report(request: AIReportRequest) -> str | None:
    """Genera reporte usando Ollama localmente en el servidor Ubuntu."""
    if not settings.ollama_base_url:
        return None

    falta = _bloqueo("ollama", settings.ollama_base_url, request.user_id)
    if falta:
        raise ReporteBloqueado(falta)

    url = f"{settings.ollama_base_url.rstrip('/')}/api/chat"
    payload = {
        "model": settings.ollama_model,
        "messages": build_ai_messages(request),
        "stream": False,
        "options": {
            "temperature": 0.1,
            "num_predict": 800
        }
    }

    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            res = await client.post(url, json=payload)
            if res.status_code != 200:
                log.error("Error en Ollama API", status=res.status_code, body=res.text)
                return None

            data = res.json()
            return data.get('message', {}).get('content', '').strip()
    except Exception as e:
        log.error("Excepción en Ollama API", error=str(e))
        return None

async def stream_ollama_report(request: AIReportRequest):
    """
    Generador asincrono para streaming de IA local.
    Prueba Local LLM primero, luego Ollama, luego APIs.
    """
    # 1. Local LLM (llama-server.exe + Qwen2.5 1.5B)
    try:
        from services.llm.local_llm import get_local_llm, is_local_llm_available
        if is_local_llm_available():
            llm = get_local_llm()
            if llm and llm.load():
                # Multi-turno nativo: pasamos messages directo.
                # ANTES: `for token in llm.generate_stream(...)` (SINCRONO) → TypeError
                # porque generate_stream es `async def` desde la migration.
                # AHORA: `async for token in llm.generate_stream(messages=...)`.
                messages = build_ai_messages(request)
                if messages:
                    async for token in llm.generate_stream(messages=messages):
                        yield token
                    return
    except Exception:
        pass

    # 2. Ollama — sólo si el destino no sale de la máquina o la cuenta lo autorizó.
    # El SSE no es un camino distinto por ser SSE: manda lo mismo que el síncrono.
    falta = _bloqueo("ollama", settings.ollama_base_url, request.user_id)
    if falta:
        raise ReporteBloqueado(falta)

    url = f"{settings.ollama_base_url.rstrip('/')}/api/chat"
    payload = {
        "model": settings.ollama_model,
        "messages": build_ai_messages(request),
        "stream": True,
        "options": {"temperature": 0.1, "num_predict": 800},
    }
    try:
        async with httpx.AsyncClient(timeout=120.0) as client:
            async with client.stream("POST", url, json=payload) as response:
                if response.status_code != 200:
                    yield "Error conectando con la IA local."
                    return
                async for line in response.aiter_lines():
                    if not line: continue
                    try:
                        data = json.loads(line)
                        if "message" in data and "content" in data["message"]:
                            yield data["message"]["content"]
                    except json.JSONDecodeError:
                        pass
    except Exception:
        yield "Error en la generacion del reporte (Timeout/Desconexion)."

async def generate_ai_report(request: AIReportRequest) -> str | None:
    """
    Orquestador de reportes con fallback automatico.
    Prioridad: Local LLM -> Ollama -> Claude -> Gemini.

    Un destino sin autorizar no es un proveedor caído, así que no corta la
    cadena: se anota y se sigue probando, por si el siguiente sí está
    autorizado. Pero si al final no hubo reporte y sí hubo destinos bloqueados,
    se dice cuál y por qué. Devolver `None` en ese caso sería contar como «no se
    pudo generar» lo que en realidad fue «no te dejé mandarlo».
    """
    # 1. Local LLM (llama-server.exe + Qwen2.5 1.5B, default, offline)
    report = await generate_local_report(request)
    if report:
        log.info("Reporte generado con Local LLM (llama-server + Qwen2.5)")
        return report

    bloqueos: list[str] = []
    for nombre, generar in (
        (f"Ollama ({settings.ollama_model})", generate_ollama_report),
        ("Claude", generate_claude_report),
        ("Gemini", generate_gemini_report),
    ):
        try:
            report = await generar(request)
        except ReporteBloqueado as bloqueo:
            log.info("reporte_ia_no_enviado", proveedor=nombre)
            bloqueos.append(str(bloqueo))
            continue
        if report:
            log.info(f"Reporte generado con {nombre}")
            return report

    if bloqueos:
        raise ReporteBloqueado(bloqueos[0])
    return None


async def safe_generate_ai_report(request: AIReportRequest) -> str | None:
    """Wrapper con manejo de errores para endpoints HTTP.

    `ReporteBloqueado` no se traga: es la única respuesta de este módulo que el
    investigador puede accionar, y este `except Exception` la convertiría en el
    `None` que la interfaz muestra como «no se pudo generar el reporte».
    """
    try:
        return await generate_ai_report(request)
    except ReporteBloqueado:
        raise
    except Exception as e:
        log.error("ai_report_generation_failed", error=str(e))
        return None

import { getApiUrl, resetApiUrl } from "./config";
import { getActiveLocale } from "./localeActivo";

// Incidente 2026-10-07: sólo request() de api.ts recuperaba un puerto obsoleto.
// Preflight de Evaluación, visores, PRO, MolChat y otros clientes hacían fetch
// directo y podían quedarse en «Failed to fetch» aunque el motor ya estuviera
// en otro puerto. Todos usan ahora este transporte; config.ts sigue siendo
// el único dueño de la dirección y siempre consulta a Rust en escritorio.
// Ver docs/auditorias/arranque_idioma_ipc_2026-10-07.md.
let revalidation: Promise<string | null> | null = null;

async function revalidateBackend(failedBase: string): Promise<string | null> {
  // Otra petición puede haber recuperado ya el puerto mientras ésta fallaba.
  const current = await getApiUrl().catch(() => null);
  if (current && current !== failedBase) return current;
  if (!revalidation) {
    revalidation = Promise.resolve()
      .then(() => {
        resetApiUrl();
        return getApiUrl();
      })
      .catch(() => null)
      .finally(() => {
        revalidation = null;
      });
  }
  const next = await revalidation;
  return next && next !== failedBase ? next : null;
}

/** Tiempo máximo por defecto de una petición JSON al backend local. */
export const BACKEND_FETCH_TIMEOUT_MS = 60_000;
/** Tope dedicado para `/pro/admet` (carga en frío de modelos ADMET-AI sin colgarse indefinidamente). */
export const ADMET_FETCH_TIMEOUT_MS = 300_000;

export type BackendFetchInit = RequestInit & { timeoutMs?: number | null };

// Rutas que por naturaleza duran más que un timeout normal: streaming, descargas
// largas, artefactos de Molcy y cómputo local en CPU (informes LLM, MM-GBSA,
// panel de selectividad y preparación Meeko de receptores subidos). Se excluyen
// explícitamente del timeout automático de 60 s. `/pro/admet` tiene su propio
// límite largo (`ADMET_FETCH_TIMEOUT_MS`) en vez de espera indefinida.
const RUTAS_SIN_TIMEOUT = [
  "/stream",
  "/events",
  "/sse",
  "/download",
  "/export",
  "/dossier",
  "/pdf",
  "/video",
  "/molcy/trabajos/",
  "/ai-report",
  "/pro/mmgbsa",
  "/pro/selectivity",
  "/targets/upload",
] as const;

function timeoutPorDefectoPara(path: string): number | null {
  const ruta = (path.split("?")[0] ?? "").toLowerCase();
  if (RUTAS_SIN_TIMEOUT.some((fragmento) => ruta.includes(fragmento))) return null;
  if (ruta.includes("/pro/admet")) return ADMET_FETCH_TIMEOUT_MS;
  return BACKEND_FETCH_TIMEOUT_MS;
}

function conIdioma(headers: HeadersInit | undefined): HeadersInit {
  const idioma = getActiveLocale();
  if (!headers) return { "Accept-Language": idioma };

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    if (headers.has("Accept-Language")) return headers;
    const copia = new Headers(headers);
    copia.set("Accept-Language", idioma);
    return copia;
  }

  if (Array.isArray(headers)) {
    if (headers.some(([nombre]) => nombre.toLowerCase() === "accept-language")) return headers;
    return [...headers, ["Accept-Language", idioma] as [string, string]];
  }

  if (Object.keys(headers).some((nombre) => nombre.toLowerCase() === "accept-language")) {
    return headers;
  }
  // Objeto plano: se conserva el formato plano para no romper a los llamadores ni
  // aserciones que inspeccionan `headers.Authorization`, `Content-Type`, etc.
  return { ...(headers as Record<string, string>), "Accept-Language": idioma };
}

function esAbortError(error: unknown): boolean {
  return (error instanceof Error || error instanceof DOMException) && error.name === "AbortError";
}

/**
 * Transporte común para REST, preflight, binarios y SSE del backend local.
 * Un error de red revalida el puerto con Rust y sólo reenvía si cambió.
 * Las respuestas HTTP, las cancelaciones y los timeouts propios nunca disparan
 * esa recuperación.
 *
 * Inyecta `Accept-Language` con el idioma activo si el llamador no lo pasó.
 * Por defecto aplica un timeout de 60 s (salvo en streaming/descargas largas o
 * con `timeoutMs: 0 | null`), combinado con la señal del llamador.
 */
export async function fetchBackend(path: string, init?: BackendFetchInit): Promise<Response> {
  const base = await getApiUrl();
  const { timeoutMs, signal: callerSignal, headers: callerHeaders, ...restInit } = init ?? {};

  const timeoutDefecto = timeoutPorDefectoPara(path);
  const duracionTimeout =
    timeoutMs === undefined
      ? timeoutDefecto
      : typeof timeoutMs === "number" && timeoutMs > 0
        ? timeoutMs
        : null;
  const usarTimeout = duracionTimeout !== null;

  let timeoutController: AbortController | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  let signal: AbortSignal | undefined = callerSignal ?? undefined;
  let limpiarEnlaceLlamador: (() => void) | null = null;

  if (usarTimeout) {
    timeoutController = new AbortController();
    timeoutId = setTimeout(() => {
      timedOut = true;
      timeoutController?.abort();
    }, duracionTimeout);

    if (callerSignal) {
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
        signal = AbortSignal.any([callerSignal, timeoutController.signal]);
      } else {
        const puente = new AbortController();
        const trasladarLlamador = () => puente.abort(callerSignal.reason);
        if (callerSignal.aborted) trasladarLlamador();
        else callerSignal.addEventListener("abort", trasladarLlamador, { once: true });
        timeoutController.signal.addEventListener("abort", () => puente.abort(), { once: true });
        limpiarEnlaceLlamador = () => callerSignal.removeEventListener("abort", trasladarLlamador);
        signal = puente.signal;
      }
    } else {
      signal = timeoutController.signal;
    }
  }

  const headers = conIdioma(callerHeaders);
  const requestInit: RequestInit = signal
    ? { ...restInit, headers, signal }
    : { ...restInit, headers };

  const limpiar = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    limpiarEnlaceLlamador?.();
    limpiarEnlaceLlamador = null;
  };

  const ejecutar = async (url: string): Promise<Response> => {
    try {
      return await globalThis.fetch(url, requestInit);
    } catch (error) {
      if (timedOut) {
        throw new DOMException(
          `Request to ${path} timed out after ${duracionTimeout} ms`,
          "TimeoutError",
        );
      }
      throw error;
    }
  };

  try {
    try {
      return await ejecutar(`${base}${path}`);
    } catch (error) {
      if (timedOut || callerSignal?.aborted || esAbortError(error)) throw error;
      const next = await revalidateBackend(base);
      // Un error de red no demuestra que un POST no se procesara. No reenviar a
      // ciegas al mismo puerto; una revalidación tampoco ordena reiniciar el motor.
      if (timedOut || callerSignal?.aborted || !next) throw error;
      return await ejecutar(`${next}${path}`);
    }
  } finally {
    limpiar();
  }
}

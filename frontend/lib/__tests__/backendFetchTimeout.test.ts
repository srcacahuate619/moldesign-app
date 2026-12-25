import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  getApiUrl: vi.fn(async () => "http://127.0.0.1:9999"),
  resetApiUrl: vi.fn(),
}));
vi.mock("../config", () => ({
  getApiUrl: () => config.getApiUrl(),
  resetApiUrl: (...args: unknown[]) => config.resetApiUrl(...args),
}));

import { ADMET_FETCH_TIMEOUT_MS, BACKEND_FETCH_TIMEOUT_MS, fetchBackend } from "../backendFetch";
import { setActiveLocale } from "../localeActivo";
import { mockFetch } from "../../vitest.setup";

function nuevaPeticionQueEscuchaSenal() {
  return mockFetch.mockImplementation((async (_url: unknown, init?: RequestInit) => {
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  }) as unknown as () => Promise<Response>);
}

describe("timeouts de fetchBackend", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    config.resetApiUrl.mockClear();
    setActiveLocale("es");
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("aborta por timeout propio sin confundirlo con error de puerto ni filtrar timeoutMs al fetch global", async () => {
    vi.useFakeTimers();
    nuevaPeticionQueEscuchaSenal();

    const promesa = fetchBackend("/evaluation/status/t1", { timeoutMs: 100 });
    const rechazo = promesa.catch((error) => error);
    await vi.advanceTimersByTimeAsync(100);
    const error = await rechazo;

    expect(error).toMatchObject({ name: "TimeoutError" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [, init] = mockFetch.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(init).not.toHaveProperty("timeoutMs");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("timeoutMs null o 0 desactiva el timeout; las rutas de streaming/descargas también quedan exentas", async () => {
    vi.useFakeTimers();
    for (const [ruta, extra] of [
      ["/evaluation/status/t1", { timeoutMs: null }],
      ["/evaluation/status/t1", { timeoutMs: 0 }],
      ["/evaluation/stream/t1", {}],
      ["/evaluation/cohort-runs/r1/dossier/preview", {}],
      ["/molcy/trabajos/j1/fotograma", {}],
      ["/molcy/trabajos/j1/video/download", {}],
    ] as const) {
      mockFetch.mockReset();
      let abortada = false;
      mockFetch.mockImplementation((async (_url: unknown, init?: RequestInit) => {
        init?.signal?.addEventListener("abort", () => { abortada = true; });
        return await new Promise<Response>(() => {});
      }) as unknown as () => Promise<Response>);
      const promesa = fetchBackend(ruta, extra as { timeoutMs?: number | null });
      void promesa.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);
      expect(abortada, ruta).toBe(false);
    }
  });

  it("/pro/admet usa un tope largo propio (no muere a 60s ni queda sin límite indefinido)", async () => {
    vi.useFakeTimers();
    nuevaPeticionQueEscuchaSenal();
    expect(ADMET_FETCH_TIMEOUT_MS).toBeGreaterThan(BACKEND_FETCH_TIMEOUT_MS);

    let settled = false;
    const promesa = fetchBackend("/pro/admet/mol-1", { method: "POST" });
    const rechazo = promesa.catch((error) => {
      settled = true;
      return error;
    });

    await vi.advanceTimersByTimeAsync(BACKEND_FETCH_TIMEOUT_MS + 10_000);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(ADMET_FETCH_TIMEOUT_MS - BACKEND_FETCH_TIMEOUT_MS - 10_000);
    const error = await rechazo;
    expect(settled).toBe(true);
    expect(error).toMatchObject({ name: "TimeoutError" });
  });

  it("un timeout no dispara revalidateBackend", async () => {
    vi.useFakeTimers();
    nuevaPeticionQueEscuchaSenal();
    const promesa = fetchBackend("/health", { timeoutMs: 50 });
    const rechazo = promesa.catch((error) => error);
    await vi.advanceTimersByTimeAsync(50);
    await rechazo;
    expect(config.resetApiUrl).not.toHaveBeenCalled();
  });
});

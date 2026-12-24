import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/auth", () => ({
  useAuth: () => ({ isLoading: false, user: { user_id: "language-test" } }),
}));

import { LanguageProvider, useLanguage } from "../LanguageContext";
import { fetchBackend } from "../../lib/backendFetch";
import { setActiveLocale } from "../../lib/localeActivo";
import { resetApiUrl, setApiUrlFromPort } from "../../lib/config";
import { mockFetch, mockTauriInvoke, setTauriEnv } from "../../vitest.setup";

const wrapper = ({ children }: { children: ReactNode }) => <LanguageProvider>{children}</LanguageProvider>;
const lastFetchCall = () => mockFetch.mock.calls.at(-1)! as unknown as Parameters<typeof window.fetch>;

describe("el idioma se inyecta en fetchBackend, sin monkey-patch global", () => {
  beforeEach(() => {
    setTauriEnv(false);
    resetApiUrl();
    setApiUrlFromPort(8007);
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(new Response("{}"));
    setActiveLocale("es");
  });

  afterEach(() => {
    resetApiUrl();
    setActiveLocale("es");
  });

  it.each(["en", "es"] as const)("arranca en %s sin alterar window.fetch ni el IPC, assets o terceros", async (locale) => {
    localStorage.setItem("moldesign_locale:user:language-test", locale);
    const { result, unmount } = renderHook(() => useLanguage(), { wrapper });
    await waitFor(() => expect(result.current.locale).toBe(locale));

    // LanguageProvider ya no parchea window.fetch: las peticiones ajenas al
    // backend conservan exactamente la misma configuración (sin clonar `init`).
    expect(window.fetch).toBe(mockFetch);
    for (const url of [
      "http://ipc.localhost/ensure_backend",
      "ipc://localhost/plugin%3Aevent%7Clisten",
      "/registro/index.json",
      "data:application/wasm;base64,AGFzbQ==",
      "https://api.devnet.solana.com",
      "http://127.0.0.1:8008/health",
    ]) {
      const init = { method: "POST", body: "{}", headers: { "Tauri-Callback": "123" } };
      await window.fetch(url, init);
      expect(mockFetch).toHaveBeenLastCalledWith(url, init);
      expect(lastFetchCall()[1]).toBe(init);
    }

    unmount();
    expect(window.fetch).toBe(mockFetch);
  });

  it("fetchBackend envía Accept-Language con el idioma activo y conserva cuerpo, sesión, cabeceras y señal", async () => {
    localStorage.setItem("moldesign_locale:user:language-test", "en");
    const { result, unmount } = renderHook(() => useLanguage(), { wrapper });
    await waitFor(() => expect(result.current.locale).toBe("en"));

    // Primer uso en escritorio: apiUrlSnapshot() todavía no sabe el puerto
    // (Tauri lo resolverá con ensure_backend). La petición igualmente lleva idioma.
    setTauriEnv(true);
    resetApiUrl();
    mockTauriInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "ensure_backend") return { state: "ready", port: 8011, detail: null };
      throw new Error(`Unexpected: ${cmd}`);
    });
    const controller = new AbortController();
    const body = JSON.stringify({ smiles: "CCO" });
    const init = {
      method: "POST",
      body,
      headers: {
        Authorization: "Bearer test",
        "Content-Type": "application/json",
        "X-Test": "preserved",
      },
      signal: controller.signal,
    };

    await fetchBackend("/evaluation/preflight", init);

    const [url, options] = lastFetchCall() as [string, RequestInit & { timeoutMs?: unknown }];
    expect(url).toBe("http://127.0.0.1:8011/evaluation/preflight");
    expect(options.method).toBe("POST");
    expect(options.body).toBe(body);
    expect(options.timeoutMs).toBeUndefined();
    expect(options.signal).toBeInstanceOf(AbortSignal);
    // Se conserva el formato plano de cabeceras (no se sustituye por Headers).
    expect(options.headers).toEqual(expect.objectContaining({
      Authorization: "Bearer test",
      "Content-Type": "application/json",
      "X-Test": "preserved",
      "Accept-Language": "en",
    }));
    expect(Object.prototype.toString.call(options.headers)).toBe("[object Object]");
    // La señal del llamador sigue propagándose a la petición combinada.
    controller.abort();
    expect(options.signal?.aborted).toBe(true);

    act(() => result.current.setLocale("es"));
    act(() => setApiUrlFromPort(8012));
    await fetchBackend("/health");
    const [urlDespues, optionsDespues] = lastFetchCall() as [string, RequestInit];
    expect(urlDespues).toBe("http://127.0.0.1:8012/health");
    expect(new Headers(optionsDespues.headers).get("Accept-Language")).toBe("es");
    unmount();
  });

  it("respeta una cabecera Accept-Language propia del llamador sin duplicarla", async () => {
    localStorage.setItem("moldesign_locale:user:language-test", "en");
    const { result, unmount } = renderHook(() => useLanguage(), { wrapper });
    await waitFor(() => expect(result.current.locale).toBe("en"));

    await fetchBackend("/health", { headers: { "accept-language": "es-ES" } });
    const [, options] = lastFetchCall() as [string, RequestInit];
    const headers = options.headers as Record<string, string>;
    expect(headers["accept-language"]).toBe("es-ES");
    expect(Object.keys(headers).some((key) => key.toLowerCase() === "accept-language" && key !== "accept-language")).toBe(false);
    unmount();
  });
});

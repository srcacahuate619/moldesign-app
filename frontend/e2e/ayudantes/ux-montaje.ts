import { expect, type Page } from "@playwright/test";

export const temas = ["dark", "light"] as const;
export const idiomas = ["es", "en"] as const;
export type Tema = typeof temas[number];
export type Idioma = typeof idiomas[number];

const api = "http://127.0.0.1:8999"; // Puerto simulado por pretest:e2e y pretest:ux.
export const marcoMolChat = `${api}/__t04_molchat`;
const cuenta = "ux-t04";

export async function abrirSuperficie(page: Page, ruta: string, tema: Tema, idioma: Idioma, conMarco = false) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const login = ruta === "/login";
  await page.addInitScript(({ login, cuenta, tema, idioma }) => {
    if (location.hostname !== "127.0.0.1" || location.port !== "3100") return;
    if (login) {
      // Selecciona el formulario local. El puente ausente hace que el
      // autoacceso termine sin invitado y deja visible el formulario manual.
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {} });
      return;
    }
    localStorage.setItem("moldesign_auth", JSON.stringify({
      token: "token-t04", refreshToken: "refresh-t04",
      user: { user_id: cuenta, username: "QA", email: "qa@local.test" },
    }));
    localStorage.setItem(`moldesign_theme:user:${cuenta}`, tema);
    localStorage.setItem(`moldesign_locale:user:${cuenta}`, idioma);
  }, { login, cuenta, tema, idioma });

  const respuestas: Record<string, unknown> = {
    "/targets": [], "/evaluation/cohorts": [], "/evaluation/engines": { docking: [], peptido: [] },
    "/moldex": { total: 0, results: [] },
    "/history/evaluations": { total: 0, items: [], page: 1, has_next: false, has_prev: false },
    "/history/stats": { total_evaluations: 0, completed_evaluations: 0, failed_evaluations: 0, unique_targets: 0 },
    "/blockchain/health": { available: false, network: "devnet" },
    "/molcy/fuentes": { moldex: [], receptores: [] },
    "/molcy/renderizador": { disponible: false, motivo: null },
    "/molcy/blender": { instalado: false, descarga_bytes: 0, version: "5.2.2", configuracion: {}, estado: "inactivo" },
    "/molcy/addon": { estado: "inactivo" },
    "/molcy/salida": { disponible: false, global: null, problema: null, predeterminada: "QA" },
    "/molcy/trabajos": { trabajos: [] },
    "/molchat-host/status": { disponible: conMarco, motivo: "", version: "QA" },
    "/molchat-host/session": { url: marcoMolChat, token: "molchat-t04", expira_en_s: 3600 },
  };
  await page.route(`${api}/**`, (route) => {
    const path = new URL(route.request().url()).pathname.replace(/\/$/, "");
    const headers = {
      "Access-Control-Allow-Origin": "http://127.0.0.1:3100",
      "Access-Control-Allow-Headers": "authorization, content-type, accept-language",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    return Object.hasOwn(respuestas, path)
      ? route.fulfill({ headers, json: respuestas[path] })
      : route.fulfill({ headers, status: 503, json: { detail: "Backend fuera del montaje T-04" } });
  });
  if (conMarco) {
    // Documento inerte de otro origen. Sirve para tabular hacia y desde el
    // marco sin cargar MolChat ni hacer aserciones sobre su interfaz.
    await page.route(marcoMolChat, (route) => route.fulfill({
      contentType: "text/html", body: '<html lang="es"><button>QA</button></html>',
    }));
  }

  await page.goto(ruta);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("lang", idioma);
  await expect(html).toHaveClass(new RegExp(`\\b${login ? "dark" : tema}\\b`));
  await expect(page.getByTestId("keep-alive-loader")).toBeHidden();
  await page.waitForLoadState("networkidle");
  expect(new URL(page.url()).pathname.replace(/\/$/, "") || "/").toBe(ruta);
  if (login && tema === "light") {
    // Las preferencias tienen dueño. El formulario sin cuenta arranca en
    // oscuro; la muestra clara sólo comprueba sus estilos bajo esa clase.
    await html.evaluate(async (el) => {
      el.classList.replace("dark", "light");
      // Deja que Chromium registre las transiciones del cambio de tema
      // antes de leer colores y estilos que todavía podrían interpolarse.
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const transiciones = document.getAnimations().filter((a) => a instanceof CSSTransition);
      await Promise.allSettled(transiciones.map((a) => a.finished));
    });
  }
  await expect(html).toHaveClass(new RegExp(`\\b${tema}\\b`));
}

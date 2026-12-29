import { expect, test, type Locator, type Page } from "@playwright/test";
import { persistedResult } from "./fixtures/persisted-result.mjs";

const API = "http://127.0.0.1:8999";
const target = {
  pdb_id: "7E2Y", name: "Receptor de prueba", organism: "Homo sapiens",
  resolution: 3, chain: "R", structural_family: "gpcr",
  therapeutic_family: "psiquiatria", is_hot: false,
};

test.beforeEach(async ({ page }) => {
  // Alineado con `expect.timeout` (20 s) de playwright.config.ts: en runners
  // Windows de 2 vCPU con Edge, el primer clic tras montar Ketcher WASM en
  // /evaluation puede superar 10 s aunque la acción sea válida.
  page.setDefaultTimeout(20_000);
  await page.addInitScript(() => {
    localStorage.setItem("moldesign_auth", JSON.stringify({
      token: "token-dialogos", refreshToken: "refresh-dialogos",
      user: { user_id: "dialogos", username: "QA", email: "qa@local.test" },
    }));
  });
  const result = {
    ...persistedResult(),
    docking_poses: [
      { rank: 1, affinity: -8.4, rmsd_lb: 0, rmsd_ub: 0 },
      { rank: 2, affinity: -8, rmsd_lb: 1, rmsd_ub: 2 },
    ],
  };
  await page.route(`${API}/**`, (route) => {
    const path = new URL(route.request().url()).pathname.replace(/\/$/, "");
    const headers = { "Access-Control-Allow-Origin": "http://127.0.0.1:3100" };
    if (path === "/evaluation/stream/task-alice") {
      return route.fulfill({ headers, contentType: "text/event-stream",
        body: 'data: {"type":"pipeline_done","timestamp":"2026-08-27T12:00:00.000Z"}\n\n' });
    }
    if (path === "/pro/anti-targets") return route.fulfill({ headers, status: 503, json: { detail: "QA" } });
    const json = path === "/targets" ? [target]
      : path === "/evaluation/cohorts" || path === "/molcy/trabajos" ? []
      : path === "/evaluation/engines" ? { docking: [], peptido: [] }
      : path === "/moldex" ? { total: 2, results: ["uno", "dos"].map((id) => ({
        id, entry_id: id, name: `Ficha ${id}`, smiles: "CCO", smiles_hash: id,
        target, metrics: { affinity: -8.4 }, provenance: {}, blockchain: { certified: false },
        scientific_warnings: [], hotspots_hit: null,
      })) }
      : path === "/blockchain/health" ? { available: false, network: "devnet" }
      : path === "/molchat-host/status" ? { disponible: false, motivo: "QA" }
      : path === "/sar/molecule-alice" ? { analogs: [{ name: "Análogo QA", smiles: "CCO", similarity: 0.9 }] }
      : path === "/evaluation/result/molecule-alice" ? result
      : path === "/evaluation/status/task-alice" ? { status: "SUCCESS", progress: 100, result }
      : {};
    return route.fulfill({ headers, json });
  });
});

async function comprobarDialogo(page: Page, dialog: Locator, opener: Locator, parent?: Locator) {
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  const stops = dialog.locator(
    "button:visible, a[href]:visible, input:visible, select:visible, textarea:visible, summary:visible, iframe:visible",
  ).and(dialog.locator(":not(:disabled, [tabindex='-1'], [inert] *, [aria-hidden='true'] *)"));
  await expect(stops.first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  await stops.last().focus();
  await page.keyboard.press("Tab");
  await expect(stops.first()).toBeFocused();
  await stops.first().focus();
  await page.keyboard.press("Shift+Tab");
  await expect(stops.last()).toBeFocused();
  await stops.first().focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  if (parent) {
    await expect(parent).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  } else {
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  }
}

async function abrirEvaluacion(page: Page, conResultados = false) {
  await page.goto("/evaluation");
  await page.getByRole("button", { name: /crear un caso|nuevo caso/i }).first().click();
  const create = page.getByRole("dialog", { name: "Nuevo caso" });
  await create.getByLabel("Nombre").fill("Caso de teclado");
  await create.getByRole("button", { name: "Crear un caso", exact: true }).click();
  await expect(create).toBeHidden();
  if (!conResultados) return;

  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("moldesign_case:dialogos:"));
    if (!key) throw new Error("No se guardó el caso de prueba");
    const record = JSON.parse(localStorage.getItem(key)!);
    record.runs = [{
      taskId: "task-alice", moleculeId: "molecule-alice", executionState: "completed",
      startedAt: "2026-08-27T11:59:00.000Z", finishedAt: "2026-08-27T12:00:00.000Z",
    }];
    localStorage.setItem(key, JSON.stringify(record));
  });
  await page.reload();
  await page.getByRole("button", { name: /Caso de teclado/ }).first().click();
  await expect(page.getByText(/Receptor persistido/).first()).toBeVisible();
}

for (const { title, opener } of [
  { title: "about-title", opener: /Acerca de MolDesign/ },
  { title: "legal-title", opener: /Legal, privacidad y licencias/ },
]) {
  test(`SH-09 teclado en ${title}`, async ({ page }) => {
    await page.goto("/");
    const optionsOpener = page.getByRole("button", { name: /^Opciones$/i });
    await optionsOpener.click();
    const options = page.locator('[aria-labelledby="options-panel-title"]');
    const button = page.getByRole("button", { name: opener }).first();
    await button.click();
    await comprobarDialogo(page, page.locator(`[aria-labelledby="${title}"]`), button, options);
    await comprobarDialogo(page, options, optionsOpener);
  });
}

test("EC-11 Escape en Subir receptor conserva el catálogo y su bloqueo", async ({ page }) => {
  await page.goto("/evaluation/batch");
  const opener = page.getByRole("button", { name: /Abrir catálogo de receptores/i });
  await opener.click();
  const catalog = page.locator('[aria-labelledby="target-selector-title"]');
  const upload = catalog.getByRole("button", { name: /Subir receptor/i }).first();
  await upload.click();
  await comprobarDialogo(page, page.locator('[aria-labelledby="custom-receptor-title"]'), upload, catalog);
  await comprobarDialogo(page, catalog, opener);
});

test("SH-09 Escape vuelve del documento a Licencias y luego a Opciones", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^Opciones$/i }).click();
  const opener = page.getByRole("button", { name: /Legal, privacidad y licencias/ }).first();
  await opener.click();
  const dialog = page.locator('[aria-labelledby="legal-title"]');
  await dialog.getByRole("tab", { name: "Licencias" }).click();
  const inventory = dialog.getByRole("button", { name: "Inventario completo" });
  await inventory.click();
  await expect(inventory).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(inventory).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("EC-11 Escape en Crear variante conserva el catálogo", async ({ page }) => {
  await page.goto("/evaluation/batch");
  await page.getByRole("button", { name: /Abrir catálogo de receptores/i }).click();
  const catalog = page.locator('[aria-labelledby="target-selector-title"]');
  await catalog.getByRole("tab", { name: /Demostración/i }).click();
  const opener = catalog.getByRole("button", { name: /Crear variante/i }).first();
  await opener.click();
  await comprobarDialogo(page, page.locator('[aria-labelledby="variant-title"]'), opener, catalog);
});

test("EC-11 ciclo de teclado en Parámetros", async ({ page }) => {
  await abrirEvaluacion(page);
  const opener = page.getByRole("button", { name: /Parámetros de la evaluación/i }).first();
  await opener.click();
  const options = page.locator('[aria-labelledby="pro-options-title"]');
  const help = options.getByRole("button", { name: /Más información sobre/i }).first();
  await help.click();
  const nested = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: /Cerrar ayuda/i }) }).last();
  await comprobarDialogo(page, nested, help, options);
  await comprobarDialogo(page, options, opener);
});

test("ER-08 el comparador de poses bloquea el fondo y restaura el disparador", async ({ page }) => {
  await abrirEvaluacion(page, true);
  await page.locator("summary").filter({ hasText: /^Comparar poses$/ }).first().click();
  const opener = page.getByRole("button", { name: /Abrir comparación 3D/i }).first();
  await opener.click();
  await comprobarDialogo(page, page.locator('[aria-labelledby="pose-comparison-title"]'), opener);
});

test("ER-08 el detalle SAR se abre y se cierra por teclado", async ({ page }) => {
  await abrirEvaluacion(page, true);
  await page.getByRole("tab", { name: /^Análisis$/i }).click();
  await page.locator("#advanced-tab-sar").click();
  const opener = page.getByRole("button", { name: /Análogo QA/i });
  const ficha = page.getByRole("dialog", { name: "Ficha del análogo" });
  // El panel puede volver a pedir los análogos (su efecto depende de `t`) y desmontar la lista un instante:
  // si eso ocurre entre el foco y el Enter, la pulsación no llega. Se repite foco + Enter hasta que abre.
  // Falló así en la suite completa (desarrollo y CI pública del 2026-12-19) y nunca aislada.
  await expect(async () => {
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(ficha).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await comprobarDialogo(page, ficha, opener);
});

test("ER-08 ciclo de teclado en el detalle de selectividad", async ({ page }) => {
  await abrirEvaluacion(page, true);
  await page.getByRole("tab", { name: /^Análisis$/i }).click();
  await page.locator("#advanced-tab-selectivity").click();
  const opener = page.getByRole("button", { name: /Saber más/i }).first();
  await opener.click();
  await comprobarDialogo(page, page.getByRole("dialog", { name: /hERG|5-HT2B/i }), opener);
});

test("HI-04 ciclo de teclado en el historial del caso", async ({ page }) => {
  await abrirEvaluacion(page, true);
  const opener = page.getByRole("button", { name: /Evaluaciones anteriores/i }).first();
  await opener.click();
  await comprobarDialogo(page, page.locator('[aria-labelledby="case-run-history-title"]'), opener);
});

test("MX-07 ciclo de teclado en el comparador de fichas", async ({ page }) => {
  await page.goto("/moldex");
  const card = (name: string) => page.locator("article").filter({ has: page.getByText(name, { exact: true }) });
  await card("Ficha uno").getByRole("button", { name: /^Comparar$/i }).click();
  await card("Ficha dos").getByRole("button", { name: /^Comparar$/i }).click();
  // Desde 96f3132c el comparador se abre solo al marcar la segunda ficha; «Abrir comparación» lo reabre.
  const dialogo = page.locator('[aria-labelledby="pose-comparison-title"]');
  await expect(dialogo).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialogo).toBeHidden();
  const opener = page.getByRole("button", { name: /^Abrir comparación$/i });
  await opener.click();
  await comprobarDialogo(page, dialogo, opener);
});

test("MX-08 ciclo de teclado en el panel del reporte sin PDF", async ({ page }) => {
  await page.route(`${API}/blockchain/certificate/**`, (route) => route.fulfill({
    status: 404, headers: { "Access-Control-Allow-Origin": "http://127.0.0.1:3100" },
    json: { detail: "PDF de prueba no disponible" },
  }));
  await page.goto("/moldex");
  const opener = page.getByRole("button", { name: /Ver reporte/i }).first();
  await opener.click();
  await comprobarDialogo(page, page.locator('[aria-labelledby="moldex-report-title"]'), opener);
});

test("HI-04 ciclo de teclado en Registro de integridad", async ({ page }) => {
  await page.goto("/moldex");
  const opener = page.getByRole("button", { name: /Registrar en Solana/i }).first();
  await opener.click();
  await comprobarDialogo(page, page.locator('section[role="dialog"]').first(), opener);
});

test("SH-12 ciclo de teclado en el anfitrión de MolChat", async ({ page }) => {
  await page.goto("/");
  const opener = page.locator('button[aria-controls="molchat-host-panel"]');
  await opener.click();
  // H2-04: MolChat es un panel lateral no-modal (acoplado o flotante) que no
  // bloquea el scroll ni la interacción del espacio de trabajo subyacente, pero
  // sí responde a Escape devolviendo el foco al botón disparador.
  const panel = page.locator("#molchat-host-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("aria-modal", "false");
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  await panel.getByRole("button").first().focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(opener).toBeFocused();
});

test("SH-05 ciclo de teclado en el menú móvil", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await page.goto("/");
  const opener = page.getByRole("button", { name: /Abrir menú/i }).first();
  await opener.click();
  await comprobarDialogo(page, page.locator('[aria-labelledby="mobile-nav-title"]'), opener);
});

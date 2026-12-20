import { expect, test, type Page } from "@playwright/test";
import { persistedResult } from "./fixtures/persisted-result.mjs";

// Mismo montaje que dialogos-teclado.spec.ts: un caso con una corrida terminada y el backend simulado.
const API = "http://127.0.0.1:8999";
const target = {
  pdb_id: "7E2Y", name: "Receptor de prueba", organism: "Homo sapiens",
  resolution: 3, chain: "R", structural_family: "gpcr", therapeutic_family: "psiquiatria", is_hot: false,
};

test.beforeEach(async ({ page }) => {
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => {
    localStorage.setItem("moldesign_auth", JSON.stringify({
      token: "token-ec10", refreshToken: "refresh-ec10",
      user: { user_id: "ec10", username: "QA", email: "qa@local.test" },
    }));
  });
  const result = persistedResult();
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
      : path === "/blockchain/health" ? { available: false, network: "devnet" }
      : path === "/molchat-host/status" ? { disponible: false, motivo: "QA" }
      : path === "/evaluation/result/molecule-alice" ? result
      : path === "/evaluation/status/task-alice" ? { status: "SUCCESS", progress: 100, result }
      : {};
    return route.fulfill({ headers, json });
  });
});

async function crearCaso(page: Page, conResultado: boolean) {
  await page.goto("/evaluation");
  await page.getByRole("button", { name: /crear un caso|nuevo caso/i }).first().click();
  const create = page.getByRole("dialog", { name: "Nuevo caso" });
  await create.getByLabel("Nombre").fill("Caso EC-10");
  await create.getByRole("button", { name: "Crear un caso", exact: true }).click();
  await expect(create).toBeHidden();
  if (!conResultado) return;
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("moldesign_case:ec10:"));
    if (!key) throw new Error("No se guardó el caso de prueba");
    const record = JSON.parse(localStorage.getItem(key)!);
    record.runs = [{
      taskId: "task-alice", moleculeId: "molecule-alice", executionState: "completed",
      startedAt: "2026-08-27T11:59:00.000Z", finishedAt: "2026-08-27T12:00:00.000Z",
    }];
    localStorage.setItem(key, JSON.stringify(record));
  });
  await page.reload();
  await page.getByRole("button", { name: /Caso EC-10/ }).first().click();
  await expect(page.getByText(/Receptor persistido/).first()).toBeVisible();
}

test("EC-10 sin resultado no se ofrece «Ver resultados»", async ({ page }) => {
  await crearCaso(page, false);
  await expect(page.getByRole("button", { name: /Ejecutar evaluación/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Ver|Ocultar) resultados/ })).toHaveCount(0);
});

test("EC-10 con un resultado abierto se puede preparar otra evaluación aunque falte el ligando", async ({ page }) => {
  await crearCaso(page, true);
  await expect(page.getByRole("button", { name: /^(Ver|Ocultar) resultados/ })).toBeVisible();
  const preparar = page.getByRole("button", { name: /Preparar otra evaluación/ });
  await expect(preparar).toBeEnabled();
  await expect(preparar).not.toHaveAttribute("aria-describedby", "run-blocked-reason");
  await preparar.click();
  // Abre la configuración: el mismo botón pasa a ejecutar, y ahí sí manda lo que falte.
  await expect(page.getByRole("button", { name: /Ejecutar evaluación/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Preparar otra evaluación/ })).toHaveCount(0);
});

import { expect, test, type Page } from "@playwright/test";
import type { PreflightReport } from "../lib/preflight";

/**
 * Un caso que guardó el dibujo donde va el SMILES se recupera de su corrida, sólo si alguien lo pide.
 *
 * El daño viene de `lib/indigoEnFila.ts` (2026-12-29), ya corregido; el molfile de abajo es el que dejó en un caso real.
 * Corre el Ketcher de verdad: al recuperar, su eco no puede volver a cambiar el ligando.
 */
const API = "http://127.0.0.1:8999";
const DUENO = "rescate", CASO = "caso-roto";
const HUELLA = "sha256:ea44e03b43d0496a2a067f4fa2dedbba6ebf4c5b7441cf523ff2698b859deeec";
const ASPIRINA = "CC(=O)Oc1ccccc1C(=O)O";
const DIBUJO = [
  "",
  "  -INDIGO-12292606292D",
  "",
  " 13 13  0  0  0  0  0  0  0  0999 V2000",
  "    3.1045   -5.4187    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    3.6045   -4.5527    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    3.1045   -3.6867    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "    4.6045   -4.5527    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "    5.1045   -5.4187    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    4.6045   -6.2848    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    5.1045   -7.1508    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    6.1045   -7.1508    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    6.6045   -6.2848    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    6.1045   -5.4187    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    6.6045   -4.5527    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    6.1045   -3.6867    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "    7.6045   -4.5527    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0  0  0  0",
  "  2  3  2  0  0  0  0",
  "  2  4  1  0  0  0  0",
  "  4  5  1  0  0  0  0",
  "  5  6  4  0  0  0  0",
  "  6  7  4  0  0  0  0",
  "  7  8  4  0  0  0  0",
  "  8  9  4  0  0  0  0",
  "  9 10  4  0  0  0  0",
  " 10  5  4  0  0  0  0",
  " 10 11  1  0  0  0  0",
  " 11 12  2  0  0  0  0",
  " 11 13  1  0  0  0  0",
  "M  END",
  "",
].join("\n");
const AVISO_GENERICO = /Hay evidencia recuperable/;
const target = {
  pdb_id: "7E2Y", name: "Receptor de prueba", organism: "Homo sapiens",
  resolution: 3, chain: "R", structural_family: "gpcr", therapeutic_family: "psiquiatria", is_hot: false,
};
const corrida = {
  taskId: "tarea-1", executionState: "completed", startedAt: "2026-12-25T11:20:45.489Z", finishedAt: "2026-12-25T11:22:10.908Z",
  moleculeId: "mol-1", inputFingerprint: HUELLA, ligandSmiles: ASPIRINA, affinityKcal: -5.85,
};
const informe = (smiles: string): PreflightReport => ({
  schema_version: 4, generated_at: "2026-12-30T08:00:00Z", execution_route: "docking_vina", input_fingerprint: HUELLA,
  input_document: "{}", technical_blockers: [], warnings: [], not_evaluated: [], controls: [],
  preparation_diff: { state: "no_evaluado", reason: "", source: null, route_input: null, removed: null, preserved: null },
  receptor: { reference: "7E2Y", pdb_id: "7E2Y", chain: "R", origin: "curado", source_available: true, source_sha256: null,
    prepared_available: true, prepared_sha256: null, prepared_compatible: true, prepared_chains: ["R"] },
  ligand: { input_smiles: smiles, canonical_smiles: smiles, smiles_hash: null, molecular_formula: "C9H8O4", heavy_atom_count: 13,
    error: null, vina_atom_compatibility: { evaluated: true, supported: true, unsupported_elements: [] } },
  effective_config: { grid_center: [0, 0, 0], grid_size: [22, 22, 22], grid_center_origin: "curado", grid_size_origin: "curado",
    derived_box: null, hotspots: [], hotspots_origin: "ninguno", docking_engine: "vina", exhaustiveness: 8, num_poses: 9,
    seed: 42, conformers: 1, pipeline_config: null, heteroatom_policy: { route: "docking_vina", waters: "", metals: "",
      organic_cofactors: "", organic_cofactors_kept: [], cofactors_whitelist_declared: [], cofactors_whitelist_applied: false,
      source: "" } },
});

type Pedido = { ruta: string; cuerpo: { smiles?: string; molfile?: string | null } | null };
async function abrir(page: Page, runs: unknown[]) {
  const pedidos: Pedido[] = [];
  page.setDefaultTimeout(30_000);
  const respuestas: Record<string, unknown> = {
    "/targets": [target], "/evaluation/cohorts": [], "/molcy/trabajos": [], "/evaluation/engines": { docking: [], peptido: [] },
    "/blockchain/health": { available: false, network: "devnet" }, "/molchat-host/status": { disponible: false, motivo: "QA" },
    "/chem/elevacion": { dibujo: { fuente: "ketcher", motivo: null } },
  };
  await page.route(`${API}/**`, (route) => {
    const pedido = route.request();
    const ruta = new URL(pedido.url()).pathname.replace(/\/$/, "");
    const headers = {
      "Access-Control-Allow-Origin": "http://127.0.0.1:3100",
      "Access-Control-Allow-Headers": "authorization, content-type, accept-language",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    };
    if (pedido.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const cuerpo = pedido.method() === "POST" ? pedido.postDataJSON() as Pedido["cuerpo"] : null;
    if (pedido.method() === "POST") pedidos.push({ ruta, cuerpo });
    if (ruta === "/evaluation/preflight") return route.fulfill({ headers, json: informe(cuerpo?.smiles ?? "") });
    return Object.hasOwn(respuestas, ruta)
      ? route.fulfill({ headers, json: respuestas[ruta] })
      : route.fulfill({ headers, status: 503, json: { detail: "Fuera del montaje" } });
  });
  const at = "2026-12-29T12:29:08.727Z";
  const caso = {
    schemaVersion: 7, id: CASO, ownerUserId: DUENO, name: "Caso roto", createdAt: at, updatedAt: at, lastOpenedAt: at,
    status: "review", storage: { mode: "browser", label: "Guardado en este navegador" }, activeView: "evaluation",
    context: { studyKind: "explore-hypothesis" }, archived: false, runs, ...(runs.length ? { activeRun: runs.at(-1) } : {}),
    inputs: { receptor: { pdbId: "7E2Y", chain: "R", origin: "curado" }, ligand: { inputSmiles: DIBUJO } },
  };
  await page.addInitScript(({ dueno, caso }) => {
    localStorage.setItem("moldesign_auth", JSON.stringify({
      token: "token-rescate", refreshToken: "refresh-rescate", user: { user_id: dueno, username: "QA", email: "qa@local.test" },
    }));
    const clave = `moldesign_case:${dueno}:${caso.id}`;
    if (!localStorage.getItem(clave)) localStorage.setItem(clave, JSON.stringify(caso));
  }, { dueno: DUENO, caso });
  await page.goto("/evaluation");
  await page.getByRole("button", { name: /Caso roto/ }).first().click();
  await expect(page.getByTestId("recuperar-ligando")).toBeVisible({ timeout: 60_000 });
  return pedidos;
}
const guardado = (page: Page) => page.evaluate(
  ([dueno, caso]) => JSON.parse(localStorage.getItem(`moldesign_case:${dueno}:${caso}`)!), [DUENO, CASO]);

test("recupera el SMILES de la corrida, sin evaluar nada, y el caso vuelve a reconocerla", async ({ page }) => {
  const pedidos = await abrir(page, [corrida]);
  const aviso = page.getByTestId("recuperar-ligando");
  await expect(aviso).toContainText("es esa misma molécula");
  await expect(page.getByText(AVISO_GENERICO)).toHaveCount(0); // Un solo aviso del mismo hecho.
  await page.waitForTimeout(1_500);
  expect((await guardado(page)).inputs.ligand.inputSmiles).toBe(DIBUJO); // Sin pulsar, nada cambia.

  await aviso.getByRole("button", { name: "Recuperar SMILES" }).click();
  await expect(aviso).toContainText("vuelve a corresponder a este caso");
  await page.waitForTimeout(2_500); // El eco de Ketcher y el guardado del caso.
  const despues = await guardado(page);
  expect(despues.inputs.ligand).toEqual({ inputSmiles: ASPIRINA, canonicalSmiles: ASPIRINA });
  expect(despues.preflight.fingerprint).toBe(HUELLA);
  expect(despues.runs).toHaveLength(1);
  expect(despues.runs[0]).toMatchObject(corrida);
  await expect(page.getByText(AVISO_GENERICO)).toHaveCount(0);
  expect(pedidos.filter((p) => p.ruta.startsWith("/evaluation")).map((p) => [p.ruta, p.cuerpo?.smiles]))
    .toEqual([["/evaluation/preflight", ASPIRINA]]);

  await aviso.getByRole("button", { name: "Cerrar" }).click();
  await expect(aviso).toHaveCount(0);
});

test("sin corridas no promete recuperarlo: el dibujo sigue en el editor y basta con escribir el SMILES", async ({ page }) => {
  const pedidos = await abrir(page, []);
  const aviso = page.getByTestId("recuperar-ligando");
  await expect(aviso).toContainText("escribe o pega su SMILES");
  await expect(aviso.getByRole("button")).toHaveCount(0);
  // El lienzo enseña la molécula: los cuatro oxígenos de la aspirina (Ketcher escribe cada letra por separado).
  const lienzo = page.getByTestId("editor-del-caso");
  await expect(lienzo.locator("svg text").filter({ hasText: /^O$/ })).toHaveCount(4, { timeout: 60_000 });
  await page.waitForTimeout(1_500);
  expect((await guardado(page)).inputs.ligand.inputSmiles).toBe(DIBUJO);

  await page.getByRole("textbox", { name: /SMILES/ }).first().fill(ASPIRINA);
  await expect(aviso).toHaveCount(0);
  await expect.poll(async () => (await guardado(page)).inputs.ligand.inputSmiles).toBe(ASPIRINA);
  expect(pedidos.filter((p) => p.ruta.startsWith("/evaluation"))).toEqual([]);
});

import { expect, test, type Page } from "@playwright/test";

/**
 * Abrir el visor 2.5D o cambiar de caso mientras Ketcher carga no cambia la molécula de nadie.
 *
 * EL FALLO (2026-12-29). Ketcher daba la misma respuesta de Indigo a dos lecturas simultáneas: el caso guardaba un molfile
 * como SMILES, perdía su comprobación previa y dejaba de reconocer su corrida (`lib/indigoEnFila.ts`). Aquí corren el
 * Ketcher y el Indigo de verdad, y el clic se da en el instante exacto, no «a ver si coincide».
 */
const API = "http://127.0.0.1:8999";
const DUENO = "lecturas";
const HUELLA = "sha256:ea44e03b43d0496a2a067f4fa2dedbba6ebf4c5b7441cf523ff2698b859deeec";
const ASPIRINA = "CC(=O)Oc1ccccc1C(=O)O", PIRIDINA = "c1ccncc1";
const target = {
  pdb_id: "7E2Y", name: "Receptor de prueba", organism: "Homo sapiens",
  resolution: 3, chain: "R", structural_family: "gpcr", therapeutic_family: "psiquiatria", is_hot: false,
};
type Peticion = { smiles: string; molfile?: string | null };

function caso(id: string, nombre: string, smiles: string) {
  const at = "2026-12-25T11:20:45.285Z";
  return {
    schemaVersion: 7, id, ownerUserId: DUENO, name: nombre, createdAt: at, updatedAt: at, lastOpenedAt: at, status: "draft",
    storage: { mode: "browser", label: "Guardado en este navegador" }, activeView: "evaluation",
    context: { studyKind: "explore-hypothesis" }, archived: false, runs: [],
    inputs: { receptor: { pdbId: "7E2Y", chain: "R", origin: "curado" }, ligand: { inputSmiles: smiles, canonicalSmiles: smiles } },
    preflight: {
      fingerprint: HUELLA, inputDocument: "{}", generatedAt: at, schemaVersion: 4, executionRoute: "docking_vina",
      blockers: [], warnings: [], notEvaluated: [], receptorLabel: "7E2Y · cadena R", ligandLabel: smiles, gridLabel: "—",
    },
  };
}

/** Prepara los casos y un espía del worker de Indigo que puede pulsar un botón en un instante concreto. */
async function preparar(page: Page, casos: ReturnType<typeof caso>[]) {
  const elevaciones: Peticion[] = [];
  page.setDefaultTimeout(30_000);
  const respuestas: Record<string, unknown> = {
    "/targets": [target], "/evaluation/cohorts": [], "/molcy/trabajos": [], "/evaluation/engines": { docking: [], peptido: [] },
    "/blockchain/health": { available: false, network: "devnet" }, "/molchat-host/status": { disponible: false, motivo: "QA" },
  };
  await page.route(`${API}/**`, (route) => {
    const pedido = route.request();
    const path = new URL(pedido.url()).pathname.replace(/\/$/, "");
    const headers = {
      "Access-Control-Allow-Origin": "http://127.0.0.1:3100",
      "Access-Control-Allow-Headers": "authorization, content-type, accept-language",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    };
    if (pedido.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    // Lo que el visor pide de verdad: se guarda, y se contesta que no se pudo. Aquí no se mide su dibujo.
    if (path === "/chem/elevacion") elevaciones.push(pedido.postDataJSON() as Peticion);
    return Object.hasOwn(respuestas, path)
      ? route.fulfill({ headers, json: respuestas[path] })
      : route.fulfill({ headers, status: 503, json: { detail: "Fuera del montaje" } });
  });
  await page.addInitScript(({ dueno, casos }) => {
    localStorage.setItem("moldesign_auth", JSON.stringify({
      token: "token-lecturas", refreshToken: "refresh-lecturas", user: { user_id: dueno, username: "QA", email: "qa@local.test" },
    }));
    for (const c of casos) {
      const clave = `moldesign_case:${dueno}:${c.id}`;
      if (!localStorage.getItem(clave)) localStorage.setItem(clave, JSON.stringify(c));
    }
    const w = window as unknown as Espia;
    w.__indigo = [];
    const enviar = Worker.prototype.postMessage as (this: Worker, m: unknown, ...resto: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, m: { type?: number; data?: { format?: string } }, ...resto: unknown[]) {
      const paso = m?.type === 2 ? "cargar" : m?.type === 1 ? m.data?.format ?? "?" : null;
      if (paso) {
        w.__indigo.push(paso);
        const cuando = w.__cuando;
        if (cuando && cuando.paso === paso) {
          w.__cuando = undefined;
          if (cuando.al === "enviar") setTimeout(cuando.hacer, 0);
          // Sin `setTimeout(..., 0)`: en Linux CI el `MessageChannel` de React (`setReady(true)` → segunda lectura del
          // SMILES) se adelanta a un macrotask `setTimeout(0)` y dejaba el `molfile` al final. Invocarlo en el propio
          // evento `message` (antes de que resuelvan las microtareas de `handleInit`) encola el `molfile` entre ambas.
          else this.addEventListener("message", () => cuando.hacer(), { once: true });
        }
      }
      // Una molécula grande tarda segundos en cargarse; el worker, mientras, no contesta a nadie. Se imita reteniendo la
      // primera carga y, detrás, todo lo que se le pida: llega después y en el mismo orden.
      if (w.__retenidas) return void w.__retenidas.push(() => enviar.call(this, m, ...resto));
      if (paso === "cargar" && w.__lenta) {
        const cola = (w.__retenidas = [() => enviar.call(this, m, ...resto)]);
        setTimeout(() => { w.__retenidas = undefined; cola.forEach((f) => f()); }, w.__lenta);
        w.__lenta = undefined;
        return;
      }
      return enviar.call(this, m, ...resto);
    } as typeof Worker.prototype.postMessage;
  }, { dueno: DUENO, casos });
  await page.goto("/evaluation");
  return elevaciones;
}
type Espia = { __indigo: string[]; __lenta?: number; __retenidas?: (() => void)[]; __cuando?: { paso: string; al: "enviar" | "recibir"; hacer: () => void } };

const guardado = (page: Page, id: string) => page.evaluate(
  ([dueno, caso]) => {
    const c = JSON.parse(localStorage.getItem(`moldesign_case:${dueno}:${caso}`)!);
    return { smiles: c.inputs?.ligand?.inputSmiles, huella: c.preflight?.fingerprint };
  }, [DUENO, id]);
const lecturas = (page: Page) => page.evaluate(() => (window as unknown as Espia).__indigo);
const BOTON = '[data-testid="editor-del-caso"] button[aria-label$="2.5D"]';
/** Átomos de un molfile V2000: los tres primeros caracteres de su línea de recuento. */
const atomosDe = (molfile?: string | null) => Number(molfile?.split("\n")[3]?.slice(0, 3));

test("abrir 2.5D mientras el editor lee el SMILES no cambia el ligando del caso", async ({ page }) => {
  const elevaciones = await preparar(page, [caso("caso-a", "Caso aspirina", ASPIRINA)]);
  // En cuanto llega la primera lectura del SMILES, el editor lanza la segunda: el clic pide el molfile justo entre las dos.
  await page.evaluate((boton) => {
    (window as unknown as Espia).__cuando = {
      paso: "smiles", al: "recibir", hacer: () => document.querySelector<HTMLButtonElement>(boton)?.click(),
    };
  }, BOTON);
  await page.getByRole("button", { name: /Caso aspirina/ }).first().click();
  await expect.poll(() => lecturas(page), { timeout: 60_000 }).toEqual(["cargar", "smiles", "molfile", "smiles"]);
  await expect.poll(() => elevaciones.length).toBeGreaterThan(0);
  await page.waitForTimeout(1_500); // Lo que tarda el caso en guardarse solo.

  expect(await guardado(page, "caso-a")).toEqual({ smiles: ASPIRINA, huella: HUELLA });
  expect(elevaciones[0].smiles).toBe(ASPIRINA);
  expect(atomosDe(elevaciones[0].molfile)).toBe(13);
});

test("cambiar de caso con una molécula a medio cargar no la mete en el nuevo", async ({ page }) => {
  const elevaciones = await preparar(page, [caso("caso-a", "Caso aspirina", ASPIRINA), caso("caso-b", "Caso piridina", PIRIDINA)]);
  await page.evaluate(() => {
    (window as unknown as Espia).__lenta = 6_000;
    (window as unknown as Espia).__cuando = {
      paso: "cargar", al: "enviar",
      hacer: () => [...document.querySelectorAll("button")].find((b) => /^Caso piridina/.test(b.textContent?.trim() ?? ""))?.click(),
    };
  });
  await page.getByRole("button", { name: /Caso aspirina/ }).first().click();
  // Las dos cargas, y la lectura con la que el editor nuevo da la suya por terminada.
  await expect.poll(async () => (await lecturas(page)).filter((x) => x === "cargar").length, { timeout: 60_000 }).toBe(2);
  await expect.poll(async () => (await lecturas(page)).at(-1), { timeout: 60_000 }).toBe("smiles");
  await page.waitForTimeout(2_500);
  await page.locator(BOTON).click();
  await expect.poll(() => elevaciones.length).toBeGreaterThan(0);

  expect(elevaciones[0].smiles).toBe(PIRIDINA);
  expect(atomosDe(elevaciones[0].molfile)).toBe(6);
  expect(await guardado(page, "caso-a")).toEqual({ smiles: ASPIRINA, huella: HUELLA });
  expect(await guardado(page, "caso-b")).toEqual({ smiles: PIRIDINA, huella: HUELLA });
});

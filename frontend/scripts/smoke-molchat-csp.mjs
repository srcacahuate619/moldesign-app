// Comprueba el iframe realmente vendorizado con la CSP de producción y el
// origen Windows de Tauri. Servidores y credenciales son sólo de prueba.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dist = join(root, "tools/molchat/ui/dist");
const config = JSON.parse(await readFile(join(root, "frontend/src-tauri/tauri.conf.prod.json"), "utf8"));
const csp = config.app.security.csp;
const token = "test-session";
let voiceEnabled = false;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  if (path === "/v1/catalog" || path === "/v1/version" || path === "/v1/settings/voice") {
    if ((path === "/v1/catalog" || path === "/v1/settings/voice") && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    if (path.endsWith("voice") && req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      voiceEnabled = Boolean(body.enabled);
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (path.endsWith("catalog")) {
      res.end("[]");
    } else if (path.endsWith("voice")) {
      res.end(JSON.stringify({ enabled: voiceEnabled, supported: true, available: voiceEnabled, reason: null, stt: "local" }));
    } else {
      res.end(JSON.stringify({ stt: "local" }));
    }
    return;
  }
  const file = resolve(dist, path === "/" ? "index.html" : "." + path);
  if (!file.startsWith(dist + sep)) { res.writeHead(404).end(); return; }
  try {
    const body = await readFile(file);
    const mime = file.endsWith(".html") ? "text/html" : file.endsWith(".js")
      ? "text/javascript" : file.endsWith(".css") ? "text/css" : "application/octet-stream";
    res.writeHead(200, { "content-type": mime }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
let browser;
let hostServer;
try {
  const sidecar = `http://127.0.0.1:${server.address().port}`;
  const html = `<!doctype html><html><body><iframe id="molchat" src="${sidecar}" style="width:420px;height:720px;border:0"></iframe>
    <script>
      window.__voicePermEvents = [];
      window.addEventListener('message', e => {
        const f = document.getElementById('molchat');
        if (e.source !== f.contentWindow || e.origin !== '${sidecar}') return;
        if (e.data?.type === 'molchat-ui-ready') {
          f.contentWindow.postMessage({type:'molchat-host-session', token:'${token}', locale:'en', theme:'dark'}, '${sidecar}');
        } else if (e.data?.type === 'molchat-host-message' && e.data?.kind === 'set_voice_permission') {
          window.__voicePermEvents.push(e.data.state);
          f.contentWindow.postMessage({
            type: 'molchat-voice-permission-result',
            request_id: e.data.request_id,
            enabled: e.data.state === 'allowed',
          }, '${sidecar}');
        }
      });
    </script></body></html>`;
  // El servidor real en loopback evita simular con route.fulfill un origen
  // que Chromium clasificaría como red pública en su control de red local.
  // Escucha en un puerto libre y el navegador le lleva `tauri.localhost:80`: el
  // origen sigue siendo el de Tauri, y Linux no deja abrir el 80 sin ser root
  // (allí esta prueba no pudo correr nunca hasta el 2026-12-30).
  hostServer = createServer((_req, res) => res.writeHead(200, {
    "content-type": "text/html", "content-security-policy": csp,
  }).end(html));
  await new Promise((ok, fail) => {
    hostServer.once("error", fail);
    hostServer.listen(0, "127.0.0.1", ok);
  });
  browser = await chromium.launch({ headless: true,
    args: [`--host-resolver-rules=MAP tauri.localhost:80 127.0.0.1:${hostServer.address().port}`],
    ...(process.env.MOLCHAT_TEST_BROWSER ? { executablePath: process.env.MOLCHAT_TEST_BROWSER } : {}) });
  const page = await browser.newPage();
  const diagnostics = [];
  page.on("console", msg => diagnostics.push(`console ${msg.type()}: ${msg.text()}`));
  page.on("pageerror", err => diagnostics.push(`pageerror: ${err.message}`));
  page.on("requestfailed", req => diagnostics.push(`requestfailed ${req.url()}: ${req.failure()?.errorText}`));
  await page.goto("http://tauri.localhost/");
  const frame = page.frameLocator("#molchat");
  try {
    await frame.locator("header").waitFor({ timeout: 15000 });
  } catch (error) {
    console.error("CSP MolChat diagnóstico:", diagnostics.join(" | "),
      "frames:", page.frames().map(f => f.url()).join(", "));
    throw error;
  }
  const child = page.frames().find(f => f.url().startsWith(sidecar));
  assert.ok(child, "el iframe no cargó el sidecar vendorizado");
  assert.equal(await child.evaluate(() => sessionStorage.getItem("molchat.session")), token);
  assert.equal(await child.locator("html").getAttribute("lang"), "en");
  assert.equal(await child.locator("html").getAttribute("data-theme"), "dark");
  for (const width of [420, 360, 320]) {
    await page.locator("#molchat").evaluate((frame, width) => { frame.style.width = `${width}px`; }, width);
    const layout = await child.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.ok(layout.scroll <= layout.width, `el contenido desborda a ${width}px: ${JSON.stringify(layout)}`);
  }
  await child.getByRole("button", { name: "History", exact: true }).click();
  await child.getByRole("heading", { name: "History", exact: true }).waitFor();
  await child.getByRole("button", { name: "Chat", exact: true }).click();
  await child.getByRole("button", { name: "New conversation" }).click();
  // Con permiso apagado por omisión, pulsar el micrófono abre el menú de permiso (no graba aún).
  await child.getByRole("button", { name: "Allow microphone access for dictation" }).click();
  await child.getByTestId("voice-permission-dialog").waitFor();
  await child.getByRole("button", { name: "Allow microphone & dictate" }).click();
  await child.getByTestId("voice-permission-dialog").waitFor({ state: "detached" });
  assert.equal(voiceEnabled, true, "aprobar el diálogo debe persistir voice.enabled=true");
  // Ajustes refleja de inmediato el permiso concedido y al apagarlo sincroniza de vuelta con Chat.
  await child.getByRole("button", { name: "Settings", exact: true }).click();
  await child.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  const micSwitch = child.getByRole("switch", { name: "Microphone for dictation" });
  await micSwitch.waitFor();
  assert.equal(await micSwitch.getAttribute("aria-checked"), "true");
  await micSwitch.click();
  await child.locator('[role="switch"][aria-label="Microphone for dictation"][aria-checked="false"]').waitFor();
  assert.equal(voiceEnabled, false, "apagar el interruptor en Ajustes debe persistir voice.enabled=false");
  const permEvents = await page.evaluate(() => window.__voicePermEvents);
  assert.ok(permEvents.includes("allowed") && permEvents.at(-1) === "denied", `eventos de host inválidos: ${JSON.stringify(permEvents)}`);
  await child.getByRole("button", { name: "Chat", exact: true }).click();
  await child.getByRole("button", { name: "Allow microphone access for dictation" }).waitFor();
  const workletStatus = await child.evaluate(async () => {
    const resp = await fetch("/pcm-worklet.js");
    return { ok: resp.ok, type: resp.headers.get("content-type") || "" };
  });
  assert.ok(workletStatus.ok && workletStatus.type.includes("javascript"), `pcm-worklet.js inválido: ${JSON.stringify(workletStatus)}`);
  console.log("CSP MolChat: UI vendorizada cargada; menú de permiso, sincronización Chat↔Ajustes↔host y pcm-worklet.js verificados");
} finally {
  if (browser) await browser.close();
  if (hostServer?.listening) await new Promise((ok) => hostServer.close(ok));
  await new Promise((ok) => server.close(ok));
}

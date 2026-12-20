// Banco del Mol* desechable de Moldex (2026-12-18): cuánto cuesta un segundo Mol* vivo junto al de Evaluación y qué
// queda al destruirlo, en Edge (el motor de WebView2) conducido por CDP. Cifras citadas en `lib/molstarDesechable.ts`.
//
// Uso (desde frontend/):
//   node scripts/banco-molstar-desechable.mjs public <prepared.pdb> <ligando.sdf> <ciclos> <quitar|vaciar|perder>
//   variables: DPR=1.25 (escala de pantalla), INSTANTANEA=<ruta.heapsnapshot> (instantánea del heap al final)
// Mide memoria privada del renderer y del proceso de GPU, heap de JS y nodos/oyentes del DOM tras recoger la basura.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(fileURLToPath(new URL("../package.json", import.meta.url)));
const { chromium } = require("playwright");

const [pub, pdbPath, sdfPath, ciclosTxt = "8", modo = "quitar"] = process.argv.slice(2);
const CICLOS = Number(ciclosTxt);
const PDB = readFileSync(pdbPath, "utf8");
const SDF = readFileSync(sdfPath, "utf8");

const html = `<!doctype html><html><head><link rel="stylesheet" href="/molstar.css">
<style>html,body{margin:0;height:100%} .v{position:absolute;top:0;width:50%;height:100%}</style></head>
<body><div id="a" class="v" style="left:0"></div><div id="host" class="v" style="left:0;width:100%"></div>
<script src="/molstar.js"></script></body></html>`;

const browser = await chromium.launch({
  channel: "msedge",
  headless: false,
  args: ["--window-size=1920,1080", "--enable-precise-memory-info"],
});
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1000 }, deviceScaleFactor: Number(process.env.DPR ?? 1) });
const page = await ctx.newPage();
await page.route("http://banco.local/**", (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
  return route.fulfill({ path: join(pub, url.pathname) });
});
await page.goto("http://banco.local/");
await page.waitForFunction(() => !!window.molstar);

const cdp = await ctx.newCDPSession(page);
await cdp.send("Performance.enable");
const browserCdp = await browser.newBrowserCDPSession();

const MB = (b) => +(b / 1048576).toFixed(1);
async function procesos() {
  const { processInfo } = await browserCdp.send("SystemInfo.getProcessInfo");
  const ids = processInfo.filter((p) => p.type === "renderer" || p.type === "GPU");
  const out = {};
  for (const p of ids) {
    const ps = execFileSync("powershell", ["-NoProfile", "-Command",
      `(Get-Process -Id ${p.id}).PrivateMemorySize64`], { encoding: "utf8" }).trim();
    out[p.type] = (out[p.type] ?? 0) + Number(ps);
  }
  return out;
}
async function gc() {
  for (let i = 0; i < 3; i++) {
    await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(1500);
}
async function medir(etiqueta) {
  await gc();
  const pr = await procesos();
  const { metrics } = await cdp.send("Performance.getMetrics");
  const heap = metrics.find((m) => m.name === "JSHeapUsedSize").value;
  const dom = await cdp.send("Memory.getDOMCounters");
  const fila = {
    etiqueta,
    renderer_MB: MB(pr.renderer ?? 0),
    gpu_MB: MB(pr.GPU ?? 0),
    heap_MB: MB(heap),
    nodos: dom.nodes,
    oyentes: dom.jsEventListeners,
  };
  console.log(JSON.stringify(fila));
  return fila;
}

// Crear un visor con las mismas opciones que Evaluación y cargar receptor + ligando.
await page.evaluate(({ pdb, sdf }) => {
  window.__datos = { pdb, sdf };
  window.__crear = async (elemento) => {
    const caja = document.createElement("div");
    caja.style.cssText = "position:relative;width:100%;height:100%";
    elemento.appendChild(caja);
    const t0 = performance.now();
    const viewer = await window.molstar.Viewer.create(caja, {
      layoutIsExpanded: false, layoutShowControls: false, layoutShowRemoteState: false,
      layoutShowSequence: false, layoutShowLog: false, viewportShowExpand: true,
      viewportShowSelectionMode: true, viewportShowSettings: true, allowMajorPerformanceCaveat: true,
    });
    const tCreado = performance.now();
    const p = viewer.plugin;
    for (const [texto, formato] of [[window.__datos.pdb, "pdb"], [window.__datos.sdf, "sdf"]]) {
      const data = await p.builders.data.rawData({ data: texto, label: formato });
      const tray = await p.builders.structure.parseTrajectory(data, formato);
      await p.builders.structure.hierarchy.applyPreset(tray, "default");
    }
    const tCargado = performance.now();
    return { viewer, caja, ms_crear: Math.round(tCreado - t0), ms_cargar: Math.round(tCargado - tCreado) };
  };
}, { pdb: PDB, sdf: SDF });

const filas = [];
filas.push(await medir("0. molstar.js cargado, sin visores"));
const tA = await page.evaluate(async () => {
  const r = await window.__crear(document.getElementById("a"));
  window.__A = r.viewer;
  return { ms_crear: r.ms_crear, ms_cargar: r.ms_cargar };
});
console.log("A (Evaluación):", JSON.stringify(tA));
filas.push(await medir("1. Mol* A vivo con complejo"));

const tiempos = [];
for (let i = 1; i <= CICLOS; i++) {
  const t = await page.evaluate(async () => {
    const r = await window.__crear(document.getElementById("host"));
    window.__B = r;
    return { ms_crear: r.ms_crear, ms_cargar: r.ms_cargar };
  });
  tiempos.push(t);
  await page.waitForTimeout(800);
  if ([1,5,10,20,30].includes(i)) filas.push(await medir(`2.${i} A + B vivos (ciclo ${i})`));
  await page.evaluate((modo) => {
    const { viewer, caja } = window.__B;
    window.__B = null;
    if (modo === "perder") {
      try { viewer.plugin.canvas3d?.webgl?.gl?.getExtension("WEBGL_lose_context")?.loseContext(); } catch {}
    }
    viewer.dispose();
    if (modo === "vaciar" || modo === "perder") caja.innerHTML = "";
    caja.remove();
  }, modo);
  if ([1,5,10,20,30].includes(i)) filas.push(await medir(`3.${i} B destruido (ciclo ${i})`));
}
console.log("tiempos B:", JSON.stringify(tiempos));

// ¿La retención se suelta cuando la interfaz de A vuelve a dibujar algo (cualquier render de su raíz de React)?
await page.evaluate(async () => {
  const lay = window.__A.plugin.layout;
  lay.setProps({ showControls: true });
  await new Promise((r) => setTimeout(r, 300));
  lay.setProps({ showControls: false });
  await new Promise((r) => setTimeout(r, 300));
});
filas.push(await medir("4. tras un render de la interfaz de A"));
// ¿Sigue vivo A?
const aVivo = await page.evaluate(() => !!window.__A?.plugin?.canvas3d && !window.__A.plugin.canvas3d.webgl?.isContextLost);
console.log("A sigue dibujando:", aVivo);
if (process.env.INSTANTANEA) {
  const { createWriteStream } = await import("node:fs");
  const out = createWriteStream(process.env.INSTANTANEA);
  cdp.on("HeapProfiler.addHeapSnapshotChunk", (e) => out.write(e.chunk));
  await gc();
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  await new Promise((r) => out.end(r));
  console.log("instantanea escrita");
}
console.log("RESUMEN", JSON.stringify(filas));
await browser.close();

// Comprueba contra el Mol* real que `lib/molstarEstado.ts` devuelve un Mol* recién creado EXACTAMENTE a como lo dejó el
// usuario en el anterior (cámara entera con su giro, `canvas3d.props` y modo selección). Medido el 2026-12-18: idéntico;
// el control sin restaurar difiere en posición, vector «arriba», radio y fondo.
//
// Uso (desde frontend/):
//   npx esbuild lib/molstarEstado.ts --bundle --format=iife --global-name=molstarEstado --outfile=<tmp>/molstarEstado.js
//   node scripts/banco-molstar-restaurar.mjs public <prepared.pdb> <ligando.sdf> <tmp>/molstarEstado.js <restaurar|control>
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(fileURLToPath(new URL("../package.json", import.meta.url)));
const { chromium } = require("playwright");
const [pub, pdbPath, sdfPath, estadoJs, modo = "restaurar"] = process.argv.slice(2);
const PDB = readFileSync(pdbPath, "utf8");
const SDF = readFileSync(sdfPath, "utf8");
const html = `<!doctype html><html><head><link rel="stylesheet" href="/molstar.css">
<style>html,body{margin:0;height:100%} #host{position:absolute;inset:0}</style></head>
<body><div id="host"></div><script src="/molstar.js"></script><script src="/estado.js"></script></body></html>`;

const browser = await chromium.launch({ channel: "msedge", headless: false, args: ["--window-size=1400,900"] });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
await page.route("http://banco.local/**", (route) => {
  const p = new URL(route.request().url()).pathname;
  if (p === "/") return route.fulfill({ contentType: "text/html", body: html });
  if (p === "/estado.js") return route.fulfill({ path: estadoJs });
  return route.fulfill({ path: join(pub, p) });
});
await page.goto("http://banco.local/");
await page.waitForFunction(() => !!window.molstar && !!window.molstarEstado);

const r = await page.evaluate(async ({ pdb, sdf, modo }) => {
  const crear = async () => {
    const caja = document.createElement("div");
    caja.style.cssText = "position:relative;width:100%;height:100%";
    document.getElementById("host").appendChild(caja);
    const v = await window.molstar.Viewer.create(caja, {
      layoutIsExpanded: false, layoutShowControls: false, layoutShowRemoteState: false, layoutShowSequence: false,
      layoutShowLog: false, viewportShowExpand: true, viewportShowSelectionMode: true, viewportShowSettings: true,
      allowMajorPerformanceCaveat: true,
    });
    // Como AdvancedMolstarViewer: loadStructureFromData, receptor y luego ligando.
    await v.loadStructureFromData(pdb, "pdb", { dataLabel: "Receptor" });
    await v.loadStructureFromData(sdf, "sdf", { dataLabel: "Ligando" });
    return { v, caja };
  };
  const espera = (ms) => new Promise((x) => setTimeout(x, ms));

  const A = await crear();
  await espera(1500);
  const p = A.v.plugin;
  // El usuario gira la cámara (con giro sobre el eje de visión), cambia el fondo, enciende la oclusión y el modo selección.
  const s = p.canvas3d.camera.getSnapshot();
  p.canvas3d.camera.setState({ ...s, position: [s.target[0] + 30, s.target[1] + 12, s.target[2] - 20], up: [0.3, 0.2, 0.93], radius: s.radius * 0.6 }, 0);
  p.canvas3d.setProps({ renderer: { ...p.canvas3d.props.renderer, backgroundColor: 0x203040 }, postprocessing: { ...p.canvas3d.props.postprocessing, occlusion: { name: "on", params: p.canvas3d.props.postprocessing.occlusion.params ?? {} } } });
  p.selectionMode = true;
  await espera(500);
  const guardado = window.molstarEstado.capturarEstadoMolstar(A.v, { bolsillo: false, interacciones: true });
  A.v.dispose(); A.caja.remove();

  const B = await crear();
  if (modo === "restaurar") await window.molstarEstado.restaurarEstadoMolstar(B.v, guardado);
  await espera(1500); // por si algún reajuste tardío de Mol* la pisara
  const ahora = window.molstarEstado.capturarEstadoMolstar(B.v, { bolsillo: false, interacciones: true });
  const difCam = {};
  for (const k of Object.keys(guardado.camara)) {
    const a = JSON.stringify(guardado.camara[k]); const b = JSON.stringify(ahora.camara[k]);
    if (a !== b) difCam[k] = [guardado.camara[k], ahora.camara[k]];
  }
  return {
    camaraIgual: Object.keys(difCam).length === 0,
    difCam,
    fondo: [guardado.lienzo.renderer.backgroundColor, ahora.lienzo.renderer.backgroundColor],
    oclusion: [guardado.lienzo.postprocessing.occlusion.name, ahora.lienzo.postprocessing.occlusion.name],
    seleccion: [guardado.seleccion, ahora.seleccion],
    lienzoIgual: JSON.stringify(guardado.lienzo) === JSON.stringify(ahora.lienzo),
  };
}, { pdb: PDB, sdf: SDF, modo });
console.log(modo, JSON.stringify(r, null, 1));
await browser.close();

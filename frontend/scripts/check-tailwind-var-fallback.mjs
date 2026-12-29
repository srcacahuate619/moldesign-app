import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Verifica en el export real (`out/`) que toda clase arbitraria de Tailwind que
// combine `var(--prop, fallback)` presente en los chunks JS o HTML tenga su
// regla CSS emitida en `_next/static/css/*.css`. Así se evita que un contenedor
// `position:fixed` vuelva a colapsar en producción sin que jsdom lo detecte.
//
// IMPORTANTE: este archivo NO debe contener literales completos con sintaxis de
// utilidad arbitraria Tailwind (porque el escáner de Tailwind v4 lee `scripts/`
// y emitiría la propia regla que intentamos vigilar). Las muestras del autotest
// se ensamblan en tiempo de ejecución desde fragmentos.
const PATRON_VAR_FALLBACK =
  /(?:[a-z0-9@_-]+:)*[a-z][a-z0-9-]*-\[[^\]"'`\s]*var\(--[a-zA-Z0-9_-]+,[^)"'`\]]+\)[^\]"'`\s]*\]/g;

function escaparSelectorCss(clase) {
  return clase.replace(/([:\\[\](),%/#.+@])/g, "\\$1");
}

async function exigirDirectorio(directorio) {
  let info;
  try {
    info = await stat(directorio);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      throw new Error(`no existe el directorio del export: ${directorio}`);
    }
    throw err;
  }
  if (!info.isDirectory()) {
    throw new Error(`no es un directorio: ${directorio}`);
  }
}

async function archivosPorExtension(directorio, extensiones) {
  const encontrados = [];
  const entradas = await readdir(directorio, { withFileTypes: true });
  for (const entrada of entradas) {
    const absoluto = path.join(directorio, entrada.name);
    if (entrada.isDirectory()) {
      encontrados.push(...(await archivosPorExtension(absoluto, extensiones)));
    } else if (entrada.isFile() && extensiones.some((ext) => entrada.name.endsWith(ext))) {
      encontrados.push(absoluto);
    }
  }
  return encontrados;
}

export async function hallarClasesSinEmitir(raiz) {
  await exigirDirectorio(raiz);
  const cssDir = path.join(raiz, "_next", "static", "css");
  const chunksDir = path.join(raiz, "_next", "static", "chunks");
  await exigirDirectorio(cssDir);
  await exigirDirectorio(chunksDir);

  const hojasCss = await archivosPorExtension(cssDir, [".css"]);
  if (hojasCss.length === 0) {
    throw new Error(`no se encontraron hojas .css en ${cssDir}`);
  }
  const cssCombinado = (
    await Promise.all(hojasCss.map((archivo) => readFile(archivo, "utf8")))
  ).join("\n");

  const candidatos = [
    ...(await archivosPorExtension(chunksDir, [".js"])),
    ...(await archivosPorExtension(raiz, [".html"])),
  ];
  if (candidatos.length === 0) {
    throw new Error(`no se encontraron chunks .js ni .html en ${raiz}`);
  }

  const faltantes = [];
  const vistos = new Set();
  for (const archivo of candidatos) {
    const contenido = await readFile(archivo, "utf8");
    let coincidencia;
    PATRON_VAR_FALLBACK.lastIndex = 0;
    while ((coincidencia = PATRON_VAR_FALLBACK.exec(contenido)) !== null) {
      const clase = coincidencia[0];
      const selector = `.${escaparSelectorCss(clase)}`;
      if (!cssCombinado.includes(selector)) {
        const clave = `${archivo}::${clase}`;
        if (!vistos.has(clave)) {
          vistos.add(clave);
          faltantes.push({ archivo: path.relative(raiz, archivo), clase });
        }
      }
    }
  }
  return faltantes;
}

async function autotest() {
  const temporal = await mkdtemp(path.join(os.tmpdir(), "moldesign-tailwind-var-"));
  try {
    const chunksDir = path.join(temporal, "_next", "static", "chunks");
    const cssDir = path.join(temporal, "_next", "static", "css");
    await mkdir(chunksDir, { recursive: true });
    await mkdir(cssDir, { recursive: true });

    // Ensambladas en ejecución para que Tailwind v4 no las escanee en `scripts/`.
    const claseSinFallback = ["h", "-[var(--alto-editor)]"].join("");
    const claseEmitida = ["w", "-[var(--ancho-ok", ",12px)]"].join("");
    const claseAusente = ["right", "-[var(--dock-ausente", ",0px)]"].join("");

    // Muestra limpia: clase con var() sin fallback y clase con fallback sí emitida en CSS.
    await writeFile(
      path.join(chunksDir, "limpio.js"),
      `className:"${claseSinFallback} ${claseEmitida}"`,
      "utf8",
    );
    await writeFile(
      path.join(cssDir, "app.css"),
      `.${escaparSelectorCss(claseSinFallback)}{height:var(--alto-editor)}.${escaparSelectorCss(claseEmitida)}{width:var(--ancho-ok,12px)}`,
      "utf8",
    );
    if ((await hallarClasesSinEmitir(temporal)).length !== 0) {
      throw new Error("falso positivo en muestra limpia");
    }

    // Control positivo: utilidad arbitraria con var(--x, fallback) ausente en CSS.
    await writeFile(
      path.join(chunksDir, "roto.js"),
      `className:"fixed left-0 ${claseAusente} bottom-0"`,
      "utf8",
    );
    const hallados = await hallarClasesSinEmitir(temporal);
    if (hallados.length !== 1 || hallados[0].clase !== claseAusente) {
      throw new Error(`el autotest no detecto la clase sin emitir: ${JSON.stringify(hallados)}`);
    }

    // Control de directorio ausente: no puede pasar sobre la nada.
    let falloInexistente = false;
    try {
      await hallarClasesSinEmitir(path.join(temporal, "no-existe"));
    } catch {
      falloInexistente = true;
    }
    if (!falloInexistente) {
      throw new Error("hallarClasesSinEmitir no fallo sobre un directorio inexistente");
    }
  } finally {
    await rm(temporal, { recursive: true, force: true });
  }
}

async function main() {
  await autotest();
  const aqui = path.dirname(fileURLToPath(import.meta.url));
  const raiz = path.resolve(aqui, "..", "out");
  const faltantes = await hallarClasesSinEmitir(raiz);
  if (faltantes.length) {
    for (const item of faltantes) {
      console.error(`[check-tailwind-var-fallback] ${item.clase} sin regla CSS en ${item.archivo}`);
    }
    process.exit(1);
  }
  console.log("[check-tailwind-var-fallback] autotest OK; ninguna clase var(--x, fallback) sin emitir en out/.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[check-tailwind-var-fallback] ${error.message}`);
    process.exit(1);
  });
}

import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// En la build estática de escritorio (`BUILD_TARGET=desktop`) no existen rutas API
// de NextAuth (`/api/auth/*`). `next.config.js` anula `CloudLogin` y `next-auth`
// en resolución para que no viajen en el export real (`out/`). Este guardián
// inspecciona `out/` buscando tanto rutas como símbolos del cliente de NextAuth
// (porque next-auth compone `/providers` y `/session` por concatenación).
const MARCADORES_PROHIBIDOS = [
  "api/auth/providers",
  "/api/auth/session",
  "/api/auth/signin",
  "NEXTAUTH_URL",
  "SessionProvider",
  "next-auth",
];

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

async function archivosExport(directorio) {
  const archivos = [];
  const entradas = await readdir(directorio, { withFileTypes: true });
  for (const entrada of entradas) {
    const absoluto = path.join(directorio, entrada.name);
    if (entrada.isDirectory()) archivos.push(...(await archivosExport(absoluto)));
    else if (entrada.isFile() && (entrada.name.endsWith(".js") || entrada.name.endsWith(".html"))) {
      archivos.push(absoluto);
    }
  }
  return archivos;
}

export async function hallarNextAuth(raiz) {
  await exigirDirectorio(raiz);
  const archivos = await archivosExport(raiz);
  if (archivos.length === 0) {
    throw new Error(`el export ${raiz} no contiene archivos .js ni .html`);
  }
  const fugas = [];
  for (const archivo of archivos) {
    const contenido = await readFile(archivo, "utf8");
    for (const marcador of MARCADORES_PROHIBIDOS) {
      if (contenido.includes(marcador)) {
        fugas.push({ archivo: path.relative(raiz, archivo), marcador });
      }
    }
  }
  return fugas;
}

async function autotest() {
  const temporal = await mkdtemp(path.join(os.tmpdir(), "moldesign-no-nextauth-"));
  try {
    const chunks = path.join(temporal, "_next", "static", "chunks");
    await mkdir(chunks, { recursive: true });
    await writeFile(path.join(chunks, "limpio.js"), 'fetch("/auth/login")', "utf8");
    if ((await hallarNextAuth(temporal)).length !== 0) {
      throw new Error("falso positivo en muestra limpia");
    }
    await writeFile(path.join(chunks, "fuga_ruta.js"), 'fetch("/api/auth/providers")', "utf8");
    await writeFile(path.join(chunks, "fuga_modulo.js"), 'export function x(){return SessionProvider(NEXTAUTH_URL)}', "utf8");
    const halladas = await hallarNextAuth(temporal);
    const marcadores = new Set(halladas.map((f) => f.marcador));
    if (!marcadores.has("api/auth/providers") || !marcadores.has("SessionProvider") || !marcadores.has("NEXTAUTH_URL")) {
      throw new Error(`el autotest no detecto las fugas esperadas: ${JSON.stringify(halladas)}`);
    }
    let falloInexistente = false;
    try {
      await hallarNextAuth(path.join(temporal, "no-existe"));
    } catch {
      falloInexistente = true;
    }
    if (!falloInexistente) {
      throw new Error("hallarNextAuth no fallo sobre un directorio inexistente");
    }
  } finally {
    await rm(temporal, { recursive: true, force: true });
  }
}

async function main() {
  await autotest();
  const aqui = path.dirname(fileURLToPath(import.meta.url));
  const raiz = path.resolve(aqui, "..", "out");
  const fugas = await hallarNextAuth(raiz);
  if (fugas.length) {
    for (const fuga of fugas) {
      console.error(`[check-desktop-no-nextauth] ${fuga.marcador} en ${fuga.archivo}`);
    }
    process.exit(1);
  }
  console.log("[check-desktop-no-nextauth] autotest OK; export de escritorio sin NextAuth ni CloudLogin.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[check-desktop-no-nextauth] ${error.message}`);
    process.exit(1);
  });
}

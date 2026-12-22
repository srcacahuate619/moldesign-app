// scripts/py-embebido.mjs
// =============================================================================
// Ejecuta un script con el intérprete EMBEBIDO del árbol, en cualquier sistema.
//
// Los scripts npm invocaban `..\python-embed\python.exe` por ruta directa, que
// sólo existe en Windows. En Linux el runtime es CPython de
// python-build-standalone y su intérprete es `python-embed/python` (lanzador que
// ejecuta `bin/python3.11`; ver scripts/provision_python_embed_linux.py).
//
// No hay respaldo al Python del sistema: si el embebido no está, se falla con
// el mismo diagnóstico que `check:runtime-arbol`, porque ejecutar una puerta con
// otro intérprete comprobaría un runtime que nadie recibe.
//
// Uso: node scripts/py-embebido.mjs ../scripts/algo.py [args...]
// =============================================================================

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, "..", "..");

export function interpreteEmbebido(raiz = RAIZ, plataforma = process.platform) {
  return plataforma === "win32"
    ? path.join(raiz, "python-embed", "python.exe")
    : path.join(raiz, "python-embed", "python");
}

const esPrincipal =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (esPrincipal) {
  const exe = interpreteEmbebido();
  if (!existsSync(exe)) {
    console.error(
      `[py-embebido] falta ${path.relative(RAIZ, exe)}: el intérprete embebido.\n` +
        "  Ejecuta `npm run check:runtime-arbol` para el diagnóstico completo."
    );
    process.exit(1);
  }
  const r = spawnSync(exe, process.argv.slice(2), { stdio: "inherit", env: process.env });
  if (r.error) {
    console.error(`[py-embebido] no se pudo lanzar ${exe}: ${r.error.message}`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}

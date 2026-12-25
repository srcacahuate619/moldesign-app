/**
 * Guardián de alcanzabilidad de componentes y contextos de producción (Eje 5A).
 *
 * Reglas (segunda opinión 2026-12-24, §4.1):
 * 1. Recorre exclusivamente el grafo desde entradas de producción (`app/` + `proxy.ts`),
 *    nunca desde archivos de prueba (`__tests__`, `*.test.*`, `e2e/`).
 * 2. La whitelist vive en un archivo JSON aparte con una línea de motivo por entrada
 *    (`componentes-alcanzables-whitelist.json`).
 * 3. Falla únicamente sobre huérfanos ciertos y excepciones obsoletas; si detecta
 *    importaciones dinámicas no literales (dudosas), emite advertencia sin romper la CI.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const IGNORAR = new Set([
  "node_modules",
  ".next",
  ".next-dev",
  ".next-e2e",
  "out",
  "src-tauri",
  "e2e",
  "scripts",
  "public",
]);

const RE_IMPORT_LITERAL = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["']([^"']+)["']/g;
const RE_IMPORT_DINAMICO_DUDOSO = /\b(?:import|require)\s*\(\s*`[^`]*\$\{[^}]+\}[^`]*`\s*\)/g;

const esFuente = (f) =>
  /\.(ts|tsx)$/.test(f) && !/\.(test|spec)\./.test(f) && !f.split(sep).includes("__tests__");

const existeArchivo = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

function recorrer(dir, salida = []) {
  let entradas;
  try {
    entradas = readdirSync(dir, { withFileTypes: true });
  } catch {
    return salida;
  }
  for (const e of entradas) {
    if (IGNORAR.has(e.name) || e.name === "__tests__") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) recorrer(p, salida);
    else if (esFuente(e.name)) salida.push(p);
  }
  return salida;
}

function resolver(spec, desde, raiz) {
  const base = spec.startsWith("@/")
    ? join(raiz, spec.slice(2))
    : spec.startsWith(".")
      ? resolve(dirname(desde), spec)
      : null;
  if (!base) return null;
  const candidatos = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const c of candidatos) {
    if (existeArchivo(c)) return c;
  }
  return null;
}

function limpiarComentarios(texto) {
  return texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/**
 * Analiza un árbol de frontend y devuelve `{ revisados, huerfanos, nuevos, obsoletos, dudosos }`.
 * Exportado para pruebas automatizadas con controles positivos y negativos.
 */
export function analizarAlcanzabilidad(raiz, whitelistPath) {
  const whitelistRaw = JSON.parse(readFileSync(whitelistPath, "utf8"));
  const excepcionesObj = whitelistRaw?.excepciones ?? {};
  const excepciones = new Map(Object.entries(excepcionesObj));

  const sinMotivo = [];
  for (const [ruta, motivo] of excepciones.entries()) {
    if (typeof motivo !== "string" || motivo.trim().length < 8) {
      sinMotivo.push(ruta);
    }
  }

  const cola = recorrer(join(raiz, "app"));
  const proxy = join(raiz, "proxy.ts");
  if (existeArchivo(proxy)) cola.push(proxy);

  const vistos = new Set();
  const importadoresDinamicos = [];

  while (cola.length) {
    const actual = cola.pop();
    if (vistos.has(actual)) continue;
    vistos.add(actual);
    const limpio = limpiarComentarios(readFileSync(actual, "utf8"));
    for (const m of limpio.matchAll(RE_IMPORT_DINAMICO_DUDOSO)) {
      const prefijoCrudo = m[0].match(/`([^`$]+)\$\{/)?.[1] ?? "";
      let prefijoRel = "";
      if (prefijoCrudo.startsWith("@/")) {
        prefijoRel = prefijoCrudo.slice(2).replace(/\/+$/, "");
      } else if (prefijoCrudo.startsWith(".")) {
        prefijoRel = relative(raiz, resolve(dirname(actual), prefijoCrudo))
          .split(sep)
          .join("/")
          .replace(/\/+$/, "");
      }
      importadoresDinamicos.push({
        archivo: relative(raiz, actual).split(sep).join("/"),
        expresion: m[0],
        prefijoRel,
      });
    }
    for (const m of limpio.matchAll(RE_IMPORT_LITERAL)) {
      const destino = resolver(m[1], actual, raiz);
      if (destino && !vistos.has(destino)) cola.push(destino);
    }
  }

  const candidatos = ["components", "context"].flatMap((d) => recorrer(join(raiz, d)));
  const huerfanos = candidatos
    .map((f) => relative(raiz, f).split(sep).join("/"))
    .filter((rel) => !vistos.has(join(raiz, rel)))
    .sort();

  // Si algún archivo de producción usa import dinámico por plantilla cuyo prefijo
  // coincide exactamente con la carpeta del candidato, marcar como dudoso (aviso).
  const dudosos = [];
  const seguros = [];
  for (const h of huerfanos) {
    if (excepciones.has(h)) continue;
    const carpeta = h.split("/").slice(0, -1).join("/");
    const posibleDinamico = importadoresDinamicos.some(
      (d) => d.prefijoRel && (carpeta === d.prefijoRel || h.startsWith(`${d.prefijoRel}/`)),
    );
    if (posibleDinamico) dudosos.push(h);
    else seguros.push(h);
  }

  const obsoletos = [...excepciones.keys()].filter((k) => !huerfanos.includes(k)).sort();

  return {
    revisados: candidatos.length,
    huerfanos,
    nuevos: seguros,
    dudosos,
    obsoletos,
    sinMotivo,
    importadoresDinamicos,
  };
}

const esPrincipal = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (esPrincipal) {
  const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const whitelistPath = join(raiz, "scripts", "componentes-alcanzables-whitelist.json");
  const res = analizarAlcanzabilidad(raiz, whitelistPath);

  if (res.dudosos.length) {
    console.warn(
      "[componentes-alcanzables] Aviso (patrón dinámico, no bloquea CI):\n  " +
        res.dudosos.join("\n  "),
    );
  }
  if (res.sinMotivo.length || res.nuevos.length || res.obsoletos.length) {
    if (res.sinMotivo.length) {
      console.error("Excepciones sin motivo suficiente:\n  " + res.sinMotivo.join("\n  "));
    }
    if (res.nuevos.length) {
      console.error(
        "Huérfanos nuevos (importar, borrar o justificar en scripts/componentes-alcanzables-whitelist.json):\n  " +
          res.nuevos.join("\n  "),
      );
    }
    if (res.obsoletos.length) {
      console.error(
        "Excepciones obsoletas (retirar de scripts/componentes-alcanzables-whitelist.json):\n  " +
          res.obsoletos.join("\n  "),
      );
    }
    process.exit(1);
  }

  console.log(
    `[componentes-alcanzables] ${res.revisados} archivos revisados; ${res.huerfanos.length} excepciones justificadas; 0 huérfanos nuevos.`,
  );
}

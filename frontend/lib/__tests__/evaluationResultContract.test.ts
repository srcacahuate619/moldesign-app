// =====================================================================
// EVAL-INT — cobertura campo a campo del resultado de evaluación
// =====================================================================
//
// El plan de cierre (docs/61 §5, EVAL-INT) pide una prueba «que detecte campos
// backend omitidos o renombrados en TypeScript». Ésta es. Compara dos fuentes
// que hoy nadie obliga a coincidir:
//
//   backend  docs/api/openapi-current.json → EvaluationResultRead
//            (snapshot generado desde `api.main.app`, verificado en CI con
//            `scripts/generate_openapi_contract.py --check`)
//   frontend lib/types.ts → EvaluationResult
//
// Un campo que el backend renombra y el tipo no sigue no rompe la compilación:
// TypeScript no conoce el JSON que llega. Se convierte en `undefined` en una
// tarjeta, y eso —en un producto que afirma procedencia— es peor que un error.
//
// Las dos listas de excepción son deliberadamente incómodas de ampliar: cada
// entrada declara POR QUÉ un campo vive en un solo lado. Sólo deberían
// encogerse.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");

/**
 * Campos que el backend envía y el tipo NO declara, con su motivo.
 *
 * Todos son hallazgos abiertos del expediente, no decisiones cerradas: el
 * producto persiste procedencia que su propia interfaz todavía no puede leer.
 */
const SOLO_BACKEND: Record<string, string> = {
};

/**
 * Campos que el tipo declara y el backend NO envía nunca.
 *
 * Son `undefined` en tiempo de ejecución. Se conservan sólo mientras vivan sus
 * consumidores muertos (ProResults, EvaluationContext), y están marcados como
 * obsoletos en `lib/types.ts`.
 */
const SOLO_FRONTEND: Record<string, string> = {
};

type PropiedadOpenApi = {
  type?: string;
  $ref?: string;
  anyOf?: Array<{ type?: string; $ref?: string }>;
};

type SnapshotOpenApi = {
  components: {
    schemas: Record<string, { properties?: Record<string, PropiedadOpenApi> }>;
  };
};

function snapshot(): SnapshotOpenApi {
  return JSON.parse(
    readFileSync(resolve(repoRoot, "docs/api/openapi-current.json"), "utf-8"),
  ) as SnapshotOpenApi;
}

function propiedadesDelEsquema(esquema: string): Record<string, PropiedadOpenApi> {
  const schemas = snapshot().components.schemas;
  const definicion = schemas[esquema];
  if (!definicion) throw new Error(`${esquema} debe existir en el snapshot OpenAPI`);
  return definicion.properties ?? {};
}

function camposDelBackend(): Set<string> {
  return new Set(Object.keys(propiedadesDelEsquema("EvaluationResultRead")));
}

function sinComentarios(fuente: string): string {
  return fuente
    .replace(/\/\*[\s\S]*?\*\//g, (bloque) => bloque.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (linea) => " ".repeat(linea.length));
}

function analizarCampos(cuerpo: string): Map<string, string> {
  const campos = new Map<string, string>();
  const n = cuerpo.length;
  let i = 0;
  const esEspacio = (c: string) => /\s/.test(c);

  while (i < n) {
    while (i < n && esEspacio(cuerpo[i])) i++;
    if (i >= n) break;
    const inicioNombre = i;
    while (i < n && /[A-Za-z0-9_$]/.test(cuerpo[i])) i++;
    const nombre = cuerpo.slice(inicioNombre, i);
    if (!nombre) {
      throw new Error(`No se pudo leer un campo del tipo cerca de: ${cuerpo.slice(i, i + 40)}`);
    }
    if (cuerpo[i] === "?") i++;
    while (i < n && esEspacio(cuerpo[i])) i++;
    if (cuerpo[i] !== ":") {
      throw new Error(`Falta ':' tras el campo ${nombre}`);
    }
    i++;
    const inicioTipo = i;
    let llaves = 0;
    let corchetes = 0;
    let parentesis = 0;
    let comilla: string | null = null;
    while (i < n) {
      const ch = cuerpo[i];
      if (comilla) {
        if (ch === comilla && cuerpo[i - 1] !== "\\") comilla = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        comilla = ch;
        i++;
        continue;
      }
      if (ch === "{") llaves++;
      else if (ch === "}") llaves--;
      else if (ch === "[") corchetes++;
      else if (ch === "]") corchetes--;
      else if (ch === "(") parentesis++;
      else if (ch === ")") parentesis--;
      else if (ch === ";" && llaves === 0 && corchetes === 0 && parentesis === 0) {
        break;
      }
      i++;
    }
    if (i >= n || cuerpo[i] !== ";") {
      throw new Error(`El campo ${nombre} no termina en ';'`);
    }
    campos.set(nombre, cuerpo.slice(inicioTipo, i).trim());
    i++;
  }
  return campos;
}

function tiposDeclarados(nombreTipo: string): Map<string, string> {
  const fuente = sinComentarios(
    readFileSync(resolve(repoRoot, "frontend/lib/types.ts"), "utf-8"),
  );
  const marca = `export type ${nombreTipo} = {`;
  const inicio = fuente.indexOf(marca);
  if (inicio < 0) {
    throw new Error(`${nombreTipo} debe seguir declarado en lib/types.ts`);
  }
  const inicioCuerpo = inicio + marca.length;
  let profundidad = 1;
  let i = inicioCuerpo;
  while (i < fuente.length && profundidad > 0) {
    const ch = fuente[i];
    if (ch === "{") profundidad++;
    else if (ch === "}") profundidad--;
    i++;
  }
  if (profundidad !== 0) {
    throw new Error(`El bloque de ${nombreTipo} no cierra en lib/types.ts`);
  }
  return analizarCampos(fuente.slice(inicioCuerpo, i - 1));
}

function camposDelTipo(): Set<string> {
  return new Set(tiposDeclarados("EvaluationResult").keys());
}

function partesDeUnion(tipo: string): string[] {
  const partes: string[] = [];
  let inicio = 0;
  let llaves = 0;
  let corchetes = 0;
  let parentesis = 0;
  let comilla: string | null = null;
  for (let i = 0; i < tipo.length; i++) {
    const ch = tipo[i];
    if (comilla) {
      if (ch === comilla && tipo[i - 1] !== "\\") comilla = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      comilla = ch;
      continue;
    }
    if (ch === "{") llaves++;
    else if (ch === "}") llaves--;
    else if (ch === "[") corchetes++;
    else if (ch === "]") corchetes--;
    else if (ch === "(") parentesis++;
    else if (ch === ")") parentesis--;
    else if (ch === "|" && llaves === 0 && corchetes === 0 && parentesis === 0) {
      partes.push(tipo.slice(inicio, i).trim());
      inicio = i + 1;
    }
  }
  partes.push(tipo.slice(inicio).trim());
  return partes.filter(Boolean);
}

function aceptaNull(tipoTs: string): boolean {
  return partesDeUnion(tipoTs).includes("null");
}

function baseYNullable(prop: PropiedadOpenApi): { bases: string[]; nullable: boolean } {
  if (prop.anyOf && prop.anyOf.length > 0) {
    return {
      bases: prop.anyOf
        .filter((rama) => rama.type !== "null")
        .map((rama) => rama.type ?? (rama.$ref ? "$ref" : "desconocido")),
      nullable: prop.anyOf.some((rama) => rama.type === "null"),
    };
  }
  if (prop.type) return { bases: [prop.type], nullable: false };
  if (prop.$ref) return { bases: ["$ref"], nullable: false };
  return { bases: ["desconocido"], nullable: false };
}

function normalizarBase(base: string): string {
  if (base === "integer") return "number";
  return base;
}

function coincideTipoBase(baseOpenApi: string, tipoTs: string): boolean {
  const base = normalizarBase(baseOpenApi);
  const ramas = partesDeUnion(tipoTs).filter((rama) => rama !== "null");
  if (base === "number") return ramas.some((rama) => /\bnumber\b/.test(rama));
  if (base === "boolean") return ramas.some((rama) => /\bboolean\b/.test(rama));
  if (base === "string") return ramas.some((rama) => /\bstring\b/.test(rama));
  if (base === "array") {
    return ramas.some((rama) => rama.includes("[]") || /\bArray</.test(rama));
  }
  if (base === "object") {
    const primitivos = new Set(["string", "number", "boolean", "bigint", "symbol", "undefined", "void", "never"]);
    return ramas.some(
      (rama) =>
        rama.includes("{") ||
        /\bRecord</.test(rama) ||
        (!primitivos.has(rama) && /^[A-Za-z_$][A-Za-z0-9_$]*(?:<.*>)?$/.test(rama)),
    );
  }
  return false;
}

function discrepanciasDeNulabilidad(
  esquema: string,
  tipoTs: Map<string, string>,
): string[] {
  const faltan: string[] = [];
  for (const [campo, prop] of Object.entries(propiedadesDelEsquema(esquema))) {
    const declaracion = tipoTs.get(campo);
    if (declaracion === undefined) continue;
    if (baseYNullable(prop).nullable && !aceptaNull(declaracion)) {
      faltan.push(campo);
    }
  }
  return faltan;
}

function discrepanciasDeTipoBase(
  esquema: string,
  tipoTs: Map<string, string>,
): string[] {
  const malos: string[] = [];
  for (const [campo, prop] of Object.entries(propiedadesDelEsquema(esquema))) {
    const declaracion = tipoTs.get(campo);
    if (declaracion === undefined) continue;
    const { bases } = baseYNullable(prop);
    if (!bases.every((base) => coincideTipoBase(base, declaracion))) {
      malos.push(`${campo}: OpenAPI ${bases.join("|")} vs TS ${declaracion}`);
    }
  }
  return malos;
}

const CONTRATOS = [
  { esquema: "EvaluationResultRead", tipo: "EvaluationResult" },
  { esquema: "DockingPose", tipo: "DockingPose" },
  { esquema: "ValidationResult", tipo: "ValidationResult" },
] as const;

describe("contrato EvaluationResult backend ↔ frontend", () => {
  it("no hay campos científicos del backend fuera del tipo sin declararlo", () => {
    const backend = camposDelBackend();
    const frontend = camposDelTipo();

    const ausentes = [...backend].filter(
      (campo) => !frontend.has(campo) && !(campo in SOLO_BACKEND),
    );

    expect(
      ausentes,
      "Campos que el backend envía y el cliente ya no sabe leer. Añádelos a " +
        "lib/types.ts, o documenta la omisión en SOLO_BACKEND con su motivo.",
    ).toEqual([]);
  });

  it("el tipo no promete campos que el backend nunca envía", () => {
    const backend = camposDelBackend();
    const frontend = camposDelTipo();

    const inventados = [...frontend].filter(
      (campo) => !backend.has(campo) && !(campo in SOLO_FRONTEND),
    );

    expect(
      inventados,
      "Campos declarados en el tipo que llegan siempre como `undefined`.",
    ).toEqual([]);
  });

  it("las excepciones documentadas siguen siendo reales", () => {
    const backend = camposDelBackend();
    const frontend = camposDelTipo();

    // Una excepción que deja de aplicar es deuda resuelta: hay que borrarla de
    // la lista para que no encubra un hueco nuevo con el mismo nombre.
    for (const campo of Object.keys(SOLO_BACKEND)) {
      expect(backend.has(campo), `${campo} ya no lo envía el backend`).toBe(true);
      expect(frontend.has(campo), `${campo} ya está en el tipo: retira la excepción`).toBe(
        false,
      );
    }
    for (const campo of Object.keys(SOLO_FRONTEND)) {
      expect(frontend.has(campo), `${campo} ya no está en el tipo`).toBe(true);
      expect(backend.has(campo), `${campo} ya lo envía el backend: retira la excepción`).toBe(
        false,
      );
    }
  });

  it("los campos que sostienen la procedencia de una corrida están tipados", () => {
    const frontend = camposDelTipo();

    // Lo que permite decir «esto se calculó así»: motor, semilla, advertencias,
    // evidencia física y selección de pose. Si alguno se cae del tipo, la
    // interfaz deja de poder condicionar la conclusión.
    for (const campo of [
      "vina_version",
      "vina_random_seed",
      "scientific_warnings",
      "structural_evidence",
      "pose_selection",
      "receptor_path",
      "receptor_sha256",
      "docking_protocol",
      "task_id",
      "evaluated_at",
    ]) {
      expect(frontend.has(campo), `falta ${campo} en EvaluationResult`).toBe(true);
    }
  });
});

describe.each(CONTRATOS)(
  "contrato $tipo ↔ OpenAPI $esquema",
  ({ esquema, tipo }) => {
    const tipos = tiposDeclarados(tipo);

    it("cubre los mismos nombres de campo en ambos sentidos", () => {
      const backend = new Set(Object.keys(propiedadesDelEsquema(esquema)));
      const frontend = new Set(tipos.keys());
      expect([...backend].filter((campo) => !frontend.has(campo))).toEqual([]);
      expect([...frontend].filter((campo) => !backend.has(campo))).toEqual([]);
    });

    it("todo campo nullable en OpenAPI acepta null en TypeScript", () => {
      expect(discrepanciasDeNulabilidad(esquema, tipos)).toEqual([]);
    });

    it("el tipo base de cada campo coincide con OpenAPI", () => {
      expect(discrepanciasDeTipoBase(esquema, tipos)).toEqual([]);
    });
  },
);

describe("control negativo del contrato de nulabilidad", () => {
  it("detecta un rmsd_lb no nullable frente al DockingPose nullable de OpenAPI", () => {
    const snippet = sinComentarios(`
      export type DockingPose = {
        rank: number;
        affinity: number;
        rmsd_lb: number;
        rmsd_ub: number | null;
      };
    `);
    const inicio = snippet.indexOf("export type DockingPose = {") + "export type DockingPose = {".length;
    const final = snippet.lastIndexOf("}");
    const tipos = analizarCampos(snippet.slice(inicio, final));

    const discrepancias = discrepanciasDeNulabilidad("DockingPose", tipos);
    expect(discrepancias).toContain("rmsd_lb");
    expect(discrepancias).not.toContain("rmsd_ub");
  });
});

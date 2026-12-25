import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

type Resultado = {
  revisados: number;
  huerfanos: string[];
  nuevos: string[];
  dudosos: string[];
  obsoletos: string[];
  sinMotivo: string[];
};

async function cargarAnalizador() {
  const modUrl = pathToFileURL(
    join(process.cwd(), "scripts", "check-componentes-alcanzables.mjs"),
  ).href;
  const mod = (await import(/* @vite-ignore */ modUrl)) as {
    analizarAlcanzabilidad: (raiz: string, whitelistPath: string) => Resultado;
  };
  return mod.analizarAlcanzabilidad;
}

describe("check-componentes-alcanzables (Eje 5A)", () => {
  it("la whitelist externa existe y cada entrada apunta a un archivo real con motivo explícito", () => {
    const wlPath = join(process.cwd(), "scripts", "componentes-alcanzables-whitelist.json");
    const raw = JSON.parse(readFileSync(wlPath, "utf8")) as {
      excepciones: Record<string, string>;
    };
    const entries = Object.entries(raw.excepciones);
    expect(entries.length).toBeGreaterThan(0);
    for (const [ruta, motivo] of entries) {
      expect(existsSync(join(process.cwd(), ruta))).toBe(true);
      expect(motivo.trim().length).toBeGreaterThanOrEqual(8);
    }
  });

  it("detecta un huérfano nuevo, una excepción obsoleta y avisa sin fallar ante imports dinámicos", async () => {
    const analizar = await cargarAnalizador();
    const root = mkdtempSync(join(tmpdir(), "md-alcance-"));
    try {
      mkdirSync(join(root, "app"), { recursive: true });
      mkdirSync(join(root, "components", "dyn"), { recursive: true });
      mkdirSync(join(root, "context"), { recursive: true });
      writeFileSync(
        join(root, "app", "page.tsx"),
        `import { Vivo } from "@/components/Vivo";
         export async function load(name: string) { return import(\`@/components/dyn/\${name}\`); }
         export default function Page() { return <Vivo />; }`,
      );
      writeFileSync(join(root, "components", "Vivo.tsx"), "export function Vivo() { return null; }");
      writeFileSync(join(root, "components", "Muerto.tsx"), "export function Muerto() { return null; }");
      writeFileSync(join(root, "components", "dyn", "ModuloA.tsx"), "export const a = 1;");
      const wl = join(root, "whitelist.json");
      writeFileSync(
        wl,
        JSON.stringify({
          excepciones: {
            "components/Vivo.tsx": "Excepción obsoleta porque Vivo sí es alcanzable",
          },
        }),
      );

      const res = analizar(root, wl);
      expect(res.nuevos).toEqual(["components/Muerto.tsx"]);
      expect(res.obsoletos).toEqual(["components/Vivo.tsx"]);
      expect(res.dudosos).toEqual(["components/dyn/ModuloA.tsx"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

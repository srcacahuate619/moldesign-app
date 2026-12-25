import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  requestAuthenticatedJson: vi.fn(),
}));

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    requestAuthenticatedJson: (...args: unknown[]) => apiMocks.requestAuthenticatedJson(...args),
  };
});

import { ApiError } from "../api";
import { fuentesMolcy } from "../molcy";
import { FrontendError, presentError } from "../frontendError";
import { TRADUCCIONES_POR_SUPERFICIE } from "../../context/traducciones";

describe("Molcy 422 Pydantic no silencioso (revisión 2026-12-24, medio #7)", () => {
  beforeEach(() => {
    apiMocks.requestAuthenticatedJson.mockReset();
  });

  it("convierte un 422 de Pydantic en FrontendError traducible no vacío en ES y EN", async () => {
    const pydantic422 = new ApiError(
      422,
      JSON.stringify({
        detail: [{ loc: ["body", "escena"], msg: "field required", type: "value_error.missing" }],
      }),
    );
    apiMocks.requestAuthenticatedJson.mockRejectedValueOnce(pydantic422);

    let captured: unknown;
    try {
      await fuentesMolcy();
    } catch (err) {
      captured = err;
    }

    expect(captured).toBeInstanceOf(FrontendError);
    const tEs = (key: string) => TRADUCCIONES_POR_SUPERFICIE.es[key] ?? key;
    const tEn = (key: string) => TRADUCCIONES_POR_SUPERFICIE.en[key] ?? key;
    const msgEs = presentError(captured, tEs);
    const msgEn = presentError(captured, tEn);
    expect(msgEs.trim().length).toBeGreaterThan(0);
    expect(msgEn.trim().length).toBeGreaterThan(0);
    expect(msgEs).not.toContain("field required");
    expect(msgEs).not.toBe(msgEn);
  });
});

describe("Guardas de perfil de prueba en resistencia.mjs (revisión 2026-12-24, medio #4)", () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const d of tmpDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("rechaza un binario release sin --features perfil-de-prueba y acepta uno con la feature", async () => {
    const modUrl = pathToFileURL(path.resolve(__dirname, "../../scripts/resistencia.mjs")).href;
    const { assertBinarioSoportaPerfilDePrueba, assertPerfilAisladoEnUso } = (await import(
      /* @vite-ignore */ modUrl
    )) as {
      assertBinarioSoportaPerfilDePrueba: (binarioPath: string) => void;
      assertPerfilAisladoEnUso: (perfilDir: string) => void;
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resistencia-guard-"));
    tmpDirs.push(dir);

    const binReleaseSinFeature = path.join(dir, "moldesign-release-sin-feature");
    fs.writeFileSync(
      binReleaseSinFeature,
      Buffer.from("...perfil_de_prueba:ignorado en build de release sin feature perfil-de-prueba..."),
    );
    expect(() => assertBinarioSoportaPerfilDePrueba(binReleaseSinFeature)).toThrow(
      /perfil-de-prueba/i,
    );

    const binConFeature = path.join(dir, "moldesign-con-feature");
    fs.writeFileSync(
      binConFeature,
      Buffer.from("...MOLDESIGN_PERFIL_DE_PRUEBA...moldesign_perfil_de_prueba_invalido.txt..."),
    );
    expect(() => assertBinarioSoportaPerfilDePrueba(binConFeature)).not.toThrow();

    const perfilVacio = path.join(dir, "perfil-vacio");
    fs.mkdirSync(perfilVacio);
    expect(() => assertPerfilAisladoEnUso(perfilVacio)).toThrow(/MOLDESIGN_PERFIL_DE_PRUEBA/);

    fs.mkdirSync(path.join(perfilVacio, "home"));
    expect(() => assertPerfilAisladoEnUso(perfilVacio)).not.toThrow();
  });
});

import path from "node:path";
import { describe, expect, it } from "vitest";
import { interpreteEmbebido } from "../py-embebido.mjs";

describe("py-embebido.mjs — resolución multiplataforma del intérprete embebido", () => {
  it("resuelve python.exe en Windows", () => {
    const raiz = "/repo/moldesign";
    expect(interpreteEmbebido(raiz, "win32")).toBe(
      path.join(raiz, "python-embed", "python.exe"),
    );
  });

  it("resuelve python (sin .exe) en Linux y macOS", () => {
    const raiz = "/repo/moldesign";
    expect(interpreteEmbebido(raiz, "linux")).toBe(
      path.join(raiz, "python-embed", "python"),
    );
    expect(interpreteEmbebido(raiz, "darwin")).toBe(
      path.join(raiz, "python-embed", "python"),
    );
  });
});

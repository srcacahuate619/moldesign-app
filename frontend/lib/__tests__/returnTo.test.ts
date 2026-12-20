import { describe, expect, it } from "vitest";
import { destinoTrasLogin } from "../../app/login/returnTo";

describe("IN-03 destino tras iniciar sesión", () => {
  it("conserva ruta, búsqueda y fragmento internos", () => {
    expect(destinoTrasLogin("?returnTo=%2Fpreparacion%3Fcaso%3D1%23audit")).toBe("/preparacion?caso=1#audit");
    expect(destinoTrasLogin("")).toBe("/evaluation");
  });

  it.each(["//example.test", "http://example.test", "javascript:void(0)", "/\\example.test", "\\\\example.test", "/\t/example.test"])(
    "usa Evaluación si el destino no es una ruta interna (%s)",
    (destino) => expect(destinoTrasLogin(`?returnTo=${encodeURIComponent(destino)}`)).toBe("/evaluation"),
  );
});

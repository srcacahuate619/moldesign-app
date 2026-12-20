import { beforeEach, describe, expect, it } from "vitest";

import { alternarFijado, guardarFijados, leerFijados, separarFijados } from "../fijados";

const fila = (id: string, archived = false) => ({ id, archived });

beforeEach(() => window.localStorage.clear());

describe("casos fijados", () => {
  it("el último que se fija va arriba, y fijarlo otra vez lo quita", () => {
    expect(alternarFijado([], "a")).toEqual(["a"]);
    expect(alternarFijado(["a"], "b")).toEqual(["b", "a"]);
    expect(alternarFijado(["b", "a"], "a")).toEqual(["b"]);
  });

  it("reparte las filas: fijados en su orden, el resto en el suyo, y un archivado no sale en Fijados", () => {
    const filas = [fila("1"), fila("2"), fila("3", true), fila("4")];
    const { fijados, resto } = separarFijados(filas, ["4", "3", "fantasma", "1"]);
    expect(fijados.map((f) => f.id)).toEqual(["4", "1"]);
    expect(resto.map((f) => f.id)).toEqual(["2", "3"]);
  });

  it("se guarda por cuenta y tolera un valor que no es una lista", () => {
    guardarFijados("ana", ["x"]);
    expect(leerFijados("ana")).toEqual(["x"]);
    expect(leerFijados("luis")).toEqual([]);
    window.localStorage.setItem("moldesign_casos_fijados:ana", "{\"no\":\"lista\"}");
    expect(leerFijados("ana")).toEqual([]);
    window.localStorage.setItem("moldesign_casos_fijados:ana", "no es json");
    expect(leerFijados("ana")).toEqual([]);
  });
});

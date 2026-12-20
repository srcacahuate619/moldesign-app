/**
 * HI-04: Ketcher no se lleva el foco al arrancar.
 *
 * El editor se imita con una caja que contiene la `.cliparea` que Ketcher enfoca al montarse. Lo que se mira es dónde
 * queda el foco: en el botón que el usuario tenía, salvo que él mismo haya ido al editor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { retenerFocoAlArrancar } from "../ketcherFocoAlArrancar";

let boton: HTMLButtonElement;
let caja: HTMLDivElement;
let cliparea: HTMLTextAreaElement;
let soltar: () => void;

beforeEach(() => {
  boton = document.createElement("button");
  boton.textContent = "Evaluaciones anteriores";
  caja = document.createElement("div");
  cliparea = document.createElement("textarea");
  cliparea.className = "cliparea";
  caja.append(cliparea);
  document.body.append(boton, caja);
  soltar = retenerFocoAlArrancar(caja);
});

afterEach(() => {
  soltar();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("retenerFocoAlArrancar", () => {
  it("devuelve el foco al botón que lo tenía cuando Ketcher enfoca su cliparea", () => {
    boton.focus();
    cliparea.focus();
    expect(document.activeElement).toBe(boton);
  });

  it("suelta el foco si no lo tenía nadie, como el blur de antes (teclado virtual en el móvil)", async () => {
    cliparea.focus();
    await Promise.resolve();
    expect(document.activeElement).not.toBe(cliparea);
    expect(caja.contains(document.activeElement)).toBe(false);
  });

  it("no devuelve el foco a un botón que ya no está en la página", async () => {
    boton.focus();
    boton.remove();
    cliparea.focus();
    await Promise.resolve();
    expect(caja.contains(document.activeElement)).toBe(false);
  });

  it("deja el foco en el editor si el usuario pulsa dentro", () => {
    boton.focus();
    cliparea.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    cliparea.focus();
    expect(document.activeElement).toBe(cliparea);
  });

  it("deja el foco en el editor si el usuario llega con Tab, y no si el Tab fue hace rato", () => {
    vi.useFakeTimers();
    boton.focus();
    boton.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    cliparea.focus();
    expect(document.activeElement).toBe(cliparea);

    boton.focus();
    vi.advanceTimersByTime(1_500);
    cliparea.focus();
    expect(document.activeElement).toBe(boton);
  });

  it("deja de intervenir una vez suelto, y soltar dos veces no falla", () => {
    soltar();
    soltar();
    boton.focus();
    cliparea.focus();
    expect(document.activeElement).toBe(cliparea);
  });
});

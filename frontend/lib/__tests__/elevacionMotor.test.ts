import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModeloElevacion } from "../elevacion";
import { MotorDeElevacion, type EstadoDelMotor } from "../elevacionMotor";

const modelo: ModeloElevacion = {
  contrato: "elevacion/v1", fuente: "conformador_calculado", lienzo: 300, svg: "", desajuste_px: 1, enlace_px: 30, razon_enlaces: 0.1, fiel: true,
  dibujo: { fuente: "ketcher", motivo: null },
  atomos: [
    { elemento: "C", carga: 0, hidrogenos: 3, plano: [120, 160], xyz: [120, 160, -12] },
    { elemento: "C", carga: 0, hidrogenos: 2, plano: [150, 145], xyz: [150, 146, 10] },
    { elemento: "O", carga: 0, hidrogenos: 1, plano: [180, 160], xyz: [180, 160, -4] },
  ],
  enlaces: [{ a: 0, b: 1, orden: 1 }, { a: 1, b: 2, orden: 1 }],
};
const enKetcher = { atomos: modelo.atomos.map((a) => ({ elemento: a.elemento, x: 40 + a.plano[0], y: 10 + a.plano[1] })), aromaticos: [] };

let pendientes: Map<number, FrameRequestCallback>, reloj: number, siguiente: number, menosMovimiento: boolean;
/** Corre fotogramas de 16 ms hasta que nadie pida otro (o hasta `tope`); devuelve cuántos. */
function correr(tope = 5000): number {
  let n = 0;
  while (pendientes.size && n < tope) {
    const [id, f] = [...pendientes][0];
    pendientes.delete(id);
    reloj += 16;
    f(reloj);
    n++;
  }
  return n;
}

function montar() {
  const lienzo = document.createElement("canvas");
  Object.defineProperty(lienzo, "clientWidth", { value: 700 });
  Object.defineProperty(lienzo, "clientHeight", { value: 500 });
  lienzo.getContext = (() => null) as never;
  const estados: EstadoDelMotor[] = [];
  const senalados: (number | null)[] = [];
  const motor = new MotorDeElevacion(lienzo, { alCambiar: (e) => estados.push(e), alSenalar: (a) => senalados.push(a) });
  const puntero = (tipo: string, x: number, y: number, extra: Record<string, unknown> = {}) => {
    const e = new MouseEvent(tipo, { bubbles: true, clientX: x, clientY: y, ...extra });
    Object.assign(e, { pointerId: 1, pointerType: "mouse" });
    Object.defineProperty(e, "timeStamp", { value: extra.t ?? reloj });
    lienzo.dispatchEvent(e);
  };
  return { motor, lienzo, estados, senalados, puntero, ultimo: () => estados[estados.length - 1] };
}

describe("MotorDeElevacion", () => {
  beforeEach(() => {
    pendientes = new Map();
    reloj = 1000;
    siguiente = 1;
    menosMovimiento = false;
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => { pendientes.set(siguiente, f); return siguiente++; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => pendientes.delete(id));
    vi.stubGlobal("matchMedia", () => ({ matches: menosMovimiento }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("se levanta, da una vuelta y se queda quieta: después no pide ni un fotograma", () => {
    const { motor, ultimo } = montar();
    motor.ponerModelo(modelo, false);
    expect(ultimo()).toEqual({ giro: "vuelta", levantada: true, zoom: 100 });
    const n = correr();
    // Una vuelta son 9 s: unos 560 fotogramas, y ahí se acaba.
    expect(n).toBeGreaterThan(500);
    expect(n).toBeLessThan(620);
    expect(ultimo().giro).toBe("no");
    expect(pendientes.size).toBe(0);
  });

  it("varios movimientos del puntero antes de un fotograma son un solo pintado", () => {
    const { motor, puntero } = montar();
    motor.ponerModelo(modelo, false);
    correr();
    const antes = motor.pintados;
    puntero("pointerdown", 300, 200);
    for (let i = 1; i <= 20; i++) puntero("pointermove", 300 + i, 200);
    expect(motor.pintados).toBe(antes);
    correr(1);
    expect(motor.pintados).toBe(antes + 1);
    expect(pendientes.size).toBe(0);
  });

  it("al soltarla en marcha sigue un momento y se para sola; parada antes de soltar, no se mueve", () => {
    const { motor, puntero } = montar();
    motor.ponerModelo(modelo, false);
    correr();
    puntero("pointerdown", 300, 200, { t: 0 });
    puntero("pointermove", 330, 200, { t: 16 });
    puntero("pointerup", 330, 200, { t: 20 });
    const inercia = correr();
    expect(inercia).toBeGreaterThan(10);
    expect(inercia).toBeLessThan(200);
    puntero("pointerdown", 300, 200, { t: 1000 });
    puntero("pointermove", 330, 200, { t: 1016 });
    puntero("pointerup", 330, 200, { t: 1400 });
    expect(correr()).toBe(1);
  });

  it("oculto no pinta aunque gire sin parar, y al volver sigue", () => {
    const { motor } = montar();
    motor.ponerModelo(modelo, false);
    motor.ponerGiro(true);
    correr(50);
    expect(pendientes.size).toBe(1);
    motor.ponerVisible(false);
    expect(pendientes.size).toBe(0);
    motor.ponerCapas({ marcas: true, numeros: true });
    expect(pendientes.size).toBe(0);
    motor.ponerVisible(true);
    expect(correr(30)).toBe(30);
  });

  it("se posa sobre el dibujo y avisa al llegar; oculto avisa igual, para no dejar la salida a medias", () => {
    const { motor } = montar();
    motor.ponerDibujo(enKetcher);
    motor.ponerModelo(modelo, false);
    correr();
    expect(motor.anclado).toBe(true);
    const llegar = vi.fn();
    motor.posar(llegar);
    expect(llegar).not.toHaveBeenCalled();
    correr();
    expect(llegar).toHaveBeenCalledTimes(1);
    motor.levantar();
    motor.ponerVisible(false);
    motor.posar(llegar);
    expect(llegar).toHaveBeenCalledTimes(2);
  });

  it("si el dibujo no se corresponde con la geometría no anima el paso de uno a otra: va directa", () => {
    const { motor, ultimo } = montar();
    motor.ponerDibujo(enKetcher);
    motor.ponerModelo({ ...modelo, fiel: false }, false);
    expect(motor.anclado).toBe(false);
    correr();
    motor.posar();
    expect(ultimo().levantada).toBe(false);
    expect(correr()).toBe(1);
  });

  it("con menos movimiento pedido al sistema: ni vuelta, ni subida, ni inercia", () => {
    menosMovimiento = true;
    const { motor, ultimo, puntero } = montar();
    motor.ponerModelo(modelo, false);
    expect(ultimo().giro).toBe("no");
    expect(correr()).toBe(1);
    puntero("pointerdown", 300, 200, { t: 0 });
    puntero("pointermove", 330, 200, { t: 16 });
    puntero("pointerup", 330, 200, { t: 20 });
    expect(correr()).toBe(1);
  });

  it("el zoom tiene topes, y sólo Ctrl + rueda lo cambia: la rueda sola es de la página", () => {
    const { motor, lienzo, ultimo } = montar();
    motor.ponerModelo(modelo, false);
    for (let i = 0; i < 30; i++) motor.acercar(1.5);
    expect(ultimo().zoom).toBe(400);
    for (let i = 0; i < 30; i++) motor.acercar(0.5);
    expect(ultimo().zoom).toBe(50);
    const sola = new WheelEvent("wheel", { deltaY: -50, cancelable: true });
    lienzo.dispatchEvent(sola);
    expect(sola.defaultPrevented).toBe(false);
    expect(ultimo().zoom).toBe(50);
    const conCtrl = new WheelEvent("wheel", { deltaY: -50, cancelable: true, ctrlKey: true });
    lienzo.dispatchEvent(conCtrl);
    expect(conCtrl.defaultPrevented).toBe(true);
    expect(ultimo().zoom).toBeGreaterThan(50);
  });

  it("señala el átomo bajo el cursor en su posición en pantalla y lo suelta al salir", () => {
    const { motor, senalados, puntero } = montar();
    menosMovimiento = true;
    motor.ponerDibujo(enKetcher);
    motor.ponerModelo(modelo, false);
    motor.posar();
    correr();
    // Posada, la O está donde la tiene Ketcher.
    puntero("pointermove", enKetcher.atomos[2].x + 2, enKetcher.atomos[2].y - 1);
    correr();
    expect(senalados[senalados.length - 1]).toBe(2);
    puntero("pointerleave", 0, 0);
    expect(senalados[senalados.length - 1]).toBeNull();
  });

  it("al destruirse deja de escuchar y de pedir fotogramas", () => {
    const { motor, puntero } = montar();
    motor.ponerModelo(modelo, false);
    motor.destruir();
    expect(pendientes.size).toBe(0);
    puntero("pointerdown", 300, 200);
    puntero("pointermove", 340, 200);
    expect(pendientes.size).toBe(0);
  });
});

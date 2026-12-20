/**
 * Cómo dejó el usuario un Mol*, y devolvérselo igual. Comprobado además contra el Mol* real (5.9.0) el 2026-12-18: tras
 * restaurar, la cámara coincide campo a campo (incluido el vector «arriba») y `canvas3d.props` es idéntico.
 */
import { describe, expect, it, vi } from "vitest";

import { capturarEstadoMolstar, restaurarEstadoMolstar, type EstadoVisorMolstar } from "../molstarEstado";

function visorFalso() {
  const dibujos = new Set<() => void>();
  const camara = { position: [1, 2, 3], target: [0, 0, 0], up: [0, 0, 1], radius: 9, fov: 0.79 };
  const props = { renderer: { backgroundColor: 0x203040 }, postprocessing: { occlusion: { name: "on" } } };
  const orden: string[] = [];
  return {
    orden,
    camara,
    props,
    plugin: {
      selectionMode: false,
      canvas3d: {
        props,
        setProps: vi.fn(() => orden.push("lienzo")),
        didDraw: { subscribe: (f: () => void) => { f(); dibujos.add(f); return { unsubscribe: () => dibujos.delete(f) }; } },
        requestDraw: () => { queueMicrotask(() => { orden.push("dibujo"); dibujos.forEach((f) => f()); }); },
      },
      managers: {
        camera: {
          getSnapshot: vi.fn(() => camara),
          setSnapshot: vi.fn(() => orden.push("camara")),
        },
      },
    },
  };
}

describe("capturarEstadoMolstar", () => {
  it("copia la cámara entera, el lienzo, el modo selección y las capas", () => {
    const v = visorFalso();
    v.plugin.selectionMode = true;
    const estado = capturarEstadoMolstar(v, { bolsillo: false, interacciones: true })!;
    expect(estado).toEqual({ camara: v.camara, lienzo: v.props, seleccion: true, capas: { bolsillo: false, interacciones: true } });
    // Son copias: el visor destruido no queda retenido por lo guardado ni lo cambia después.
    expect(estado.camara).not.toBe(v.camara);
    expect(estado.lienzo).not.toBe(v.props);
  });

  it("sin visor no guarda nada", () => {
    expect(capturarEstadoMolstar(null, { bolsillo: true, interacciones: true })).toBeNull();
  });
});

describe("restaurarEstadoMolstar", () => {
  const guardado: EstadoVisorMolstar = {
    camara: { position: [5, 5, 5], target: [1, 1, 1], up: [1, 0, 0], radius: 3 },
    lienzo: { renderer: { backgroundColor: 0x000000 } },
    seleccion: true,
    capas: { bolsillo: true, interacciones: false },
  };

  it("aplica el lienzo y el modo selección, y la cámara después de un fotograma y sin transición", async () => {
    const v = visorFalso();
    await restaurarEstadoMolstar(v, guardado);
    expect(v.plugin.canvas3d.setProps).toHaveBeenCalledWith(guardado.lienzo);
    expect(v.plugin.selectionMode).toBe(true);
    expect(v.plugin.managers.camera.setSnapshot).toHaveBeenCalledWith(guardado.camara, 0);
    // El reajuste de cámara que Mol* pide al cargar ocurre en un dibujo: la cámara guardada va después.
    expect(v.orden).toEqual(["lienzo", "dibujo", "camara"]);
  });

  it("si el visor ya no es vigente al terminar el fotograma, no toca la cámara", async () => {
    const v = visorFalso();
    await restaurarEstadoMolstar(v, guardado, () => false);
    expect(v.plugin.managers.camera.setSnapshot).not.toHaveBeenCalled();
  });

  it("sin cámara guardada (un complejo nuevo) deja la de Mol*", async () => {
    const v = visorFalso();
    await restaurarEstadoMolstar(v, { ...guardado, camara: null });
    expect(v.plugin.canvas3d.setProps).toHaveBeenCalled();
    expect(v.plugin.managers.camera.setSnapshot).not.toHaveBeenCalled();
  });
});

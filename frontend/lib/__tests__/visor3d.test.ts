import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";
import {
  conservarTexturasDe3Dmol,
  crearVisor3D,
  liberarVisor3D,
  pdbDelBolsillo,
  pintarVisor3D,
  reiniciarPruebaOffscreenWebGL2,
  soportaOffscreenWebGL2,
  visorSinContexto,
} from "../visor3d";

// ─────────────────────────────────────────────────────────────────────────
// Ningun visor 3Dmol se destruia nunca.
//
// `MoleculeViewer3D` reutiliza a proposito la instancia entre cambios de datos,
// asi que su efecto de carga no puede destruirla; y no habia ningun otro que lo
// hiciera. `MoleculeTechViewer` tenia la limpieza SOLO en la rama del `else`
// —la que espera a que 3Dmol cargue—, asi que en el camino normal no devolvia
// nada, y encima dejaba `spin("y", 0.015)` pidiendo fotogramas para siempre.
//
// En la VM sin GPU, WebView2 cae al renderizador por software: el proceso subia
// de ~180 MB a mas de 600 MB. Y hay un limite que el tamano no deja ver:
// Chromium mantiene ~16 contextos WebGL vivos y al pasarse PIERDE el mas
// antiguo, dejando en negro un visor que el usuario estaba mirando.
// ─────────────────────────────────────────────────────────────────────────

function contenedorConLienzo(gl: unknown) {
  const lienzo = { getContext: vi.fn(() => gl) };
  return {
    querySelector: vi.fn(() => lienzo),
    innerHTML: "<canvas></canvas>",
  } as unknown as HTMLElement;
}

describe("liberarVisor3D", () => {
  it("para la animacion ANTES de tocar la escena", () => {
    const orden: string[] = [];
    const visor = {
      spin: vi.fn(() => void orden.push("spin")),
      removeAllModels: vi.fn(() => void orden.push("modelos")),
    };
    liberarVisor3D(contenedorConLienzo(null), visor);
    expect(visor.spin).toHaveBeenCalledWith(false);
    expect(orden[0]).toBe("spin");
  });

  it("suelta geometria, superficies, formas y etiquetas", () => {
    const visor = {
      removeAllModels: vi.fn(),
      removeAllSurfaces: vi.fn(),
      removeAllShapes: vi.fn(),
      removeAllLabels: vi.fn(),
    };
    liberarVisor3D(contenedorConLienzo(null), visor);
    expect(visor.removeAllModels).toHaveBeenCalled();
    expect(visor.removeAllSurfaces).toHaveBeenCalled();
    expect(visor.removeAllShapes).toHaveBeenCalled();
    expect(visor.removeAllLabels).toHaveBeenCalled();
  });

  it("pierde el contexto WebGL explicitamente", () => {
    // Es el recurso racionado: sin esto sobrevive hasta que el recolector de
    // Chromium se digna, y son solo ~16.
    const loseContext = vi.fn();
    const gl = { getExtension: vi.fn(() => ({ loseContext })) };
    liberarVisor3D(contenedorConLienzo(gl), { removeAllModels: vi.fn() });
    expect(gl.getExtension).toHaveBeenCalledWith("WEBGL_lose_context");
    expect(loseContext).toHaveBeenCalled();
  });

  it("vacia el contenedor para no retener el lienzo", () => {
    const contenedor = contenedorConLienzo(null);
    liberarVisor3D(contenedor, { removeAllModels: vi.fn() });
    expect(contenedor.innerHTML).toBe("");
  });

  it("no explota con un visor nulo ni a medio inicializar", () => {
    expect(() => liberarVisor3D(null, null)).not.toThrow();
    expect(() => liberarVisor3D(contenedorConLienzo(null), {})).not.toThrow();
  });

  it("un paso que falla no impide los siguientes", () => {
    // Abandonar a la primera excepcion dejaria vivo justo lo que se quiere soltar.
    const contenedor = contenedorConLienzo(null);
    const visor = {
      spin: vi.fn(() => {
        throw new Error("no giraba");
      }),
      removeAllModels: vi.fn(() => {
        throw new Error("escena rota");
      }),
    };
    expect(() => liberarVisor3D(contenedor, visor)).not.toThrow();
    expect(contenedor.innerHTML).toBe("");
  });
});

describe("los dos componentes que crean un visor lo liberan", () => {
  const componentes = [
    "components/MoleculeViewer3D.tsx",
    "components/MoleculeTechViewer.tsx",
  ];

  it.each(componentes)("%s llama a liberarVisor3D al desmontar", (ruta) => {
    const fuente = readFileSync(resolve(process.cwd(), ruta), "utf8");
    expect(fuente).toContain("crearVisor3D");
    expect(fuente).toContain("liberarVisor3D");
  });

  it("MoleculeTechViewer devuelve limpieza en TODOS los caminos", () => {
    // El defecto exacto: el `return` vivia dentro del `else`, asi que con
    // 3Dmol ya cargado por `layout.tsx` el efecto no devolvia nada.
    const fuente = readFileSync(
      resolve(process.cwd(), "components/MoleculeTechViewer.tsx"),
      "utf8",
    );
    expect(fuente).not.toContain("return () => clearInterval(check);");
    expect(fuente).toContain("if (check) clearInterval(check);");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// La estructura REAL de 3Dmol (medida sobre `public/3Dmol-min.js` en un navegador, 2026-11-07).
//
// El contexto WebGL de un visor vive en `visor.renderer.getContext()`, un `OffscreenCanvas`; el `<canvas>` que se ve en
// la página sólo tiene un contexto `bitmaprenderer`, así que `lienzo.getContext("webgl")` devuelve `null` aunque el
// visor esté dibujando. La prueba de arriba («pierde el contexto WebGL explicitamente») simula un lienzo que SÍ lo tiene,
// y por eso pasó durante meses con una limpieza que en la práctica no soltaba nada.
// ─────────────────────────────────────────────────────────────────────────
describe("liberarVisor3D con la estructura real de 3Dmol", () => {
  function visor3DmolReal() {
    const loseContext = vi.fn();
    const gl = { getExtension: vi.fn(() => ({ loseContext })) };
    const visor = {
      renderer: { getContext: vi.fn(() => gl), isLost: vi.fn(() => false) },
      divwatcher: { disconnect: vi.fn() },
      intwatcher: { disconnect: vi.fn() },
      container: undefined as unknown,
      removeAllModels: vi.fn(),
    };
    return { visor, gl, loseContext };
  }

  it("pierde el contexto del renderizador aunque el lienzo visible no tenga ninguno", () => {
    const { visor, gl, loseContext } = visor3DmolReal();
    const contenedor = contenedorConLienzo(null); // `getContext("webgl")` -> null, como el <canvas> de 3Dmol
    liberarVisor3D(contenedor, visor);
    expect(gl.getExtension).toHaveBeenCalledWith("WEBGL_lose_context");
    expect(loseContext).toHaveBeenCalledTimes(1);
  });

  // 2026-12-18: la build empaquetada reparte UN contexto WebGL2 (en un `OffscreenCanvas` de módulo) entre todos los
  // visores. Cerrar el comparador de poses lo perdía y el visor general de Moldex quedaba roto.
  it("NO pierde el contexto compartido por todos los visores, pero sí suelta la escena y el contenedor", () => {
    const { visor, gl, loseContext } = visor3DmolReal();
    const conCompartido = { ...visor, renderer: { ...visor.renderer, _offscreen: {} } };
    const contenedor = contenedorConLienzo(gl);
    liberarVisor3D(contenedor, conCompartido);
    expect(loseContext).not.toHaveBeenCalled();
    expect(visor.removeAllModels).toHaveBeenCalled();
    expect(visor.divwatcher.disconnect).toHaveBeenCalled();
    expect(contenedor.innerHTML).toBe("");
  });

  it("dos visores sobre el contexto compartido: cerrar uno deja dibujar al otro", () => {
    let perdido = false;
    const gl = { getExtension: vi.fn(() => ({ loseContext: () => { perdido = true; } })) };
    const compartido = {};
    const nuevoVisor = () => ({
      renderer: { getContext: () => gl, isLost: () => perdido, _offscreen: compartido },
      render: vi.fn(),
      resize: vi.fn(),
      removeAllModels: vi.fn(),
    });
    const general = nuevoVisor();
    const delComparador = nuevoVisor();
    liberarVisor3D(contenedorConLienzo(null), delComparador);
    expect(pintarVisor3D(general)).toBe(true);
    expect(general.render).toHaveBeenCalled();
  });

  it("desconecta los observadores que 3Dmol no desconecta nunca", () => {
    const { visor } = visor3DmolReal();
    liberarVisor3D(contenedorConLienzo(null), visor);
    expect(visor.divwatcher.disconnect).toHaveBeenCalled();
    expect(visor.intwatcher.disconnect).toHaveBeenCalled();
  });

  it("deja el visor mirando a un contenedor suelto y sin tamaño, para que su listener de `resize` no lo reviva", () => {
    // 3Dmol no quita su listener de `window`: con el contexto perdido y un contenedor con tamaño, `resize()`
    // reconstruye el renderizador, y si otro visor tomó ese contenedor, sobre SU lienzo.
    const { visor } = visor3DmolReal();
    const real = document.createElement("div");
    visor.container = real;
    liberarVisor3D(contenedorConLienzo(null), visor);
    expect(visor.container).not.toBe(real);
    expect((visor.container as HTMLElement).isConnected).toBe(false);
    expect((visor.container as HTMLElement).offsetWidth).toBe(0);
  });

  it("si el renderizador no da contexto, sigue probando con el lienzo (otras builds de 3Dmol)", () => {
    const loseContext = vi.fn();
    const gl = { getExtension: vi.fn(() => ({ loseContext })) };
    const visor = { renderer: { getContext: vi.fn(() => null) }, removeAllModels: vi.fn() };
    liberarVisor3D(contenedorConLienzo(gl), visor);
    expect(loseContext).toHaveBeenCalled();
  });

  it("un renderizador que lanza no impide vaciar el contenedor", () => {
    const contenedor = contenedorConLienzo(null);
    const visor = { renderer: { getContext: vi.fn(() => { throw new Error("sin contexto"); }) } };
    expect(() => liberarVisor3D(contenedor, visor)).not.toThrow();
    expect(contenedor.innerHTML).toBe("");
  });
});

describe("pintarVisor3D", () => {
  it("dibuja un visor con contexto, y uno sin renderizador conocido", () => {
    const conContexto = { renderer: { isLost: () => false }, render: vi.fn(), resize: vi.fn() };
    expect(pintarVisor3D(conContexto)).toBe(true);
    expect(conContexto.render).toHaveBeenCalledTimes(1);
    expect(conContexto.resize).not.toHaveBeenCalled();

    const sinRenderer = { render: vi.fn() };
    expect(pintarVisor3D(sinRenderer)).toBe(true);
    expect(sinRenderer.render).toHaveBeenCalled();
  });

  it("con el contexto perdido intenta la reconstrucción propia de 3Dmol y, si no vuelve, NO dibuja", () => {
    // Dibujar sobre un contexto perdido hace que 3Dmol escriba «could not initialize shader» en cada fotograma.
    const visor = { renderer: { isLost: () => true }, render: vi.fn(), resize: vi.fn() };
    expect(pintarVisor3D(visor)).toBe(false);
    expect(visor.resize).toHaveBeenCalledTimes(1);
    expect(visor.render).not.toHaveBeenCalled();
  });

  it("si `resize()` devuelve el contexto, dibuja", () => {
    let perdido = true;
    const visor = {
      renderer: { isLost: () => perdido },
      resize: vi.fn(() => { perdido = false; }),
      render: vi.fn(),
    };
    expect(pintarVisor3D(visor)).toBe(true);
    expect(visor.render).toHaveBeenCalledTimes(1);
  });

  it("un fallo con el contexto perdido es consecuencia de eso; con contexto, es un defecto y se propaga", () => {
    let perdido = false;
    const visor = { renderer: { isLost: () => perdido }, render: vi.fn(() => { throw new Error("escena rota"); }), resize: vi.fn() };
    expect(() => pintarVisor3D(visor)).toThrow("escena rota");
    visor.render.mockImplementation(() => { perdido = true; throw new Error("contexto perdido a medias"); });
    expect(pintarVisor3D(visor)).toBe(false);
  });

  it("sin visor no hay nada que dibujar", () => {
    expect(pintarVisor3D(null)).toBe(false);
  });
});

describe("crearVisor3D y soporte OffscreenCanvas WebGL2", () => {
  const originalOffscreen = (globalThis as Record<string, unknown>).OffscreenCanvas;

  function restaurarOffscreen() {
    reiniciarPruebaOffscreenWebGL2();
    if (originalOffscreen === undefined) {
      delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    } else {
      Object.defineProperty(globalThis, "OffscreenCanvas", {
        value: originalOffscreen,
        configurable: true,
        writable: true,
      });
    }
  }

  it("oculta OffscreenCanvas si getContext('webgl2') devuelve null (WebKitGTK) y lo restaura", () => {
    reiniciarPruebaOffscreenWebGL2();
    class FakeOffscreenSinWebGL2 {
      getContext() { return null; }
    }
    Object.defineProperty(globalThis, "OffscreenCanvas", {
      value: FakeOffscreenSinWebGL2,
      configurable: true,
      writable: true,
    });
    try {
      let vistoDuranteCreate: unknown = "no-llamado";
      const resultado = crearVisor3D(
        {
          createViewer: () => {
            vistoDuranteCreate = (globalThis as Record<string, unknown>).OffscreenCanvas;
            return { ok: true };
          },
        },
        {} as HTMLElement,
        {},
      );
      expect(resultado).toEqual({ ok: true });
      expect(soportaOffscreenWebGL2()).toBe(false);
      expect(vistoDuranteCreate).toBeUndefined();
      expect((globalThis as Record<string, unknown>).OffscreenCanvas).toBe(FakeOffscreenSinWebGL2);

      expect(() =>
        crearVisor3D(
          {
            createViewer: () => {
              throw new Error("fallo-interno");
            },
          },
          {} as HTMLElement,
          {},
        ),
      ).toThrow("fallo-interno");
      expect((globalThis as Record<string, unknown>).OffscreenCanvas).toBe(FakeOffscreenSinWebGL2);
    } finally {
      restaurarOffscreen();
    }
  });

  it("NO toca OffscreenCanvas cuando soporta WebGL2 (Windows/Chromium)", () => {
    reiniciarPruebaOffscreenWebGL2();
    const loseContext = vi.fn();
    class FakeOffscreenConWebGL2 {
      getContext(tipo: string) {
        return tipo === "webgl2" ? { getExtension: () => ({ loseContext }) } : null;
      }
    }
    Object.defineProperty(globalThis, "OffscreenCanvas", {
      value: FakeOffscreenConWebGL2,
      configurable: true,
      writable: true,
    });
    try {
      let vistoDuranteCreate: unknown;
      crearVisor3D(
        {
          createViewer: () => {
            vistoDuranteCreate = (globalThis as Record<string, unknown>).OffscreenCanvas;
            return {};
          },
        },
        {} as HTMLElement,
        {},
      );
      expect(soportaOffscreenWebGL2()).toBe(true);
      expect(vistoDuranteCreate).toBe(FakeOffscreenConWebGL2);
      expect(loseContext).toHaveBeenCalledTimes(1);
    } finally {
      restaurarOffscreen();
    }
  });

  it("pintarVisor3D oculta OffscreenCanvas inválido durante resize()", () => {
    reiniciarPruebaOffscreenWebGL2();
    class FakeOffscreenSinWebGL2 {
      getContext() { return null; }
    }
    Object.defineProperty(globalThis, "OffscreenCanvas", {
      value: FakeOffscreenSinWebGL2,
      configurable: true,
      writable: true,
    });
    try {
      let perdido = true;
      let vistoDuranteResize: unknown = "no-llamado";
      const visor = {
        renderer: { isLost: () => perdido },
        resize: () => {
          vistoDuranteResize = (globalThis as Record<string, unknown>).OffscreenCanvas;
          perdido = false;
        },
        render: vi.fn(),
      };
      expect(pintarVisor3D(visor)).toBe(true);
      expect(vistoDuranteResize).toBeUndefined();
      expect((globalThis as Record<string, unknown>).OffscreenCanvas).toBe(FakeOffscreenSinWebGL2);
    } finally {
      restaurarOffscreen();
    }
  });
});

describe("visorSinContexto", () => {
  it("sólo dice que sí cuando el renderizador lo afirma", () => {
    expect(visorSinContexto({ renderer: { isLost: () => true } })).toBe(true);
    expect(visorSinContexto({ renderer: { isLost: () => false } })).toBe(false);
    expect(visorSinContexto({})).toBe(false);
    expect(visorSinContexto(null)).toBe(false);
    expect(visorSinContexto({ renderer: { isLost: () => { throw new Error("x"); } } })).toBe(false);
  });
});

describe("pdbDelBolsillo", () => {
  const PDB = [
    "ATOM      1  N   SER A   1       0.000   0.000   0.000  1.00  0.00           N",
    "ATOM      2  OG  SER A   1       1.000   0.000   0.000  1.00  0.00           O",
    "ATOM      3  N   GLY A   2       5.000   0.000   0.000  1.00  0.00           N",
    "ATOM      4  N   SER B   1      10.000   0.000   0.000  1.00  0.00           N",
    "HETATM    5  O   HOH A   1      20.000   0.000   0.000  1.00  0.00           O",
    "TER",
  ].join("\n");

  it("deja sólo los átomos ATOM de los residuos pedidos y cierra el modelo", () => {
    const texto = pdbDelBolsillo(PDB, new Set(["A:1"]));
    expect(texto.split("\n").filter((l) => l.startsWith("ATOM"))).toHaveLength(2);
    expect(texto).toContain("OG  SER A   1");
    expect(texto).not.toContain("GLY A   2");
    expect(texto.endsWith("\nEND\n")).toBe(true);
  });

  it("no mezcla cadenas ni cuenta los hetero-átomos que comparten número de residuo", () => {
    expect(pdbDelBolsillo(PDB, new Set(["B:1"]))).toContain("SER B   1");
    expect(pdbDelBolsillo(PDB, new Set(["B:1"]))).not.toContain("SER A   1");
    expect(pdbDelBolsillo(PDB, new Set(["A:1"]))).not.toContain("HOH");
  });

  it("si ningún residuo pedido está en la proteína, no hay modelo que añadir", () => {
    expect(pdbDelBolsillo(PDB, new Set(["C:9"]))).toBe("");
    expect(pdbDelBolsillo(PDB, new Set())).toBe("");
    expect(pdbDelBolsillo("no es un PDB", new Set(["A:1"]))).toBe("");
  });

  it("al cambiar la proteína lee la nueva, no la anterior", () => {
    const otra = "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N";
    expect(pdbDelBolsillo(PDB, new Set(["A:1"]))).toContain("SER A   1");
    expect(pdbDelBolsillo(otra, new Set(["A:1"]))).toContain("ALA A   1");
    expect(pdbDelBolsillo(otra, new Set(["A:1"]))).not.toContain("SER");
    expect(pdbDelBolsillo(PDB, new Set(["A:1"]))).toContain("SER A   1");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 3Dmol reservaba cuatro texturas de pantalla completa en CADA fotograma. WebKitGTK las pone a cero desde el
// procesador: girar la proteína en Moldex iba a 0,8 fotogramas por segundo (medido el 2026-12-29).
// ─────────────────────────────────────────────────────────────────────────
describe("conservarTexturasDe3Dmol", () => {
  function glDePrueba() {
    let recorte = true;
    const borradosConRecorte: boolean[] = [];
    let n = 0;
    const gl = {
      SCISSOR_TEST: 1, FRAMEBUFFER: 2, TEXTURE_2D: 3, COLOR_ATTACHMENT0: 4, DEPTH_ATTACHMENT: 5,
      COLOR_BUFFER_BIT: 16, DEPTH_BUFFER_BIT: 32, DEPTH_COMPONENT32F: 36012,
      enable: vi.fn((c: number) => { if (c === 1) recorte = true; }),
      disable: vi.fn((c: number) => { if (c === 1) recorte = false; }),
      clear: vi.fn(() => void borradosConRecorte.push(recorte)),
      createTexture: () => ({ textura: ++n }), createFramebuffer: () => ({ fb: ++n }),
      texImage2D: vi.fn(), texParameteri: vi.fn(), bindTexture: vi.fn(), bindFramebuffer: vi.fn(),
      framebufferTexture2D: vi.fn(), viewport: vi.fn(), scissor: vi.fn(), clearDepth: vi.fn(),
      deleteTexture: vi.fn(), deleteFramebuffer: vi.fn(),
    };
    return { gl, borradosConRecorte, recorteActivo: () => recorte };
  }

  /** Cada caso con su propia clase: el arreglo se aplica al prototipo y no debe pasar de una prueba a otra. */
  function motorDePrueba(webgl1 = false) {
    const original = vi.fn();
    class Renderizador {
      [pieza: string]: unknown;
      constructor(public _gl: ReturnType<typeof glDePrueba>["gl"]) { this.setSize(800, 600); }
      isWebGL1() { return webgl1; }
      setSize(ancho: number, alto: number) {
        this._viewportWidth = ancho; this._viewportHeight = alto;
        for (const t of ["_targetTexture", "_depthTexture", "_shadingTexture", "_scratchTexture"]) this[t] = this._gl.createTexture();
        this._fb = this._gl.createFramebuffer();
      }
      setFrameBuffer() { original(); }
    }
    return { Renderizador, original };
  }

  it("reserva una vez por tamaño, no una vez por fotograma", () => {
    const { gl } = glDePrueba();
    const { Renderizador, original } = motorDePrueba();
    const r = new Renderizador(gl);
    conservarTexturasDe3Dmol({ renderer: r as never });
    for (let i = 0; i < 30; i++) r.setFrameBuffer();
    expect(gl.texImage2D).toHaveBeenCalledTimes(4);
    expect(original).not.toHaveBeenCalled();
  });

  it("borra siempre sin recorte (con él, WebKitGTK rellena la textura desde el procesador) y deja el recorte puesto", () => {
    const { gl, borradosConRecorte, recorteActivo } = glDePrueba();
    const { Renderizador } = motorDePrueba();
    const r = new Renderizador(gl);
    conservarTexturasDe3Dmol({ renderer: r as never });
    r.setFrameBuffer();
    r.setFrameBuffer();
    expect(borradosConRecorte.length).toBeGreaterThan(0);
    expect(borradosConRecorte).not.toContain(true);
    expect(recorteActivo()).toBe(true);
    expect(gl.scissor).toHaveBeenLastCalledWith(0, 0, 800, 600);
  });

  it("deja enlazadas la textura de color y la profundidad de la escena, como 3Dmol", () => {
    const { gl } = glDePrueba();
    const { Renderizador } = motorDePrueba();
    const r = new Renderizador(gl);
    conservarTexturasDe3Dmol({ renderer: r as never });
    r.setFrameBuffer();
    const ultima = (punto: number) => gl.framebufferTexture2D.mock.calls.filter((c) => c[1] === punto).at(-1)?.[3];
    expect(ultima(gl.COLOR_ATTACHMENT0)).toBe(r._targetTexture);
    expect(ultima(gl.DEPTH_ATTACHMENT)).toBe(r._depthTexture);
  });

  it("al cambiar de tamaño reserva otra vez y borra el juego anterior, que 3Dmol dejaba suelto", () => {
    const { gl } = glDePrueba();
    const { Renderizador } = motorDePrueba();
    const r = new Renderizador(gl);
    conservarTexturasDe3Dmol({ renderer: r as never });
    r.setFrameBuffer();
    const anteriores = [r._targetTexture, r._depthTexture, r._shadingTexture, r._scratchTexture];
    r.setSize(1024, 700);
    r.setFrameBuffer();
    r.setFrameBuffer();
    expect(gl.texImage2D).toHaveBeenCalledTimes(8);
    expect(gl.deleteTexture.mock.calls.map((c: unknown[]) => c[0])).toEqual(anteriores);
    expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
  });

  it("dos visores que comparten contexto (Windows/Chromium) conservan cada uno sus texturas", () => {
    const { gl } = glDePrueba();
    const { Renderizador } = motorDePrueba();
    const a = new Renderizador(gl);
    const b = new Renderizador(gl);
    b.setSize(320, 200);
    conservarTexturasDe3Dmol({ renderer: a as never });
    conservarTexturasDe3Dmol({ renderer: b as never });
    for (let i = 0; i < 5; i++) { a.setFrameBuffer(); b.setFrameBuffer(); }
    expect(gl.texImage2D).toHaveBeenCalledTimes(8);
    expect(gl.deleteTexture).not.toHaveBeenCalled();
  });

  it("un renderizador nuevo del mismo 3Dmol (contexto recuperado) también lo lleva", () => {
    const { Renderizador, original } = motorDePrueba();
    conservarTexturasDe3Dmol({ renderer: new Renderizador(glDePrueba().gl) as never });
    const { gl } = glDePrueba();
    const otro = new Renderizador(gl);
    otro.setFrameBuffer();
    otro.setFrameBuffer();
    expect(gl.texImage2D).toHaveBeenCalledTimes(4);
    expect(original).not.toHaveBeenCalled();
  });

  it("si falta una pieza interna o es WebGL1, dibuja el 3Dmol de siempre", () => {
    const { gl } = glDePrueba();
    const sinPieza = motorDePrueba();
    const r = new sinPieza.Renderizador(gl);
    conservarTexturasDe3Dmol({ renderer: r as never });
    r._scratchTexture = null;
    r.setFrameBuffer();
    expect(sinPieza.original).toHaveBeenCalledTimes(1);

    const webgl1 = motorDePrueba(true);
    const viejo = new webgl1.Renderizador(gl);
    conservarTexturasDe3Dmol({ renderer: viejo as never });
    viejo.setFrameBuffer();
    expect(webgl1.original).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).not.toHaveBeenCalled();
  });

  it("no explota sin visor, sin renderizador o con uno que no es de 3Dmol", () => {
    for (const visor of [null, undefined, {}, { renderer: {} }]) expect(() => conservarTexturasDe3Dmol(visor)).not.toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Lo que el visor da por hecho de 3Dmol, comprobado sobre el archivo que SE EMPAQUETA (`public/3Dmol-min.js`).
//
// Nada de esto está en la API documentada de 3Dmol: son piezas internas que se midieron en un navegador el 2026-11-07.
// Si una actualización las cambia, estas pruebas fallan aquí y no en la GPU de un investigador.
// ─────────────────────────────────────────────────────────────────────────
describe("la build de 3Dmol que se empaqueta tiene lo que el visor da por hecho", () => {
  const fuente3Dmol = readFileSync(resolve(process.cwd(), "public/3Dmol-min.js"), "utf8");

  const piezas: Array<[string, RegExp]> = [
    // Cambiar de pose reemplaza modelos: `removeModel` quita por id y recorta SÓLO el final de la lista.
    ["removeModel quita por id y recorta sólo el final", /removeModel\(\w+\)\{.{0,200}delete this\.models\[\w+\.getID\(\)\].{0,120}this\.models\.pop\(\)/s],
    // El id de un modelo nuevo es el largo de la lista (por eso se quita en orden inverso).
    ["addModel numera con el largo de la lista", /new \w+\(this\.models\.length,/],
    // Liberar y vigilar el contexto: viven en el renderizador, no en el <canvas> visible.
    ["el renderizador expone getContext()", /getContext\(\)\{return this\._gl\}/],
    ["el renderizador expone isLost()", /isLost\(\)\{return null==this\._gl\|\|this\._gl\.isContextLost\(\)\}/],
    ["el contexto vive en un OffscreenCanvas", /OffscreenCanvas/],
    // 3Dmol se reconstruye solo al redimensionar con el contexto perdido: de eso depende `pintarVisor3D`.
    ["resize() reconstruye el renderizador si el contexto se perdió", /resize\(\)\{.{0,200}this\.renderer\.isLost\(\)&&this\.WIDTH>0&&this\.HEIGHT>0/s],
    // `conservarTexturasDe3Dmol` sustituye `setFrameBuffer()`: estas son las cuatro texturas y el orden que reproduce. Si
    // 3Dmol deja de reservarlas en cada fotograma, el arreglo sobra y se quita.
    ["setFrameBuffer() reserva el color y tres profundidades de 32 bits", /setFrameBuffer\(\)\{if\(this\.isWebGL1\(\)\|\|!this\._fb\)return;let e=this\._viewportWidth,t=this\._viewportHeight;.{0,250}this\._targetTexture\),this\._gl\.texImage2D.{0,700}this\._depthTexture\),this\._gl\.texImage2D\(this\._gl\.TEXTURE_2D,0,this\._gl\.DEPTH_COMPONENT32F.{0,900}this\._shadingTexture\),this\._gl\.texImage2D.{0,900}this\._scratchTexture\),this\._gl\.texImage2D/s],
    ["setFrameBuffer() acaba con el sombreado borrado a 1 y la profundidad enlazada", /this\._shadingTexture,0\),this\._gl\.clearDepth\(1\),this\._gl\.clear\(this\._gl\.DEPTH_BUFFER_BIT\),this\._gl\.framebufferTexture2D\(this\._gl\.FRAMEBUFFER,this\._gl\.DEPTH_ATTACHMENT,this\._gl\.TEXTURE_2D,this\._depthTexture,0\)\}initFrameBuffer\(\)/],
    // Los observadores que `liberarVisor3D` desconecta.
    ["deja un ResizeObserver en divwatcher", /this\.divwatcher=new window\.ResizeObserver/],
    ["deja un IntersectionObserver en intwatcher", /this\.intwatcher=new window\.IntersectionObserver/],
  ];

  it.each(piezas)("%s", (_nombre, patron) => {
    expect(fuente3Dmol).toMatch(patron);
  });

  it("el guardián distingue: los mismos patrones NO casan sobre un archivo que no los tiene", () => {
    const otro = "function removeModel(m){ return m }; class Renderer { getContext(){ return null } }";
    for (const [, patron] of piezas) expect(otro).not.toMatch(patron);
  });
});

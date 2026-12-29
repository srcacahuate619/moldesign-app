import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(resolve(process.cwd(), "components/interfaces/pro", name), "utf8");

describe("contrato de etiquetas de los visores", () => {
  const web3d = read("Web3DViewer.tsx");
  const molstar = read("AdvancedMolstarViewer.tsx");
  const shared = read("viewerOverlayStyles.ts");

  it("mantiene el cambio de visor fuera del alcance de la burbuja de MolChat", () => {
    // Vivía abajo a la derecha, que es donde se queda fija la burbuja de MolChat: la tapaba («Ver MolStar»,
    // «Ver Web3D» y «Reintentar 3D»). Medido en una captura a 1440×900 (2026-11-10).
    // Web3D y VisorSinWebGL lo dejan arriba a la izquierda; Mol* integra su icono de cambio de visor
    // junto a la barra vertical derecha (`.msp-viewport-controls-buttons`), también fuera de bottom-3 right-3.
    const sinWebgl = read("VisorSinWebGL.tsx");
    expect(shared).toContain("h-8");
    expect(shared).toContain("w-[124px]");
    expect(web3d).toContain('className="absolute left-3 top-3 z-10 flex');
    for (const fuente of [web3d, sinWebgl]) {
      expect(fuente).toContain("className={VIEWER_SWITCH_BUTTON_CLASS}");
    }
    expect(molstar).toContain('aria-label={t("pr_viewer_switch_label", { viewer: viewerLabel ?? "Web3D" })}');
    for (const fuente of [web3d, molstar, sinWebgl]) {
      // Ningún visor coloca etiquetas propias abajo a la derecha (ahí viven MolChat y el tooltip de hover de Mol*).
      expect(fuente).not.toContain("absolute bottom-3 right-3");
    }
  });

  it("deja a Mol* dibujar por software, como promete comprobarWebGL", () => {
    expect(molstar).toContain("allowMajorPerformanceCaveat: true");
  });

  it("Web3D sólo dibuja cuando algo cambia", () => {
    // Con el bucle por defecto repintaba 60 veces por segundo una escena quieta.
    // Medido en el export (2026-11-09), en reposo: 46 % de un núcleo con tarjeta
    // gráfica y entre 9 y 11 núcleos enteros sin ella, los mismos que usa Vina.
    expect(web3d).toContain('frameloop="demand"');
    // Informar la cámara en cada fotograma era lo que obligaba a tener el bucle.
    expect(web3d).not.toMatch(/useFrame\(\(\) => \{\s*const now = performance\.now\(\)/);
    expect(web3d).toContain("onChange={alMoverLaCamara.current}");
  });

  it("los dos motores vigilan que el equipo no les quite el contexto", () => {
    for (const fuente of [web3d, molstar]) {
      expect(fuente).toContain('addEventListener("webglcontextlost"');
      expect(fuente).toContain('addEventListener("webglcontextrestored"');
      expect(fuente).toContain('removeEventListener("webglcontextlost"');
    }
  });

  it("Web3D crea él mismo su renderizador para enterarse si three no consigue contexto", () => {
    // R3F lo construye dentro de una promesa: la excepción de three no pasa por
    // React y ninguna frontera la ve. Sin esto el visor quedaba en un lienzo vacío.
    const inicio = web3d.indexOf("gl={(porDefecto) =>");
    expect(inicio).toBeGreaterThan(-1);
    const creacion = web3d.slice(inicio, web3d.indexOf('frameloop="demand"', inicio));
    expect(creacion).toContain("new THREE.WebGLRenderer(");
    expect(creacion).toMatch(/catch \(fallo\) \{[\s\S]*avisarNoDisponible\.current\?\.\(\)[\s\S]*throw fallo;/);
  });

  it("Mol* no se da por listo sin su lienzo 3D", () => {
    // Su mensaje «WebGL does not seem to be available» llega un render después de
    // que `create` resuelva: mirar sólo el texto dejaba pasar el fallo.
    expect(molstar).toContain("const sinLienzo3D = !viewer?.plugin?.canvas3d;");
    expect(molstar).toContain("if (seQuejoDeWebGL || sinLienzo3D) {");
  });

  it("reserva la esquina superior derecha de Web3D para Opciones y la pantalla completa", () => {
    expect(web3d).toContain('className="absolute right-3 top-3 z-10 flex items-start gap-2"');
    expect(web3d).toContain('t(pantalla.activa ? "pn_w3d_salir_pantalla_completa" : "pn_w3d_pantalla_completa")');
    expect(web3d).toContain('t("ev_opciones")');
  });

  it("agrupa las capas y la leyenda ProLIF de MolStar en su menú integrado de la barra derecha sin duplicar la caja de búsqueda", () => {
    expect(molstar).not.toContain('t("pr_viewer_grid_box")');
    expect(molstar).toContain('t("pr_viewer_molstar_layers_menu")');
    expect(molstar).toContain(".msp-viewport-controls-buttons");
  });

  it("aísla nuestras etiquetas para que no atraviesen MolChat", () => {
    expect(web3d).toContain("relative isolate h-full");
    expect(molstar).toContain("relative isolate overflow-hidden");
    // Sólo el contenedor de pantalla completa sube por encima de la barra (ER-02 en Web3D); ninguna etiqueta interior.
    const elevadas = (fuente: string) => fuente.match(/z-\[(?:[1-9]\d{2,})\]/g) ?? [];
    expect(elevadas(web3d)).toEqual(["z-[110]"]);
    expect(web3d).toContain('pantalla.enVentana ? "fixed inset-0 z-[110] isolate');
    expect(elevadas(molstar)).toEqual(["z-[9999]"]);
    expect(molstar).toContain('? "bg-[#060a13] w-screen h-screen flex items-center justify-center z-[9999]"');
  });

  it("mantiene Mol* blanco por defecto sin etiqueta flotante 'Ver Web3D' y camufla el botón 2.5D de Ketcher en su barra", () => {
    expect(molstar).not.toContain("viewportBackgroundColor");
    expect(molstar).not.toContain('t("pr_viewer_view")');
    expect(molstar).toContain("bg-[#eeece7]/75 text-[#856e4d]");
    const ketcher = readFileSync(resolve(process.cwd(), "components/KetcherEditor.tsx"), "utf8");
    expect(ketcher).not.toContain("VIEWER_SWITCH_BUTTON_CLASS");
    expect(ketcher).toContain('aria-label={t("pr_viewer_switch_label", { viewer: "2.5D" })}');
    expect(ketcher).toContain("RightToolbar-module_root");
  });
});

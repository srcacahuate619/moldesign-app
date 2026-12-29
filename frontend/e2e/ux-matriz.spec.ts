import { errors, expect, test } from "@playwright/test";
import { medirContraste } from "./ayudantes/ux-contraste";
import { medirFoco } from "./ayudantes/ux-foco";
import { medirRegionesYAltura } from "./ayudantes/ux-layout";
import { abrirSuperficie, idiomas, marcoMolChat, temas } from "./ayudantes/ux-montaje";
import { incidenciasDialogos, incidenciasRutas, type IncidenciaObservada } from "./ayudantes/ux-incidencias";

test.describe("T-04 controles", () => {
  test("contraste detecta 1,5:1 y fondos no medibles; admite la muestra correcta", async ({ page }) => {
    await page.setContent(`<!doctype html>
      <style>body { background: white; color: black }</style>
      <main>
        <button style="color: #d3d3d3; background: white">Contraste bajo</button>
        <div style="background: black">
          <!-- Negro sobre blanco daría 21:1; con el grupo al 30 % sobre negro queda en 2,465:1. -->
          <div style="opacity: .3; background: white"><span style="color: black">Opacidad del grupo</span></div>
        </div>
        <div style="background: linear-gradient(white, black)">
          <span style="background: rgb(255 255 255 / .5)">Fondo complejo</span>
          <span style="background: white">Fondo cubierto</span>
        </div>
        <input aria-label="Campo sin límite" style="border: 1px solid #d3d3d3; background: white">
        <button disabled style="color: white; background: white">Inactivo</button>
        <button aria-disabled="true" style="color: white; background: white">Inactivo ARIA</button>
        <span aria-hidden="true" style="color: white">Decorativo</span>
        <a href="#marca" style="color: white"><img src="/logo.png" alt="">Logotipo</a>
        <button style="color: black; background: white">Correcto</button>
      </main>`);
    const resultado = await medirContraste(page.locator("main"));
    expect(resultado.fallos.map((muestra) => muestra.elemento)).toEqual([
      "Contraste bajo", "Opacidad del grupo", "Campo sin límite",
    ]);
    expect(resultado.fallos[0].razon).toBeCloseTo(1.5, 1);
    expect(resultado.fallos[1].razon).toBeCloseTo(2.465, 2);
    expect(resultado.fallos[2]).toMatchObject({ tipo: "límite de campo", minimo: 3 });
    expect(resultado.noMedibles).toEqual([
      { elemento: "Fondo complejo", tipo: "texto", motivo: "imagen o degradado bajo la muestra" },
    ]);
    expect(resultado.medidos).toBe(5);
  });

  test("foco detecta outline none aunque exista un borde permanente", async ({ page }) => {
    await page.setContent(`<!doctype html>
      <style>
        button { border: 2px solid black; background: white; color: black }
        #roto:focus { outline: none }
        #correcto:focus-visible { outline: 2px solid blue }
      </style>
      <main><button id="roto">Sin indicador</button><button id="correcto">Correcto</button></main>`);
    const foco = await medirFoco(page, page.locator("body"));
    expect(foco.medidos).toBe(2);
    expect(foco.sinIndicador).toEqual(["Sin indicador"]);
    expect(foco.seCerroElCiclo).toBe(true);
  });

  test("regiones detecta el segundo main visible y excluye el oculto", async ({ page }) => {
    await page.setContent("<!doctype html><main>Principal</main><main hidden>Oculto</main><main>Duplicado</main>");
    expect((await medirRegionesYAltura(page)).regiones).toBe(2);
    await page.locator("main").last().evaluate((el) => el.remove());
    expect((await medirRegionesYAltura(page)).regiones).toBe(1);
  });

  test("altura detecta 100vh bajo la barra y admite la altura disponible", async ({ page }) => {
    await page.setContent(`<!doctype html>
      <style>body { margin: 0 } nav { height: 56px }</style>
      <nav>Barra</nav><main><section style="min-height: 100vh">Contenido</section></main>`);
    expect((await medirRegionesYAltura(page)).altura.culpables).toEqual([{ elemento: "section 100vh", extra: 56 }]);
    await page.locator("section").evaluate((el) => { el.style.minHeight = "calc(100vh - 56px)"; });
    expect((await medirRegionesYAltura(page)).altura.culpables).toEqual([]);
  });
});

const rutas = [
  { ruta: "/", titulo: ["Desde el laboratorio.", "From the lab."] },
  { ruta: "/preparacion", titulo: ["Antes del siguiente cálculo.", "Before the next calculation."] },
  { ruta: "/evaluation", boton: ["Crear un caso", "Create a case"] },
  { ruta: "/evaluation/batch", titulo: ["Cohortes", "Cohorts"] },
  { ruta: "/moldex", titulo: ["Biblioteca en espera", "Library on standby"] },
  { ruta: "/history", titulo: ["Historial de evaluaciones", "Evaluation history"] },
  { ruta: "/molcy", titulo: ["Una evaluación. Una historia verificable.", "One evaluation. A verifiable story."] },
  { ruta: "/login", titulo: ["Inicio de Sesión Local", "Local Login"] },
  { ruta: "/launcher", titulo: ["Modelos y motores", "Models and engines"] },
];

function registrarMedida(clave: string, medida: unknown) {
  if (process.env.T04_MEDIDAS === "1") console.log("T04 " + JSON.stringify({ clave, medida }));
}

function verificar(clave: string, incidencias: string[], pendientes: Record<string, IncidenciaObservada>) {
  const conocida = pendientes[clave];
  if (conocida && process.env.T04_SIN_MARCAS !== "1") {
    // Si aparece otro fallo o cambia parte de la lista, la prueba falla de
    // forma ordinaria. Si desaparecen todos, Playwright exige quitar la marca.
    if (incidencias.length) {
      expect([...incidencias].sort(), `cambió el inventario de ${clave}`).toEqual([...conocida.hallazgos].sort());
    }
    test.fail(true, conocida.motivo);
  }
  expect(incidencias, clave).toEqual([]);
}

for (const idioma of idiomas) {
  test.describe(`T-04 rutas ${idioma}`, () => {
    test.use({ locale: idioma === "es" ? "es-ES" : "en-US", viewport: { width: 1440, height: 1440 } });
    for (const tema of temas) {
      for (const { ruta, titulo, boton } of rutas) {
        test(`ruta ${ruta} ${tema} ${idioma}`, async ({ page }) => {
          await abrirSuperficie(page, ruta, tema, idioma);
          const indice = idiomas.indexOf(idioma);
          const superficie = page.locator("body");
          const contenido = titulo
            ? superficie.getByRole("heading", { name: titulo[indice], exact: true })
            : superficie.getByRole("button", { name: boton?.[indice], exact: true });
          await expect(contenido.first()).toBeVisible({ timeout: 4_000 });
          if (ruta === "/moldex" || ruta === "/history") {
            const cta = superficie.locator("main").getByRole("link", { name: idioma === "es" ? "Lanzar pipeline" : "Launch pipeline" });
            await expect(cta).toHaveCSS("opacity", "1");
            if (ruta === "/history") {
              const pie = superficie.locator("main").getByText(/qa@local\.test/);
              await expect(pie.locator("..")).toHaveCSS("opacity", "1");
            }
          }

          const contraste = await medirContraste(superficie);
          const estructura = await medirRegionesYAltura(page);
          const foco = await medirFoco(page, superficie);
          const clave = `ruta ${ruta} ${tema} ${idioma}`;
          registrarMedida(clave, { contraste, estructura, foco });
          expect(contraste.medidos, "muestras de contraste calculables").toBeGreaterThan(0);
          expect(foco.medidos, "paradas alcanzadas con Tab").toBeGreaterThan(0);
          expect(foco.sinReferencia, "paradas sin estilo inicial").toEqual([]);
          expect(foco.seCerroElCiclo, "recorrido secuencial completo").toBe(true);
          verificar(clave, [
            ...contraste.fallos.map(({ tipo, elemento }) => `${tipo} · ${elemento}`),
            ...foco.sinIndicador.map((nombre) => `foco · ${nombre}`),
            ...(estructura.regiones === 1 ? [] : [`main · ${estructura.regiones}`]),
            ...estructura.altura.culpables.map(({ elemento }) => `altura · ${elemento}`),
          ], incidenciasRutas);
        });
      }
    }
  });
}

const dialogos = [
  { id: "opciones", etiqueta: ["Opciones", "Options"], disparador: ["OPCIONES", "OPTIONS"], selector: '[aria-labelledby="options-panel-title"]' },
  { id: "acerca", etiqueta: ["Acerca de MolDesign", "About MolDesign"], disparador: [/^Acerca de MolDesign/, /^About MolDesign/], selector: '[aria-labelledby="about-title"]', sobreOpciones: true },
  { id: "legal", etiqueta: ["Legal y privacidad", "Legal and privacy"], disparador: ["Legal, privacidad y licencias", "Legal, privacy and licenses"], selector: '[aria-labelledby="legal-title"]', sobreOpciones: true },
  { id: "campana", etiqueta: ["Actividad y notificaciones", "Activity and notifications"], disparador: ["Actividad", "Activity"], selector: '[role="dialog"][aria-modal="false"]' },
  { id: "molchat", etiqueta: ["MolChat (externo)", "MolChat (external)"], boton: 'button[aria-controls="molchat-host-panel"]', selector: "#molchat-host-panel" },
  { id: "receptores", etiqueta: ["Catálogo de Receptores", "Receptor catalog"], disparador: ["Abrir catálogo de receptores", "Open the receptor catalog"], selector: '[aria-labelledby="target-selector-title"]', ruta: "/evaluation/batch" },
  { id: "movil", etiqueta: ["Navegación", "Navigation"], disparador: ["Abrir menú", "Open menu"], selector: '[aria-labelledby="mobile-nav-title"]' },
];

for (const idioma of idiomas) {
  test.describe(`T-04 diálogos ${idioma}`, () => {
    test.use({ locale: idioma === "es" ? "es-ES" : "en-US" });
    for (const tema of temas) {
      for (const { id, etiqueta, disparador, boton, selector, sobreOpciones, ruta = "/" } of dialogos) {
        test(`diálogo ${id} ${tema} ${idioma}`, async ({ page }) => {
          await page.setViewportSize({ width: id === "movil" ? 720 : 1440, height: 900 });
          await abrirSuperficie(page, ruta, tema, idioma, id === "molchat");
          const indice = idiomas.indexOf(idioma);
          const opciones = page.locator('[aria-labelledby="options-panel-title"]');
          if (sobreOpciones) {
            await page.getByRole("button", { name: dialogos[0].disparador?.[indice], exact: true }).press("Enter");
            await expect(opciones).toHaveCSS("opacity", "1");
          }
          const contenedor = sobreOpciones ? opciones : page;
          const opener = boton ? contenedor.locator(boton)
            : contenedor.getByRole("button", { name: disparador?.[indice], exact: true });
          await opener.press("Enter");
          const panel = page.locator(selector).and(page.getByRole("dialog"));
          await expect(panel).toBeVisible();
          await expect(panel).toHaveAccessibleName(etiqueta[indice]);
          await expect(panel).toHaveCSS("opacity", "1");
          const modal = id !== "campana" && id !== "molchat";
          await expect(panel).toHaveAttribute("aria-modal", String(modal));
          if (id === "molchat") {
            await expect(panel.locator("iframe")).toBeVisible();
            await expect.poll(() => page.frame({ url: marcoMolChat }) !== null).toBe(true);
            await page.frame({ url: marcoMolChat })?.waitForLoadState("load");
          }

          const contraste = await medirContraste(panel);
          const foco = modal ? await medirFoco(page, panel, true) : null;
          // Escape desde el anfitrión de MolChat. Para la campana se entra
          // en el panel antes de cerrar, pues abrirlo no mueve el foco.
          if (id === "molchat" || !modal) await panel.getByRole("button").first().focus();
          await page.keyboard.press("Escape");
          const cerrado = await panel.waitFor({ state: "hidden", timeout: 2_000 }).then(
            () => true,
            (error: unknown) => { if (error instanceof errors.TimeoutError) return false; throw error; },
          );
          const vuelveAlDisparador = await opener.and(page.locator(":focus")).count() === 1;
          const conservaOpciones = sobreOpciones ? await opciones.isVisible() : null;
          const clave = `diálogo ${id} ${tema} ${idioma}`;
          registrarMedida(clave, { contraste, foco, cerrado, vuelveAlDisparador, conservaOpciones });

          expect(contraste.medidos, "muestras de contraste calculables").toBeGreaterThan(0);
          if (foco) {
            expect(foco.medidos, "paradas de teclado dentro del panel").toBeGreaterThan(0);
            expect(foco.sinReferencia, "paradas sin estilo inicial").toEqual([]);
          }
          verificar(clave, [
            ...contraste.fallos.map(({ tipo, elemento }) => `${tipo} · ${elemento}`),
            ...(foco?.sinIndicador ?? []).map((nombre) => `foco · ${nombre}`),
            ...(foco?.fuera ?? []).map((destino) => `sale del panel · ${destino}`),
            ...(foco && !foco.seCerroElCiclo && !foco.fuera.length ? ["ciclo de Tab incompleto"] : []),
            ...(cerrado ? [] : ["Escape no cerró el panel"]),
            ...(vuelveAlDisparador ? [] : ["no vuelve el foco al disparador"]),
            ...(conservaOpciones === false ? ["Escape también cerró Opciones"] : []),
          ], incidenciasDialogos);
        });
      }
    }
  });
}

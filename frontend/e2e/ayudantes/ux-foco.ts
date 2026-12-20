import type { Locator, Page } from "@playwright/test";

/** Recorre la tabulación real y compara cada parada con su estado sin foco. */
export async function medirFoco(page: Page, superficie: Locator, modal = false) {
  const recorrido = await superficie.evaluateHandle((raiz) => {
    function etiqueta(el: Element) {
      return (el.getAttribute("aria-label") || el.textContent?.trim() || el.getAttribute("placeholder") ||
        el.getAttribute("title") || el.id || el.tagName.toLowerCase()).replace(/\s+/g, " ").slice(0, 100);
    }

    function pintado(color: string) {
      return color !== "transparent" && !/(?:,|\/)\s*0(?:\.0+)?\)$/.test(color);
    }

    function estilos(el: Element) {
      const css = getComputedStyle(el);
      const outline = css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0 && pintado(css.outlineColor)
        ? `${css.outline} ${css.outlineOffset}` : "";
      const sombra = css.boxShadow.split(/,(?![^()]*\))/).filter((parte) => {
        const color = parte.match(/[\w-]+\([^)]*\)/)?.[0];
        const medidas = parte.match(/-?(?:\d+\.?\d*|\.\d+)px/g) ?? [];
        return color && pintado(color) && medidas.some((valor) => parseFloat(valor) !== 0);
      }).join(",");
      const borde = ["top", "right", "bottom", "left"].map((lado) => {
        const valor = css.getPropertyValue(`border-${lado}-color`);
        const ancho = css.getPropertyValue(`border-${lado}-width`);
        const tipo = css.getPropertyValue(`border-${lado}-style`);
        return parseFloat(ancho) > 0 && tipo !== "none" && tipo !== "hidden" && pintado(valor)
          ? `${ancho} ${tipo} ${valor}` : "";
      });
      return [outline, sombra, ...borde, css.backgroundColor, css.backgroundImage];
    }

    const selector = "button, a[href], input, select, textarea, summary, iframe, [tabindex], [contenteditable], audio[controls], video[controls]";
    // El sentinela de MolChat redirige el foco y el iframe pertenece a otro
    // documento. Se vigila su pertenencia al panel, no el estilo de su interior.
    const sinEstiloPropio = 'iframe, [data-modal-focus-end]';
    (document.activeElement as HTMLElement | null)?.blur();
    // Chromium también tabula ciertos contenedores con scroll aunque no
    // tengan tabindex. Su indicador necesita la misma referencia sin foco.
    const elementos = [raiz, ...Array.from(raiz.querySelectorAll("*")).filter((el) => {
      if (el.matches(selector)) return true;
      const css = getComputedStyle(el);
      const desplazable = (overflow: string) => overflow === "auto" || overflow === "scroll";
      return (desplazable(css.overflowY) && el.scrollHeight > el.clientHeight) ||
        (desplazable(css.overflowX) && el.scrollWidth > el.clientWidth);
    })];
    const inicial = new Map(elementos.map((el, indice) => [el, { indice, estilo: estilos(el) }]));

    return {
      paradas: elementos.length,
      async leer() {
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement) return { tipo: "documento" } as const;
        if (!raiz.contains(el)) return { tipo: "fuera", nombre: etiqueta(el) } as const;
        const antes = inicial.get(el);
        if (!antes) return { tipo: "sin referencia", nombre: etiqueta(el) } as const;
        if (el.matches(sinEstiloPropio)) return { tipo: "marco", indice: antes.indice } as const;
        // Espera sólo las transiciones finitas del elemento que recibió Tab.
        const transiciones = el.getAnimations().filter((a) => a instanceof CSSTransition);
        await Promise.allSettled(transiciones.map((a) => a.finished));
        const despues = estilos(el);
        const indicador = despues.some((valor, i) => valor !== "" && valor !== "none" && pintado(valor) && valor !== antes.estilo[i]);
        return { tipo: "parada", indice: antes.indice, nombre: etiqueta(el), indicador } as const;
      },
    };
  });

  const medidas = new Map<number, { nombre: string; indicador: boolean }>();
  const fuera: string[] = [];
  const sinReferencia: string[] = [];
  const ciclos: boolean[] = [];
  try {
    const limite = await recorrido.evaluate((estado) => estado.paradas + 2);
    const teclas = modal ? ["Tab", "Shift+Tab"] : ["Tab"];
    for (const tecla of teclas) {
      const vistos = new Set<number>();
      let seCerroElCiclo = false;
      for (let i = 0; i < limite; i++) {
        await page.keyboard.press(tecla);
        const parada = await recorrido.evaluate((estado) => estado.leer());
        if (parada.tipo === "documento" && !modal) {
          // Tras blur el recorrido puede arrancar al final del documento.
          if (vistos.size === 0 && i === 0) continue;
          seCerroElCiclo = true;
          break;
        }
        if (parada.tipo === "fuera" || parada.tipo === "documento") {
          fuera.push(`${tecla} · ${parada.tipo === "fuera" ? parada.nombre : "documento"}`);
          break;
        }
        if (parada.tipo === "sin referencia") {
          sinReferencia.push(parada.nombre);
          break;
        }
        if (vistos.has(parada.indice)) {
          seCerroElCiclo = true;
          break;
        }
        vistos.add(parada.indice);
        if (parada.tipo === "parada") medidas.set(parada.indice, parada);
      }
      ciclos.push(seCerroElCiclo);
    }
  } finally {
    await recorrido.dispose();
  }
  const sinIndicador = [...medidas.values()].filter(({ indicador }) => !indicador).map(({ nombre }) => nombre);
  return { medidos: medidas.size, sinIndicador, fuera, sinReferencia, seCerroElCiclo: ciclos.every(Boolean) };
}

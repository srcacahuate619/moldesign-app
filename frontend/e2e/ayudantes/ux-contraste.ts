import type { Locator } from "@playwright/test";

/** WCAG 1.4.3 y 1.4.11 sobre estilos calculados, sin muestrear píxeles. */
export async function medirContraste(superficie: Locator) {
  return superficie.evaluate((raiz) => {
    type Color = [number, number, number, number];
    type Muestra = { elemento: string; tipo: string; minimo: number; razon: number };
    const fallos: Muestra[] = [];
    const noMedibles: { elemento: string; tipo: string; motivo: string }[] = [];
    let medidos = 0;
    const colores = new Map<string, Color>();
    const estilos = new Map<Element, CSSStyleDeclaration>();
    const transparente: Color = [0, 0, 0, 0];
    const blanco: Color = [1, 1, 1, 1]; // Lienzo por defecto de Chromium.
    const sonda = document.createElement("span");
    sonda.hidden = true;
    document.body.appendChild(sonda);

    function estilo(el: Element) {
      let valor = estilos.get(el);
      if (!valor) {
        valor = getComputedStyle(el);
        estilos.set(el, valor);
      }
      return valor;
    }

    function color(css: string): Color {
      const guardado = colores.get(css);
      if (guardado) return guardado;
      // El navegador resuelve rgb, oklch, color-mix y otros espacios de CSS.
      sonda.style.color = "";
      sonda.style.color = `color(from ${css} srgb r g b / alpha)`;
      const valor = getComputedStyle(sonda).color;
      const canales = /^color\(srgb ([^ )]+) ([^ )]+) ([^ )]+)(?: \/ ([^ )]+))?\)$/.exec(valor);
      if (!sonda.style.color || !canales) throw new Error(`Color sin conversión sRGB: ${css} → ${valor}`);
      const [r, g, b, a] = canales.slice(1).map((parte) => Math.min(1, Math.max(0, Number(parte ?? 1))));
      const resultado: Color = [r, g, b, a];
      colores.set(css, resultado);
      return resultado;
    }

    function sobre(capa: Color, fondo: Color): Color {
      const resto = fondo[3] * (1 - capa[3]);
      const alfa = capa[3] + resto;
      if (alfa === 0) return transparente;
      return [
        (capa[0] * capa[3] + fondo[0] * resto) / alfa,
        (capa[1] * capa[3] + fondo[1] * resto) / alfa,
        (capa[2] * capa[3] + fondo[2] * resto) / alfa,
        alfa,
      ];
    }

    function luminancia([r, g, b]: Color) {
      const lineal = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return 0.2126 * lineal(r) + 0.7152 * lineal(g) + 0.0722 * lineal(b);
    }

    const cajas = new Map<Element, DOMRect>();
    function caja(el: Element) {
      let rect = cajas.get(el);
      if (!rect) {
        rect = el.getBoundingClientRect();
        cajas.set(el, rect);
      }
      return rect;
    }

    function hayFondoPosicionado(capa: Element, muestra: Element) {
      const a = caja(muestra);
      for (let hermano = capa.previousElementSibling; hermano; hermano = hermano.previousElementSibling) {
        const css = estilo(hermano);
        if (!["absolute", "fixed"].includes(css.position) ||
            (css.backgroundImage === "none" && !(hermano instanceof HTMLImageElement)) ||
            !hermano.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        const b = caja(hermano);
        if (b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top) return true;
      }
      return false;
    }

    function componer(el: Element, tinta: Color, compararConExterior = false) {
      let frente = tinta;
      let fondo = transparente;
      for (let capa: Element | null = el; capa; capa = capa.parentElement) {
        const css = estilo(capa);
        const tieneFondo = capa !== el || !compararConExterior;
        if (tieneFondo && fondo[3] < 1 && css.backgroundImage !== "none") {
          return { motivo: "imagen o degradado bajo la muestra" };
        }
        // El desenfoque sobre un fondo sólido conserva su color. En cambio,
        // modos de mezcla, filtros y máscaras requieren analizar el pintado.
        if (css.mixBlendMode !== "normal" || css.filter !== "none" || css.maskImage !== "none") {
          return { motivo: "mezcla, filtro o máscara" };
        }
        if (tieneFondo) {
          const relleno = color(css.backgroundColor);
          frente = sobre(frente, relleno);
          fondo = sobre(fondo, relleno);
        }
        const opacidad = Number(css.opacity);
        frente = [frente[0], frente[1], frente[2], frente[3] * opacidad];
        fondo = [fondo[0], fondo[1], fondo[2], fondo[3] * opacidad];
        if (fondo[3] < 1 && hayFondoPosicionado(capa, el)) {
          return { motivo: "imagen o degradado posicionado bajo la muestra" };
        }
      }
      const a = luminancia(sobre(frente, blanco));
      const b = luminancia(sobre(fondo, blanco));
      return { razon: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
    }

    function registrar(elemento: string, tipo: string, minimo: number, resultado: ReturnType<typeof componer>) {
      if (resultado.razon === undefined) {
        noMedibles.push({ elemento, tipo, motivo: resultado.motivo });
      } else {
        medidos++;
        if (resultado.razon < minimo) fallos.push({ elemento, tipo, minimo, razon: resultado.razon });
      }
    }

    function visible(el: Element) {
      return el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        !el.closest("[hidden], [inert], .sr-only") &&
        Array.from(el.getClientRects()).some((r) => r.width > 1 && r.height > 1);
    }

    function inactivo(el: Element) {
      // WCAG 1.4.3 y 1.4.11 eximen controles inactivos, incluido su texto.
      return !!el.closest(':disabled, [aria-disabled="true"]');
    }

    function decorativo(el: Element) {
      // WCAG 1.4.3 exime el texto decorativo. Las miniaturas del catálogo
      // marcan su previsualización con aria-hidden.
      return !!el.closest('[aria-hidden="true"]');
    }

    function logotipo(el: Element) {
      // WCAG 1.4.3 exime el logotipo. Se acota al enlace de marca con
      // logo.png y a imágenes con el mismo recurso, no al nombre en prosa.
      const esLogo = (imagen: Element) => {
        const src = new URL(imagen.getAttribute("src") ?? "", "http://127.0.0.1");
        return src.pathname === "/logo.png" || (src.pathname === "/_next/image" && src.searchParams.get("url") === "/logo.png");
      };
      if (el instanceof HTMLImageElement) return esLogo(el);
      const imagen = el.closest("a")?.querySelector("img");
      return !!imagen && esLogo(imagen);
    }

    function nombre(el: Element) {
      return (el.getAttribute("aria-label") || el.textContent?.trim() || el.getAttribute("placeholder") ||
        el.getAttribute("title") || el.id || el.tagName.toLowerCase()).replace(/\s+/g, " ").slice(0, 100);
    }

    function texto(el: Element, contenido: string, css: CSSStyleDeclaration) {
      const tamano = parseFloat(css.fontSize);
      const grande = tamano >= 24 || (tamano >= 14 * 96 / 72 && Number(css.fontWeight) >= 700);
      const tinta = color(css.getPropertyValue("-webkit-text-fill-color") || css.color);
      registrar(contenido.replace(/\s+/g, " ").slice(0, 100), "texto", grande ? 3 : 4.5, componer(el, tinta));
    }

    function control(el: HTMLElement) {
      const css = estilo(el);
      // Un límite sólo es necesario en los campos donde identifica el área
      // editable. En un botón con texto, el propio texto identifica el botón.
      if (el.matches('input:not([type]), input[type="text"], input[type="email"], input[type="password"], input[type="number"], input[type="search"], input[type="url"], select, textarea, [role="textbox"]')) {
        if (css.backgroundImage !== "none") {
          noMedibles.push({ elemento: nombre(el), tipo: "límite de campo", motivo: "imagen o degradado del control" });
          return;
        }
        const relleno = color(css.backgroundColor);
        const borde = Number.parseFloat(css.borderTopWidth) > 0 ? color(css.borderTopColor) : transparente;
        const opciones = [componer(el, relleno, true), componer(el, sobre(borde, relleno), true)];
        const mejor = opciones.reduce((a, b) => (b.razon ?? 0) > (a.razon ?? 0) ? b : a);
        registrar(nombre(el), "límite de campo", 3, mejor);
        return;
      }

      // Un SVG puede estar oculto a AT y seguir siendo la única señal visual
      // del botón. El texto sr-only da nombre, pero no identifica visualmente.
      const textoVisible = [el, ...el.querySelectorAll("*")].some((hijo) =>
        hijo instanceof HTMLElement && visible(hijo) && !decorativo(hijo) &&
        Array.from(hijo.childNodes).some((nodo) => nodo.nodeType === Node.TEXT_NODE && nodo.textContent?.trim()));
      if (textoVisible) return;
      const icono = Array.from(el.querySelectorAll("svg, img")).find(visible);
      if (!icono) {
        if (el.matches('input[type="checkbox"], input[type="radio"], [role="switch"], [role="checkbox"]') &&
            (css.appearance === "none" || css.accentColor !== "auto")) {
          noMedibles.push({ elemento: nombre(el), tipo: "control", motivo: "estado de control sin glifo aislable" });
        }
        return;
      }
      if (icono instanceof HTMLImageElement) {
        noMedibles.push({ elemento: nombre(el), tipo: "icono de control", motivo: "icono de imagen" });
        return;
      }
      const trazo = Array.from(icono.querySelectorAll("path, circle, rect, line, ellipse, polyline, polygon"))
        .find((figura) => [estilo(figura).stroke, estilo(figura).fill].some((valor) => valor !== "none" && !valor.startsWith("url(") && color(valor)[3] > 0));
      if (!trazo) {
        noMedibles.push({ elemento: nombre(el), tipo: "icono de control", motivo: "SVG sin trazo sólido aislable" });
        return;
      }
      const dibujo = estilo(trazo);
      const usaTrazo = dibujo.stroke !== "none" && !dibujo.stroke.startsWith("url(") && color(dibujo.stroke)[3] > 0;
      const [r, g, b, a] = color(usaTrazo ? dibujo.stroke : dibujo.fill);
      const tinta: Color = [r, g, b, a * Number(usaTrazo ? dibujo.strokeOpacity : dibujo.fillOpacity)];
      registrar(nombre(el), "icono de control", 3, componer(trazo, tinta));
    }

    try {
      for (const el of [raiz, ...raiz.querySelectorAll("*")]) {
        if (!(el instanceof HTMLElement) || !visible(el) || decorativo(el) || inactivo(el) || logotipo(el)) continue;
        for (const nodo of el.childNodes) {
          const contenido = nodo.nodeType === Node.TEXT_NODE ? nodo.textContent?.trim() : "";
          if (!contenido) continue;
          const rango = document.createRange();
          rango.selectNodeContents(nodo);
          if (rango.getBoundingClientRect().width > 1) texto(el, contenido, estilo(el));
        }
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          if (el.value && !el.matches('[type="hidden"], [type="checkbox"], [type="radio"], [type="file"], [type="color"]')) {
            texto(el, el.type === "password" ? "••••" : el.value, estilo(el));
          } else if (el.placeholder) {
            texto(el, el.placeholder, getComputedStyle(el, "::placeholder"));
          }
        }
        if (el instanceof HTMLSelectElement && el.selectedOptions[0]) {
          texto(el, el.selectedOptions[0].text, estilo(el));
        }
        if (el.matches('button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="textbox"]')) control(el);
      }
    } finally {
      sonda.remove();
    }
    return { fallos, noMedibles, medidos };
  });
}

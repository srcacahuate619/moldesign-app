import type { Page } from "@playwright/test";

export async function medirRegionesYAltura(page: Page) {
  // El locator de rol aplica la visibilidad del árbol accesible, además de
  // exigir que la región sea realmente un <main> visible.
  const regiones = await page.getByRole("main").and(page.locator("main:visible")).count();
  const altura = await page.evaluate(() => {
    const nav = document.querySelector("body > nav, nav.sticky");
    const cliente = document.documentElement.clientHeight;
    const scroll = document.documentElement.scrollHeight;
    const barra = nav?.getBoundingClientRect().bottom ?? 0;
    const culpables = Array.from(document.querySelectorAll<HTMLElement>("main, main *")).flatMap((el) => {
      // Incluye vh, dvh, svh y lvh. Se exige que la altura de pantalla
      // provoque desborde real bajo la barra, no que la página tenga scroll.
      const clases = el.className;
      const dimension = typeof clases === "string" &&
        clases.match(/(?:^|\s)(?:[\w-]+:)*(?:min-)?h-(?:screen|[dsl]?vh|\[100[dsl]?vh\])(?=\s|$)/)?.[0]?.trim();
      const inlineMinimo = /^100[dsl]?vh$/.test(el.style.minHeight);
      const inlineAltura = /^100[dsl]?vh$/.test(el.style.height);
      const declaracion = dimension ?? (inlineMinimo ? el.style.minHeight : inlineAltura ? el.style.height : null);
      if (!declaracion) return [];
      const propiedad = inlineMinimo || /(?:^|:)min-h-/.test(declaracion) ? "min-height" : "height";
      const calculada = parseFloat(getComputedStyle(el).getPropertyValue(propiedad));
      if (Math.abs(calculada - cliente) > 1) return [];
      const caja = el.getBoundingClientRect();
      const distanciaAlBorde = Math.round(caja.bottom - cliente);
      if (!barra || caja.top < barra - 1 || caja.height < cliente - 1 || distanciaAlBorde <= 2 ||
          scroll <= cliente + 2 || !el.checkVisibility({ visibilityProperty: true })) return [];
      // Un panel desplazable a propósito puede tener hijos altos sin
      // producir el desborde del documento que se quiere detectar.
      for (let padre = el.parentElement; padre && padre !== document.body; padre = padre.parentElement) {
        if (getComputedStyle(padre).overflowY !== "visible") return [];
      }
      // Verifica causalidad: quitar esa altura debe reducir el scroll.
      // Si el contenido ya necesita todo ese espacio, el scroll es natural.
      const anterior = el.getAttribute("style");
      let reducido: number;
      try {
        el.style.setProperty("transition-property", "none", "important");
        el.style.setProperty(propiedad, propiedad === "min-height" ? "0" : "auto", "important");
        reducido = document.documentElement.scrollHeight;
      } finally {
        if (anterior === null) el.removeAttribute("style");
        else el.setAttribute("style", anterior);
      }
      const extra = scroll - Math.max(cliente, reducido);
      return extra > 2 ? [{ elemento: `${el.tagName.toLowerCase()} ${declaracion}`, extra }] : [];
    });
    return { barra, cliente, scroll, culpables };
  });
  return { regiones, altura };
}

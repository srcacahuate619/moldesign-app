/**
 * Detección de soporte nativo de visor PDF dentro de `<iframe>` para `blob:` URLs.
 *
 * En Linux (Tauri sobre WebKitGTK) no existe un complemento PDF embebido, y en
 * navegadores headless o restringidos `navigator.pdfViewerEnabled` es `false`:
 * montar el `<iframe>` sin alternativa dejaba un rectángulo negro vacío (`BUG-07`).
 */
export function soportaVisorPdfEmbebido(): boolean {
  if (typeof navigator === "undefined") return true;
  const nav = navigator as Navigator & { pdfViewerEnabled?: boolean };
  if (nav.pdfViewerEnabled === false) return false;
  const ua = nav.userAgent || "";
  // WebKitGTK en Linux expone Linux + AppleWebKit sin Chrome/Chromium/Edge/Firefox/jsdom.
  if (/Linux/i.test(ua) && /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|Firefox|jsdom/i.test(ua)) {
    return false;
  }
  return true;
}

/**
 * Comprueba tras `onLoad` si el iframe del PDF cayó en un documento vacío/error
 * del visor (sin lanzar por restricciones cross-origin cuando sí cargó el plugin).
 */
export function iframePdfPareceVacio(iframe: HTMLIFrameElement | null): boolean {
  if (!iframe) return false;
  try {
    const doc = iframe.contentDocument;
    if (!doc) return false;
    const url = doc.URL || "";
    if (url === "about:blank") return true;
    const ct = (doc.contentType || "").toLowerCase();
    // Si el navegador abrió HTML de error/vacío en vez de PDF, degrada al respaldo.
    if (ct.includes("html")) {
      const hasEmbed = Boolean(doc.querySelector("embed, object, canvas, iframe"));
      if (!hasEmbed) return true;
    }
  } catch {
    // Un visor PDF nativo en otro origen/contexto lanza SecurityError al leer contentDocument:
    // eso indica que el complemento sí tomó el control.
    return false;
  }
  return false;
}

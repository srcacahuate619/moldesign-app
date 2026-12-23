/**
 * Construcción del fragmento de vista para iframes PDF embebidos en Chromium / WebView2.
 *
 * - En vista incrustada (panel lateral o modal): `#toolbar=0&view=FitH` aprovecha el ancho
 *   disponible sin duplicar la barra de herramientas.
 * - En pantalla completa: `toolbar=1` habilita controles nativos (zoom, páginas, rotación) y
 *   el ajuste por defecto pasa a `view=Fit` para apreciar la hoja completa de una vez, con
 *   opción explícita de acercar/alejar (`zoom=N`) o volver a ajustar al ancho (`view=FitH`).
 */

export type PdfViewMode = "fitH" | "fitPage" | "zoom";

export const PDF_ZOOM_STEPS = [50, 75, 100, 125, 150, 175, 200] as const;
export const PDF_ZOOM_MIN = PDF_ZOOM_STEPS[0];
export const PDF_ZOOM_MAX = PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1];

export function nextPdfZoom(currentZoom: number, mode: PdfViewMode, direction: "in" | "out"): number {
  if (mode !== "zoom") {
    return direction === "in" ? 125 : 75;
  }
  if (direction === "in") {
    return PDF_ZOOM_STEPS.find((step) => step > currentZoom) ?? PDF_ZOOM_MAX;
  }
  const lower = [...PDF_ZOOM_STEPS].reverse().find((step) => step < currentZoom);
  return lower ?? PDF_ZOOM_MIN;
}

export function buildPdfIframeSrc(
  blobUrl: string,
  opts: { fullscreen: boolean; mode: PdfViewMode; zoom: number },
): string {
  if (!opts.fullscreen) {
    return `${blobUrl}#toolbar=0&view=FitH`;
  }
  if (opts.mode === "zoom") {
    const clamped = Math.min(PDF_ZOOM_MAX, Math.max(PDF_ZOOM_MIN, Math.round(opts.zoom)));
    return `${blobUrl}#toolbar=1&navpanes=0&zoom=${clamped}`;
  }
  if (opts.mode === "fitH") {
    return `${blobUrl}#toolbar=1&navpanes=0&view=FitH`;
  }
  return `${blobUrl}#toolbar=1&navpanes=0&view=FitV`;
}

export function buildPdfIframeKey(
  blobUrl: string,
  opts: { fullscreen: boolean; mode: PdfViewMode; zoom: number },
): string {
  if (!opts.fullscreen) return `${blobUrl}:inline`;
  return `${blobUrl}:fs:${opts.mode}:${opts.mode === "zoom" ? opts.zoom : "auto"}`;
}

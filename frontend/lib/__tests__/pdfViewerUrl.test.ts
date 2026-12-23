import { describe, expect, it } from "vitest";
import {
  buildPdfIframeKey,
  buildPdfIframeSrc,
  nextPdfZoom,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
} from "../pdfViewerUrl";

describe("pdfViewerUrl", () => {
  it("mantiene #toolbar=0&view=FitH cuando el visor está incrustado", () => {
    expect(buildPdfIframeSrc("blob:pdf-1", { fullscreen: false, mode: "fitPage", zoom: 125 })).toBe(
      "blob:pdf-1#toolbar=0&view=FitH",
    );
    expect(buildPdfIframeKey("blob:pdf-1", { fullscreen: false, mode: "fitPage", zoom: 125 })).toBe(
      "blob:pdf-1:inline",
    );
  });

  it("en pantalla completa muestra la hoja completa (view=FitV) con barra nativa y permite zoom/ancho", () => {
    expect(buildPdfIframeSrc("blob:pdf-1", { fullscreen: true, mode: "fitPage", zoom: 100 })).toBe(
      "blob:pdf-1#toolbar=1&navpanes=0&view=FitV",
    );
    expect(buildPdfIframeSrc("blob:pdf-1", { fullscreen: true, mode: "fitH", zoom: 100 })).toBe(
      "blob:pdf-1#toolbar=1&navpanes=0&view=FitH",
    );
    expect(buildPdfIframeSrc("blob:pdf-1", { fullscreen: true, mode: "zoom", zoom: 150 })).toBe(
      "blob:pdf-1#toolbar=1&navpanes=0&zoom=150",
    );
    expect(buildPdfIframeKey("blob:pdf-1", { fullscreen: true, mode: "fitPage", zoom: 100 })).not.toBe(
      buildPdfIframeKey("blob:pdf-1", { fullscreen: true, mode: "zoom", zoom: 125 }),
    );
  });

  it("avanza y retrocede por escalones acotados de zoom", () => {
    expect(nextPdfZoom(100, "fitPage", "in")).toBe(125);
    expect(nextPdfZoom(100, "fitPage", "out")).toBe(75);
    expect(nextPdfZoom(125, "zoom", "in")).toBe(150);
    expect(nextPdfZoom(75, "zoom", "out")).toBe(50);
    expect(nextPdfZoom(PDF_ZOOM_MIN, "zoom", "out")).toBe(PDF_ZOOM_MIN);
    expect(nextPdfZoom(PDF_ZOOM_MAX, "zoom", "in")).toBe(PDF_ZOOM_MAX);
  });
});

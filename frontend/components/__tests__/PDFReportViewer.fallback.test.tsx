import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  fetchCertificateBlobUrl: vi.fn(async () => "blob:http://localhost/pdf-test"),
  downloadCertificate: vi.fn(),
  soportaVisorPdfEmbebido: vi.fn(() => true),
  iframePdfPareceVacio: vi.fn(() => false),
}));

vi.mock("../../lib/api", () => ({
  fetchCertificateBlobUrl: mocks.fetchCertificateBlobUrl,
  downloadCertificate: mocks.downloadCertificate,
}));

vi.mock("../../lib/pdfPreviewSupport", () => ({
  soportaVisorPdfEmbebido: mocks.soportaVisorPdfEmbebido,
  iframePdfPareceVacio: mocks.iframePdfPareceVacio,
}));

vi.mock("../../context/LanguageContext", async () => {
  const real = await vi.importActual<typeof import("../../context/LanguageContext")>("../../context/LanguageContext");
  const t = (key: string, values?: Readonly<Record<string, string | number>>) =>
    real.interpolar(real.TRANSLATIONS.es[key] ?? key, values);
  return { ...real, useLanguage: () => ({ locale: "es", t }) };
});

import { PDFReportViewer } from "../PDFReportViewer";

describe("H1-02: PDFReportViewer respaldo sin visor embebido", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.soportaVisorPdfEmbebido.mockReturnValue(true);
    mocks.iframePdfPareceVacio.mockReturnValue(false);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("muestra el panel de respaldo cuando el navegador/WebKitGTK no soporta visor PDF embebido", async () => {
    mocks.soportaVisorPdfEmbebido.mockReturnValue(false);
    const { container } = render(
      <PDFReportViewer moleculeId="mol-123456" taskId="run-1" isCertified={false} />,
    );

    const fallback = await waitFor(() => {
      const el = container.querySelector<HTMLElement>("[data-pdf-fallback]");
      expect(el).toBeInTheDocument();
      return el!;
    });
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.innerHTML).not.toContain("backdrop-blur-md");

    fireEvent.click(within(fallback).getByRole("button", { name: /Descargar PDF/i }));
    expect(mocks.downloadCertificate).toHaveBeenCalledWith("mol-123456", "general", "run-1");
  });

  it("degrada al panel de respaldo si el iframe PDF carga vacío", async () => {
    mocks.iframePdfPareceVacio.mockReturnValue(true);
    const { container } = render(
      <PDFReportViewer moleculeId="mol-123456" taskId="run-1" isCertified={true} />,
    );

    const iframe = await waitFor(() => {
      const el = container.querySelector("iframe");
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.load(iframe);
    await waitFor(() => expect(container.querySelector("[data-pdf-fallback]")).toBeInTheDocument());
  });
});

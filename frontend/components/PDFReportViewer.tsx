"use client";

import { presentError } from "../lib/frontendError";


import { useLanguage } from "@/context/LanguageContext";
import React, { useCallback, useEffect, useState, useRef } from "react";
import { fetchCertificateBlobUrl, downloadCertificate } from "../lib/api";
import {
  buildPdfIframeKey,
  buildPdfIframeSrc,
  nextPdfZoom,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
  type PdfViewMode,
} from "../lib/pdfViewerUrl";
import { iframePdfPareceVacio, soportaVisorPdfEmbebido } from "../lib/pdfPreviewSupport";
import { Download, Maximize, Minimize2, FileText, Loader2, ShieldCheck, AlertCircle, ZoomIn, ZoomOut } from "lucide-react";
import { CertificationModal, type CertificationSuccess } from "./CertificationModal";

interface PDFReportViewerProps {
  moleculeId: string;
  /**
   * Corrida cuyo dossier se muestra. Una molécula se evalúa varias veces; sin ella
   * el backend usaría la última, que puede no ser la que el investigador abrió.
   */
  taskId?: string | null;
  isCertified: boolean;
  /** Actualiza el resultado local con una firma que el modal ya publicó. */
  onCertify?: (result: CertificationSuccess) => void | Promise<void>;
  isCertifying?: boolean;
}

export function PDFReportViewer({ moleculeId, taskId, isCertified, onCertify, isCertifying = false }: PDFReportViewerProps) {
  const { t, locale } = useLanguage();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const fullscreen = nativeFullscreen || fallbackFullscreen;
  const [pdfViewMode, setPdfViewMode] = useState<PdfViewMode>("fitH");
  const [pdfZoom, setPdfZoom] = useState<number>(100);
  const [pdfFallback, setPdfFallback] = useState<boolean>(() => !soportaVisorPdfEmbebido());

  useEffect(() => {
    setPdfFallback(!soportaVisorPdfEmbebido());
  }, [blobUrl]);

  useEffect(() => {
    const syncFullscreen = () => {
      setNativeFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  useEffect(() => {
    if (!fallbackFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setFallbackFullscreen(false);
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [fallbackFullscreen]);

  // Al entrar a pantalla completa mostramos la hoja completa (`view=Fit`) con barra y zoom;
  // al salir restauramos el ajuste al ancho incrustado (`view=FitH`).
  useEffect(() => {
    if (fullscreen) {
      setPdfViewMode("fitPage");
      setPdfZoom(100);
    } else {
      setPdfViewMode("fitH");
    }
  }, [fullscreen]);

  const toggleFullscreen = useCallback(async () => {
    if (fallbackFullscreen) {
      setFallbackFullscreen(false);
      return;
    }
    if (nativeFullscreen) {
      try {
        await document.exitFullscreen();
      } catch {
        setFallbackFullscreen(false);
      }
      return;
    }
    const element = containerRef.current;
    if (!element) return;
    try {
      if (typeof element.requestFullscreen !== "function") throw new Error("Fullscreen unavailable");
      await element.requestFullscreen();
    } catch {
      setFallbackFullscreen(true);
    }
  }, [fallbackFullscreen, nativeFullscreen]);

  const stepZoom = useCallback((direction: "in" | "out") => {
    setPdfZoom((current) => nextPdfZoom(current, pdfViewMode, direction));
    setPdfViewMode("zoom");
  }, [pdfViewMode]);

  // DOC 71, DEFECTO E1. La versión anterior tenía dos fugas encadenadas:
  //
  //   1. la petición descartada NO se cancelaba. React monta, desmonta y vuelve
  //      a montar el efecto en desarrollo, así que salían DOS generaciones del
  //      mismo certificado. Cada una es un render completo de ReportLab, y
  //      hasta este arreglo bloqueaban el bucle de eventos del backend: dos
  //      bloqueos encadenados, y el WebView cortando la petición en vuelo con
  //      `Failed to fetch`.
  //
  //   2. la URL del blob de la petición descartada nunca se revocaba: la
  //      limpieza leía `url` por cierre, y en la primera pasada `url` todavía
  //      era `""` porque el `await` no había resuelto. El objeto quedaba vivo
  //      hasta recargar la ventana.
  //
  // Se aborta con `AbortController` y se revoca contra una referencia que
  // sobrevive al cierre.
  const urlActual = useRef<string | null>(null);

  useEffect(() => {
    const control = new AbortController();
    let activo = true;

    (async () => {
      setIsLoading(true);
      setError(null);
      try {
        const url = await fetchCertificateBlobUrl(moleculeId, control.signal, taskId);
        if (!activo) {
          // Llegó después de que nadie la esperara: se libera aquí, que es el
          // único sitio donde todavía se conoce.
          URL.revokeObjectURL(url);
          return;
        }
        if (urlActual.current) URL.revokeObjectURL(urlActual.current);
        urlActual.current = url;
        setBlobUrl(url);
        setIsLoading(false);
      } catch (err: any) {
        // Abortar es lo que pedimos, no un fallo que mostrar.
        if (err?.name === "AbortError" || !activo) return;
        setError(presentError(err, t) || t("auto_15eff5b3b975"));
        setIsLoading(false);
      }
    })();

    return () => {
      activo = false;
      control.abort();
    };
  }, [moleculeId, taskId, isCertified, locale, t]);

  // La última URL viva se libera al desmontar de verdad, no en cada re-efecto.
  useEffect(() => () => {
    if (urlActual.current) URL.revokeObjectURL(urlActual.current);
  }, []);

  // EV-07: esperar un fotograma antes de montar el iframe PDF para que el
  // contenedor del modal tenga ancho real y FitH escale la página sin recortarla.
  const [iframeMounted, setIframeMounted] = useState(false);
  useEffect(() => {
    if (isLoading || !blobUrl) {
      setIframeMounted(false);
      return;
    }
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      const id = window.requestAnimationFrame(() => setIframeMounted(true));
      return () => window.cancelAnimationFrame(id);
    }
    setIframeMounted(true);
  }, [isLoading, blobUrl]);

  if (isLoading) {
    return (
      <div className="w-full h-full min-h-[400px] flex flex-col items-center justify-center bg-[var(--surface-raised)] border border-[var(--border)] rounded-lg">
        <Loader2 className="w-8 h-8 text-[var(--accent-strong)] animate-spin mb-4" />
        <div className="text-[var(--text-secondary)] font-mono text-xs uppercase tracking-wider">{t("auto_48b7ee848f6b")}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="w-full h-full min-h-[400px] flex flex-col items-center justify-center bg-[var(--status-error-bg)] border border-[var(--status-error-text)] rounded-lg p-6 text-center">
        <AlertCircle className="w-10 h-10 text-[var(--status-error-text)] mb-4" />
        <div className="text-[var(--status-error-text)] font-bold mb-2">{t("pn_dossier_no_cargo")}</div>
        <div className="text-[var(--text-secondary)] text-sm max-w-md">{error}</div>
      </div>
    );
  }

  return (
    <>
      <div
        ref={containerRef}
        data-pdf-fullscreen={fullscreen || undefined}
        className={fullscreen
          ? "fixed inset-0 z-[200] flex h-[100dvh] w-screen flex-col overflow-hidden bg-[var(--surface-panel)]"
          : "flex flex-col w-full h-full min-h-[500px] bg-[var(--surface-panel)] border border-[var(--border)] rounded-lg overflow-hidden relative"}
      >
        {/* Dossier toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-[var(--surface-raised)] border-b border-[var(--border)] z-10 shadow-sm relative">
          <div className="flex items-center gap-3">
            <FileText className="w-4 h-4 text-[var(--accent-strong)]" />
            <span className="font-mono text-xs text-[var(--text)] tracking-wider">
              {t(isCertified ? "pn_pdf_recibo_name" : "pn_pdf_corrida_name", { id: moleculeId.split('-')[0].toUpperCase() })}
            </span>
          </div>
          
          <div className="flex flex-wrap items-center gap-2">
            {fullscreen && !pdfFallback && (
              <div
                role="group"
                aria-label={t("pn_pdf_zoom_controls")}
                className="flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-panel)] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => stepZoom("out")}
                  disabled={pdfViewMode === "zoom" && pdfZoom <= PDF_ZOOM_MIN}
                  aria-label={t("pn_pdf_zoom_out")}
                  title={t("pn_pdf_zoom_out")}
                  className="grid h-9 w-9 place-items-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                >
                  <ZoomOut className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setPdfViewMode("fitPage")}
                  aria-pressed={pdfViewMode === "fitPage"}
                  title={t("pn_pdf_fit_page")}
                  className={`h-9 rounded px-2.5 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                    pdfViewMode === "fitPage"
                      ? "bg-[var(--surface-raised)] text-[var(--accent-strong)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                  }`}
                >
                  {pdfViewMode === "zoom" ? `${pdfZoom}%` : t("pn_pdf_fit_page")}
                </button>
                <button
                  type="button"
                  onClick={() => stepZoom("in")}
                  disabled={pdfViewMode === "zoom" && pdfZoom >= PDF_ZOOM_MAX}
                  aria-label={t("pn_pdf_zoom_in")}
                  title={t("pn_pdf_zoom_in")}
                  className="grid h-9 w-9 place-items-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                >
                  <ZoomIn className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setPdfViewMode("fitH")}
                  aria-pressed={pdfViewMode === "fitH"}
                  className={`h-9 rounded px-2.5 font-sans text-xs font-semibold transition-colors cursor-pointer ${
                    pdfViewMode === "fitH"
                      ? "bg-[var(--surface-raised)] text-[var(--accent-strong)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                  }`}
                >
                  {t("pn_pdf_fit_width")}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              aria-pressed={fullscreen}
              aria-label={t(fullscreen ? "pn_pdf_exit_fullscreen" : "pn_pdf_fullscreen")}
              className="grid h-11 w-11 place-items-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-panel)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] cursor-pointer"
              title={t(fullscreen ? "pn_pdf_exit_fullscreen" : "pn_pdf_fullscreen")}
            >
              {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </button>
            
            <div className="w-px h-4 bg-[var(--border)] mx-1" />
            
            <button
              type="button"
              onClick={() => downloadCertificate(moleculeId, "general", taskId)}
              className="flex h-11 items-center gap-2 whitespace-nowrap rounded bg-[var(--surface-panel)] border border-[var(--border)] px-3 font-mono text-xs font-bold text-[var(--text)] transition-colors hover:bg-[var(--accent-fill)] hover:text-[var(--text-on-accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span className="hidden sm:inline">{t(isCertified ? "pn_pdf_download_receipt" : "pn_pdf_download_run")}</span>
            </button>
          </div>
        </div>

        {/* El aviso ocupa su altura real antes del PDF, incluso si el texto envuelve. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-secondary)]">
          {!isCertified && (
            <div className="shrink-0 bg-[var(--status-warning-bg)] border-b border-[var(--status-warning-text)] px-4 py-2 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[var(--status-warning-text)] text-sm font-medium">
                <AlertCircle className="w-4 h-4" />
                <span>{t("pn_dossier_sin_registro")}</span>
              </div>
              {onCertify && (
                <button
                  onClick={() => setShowModal(true)}
                  disabled={isCertifying}
                  className="flex min-h-11 items-center gap-2 whitespace-nowrap rounded border border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] px-3 font-mono text-xs font-bold uppercase text-[var(--status-warning-text)] transition-colors hover:bg-[var(--surface-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ShieldCheck className="w-3 h-3" />
                  {t("pn_pdf_register_integrity")}
                </button>
              )}
            </div>
          )}
          
          <div className="relative min-h-0 flex-1">
            {blobUrl && iframeMounted && (
              pdfFallback ? (
                <div
                  role="region"
                  aria-label={t("ca_pdf_sin_visor_titulo")}
                  data-pdf-fallback
                  className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center"
                >
                  <FileText className="h-10 w-10 text-[var(--accent-strong)]" aria-hidden="true" />
                  <div className="font-bold text-[var(--text)]">{t("ca_pdf_sin_visor_titulo")}</div>
                  <p className="max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
                    {t("ca_pdf_sin_visor_texto")}
                  </p>
                  <p className="font-mono text-xs text-[var(--text-muted)]">
                    {t(isCertified ? "pn_pdf_recibo_name" : "pn_pdf_corrida_name", { id: moleculeId.split('-')[0].toUpperCase() })}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadCertificate(moleculeId, "general", taskId)}
                      className="flex h-10 cursor-pointer items-center gap-2 rounded bg-[var(--accent-fill)] px-4 font-sans text-sm font-semibold text-[var(--text-on-accent)] transition-colors hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      {t("z_descargar_pdf")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPdfFallback(false)}
                      className="flex h-10 cursor-pointer items-center gap-2 rounded border border-[var(--border)] px-3 font-sans text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)]"
                    >
                      {t("ca_pdf_intentar_embebido")}
                    </button>
                  </div>
                </div>
              ) : (
                <iframe
                  key={buildPdfIframeKey(blobUrl, { fullscreen, mode: pdfViewMode, zoom: pdfZoom })}
                  src={buildPdfIframeSrc(blobUrl, { fullscreen, mode: pdfViewMode, zoom: pdfZoom })}
                  onError={() => setPdfFallback(true)}
                  onLoad={(ev) => {
                    if (iframePdfPareceVacio(ev.currentTarget)) setPdfFallback(true);
                  }}
                  className="absolute inset-0 h-full w-full border-none bg-transparent"
                  title={t("pn_dossier_vista_previa")}
                />
              )
            )}
          </div>
        </div>
      </div>
      
      {showModal && (
        <CertificationModal 
          moleculeId={moleculeId} 
          taskId={taskId}
          onClose={() => setShowModal(false)}
          onSuccess={(result) => {
            void onCertify?.(result);
          }}
        />
      )}
    </>
  );
}

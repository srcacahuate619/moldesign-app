"use client";

// =====================================================================
// CaseDossierViewer — el dossier del CASO, no el certificado
// =====================================================================
//
// POR QUÉ EXISTE, EN VEZ DE MIGRAR `PDFReportViewer`. Aquel visor pide
// `GET /blockchain/certificate/{id}/preview` y su conversación con el usuario
// gira alrededor del sello: «la integridad de este dossier aún no está
// registrada», «Registrar integridad». Ese flujo sigue vivo en ProEvaluation y
// en Moldex, y romperlo para meter aquí otra ruta habría cambiado el
// comportamiento de dos consumidores que nadie pidió tocar.
//
// El dossier del caso responde otra pregunta —qué evidencia produjo esta
// corrida y qué quedó sin evaluar—, viaja por POST porque el caso vive en el
// cliente, y no tiene nada que ver con la cadena. Son dos documentos distintos
// y por eso son dos componentes distintos.
//
// TRES COSAS QUE ESTE ARCHIVO PROTEGE:
//
// 1. **El dossier que se ve es el del caso que se está mirando.** Cada petición
//    lleva un testigo; una respuesta que llega tarde, de otro caso o de una
//    petición ya sustituida, se descarta. Sin esto, cambiar de caso mientras el
//    PDF se genera podía dejar el dossier de otro caso en pantalla — la
//    atribución falsa que este producto existe para evitar.
//
// 2. **Los object URL se revocan.** Al actualizar, al desmontar y al cambiar de
//    caso. Un blob de varios MB retenido por cada visita al informe es una fuga
//    que el usuario paga en memoria.
//
// 3. **El ZIP no se declara verificado.** Descargarlo prueba que se descargó.
//    El paquete trae su propio manifiesto con hashes para que alguien lo
//    verifique; decir «verificado» porque el navegador guardó un archivo sería
//    exactamente la afirmación sin comprobar que el dossier quiere impedir.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { AlertCircle, Download, FileArchive, FileText, Loader2, Maximize2, Minimize2, RefreshCw, ShieldCheck, ZoomIn, ZoomOut } from "lucide-react";
import { iframePdfPareceVacio, soportaVisorPdfEmbebido } from "../../lib/pdfPreviewSupport";

import {
  DossierError,
  buildCaseProjection,
  dossierPackageFilename,
  dossierPdfFilename,
  requestDossierPackage,
  requestDossierPreview,
  requestSealedDossierPackage,
  saveBlobAs,
} from "../../lib/dossier";
import {
  buildPdfIframeKey,
  buildPdfIframeSrc,
  nextPdfZoom,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
  type PdfViewMode,
} from "../../lib/pdfViewerUrl";
import type { CaseRecord, ReportableResult, RunInputsRelation } from "../../lib/cases/types";
import { beginFileDownload, failFileDownload } from "../../lib/activityNotifications";

export interface CaseDossierViewerProps {
  readonly caseRecord: CaseRecord;
  readonly reportable: ReportableResult;
  readonly runRelation: RunInputsRelation;
}

type LoadState = "loading" | "ready" | "error";

/** Una operación a la vez por botón: mientras corre, ese botón no acepta más. */
type Busy = "none" | "package" | "sealed";

export function CaseDossierViewer({
  caseRecord,
  reportable,
  runRelation,
}: CaseDossierViewerProps) {
  const { t, locale } = useLanguage();
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [pdfName, setPdfName] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>("none");
  const [packageError, setPackageError] = useState<string | null>(null);
  const [packageSaved, setPackageSaved] = useState<string | null>(null);
  // Cada petición se numera. Sólo la última manda; las anteriores se descartan
  // aunque contesten después (respuesta tardía de otro caso o de otro intento).
  const requestToken = useRef(0);
  const packageToken = useRef(0);
  const packageController = useRef<AbortController | null>(null);
  const objectUrl = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const fullscreen = nativeFullscreen || fallbackFullscreen;
  const [pdfViewMode, setPdfViewMode] = useState<PdfViewMode>("fitH");
  const [pdfZoom, setPdfZoom] = useState<number>(100);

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

  const stepZoom = useCallback((direction: "in" | "out") => {
    setPdfZoom((current) => nextPdfZoom(current, pdfViewMode, direction));
    setPdfViewMode("zoom");
  }, [pdfViewMode]);

  useEffect(() => {
    const syncFullscreen = () => {
      setNativeFullscreen(document.fullscreenElement === viewerRef.current);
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
      setFallbackFullscreen(false);
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [fallbackFullscreen]);

  const caseId = caseRecord.id;
  const moleculeId = reportable.moleculeId;

  /**
   * La proyección más reciente, sin ser una dependencia del efecto.
   *
   * El dossier NO se regenera con cada cambio del caso. Editar el contexto en
   * «Detalles» cambia `caseRecord` en cada tecla, y atar la petición a ese
   * objeto pediría un PDF por pulsación. El dossier se pide al abrir el
   * informe, al cambiar de caso o de resultado, y cuando se pulsa «Actualizar
   * dossier» — que existe precisamente para eso. Lo que sí está garantizado es
   * que cada petición usa el caso tal como está en ese instante.
   */
  const projection = useMemo(
    () => buildCaseProjection(caseRecord, reportable, runRelation),
    [caseRecord, reportable, runRelation],
  );
  const projectionRef = useRef(projection);
  projectionRef.current = projection;

  const publishUrl = useCallback((next: string | null) => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = next;
    setBlobUrl(next);
  }, []);

  useEffect(() => {
    const token = ++requestToken.current;
    const controller = new AbortController();
    let cancelled = false;

    setState("loading");
    setError(null);
    // El PDF anterior deja de ser el de este caso en cuanto se pide otro.
    publishUrl(null);
    setPdfBlob(null);
    setPdfName(null);
    setPackageError(null);
    setPackageSaved(null);

    requestDossierPreview(moleculeId, projectionRef.current, controller.signal)
      .then((artifact) => {
        // Doble guarda: el testigo descarta respuestas de peticiones
        // sustituidas, y `cancelled` descarta las de un montaje ya desmontado.
        if (cancelled || token !== requestToken.current) return;
        publishUrl(URL.createObjectURL(artifact.blob));
        setPdfBlob(artifact.blob);
        setPdfName(artifact.filename);
        setState("ready");
      })
      .catch((failure: unknown) => {
        if (cancelled || token !== requestToken.current) return;
        if ((failure as { name?: string })?.name === "AbortError") return;
        setError(
          failure instanceof DossierError
            ? failure.message
            : (failure as Error)?.message || t("auto_5e8ef3521b05"),
        );
        setState("error");
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
    // `caseId` está en las dependencias aunque no se use dentro: cambiar de
    // caso DEBE tirar la petición en vuelo y pedir el dossier del caso nuevo,
    // incluso en el caso improbable de que dos casos compartieran molécula.
  }, [moleculeId, reportable.taskId, caseId, attempt, publishUrl, locale, t]);

  // Revocación al desmontar. Va aparte del efecto de carga: aquel revoca al
  // sustituir, éste al desaparecer.
  useEffect(() => {
    return () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = null;
    };
  }, []);

  // El paquete también es una petición del caso. Si el usuario cambia de caso
  // o abandona Informe, se invalida y cancela: no debe aparecer después una
  // descarga perteneciente a una pantalla que ya no está activa.
  useEffect(() => {
    packageController.current?.abort();
    packageController.current = null;
    packageToken.current += 1;
    setBusy("none");

    return () => {
      packageToken.current += 1;
      packageController.current?.abort();
      packageController.current = null;
    };
  }, [caseId, moleculeId, locale]);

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
    const element = viewerRef.current;
    if (!element) return;
    try {
      if (typeof element.requestFullscreen !== "function") throw new Error("Fullscreen unavailable");
      await element.requestFullscreen();
    } catch {
      setFallbackFullscreen(true);
    }
  }, [fallbackFullscreen, nativeFullscreen]);

  const refresh = useCallback(() => setAttempt((value) => value + 1), []);

  const downloadPdf = useCallback(() => {
    if (!pdfBlob) return;
    saveBlobAs(pdfBlob, pdfName ?? dossierPdfFilename(caseRecord.name), "evaluation");
  }, [pdfBlob, pdfName, caseRecord.name]);

  const exportPackage = useCallback(async () => {
    if (busy === "package") return;
    setBusy("package");
    setPackageError(null);
    setPackageSaved(null);
    const token = ++packageToken.current;
    const controller = new AbortController();
    packageController.current = controller;
    const proposedName = dossierPackageFilename(caseRecord.id, caseRecord.activeRun?.taskId);
    const activityId = beginFileDownload(proposedName, "evaluation");
    try {
      const artifact = await requestDossierPackage(
        moleculeId,
        projectionRef.current,
        controller.signal,
      );
      // Si mientras tanto se cambió de caso, este ZIP ya no es el que se pidió.
      if (token !== packageToken.current) {
        failFileDownload(activityId, proposedName, "evaluation");
        return;
      }
      const name =
        artifact.filename ?? dossierPackageFilename(caseRecord.id, caseRecord.activeRun?.taskId);
      saveBlobAs(artifact.blob, name, "evaluation", activityId);
      setPackageSaved(name);
    } catch (failure) {
      failFileDownload(activityId, proposedName, "evaluation");
      if (token !== packageToken.current) return;
      if ((failure as { name?: string })?.name === "AbortError") return;
      setPackageError(
        failure instanceof DossierError
          ? failure.message
          : (failure as Error)?.message || t("ca_frontend_045"),
      );
    } finally {
      if (token === packageToken.current) {
        packageController.current = null;
        setBusy("none");
      }
    }
  }, [busy, caseRecord.id, caseRecord.activeRun?.taskId, moleculeId, t]);

  const exportSealedPackage = useCallback(async () => {
    if (busy !== "none") return;
    setBusy("sealed");
    setPackageError(null);
    setPackageSaved(null);
    const token = ++packageToken.current;
    const controller = new AbortController();
    packageController.current = controller;
    const baseName = dossierPackageFilename(caseRecord.id, caseRecord.activeRun?.taskId).replace(/\.zip$/i, "");
    const proposedName = `${baseName}_sellado.zip`;
    const activityId = beginFileDownload(proposedName, "evaluation");
    try {
      const artifact = await requestSealedDossierPackage(
        moleculeId,
        projectionRef.current,
        { metodos: ["rfc3161", "opentimestamps"], strictNetwork: false },
        controller.signal,
      );
      if (token !== packageToken.current) {
        failFileDownload(activityId, proposedName, "evaluation");
        return;
      }
      const name = artifact.filename ?? proposedName;
      saveBlobAs(artifact.blob, name, "evaluation", activityId);
      setPackageSaved(name);
    } catch (failure) {
      failFileDownload(activityId, proposedName, "evaluation");
      if (token !== packageToken.current) return;
      if ((failure as { name?: string })?.name === "AbortError") return;
      setPackageError(
        failure instanceof DossierError
          ? failure.message
          : (failure as Error)?.message || t("ca_frontend_045"),
      );
    } finally {
      if (token === packageToken.current) {
        packageController.current = null;
        setBusy("none");
      }
    }
  }, [busy, caseRecord.id, caseRecord.activeRun?.taskId, moleculeId, t]);

  const loading = state === "loading";
  const packaging = busy === "package";
  const sealing = busy === "sealed";
  // EV-07: esperar un fotograma tras quedar listo `blobUrl` para que el contenedor
  // flex tenga ancho real antes de montar el iframe PDF (evita recorte horizontal).
  const [iframeMounted, setIframeMounted] = useState(false);
  // BUG-07: en WebKitGTK (Linux) o navegadores sin complemento PDF el iframe queda en
  // negro vacío; degradar a un panel claro con nombre de archivo y botón de descarga.
  const [pdfFallback, setPdfFallback] = useState(() => !soportaVisorPdfEmbebido());
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    setPdfFallback(!soportaVisorPdfEmbebido());
  }, [blobUrl]);
  useEffect(() => {
    const el = iframeRef.current;
    if (!el || pdfFallback) return;
    const onErr = () => setPdfFallback(true);
    el.addEventListener("error", onErr);
    return () => el.removeEventListener("error", onErr);
  }, [iframeMounted, pdfFallback, blobUrl, fullscreen, pdfViewMode, pdfZoom]);
  useEffect(() => {
    if (state !== "ready" || !blobUrl) {
      setIframeMounted(false);
      return;
    }
    let id = 0;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      id = window.requestAnimationFrame(() => setIframeMounted(true));
      return () => window.cancelAnimationFrame(id);
    }
    setIframeMounted(true);
  }, [state, blobUrl]);

  return (
    <div
      ref={viewerRef}
      role="region"
      aria-label={t("ca_dossier_caso")}
      data-dossier-fullscreen={fullscreen || undefined}
      style={fullscreen ? { right: "var(--molchat-dock-width, 0px)" } : undefined}
      className={fullscreen
        ? "fixed inset-y-0 left-0 z-[52] flex h-[100dvh] flex-col overflow-hidden bg-[var(--surface-panel)] font-sans transition-[right] duration-150 ease-out"
        : "relative flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] font-sans xl:h-full"}
    >
      {/* ── Barra de acciones ────────────────────────────────────────── */}
      <div className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" aria-hidden="true" />
          <span className="truncate font-mono text-xs tracking-wider text-[var(--text)]">
            {pdfName ?? dossierPdfFilename(caseRecord.name)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {fullscreen && (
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
                className="grid h-8 w-8 place-items-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setPdfViewMode("fitPage")}
                aria-pressed={pdfViewMode === "fitPage"}
                title={t("pn_pdf_fit_page")}
                className={`h-8 rounded px-2 font-mono text-xs font-semibold transition-colors cursor-pointer ${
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
                className="grid h-8 w-8 place-items-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setPdfViewMode("fitH")}
                aria-pressed={pdfViewMode === "fitH"}
                className={`h-8 rounded px-2 font-sans text-xs font-semibold transition-colors cursor-pointer ${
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
            aria-label={t(fullscreen ? "ca_dossier_reducir" : "ca_dossier_expandir")}
            title={t(fullscreen ? "ca_dossier_reducir" : "ca_dossier_expandir")}
            className="flex h-10 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 font-sans text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{t(fullscreen ? "ca_dossier_reducir" : "ca_dossier_expandir")}</span>
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="flex h-10 items-center gap-1.5 whitespace-nowrap rounded bg-[var(--surface-raised)] px-2.5 font-sans text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-panel)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{t("ca_dossier_update")}</span>
          </button>

          <button
            type="button"
            onClick={downloadPdf}
            disabled={!pdfBlob}
            className="flex h-10 items-center gap-1.5 whitespace-nowrap rounded bg-[var(--surface-raised)] px-2.5 font-sans text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--accent-fill)] hover:text-[var(--text-on-accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span>{t("ca_dossier_descargar_pdf")}</span>
          </button>

          <button
            type="button"
            onClick={exportPackage}
            disabled={packaging || sealing}
            className="flex h-10 items-center gap-1.5 whitespace-nowrap rounded bg-[var(--surface-raised)] px-2.5 font-sans text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--accent-fill)] hover:text-[var(--text-on-accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {packaging ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <FileArchive className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{packaging ? t("auto_60b6d132c62d") : t("ca_dossier_paquete_zip")}</span>
          </button>

          <button
            type="button"
            onClick={exportSealedPackage}
            disabled={packaging || sealing}
            title={t("ca_dossier_paquete_sellado_tip")}
            className="flex h-10 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 font-sans text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--accent-fill)] hover:text-[var(--text-on-accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {sealing ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{sealing ? t("ca_dossier_sellando") : t("ca_dossier_paquete_sellado")}</span>
          </button>
        </div>
      </div>

      {/* El paquete se descargó. Eso es TODO lo que se afirma: quien lo reciba
          verifica los hashes con el manifiesto que viaja dentro. */}
      {packageSaved && (
        <p
          role="status"
          className="shrink-0 border-b border-[var(--border)] bg-[var(--surface-raised)] px-4 py-2 text-sm leading-6 text-[var(--text-secondary)]"
        >
          {t("ca_dossier_descargado")} <code className="font-mono text-[var(--text)]">{packageSaved}</code>{t("ca_dossier_manifiesto")}
        </p>
      )}

      {packageError && (
        <p
          role="alert"
          className="shrink-0 border-b border-[var(--status-error-text)] bg-[var(--status-error-bg)] px-4 py-2 text-sm leading-6 text-[var(--status-error-text)]"
        >
          {t("ca_dossier_exportar_error")} {packageError}
        </p>
      )}

      {/* ── Cuerpo ───────────────────────────────────────────────────── */}
      {/* `min-h-[32rem]` por debajo de `xl`: garantiza un marco legible del PDF cuando el contexto se apila debajo.
          En `xl` el visor ocupa la columna lateral completa (`xl:h-full`) y `xl:min-h-[18rem]` evita recortes en ventanas bajas. */}
      <div className="relative min-h-[32rem] flex-1 bg-[var(--surface-panel)] xl:min-h-[18rem]">
        {loading && (
          <div
            role="status"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3"
          >
            <Loader2 className="h-8 w-8 animate-spin text-[var(--accent-strong)]" aria-hidden="true" />
            <span className="font-sans text-sm text-[var(--text-secondary)]">
              {t("ca_dossier_generando")}
            </span>
          </div>
        )}

        {state === "error" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertCircle className="h-10 w-10 text-[var(--status-error-text)]" aria-hidden="true" />
            <div className="font-bold text-[var(--status-error-text)]">{t("ca_dossier_fallo")}</div>
            <p role="alert" className="max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
              {error}
            </p>
            <button
              type="button"
              onClick={refresh}
              className="mt-1 flex h-11 items-center gap-2 rounded bg-[var(--surface-raised)] px-4 font-sans text-sm font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              {t("c_reintentar")}
            </button>
          </div>
        )}

        {state === "ready" && blobUrl && iframeMounted && (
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
                {pdfName ?? dossierPdfFilename(caseRecord.name)}
              </p>
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={downloadPdf}
                  disabled={!pdfBlob}
                  className="flex h-10 cursor-pointer items-center gap-2 rounded bg-[var(--accent-fill)] px-4 font-sans text-sm font-semibold text-[var(--text-on-accent)] transition-colors hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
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
              ref={iframeRef}
              key={buildPdfIframeKey(blobUrl, { fullscreen, mode: pdfViewMode, zoom: pdfZoom })}
              src={buildPdfIframeSrc(blobUrl, { fullscreen, mode: pdfViewMode, zoom: pdfZoom })}
              onError={() => setPdfFallback(true)}
              onLoad={(ev) => {
                if (iframePdfPareceVacio(ev.currentTarget)) setPdfFallback(true);
              }}
              className="absolute inset-0 h-full w-full border-none bg-transparent"
              title={t("ca_dossier_caso")}
            />
          )
        )}
      </div>
    </div>
  );
}

export default CaseDossierViewer;

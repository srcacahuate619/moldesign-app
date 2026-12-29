"use client";
/* Hallmark · pre-emit critique: P5 H4 E4 S5 R5 V4 */

import { presentError } from "../../lib/frontendError";
import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Check, FolderOpen, RefreshCw, Search, Settings2, X } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { useModalFocus } from "@/hooks/useModalFocus";
import { isTauriAvailable } from "@/lib/tauri";
import { acortarRutaVisible, anonimizarRutaUsuario, restaurarPrefijoUsuario } from "@/lib/rutaVisible";
import {
  FALTA_PARA_EL_PAQUETE,
  configurarMolcy,
  elegirBinarioBlenderMolcy,
  elegirCarpetaMolecularNodesMolcy,
  instalacionMolcy,
  instalarAddonMolcy,
  type MolcyInstallation,
  type MolcyRenderer,
} from "@/lib/molcy";

/**
 * Qué Blender usa Molcy (el de MolDesign o uno del equipo) y «Comprobar».
 *
 * Descargar e instalar ya no vive aquí: lo hace la tarjeta del estudio, debajo del guion visual (`PaqueteMolcyCard`), que
 * encadena Blender y Molecular Nodes (propietario, 2026-10-12).
 *
 * Vive en una tarjeta compacta en `03 / SALIDA` que abre un modal centrado, evitando que las rutas largas y el selector de
 * Blenders detectados compriman o alarguen la columna derecha.
 */
export function RendererSettings({
  renderer,
  onChanged,
  busy,
  externalOpen,
  onExternalOpenChange,
}: {
  renderer: MolcyRenderer | null;
  onChanged: () => Promise<void>;
  busy: boolean;
  externalOpen?: boolean;
  onExternalOpenChange?: (open: boolean) => void;
}) {
  const { t } = useLanguage();
  const uid = useId();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = externalOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onExternalOpenChange?.(next);
  };
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const [status, setStatus] = useState<MolcyInstallation | null>(null);
  // Sin opción marcada hasta saber qué hay: antes salía «Blender de MolDesign» por defecto y, al llegar la lista de los
  // Blender del equipo, saltaba sola a «Usar mi Blender» (medido en el export, 2026-10-10).
  const [mode, setMode] = useState<"administrado" | "existente" | null>(null);
  const [blender, setBlender] = useState<string | null>(null);
  const [extensionsDir, setExtensionsDir] = useState<string>("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const encontrados = renderer?.blenders_encontrados ?? [];
  const mnEncontrados = renderer?.molecular_nodes_encontrados ?? [];
  // Un Blender hallado que el motor puede usar (versión suficiente o aún desconocida): se ofrece de entrada, sin pedir su ruta.
  const sugerido = encontrados.find(e => e.apto !== false)?.ruta ?? "";
  const desktop = isTauriAvailable();

  useModalFocus(dialogRef, {
    open,
    onClose: () => setOpen(false),
    opener: triggerRef,
  });

  useEffect(() => {
    let alive = true;
    instalacionMolcy().then(value => { if (alive) setStatus(value); })
      .catch((e: Error) => { if (alive) setError(presentError(e, t)); });
    return () => { alive = false; };
  }, [renderer?.blender, t]);

  // La propuesta se decide UNA vez, con la instalación y los Blender encontrados ya a la vista. Después sólo la cambia el
  // investigador; una consulta nueva no la pisa.
  useEffect(() => {
    if (mode !== null || !status || !renderer) return;
    const propio = sugerido || (encontrados.length ? "" : renderer.blender || "");
    setMode(status.configuracion.modo || (status.instalado || !propio ? "administrado" : "existente"));
    setBlender(status.configuracion.blender || propio);
    setExtensionsDir(status.configuracion.extensions_dir || "");
    // `encontrados` cambia de identidad en cada consulta; lo que decide es `sugerido` (un texto estable).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, status, renderer, sugerido]);

  const buscarAutomaticamente = async () => {
    setSearching(true);
    setError(null);
    try {
      await onChanged();
      setMode("existente");
    } catch (e) {
      setError(presentError((e as Error), t));
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (!searching) return;
    if (sugerido) setBlender(sugerido);
    if (mnEncontrados[0]?.ruta) setExtensionsDir(mnEncontrados[0].ruta);
  }, [searching, sugerido, mnEncontrados]);

  const elegirBlender = async () => {
    setError(null);
    try {
      const picked = await elegirBinarioBlenderMolcy();
      if (picked) {
        setMode("existente");
        setBlender(picked);
      }
    } catch (e) {
      setError(presentError((e as Error), t));
    }
  };

  const elegirMn = async () => {
    setError(null);
    try {
      const picked = await elegirCarpetaMolecularNodesMolcy();
      if (picked) {
        setMode("existente");
        setExtensionsDir(picked);
      }
    } catch (e) {
      setError(presentError((e as Error), t));
    }
  };

  const instalarAddonDesdeModal = async () => {
    setPending(true);
    setError(null);
    try {
      await instalarAddonMolcy();
      await onChanged();
      setOpen(false);
    } catch (e) {
      setError(presentError((e as Error), t));
    } finally {
      setPending(false);
    }
  };

  const perform = async (action: () => Promise<MolcyInstallation>, refresh = false, closeOnSuccess = false) => {
    setPending(true); setError(null);
    try {
      setStatus(await action());
      if (refresh) await onChanged();
      if (closeOnSuccess) setOpen(false);
    }
    catch (e) { setError(presentError((e as Error), t)); }
    finally { setPending(false); }
  };

  const installing = status?.estado === "instalando";
  const disabled = pending || busy || installing;
  // Si lo que falla es de configuración (no falta Blender/MN, que se instala en el estudio), la tarjeta resalta el aviso sin abrir un modal sorpresa.
  const requiereRevision = Boolean(renderer && !renderer.disponible && !FALTA_PARA_EL_PAQUETE.has(renderer.motivo_codigo ?? ""));
  const modeBadge = mode === "administrado"
    ? t("cy_setup_mode_managed")
    : mode === "existente"
      ? t("cy_setup_mode_existing")
      : null;
  const activePath = mode === "existente" ? (blender || renderer?.blender || status?.ruta) : status?.ruta;
  const activePathVisible = activePath ? anonimizarRutaUsuario(activePath) : null;
  const versionBlenderText = renderer?.version_blender?.length ? renderer.version_blender.join(".") : null;
  const versionSummary = versionBlenderText
    ? renderer?.molecular_nodes
      ? t("cy_setup_versions", { blender: versionBlenderText, mn: renderer.molecular_nodes })
      : t("cy_setup_version_blender", { blender: versionBlenderText })
    : null;
  const candidatasReales = [
    blender,
    extensionsDir,
    renderer?.blender,
    status?.ruta,
    ...encontrados.map(e => e.ruta),
    ...mnEncontrados.map(m => m.ruta),
  ];

  return (
    <>
      <div
        data-testid="molcy-renderer-settings-card"
        data-needs-review={requiereRevision ? "true" : "false"}
        className={`mt-4 border bg-[var(--bg-card)] p-4 text-xs ${requiereRevision ? "border-[var(--categoria-corrigendum)]" : "border-[var(--border)]"}`}
      >
        <div className="flex items-start justify-between gap-2">
          <span className="flex items-center gap-2 font-semibold text-[var(--text)]">
            {requiereRevision
              ? <AlertTriangle size={14} className="shrink-0 text-[var(--categoria-corrigendum)]" aria-hidden="true" />
              : <Settings2 size={14} className="shrink-0 text-[var(--accent-strong)]" aria-hidden="true" />}
            <span>{t("cy_setup")}</span>
          </span>
          {requiereRevision ? (
            <span className="shrink-0 border border-[var(--categoria-corrigendum)] bg-[var(--bg-secondary)] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--categoria-corrigendum)]">
              {t("cy_setup_needs_review")}
            </span>
          ) : modeBadge ? (
            <span className="shrink-0 border border-[var(--border)] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-secondary)]">
              {modeBadge}
            </span>
          ) : null}
        </div>

        {versionSummary && (
          <p
            data-testid="molcy-renderer-versions"
            className="mt-2 flex items-center gap-1.5 font-mono text-[10.5px] font-medium text-[var(--text)]"
          >
            {renderer?.disponible && (
              <Check size={12} className="shrink-0 text-[var(--status-ok-text)]" aria-hidden="true" />
            )}
            <span className="truncate">{versionSummary}</span>
          </p>
        )}

        {activePathVisible && (
          <p className="mt-1.5 truncate font-mono text-[10px] text-[var(--text-secondary)]" title={activePathVisible}>
            {activePathVisible}
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            ref={triggerRef}
            type="button"
            data-testid="molcy-renderer-settings-trigger"
            onClick={() => setOpen(true)}
            className="inline-flex min-h-10 flex-1 cursor-pointer items-center justify-center gap-2 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
          >
            <Settings2 size={13} aria-hidden="true" />
            <span>{t("cy_setup_open")}</span>
          </button>
          <button
            type="button"
            disabled={pending || installing || busy}
            onClick={() => { void perform(instalacionMolcy, true); }}
            title={t("cy_recheck")}
            aria-label={t("cy_recheck")}
            className="inline-flex min-h-10 cursor-pointer items-center justify-center border border-[var(--border)] px-2.5 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-light)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw size={13} className={pending ? "animate-spin" : undefined} aria-hidden="true" />
          </button>
        </div>
      </div>

      {open && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-[1px]" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            ref={dialogRef}
            data-testid="molcy-renderer-settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${uid}-setup-title`}
            className="relative z-10 flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden border border-[var(--border-light)] bg-[var(--bg)] shadow-2xl"
          >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--bg-card)] px-5 py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <Settings2 size={16} className="shrink-0 text-[var(--accent-strong)]" aria-hidden="true" />
                <h2 id={`${uid}-setup-title`} className="truncate font-display text-lg font-bold text-[var(--text)]">
                  {t("cy_setup")}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t("cy_setup_close")}
                className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center border border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--border-light)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs leading-5">
              <p className="text-[var(--text-secondary)]">{t("cy_setup_hint")}</p>

              {status?.ruta && (
                <div className="border border-[var(--border)] bg-[var(--bg-secondary)] px-3.5 py-2.5">
                  <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                    {t("cy_setup_installed_path")}
                  </p>
                  <p className="mt-1 break-all font-mono text-xs text-[var(--text)]">{anonimizarRutaUsuario(status.ruta)}</p>
                </div>
              )}

              <button
                type="button"
                disabled={disabled || searching}
                onClick={() => { void buscarAutomaticamente(); }}
                className="inline-flex min-h-10 w-full cursor-pointer items-center justify-center gap-2 border border-[var(--accent-strong)] bg-[var(--bg-secondary)] px-3 text-xs font-semibold text-[var(--accent-strong)] transition-colors hover:bg-[var(--bg-alt)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Search size={13} className={searching ? "animate-pulse" : undefined} aria-hidden="true" />
                <span>{t(searching ? "cy_autodetect_running" : "cy_autodetect_all")}</span>
              </button>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" role="group" aria-label={t("cy_setup")}>
                {(["administrado", "existente"] as const).map(id => {
                  const selected = mode === id;
                  return (
                    <button
                      type="button"
                      key={id}
                      aria-pressed={selected}
                      disabled={disabled}
                      onClick={() => setMode(id)}
                      className={`flex min-h-11 cursor-pointer items-center justify-between gap-2 border px-3.5 py-2.5 text-left text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50 ${
                        selected
                          ? "border-[var(--accent-strong)] bg-[var(--bg-secondary)] text-[var(--text)]"
                          : "border-[var(--border)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:border-[var(--border-light)] hover:text-[var(--text)]"
                      }`}
                    >
                      <span>{t(id === "administrado" ? "cy_managed" : "cy_existing")}</span>
                      {selected && <Check size={14} className="shrink-0 text-[var(--accent-strong)]" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>

              {mode === "existente" && (encontrados.length > 0 ? (
                <label className="grid gap-1.5 font-medium text-[var(--text)]">
                  {t("cy_detected")}
                  <select
                    data-testid="blender-encontrado"
                    value={encontrados.some(e => e.ruta === blender) ? blender ?? "" : ""}
                    disabled={disabled}
                    onChange={e => setBlender(e.target.value)}
                    className="min-h-10 w-full border border-[var(--text-dim)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                  >
                    <option value="">{t("cy_detected_other")}</option>
                    {encontrados.map(e => (
                      <option key={e.ruta} value={e.ruta} disabled={e.apto === false}>
                        {`${t(`cy_origin_${e.origen}`)} · ${e.version ?? t("cy_version_unknown")}${e.apto === false ? ` (${t("cy_too_old")})` : ""} — ${acortarRutaVisible(e.ruta)}`}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="border border-[var(--border)] bg-[var(--bg-secondary)] px-3.5 py-2.5 text-[var(--text-secondary)]" data-testid="sin-blender-encontrado">
                  {t("cy_detected_none")}
                </p>
              ))}

              {mode === "existente" && (
                <>
                  <label className="grid gap-1.5 font-medium text-[var(--text)]">
                    {t("cy_blender_path")}
                    <div className="flex gap-2">
                      <input
                        value={anonimizarRutaUsuario(blender ?? "")}
                        disabled={disabled}
                        onChange={e => setBlender(restaurarPrefijoUsuario(e.target.value, candidatasReales))}
                        className="min-h-10 min-w-0 flex-1 border border-[var(--text-dim)] bg-[var(--bg)] px-3 py-2 font-mono text-xs text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                      />
                      {desktop && (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => { void elegirBlender(); }}
                          className="inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-1.5 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent-strong)] disabled:opacity-50"
                        >
                          <FolderOpen size={13} aria-hidden="true" />
                          <span>{t("cy_browse_file")}</span>
                        </button>
                      )}
                    </div>
                  </label>

                  <div className="space-y-2 border-t border-[var(--border)] pt-3">
                    <p className="font-medium text-[var(--text)]">{t("cy_mn_section_label")}</p>
                    {mnEncontrados.length > 0 && (
                      <select
                        data-testid="mn-encontrado"
                        aria-label={t("cy_mn_section_label")}
                        value={mnEncontrados.some(m => m.ruta === extensionsDir) ? extensionsDir : ""}
                        disabled={disabled}
                        onChange={e => setExtensionsDir(e.target.value)}
                        className="min-h-10 w-full border border-[var(--text-dim)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                      >
                        <option value="">{t("cy_mn_default_profile")}</option>
                        {mnEncontrados.map(m => (
                          <option key={m.ruta} value={m.ruta}>
                            {t("cy_mn_detected_item", { version: m.version ?? t("cy_version_unknown"), ruta: acortarRutaVisible(m.ruta) })}
                          </option>
                        ))}
                      </select>
                    )}
                    <label className="grid gap-1.5 text-[var(--text-secondary)]">
                      {t("cy_mn_path_label")}
                      <div className="flex gap-2">
                        <input
                          value={anonimizarRutaUsuario(extensionsDir)}
                          disabled={disabled}
                          onChange={e => setExtensionsDir(restaurarPrefijoUsuario(e.target.value, candidatasReales))}
                          className="min-h-10 min-w-0 flex-1 border border-[var(--text-dim)] bg-[var(--bg)] px-3 py-2 font-mono text-xs text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                        />
                        {desktop && (
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => { void elegirMn(); }}
                            className="inline-flex min-h-10 shrink-0 cursor-pointer items-center gap-1.5 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent-strong)] disabled:opacity-50"
                          >
                            <FolderOpen size={13} aria-hidden="true" />
                            <span>{t("cy_browse_mn_dir")}</span>
                          </button>
                        )}
                      </div>
                    </label>
                  </div>
                </>
              )}

              {/* Si Blender sirve pero falta Molecular Nodes, permite descargarlo aquí mismo o volver al estudio. */}
              {renderer?.motivo_codigo === "falta_addon" && (
                <div
                  role="status"
                  data-testid="molcy-setup-missing-addon-hint"
                  className="space-y-2 border border-[var(--categoria-corrigendum)] bg-[var(--bg-secondary)] px-3.5 py-2.5 text-[var(--text)]"
                >
                  <p className="flex items-start gap-2">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[var(--categoria-corrigendum)]" aria-hidden="true" />
                    <span>{t("cy_setup_missing_addon_hint")}</span>
                  </p>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => { void instalarAddonDesdeModal(); }}
                    className="button-primary min-h-9 cursor-pointer px-3 text-xs font-semibold disabled:opacity-50"
                  >
                    {t("cy_mn_install_now")}
                  </button>
                </div>
              )}

              {/* No hay campo para elegir motor: el cierre de MolDesign (la firma al final de todo video) lo pone el motor incluido. */}
              {renderer?.motor_incluido === false && (
                <p className="border border-[var(--status-error-text)] bg-[var(--status-error-bg)] px-3.5 py-2.5 text-[var(--status-error-text)]" role="alert">
                  {t("cy_engine_missing")}
                </p>
              )}
              {renderer?.motor_incluido === true && (
                <p className="flex items-start gap-2 border border-[var(--border)] bg-[var(--bg-card)] px-3.5 py-2.5 text-[var(--text-secondary)]" data-testid="motor-incluido">
                  <Check size={14} className="mt-0.5 shrink-0 text-[var(--categoria-hallazgo)]" aria-hidden="true" />
                  <span>{t("cy_engine_included")}</span>
                </p>
              )}

              {error && (
                <p role="alert" className="border border-[var(--status-error-text)] bg-[var(--status-error-bg)] px-3.5 py-2.5 text-[var(--status-error-text)]">
                  {error}
                </p>
              )}
            </div>

            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-card)] px-5 py-3.5">
              <button
                type="button"
                disabled={pending || installing || busy}
                onClick={() => { void perform(instalacionMolcy, true); }}
                className="inline-flex min-h-10 cursor-pointer items-center gap-2 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw size={13} className={pending ? "animate-spin" : undefined} aria-hidden="true" />
                <span>{t("cy_recheck")}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="min-h-10 cursor-pointer border border-[var(--border)] px-3.5 text-xs font-semibold text-[var(--text-secondary)] hover:border-[var(--border-light)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
                >
                  {t("cy_setup_close_btn")}
                </button>
                <button
                  type="button"
                  disabled={disabled || mode === null || (mode === "existente" && !blender)}
                  onClick={() => {
                    if (mode) {
                      const extTrim = extensionsDir.trim();
                      const enviarExt = Boolean(
                        (mode === "existente" && extTrim) || status?.configuracion.extensions_dir,
                      );
                      void perform(
                        () => configurarMolcy({
                          modo: mode,
                          blender: mode === "existente" ? blender : null,
                          motor: null,
                          ...(enviarExt ? { extensions_dir: mode === "existente" && extTrim ? extTrim : null } : {}),
                        }),
                        true,
                        true,
                      );
                    }
                  }}
                  className="button-primary min-h-10 cursor-pointer px-4 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("cy_save_setup")}
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}

"use client";
/* Hallmark · pre-emit critique: P5 H4 E4 S5 R5 V4 */
import { useEffect, useId, useRef, useState } from "react";
import { RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { useModalFocus } from "@/hooks/useModalFocus";
import { ConceptualPreview, type ConceptualFormat } from "@/components/molcy/ConceptualPreview";
import type { MolcyPresentacion, MolcyEscena } from "@/lib/molcy";

export const AUTO_PRESENTATION: MolcyPresentacion = {
  schema: "moldesign.presentacion/1",
  titulo: null,
  color_receptor: null,
  color_residuos: null,
  colores_lineas: { polar: null, apolar: null },
  receptor: "automatico",
  muestra_anterior: true,
  etiquetas: true,
  contactos: true,
};
export type EnsembleVariant = "referencia" | "lenta" | "detallada";

export function countPresentationChanges(
  value: MolcyPresentacion,
  scene: MolcyEscena,
  ensembleVariant: EnsembleVariant,
): number {
  let count = 0;
  if (value.titulo?.trim()) count += 1;
  if (value.receptor !== "automatico") count += 1;
  if (value.color_receptor !== null) count += 1;
  if (value.color_residuos !== null) count += 1;
  if (value.colores_lineas.polar !== null) count += 1;
  if (value.colores_lineas.apolar !== null) count += 1;
  if (!value.etiquetas) count += 1;
  if (!value.contactos) count += 1;
  if (scene === "busqueda" && !value.muestra_anterior) count += 1;
  if (scene === "ensamble" && ensembleVariant !== "lenta") count += 1;
  return count;
}

export function PresentationControls({
  value,
  onChange,
  scene,
  mode = "video",
  disabled,
  ensembleVariant,
  onEnsembleVariant,
  abierto,
  previewMeta,
}: {
  value: MolcyPresentacion;
  onChange: (value: MolcyPresentacion) => void;
  scene: MolcyEscena;
  mode?: "video" | "foto";
  disabled: boolean;
  ensembleVariant: EnsembleVariant;
  onEnsembleVariant: (value: EnsembleVariant) => void;
  /** Abre o cierra el modal cuando MolChat aplica una presentación a la vista. */
  abierto?: boolean;
  previewMeta?: {
    sceneNumber: string;
    format: ConceptualFormat;
    sourceName?: string | null;
    playbackLabel: string;
  };
}) {
  const { t } = useLanguage();
  const uid = useId();
  const [open, setOpen] = useState(Boolean(abierto));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const prevAbierto = useRef(Boolean(abierto));

  useEffect(() => {
    const next = Boolean(abierto);
    if (next !== prevAbierto.current) {
      prevAbierto.current = next;
      setOpen(next);
    }
  }, [abierto]);

  useModalFocus(surfaceRef, {
    open,
    onClose: () => setOpen(false),
    opener: triggerRef,
  });

  const update = <K extends keyof MolcyPresentacion>(key: K, next: MolcyPresentacion[K]) => onChange({ ...value, [key]: next });
  const reset = () => {
    onChange({ ...AUTO_PRESENTATION, colores_lineas: { ...AUTO_PRESENTATION.colores_lineas } });
    onEnsembleVariant("lenta");
  };

  const activeCount = countPresentationChanges(value, scene, ensembleVariant);
  const statusLabel = activeCount === 0
    ? t("cy_pres_automatic")
    : activeCount === 1
      ? t("cy_pres_active_count_one")
      : t("cy_pres_active_count_many", { count: activeCount });

  const color = (
    key: string,
    label: string,
    current: string | null,
    fallback: string,
    next: (value: string | null) => void,
  ) => (
    <fieldset key={key} className="min-w-0 space-y-2 border border-[var(--border)] bg-[var(--bg-secondary)] p-3">
      <legend className="px-1 text-xs font-medium text-[var(--text)]">{label}</legend>
      <div className="flex flex-wrap items-center gap-2.5">
        <label htmlFor={`${uid}-${key}`} className="sr-only">{label}</label>
        <input
          type="color"
          id={`${uid}-${key}`}
          value={current ?? fallback}
          disabled={disabled || current === null}
          onChange={e => next(e.target.value.toUpperCase())}
          className="h-9 w-11 cursor-pointer rounded border border-[var(--text-dim)] bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-default disabled:opacity-40"
        />
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
          <input
            type="checkbox"
            checked={current === null}
            onChange={e => next(e.target.checked ? null : fallback)}
            disabled={disabled}
            className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
          />
          {t("cy_pres_automatic")}
        </label>
        {current && <span className="font-mono text-xs text-[var(--text-secondary)]">{current}</span>}
      </div>
    </fieldset>
  );

  const activeSwatches = [
    value.color_receptor,
    value.color_residuos,
    value.colores_lineas.polar,
    value.colores_lineas.apolar,
  ].filter(Boolean) as string[];

  return (
    <>
      {/* Tarjeta resumen compacta en 03 / SALIDA: mantiene siempre accesible el botón de generar */}
      <div data-testid="molcy-presentation-summary" className="mt-5 border border-[var(--border)] bg-[var(--bg-card)] p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
            <SlidersHorizontal size={14} className="shrink-0 text-[var(--accent-strong)]" aria-hidden="true" />
            <span>{t("cy_pres_customize_presentation")}</span>
          </span>
          <span className={`border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] ${activeCount > 0 ? "border-[var(--accent-strong)] bg-[var(--bg-secondary)] text-[var(--accent-strong)]" : "border-[var(--border)] text-[var(--text-secondary)]"}`}>
            {statusLabel}
          </span>
        </div>

        {activeCount > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            {value.titulo?.trim() && <span className="max-w-full truncate font-medium text-[var(--text)]">{value.titulo}</span>}
            {value.receptor !== "automatico" && (
              <span className="border border-[var(--border)] bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[10px]">
                {t(value.receptor === "visible" ? "cy_pres_show_receptor" : "cy_pres_hide_receptor")}
              </span>
            )}
            {!value.etiquetas && (
              <span className="border border-[var(--border)] bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[10px]">
                {t("cy_preview_chip_labels_off")}
              </span>
            )}
            {!value.contactos && (
              <span className="border border-[var(--border)] bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[10px]">
                {t("cy_preview_chip_contacts_off")}
              </span>
            )}
            {activeSwatches.map((hex, i) => (
              <span key={`${hex}-${i}`} className="inline-flex items-center gap-1 font-mono text-[10px]">
                <span className="inline-block h-2.5 w-2.5 rounded-full border border-[var(--border-light)]" style={{ backgroundColor: hex }} aria-hidden="true" />
                {hex}
              </span>
            ))}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            ref={triggerRef}
            type="button"
            data-testid="molcy-presentation-trigger"
            disabled={disabled}
            onClick={() => setOpen(true)}
            className="inline-flex min-h-10 flex-1 cursor-pointer items-center justify-center gap-2 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            <span>{t("cy_pres_edit_button")}</span>
          </button>
          {activeCount > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={reset}
              title={t("cy_pres_restore_automatic")}
              aria-label={t("cy_pres_restore_automatic")}
              className="inline-flex min-h-10 cursor-pointer items-center justify-center border border-[var(--border)] px-2.5 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-light)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:opacity-50"
            >
              <RotateCcw size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Modal centrado con controles a la izquierda y esquema previo en vivo a la derecha */}
      {open && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-[1px]" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            ref={surfaceRef}
            data-testid="molcy-presentation-surface"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${uid}-dialog-title`}
            className="relative z-10 flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden border border-[var(--border-light)] bg-[var(--bg)] shadow-2xl"
          >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--bg-card)] px-5 py-4">
              <div className="flex items-center gap-2.5">
                <SlidersHorizontal size={16} className="text-[var(--accent-strong)]" aria-hidden="true" />
                <h2 id={`${uid}-dialog-title`} className="font-display text-lg font-bold text-[var(--text)]">
                  {t("cy_pres_customize_presentation")}
                </h2>
                <span className="border border-[var(--border)] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  {statusLabel}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t("cy_pres_close_dialog")}
                className="grid h-9 w-9 cursor-pointer place-items-center border border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--border-light)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="grid min-h-0 flex-1 gap-6 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(270px,0.85fr)]">
              <div className="min-w-0">
                <p className="mb-4 text-xs leading-5 text-[var(--text-secondary)]">
                  {t("cy_pres_visual_changes_are_saved_with_this_job_the_scientifi")}
                </p>
                <fieldset disabled={disabled} className="min-w-0 space-y-4 disabled:opacity-60">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid gap-1.5 text-xs font-medium text-[var(--text)]">
                      {t("cy_pres_display_title")}
                      <input
                        type="text"
                        maxLength={80}
                        value={value.titulo ?? ""}
                        onChange={e => update("titulo", e.target.value || null)}
                        placeholder={t("cy_pres_automatic_scientific_name")}
                        className="min-h-10 min-w-0 border border-[var(--text-dim)] bg-[var(--bg)] px-3 text-sm text-[var(--text)] placeholder:text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                      />
                    </label>
                    <label className="grid gap-1.5 text-xs font-medium text-[var(--text)]">
                      {t("cy_pres_receptor")}
                      <select
                        value={value.receptor}
                        onChange={e => update("receptor", e.target.value as MolcyPresentacion["receptor"])}
                        className="min-h-10 min-w-0 border border-[var(--text-dim)] bg-[var(--bg)] px-3 text-sm text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                      >
                        <option value="automatico">{t("cy_pres_automatic_visibility")}</option>
                        <option value="visible">{t("cy_pres_show_receptor")}</option>
                        <option value="oculto">{t("cy_pres_hide_receptor")}</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {color("receptor", t("cy_pres_receptor_color"), value.color_receptor, "#64748B", next => update("color_receptor", next))}
                    {color("residuos", t("cy_pres_highlighted_residue_color"), value.color_residuos, "#A78BFA", next => update("color_residuos", next))}
                    {color("polar", t("cy_pres_polar_interaction_lines"), value.colores_lineas.polar, "#38BDF8", next => update("colores_lineas", { ...value.colores_lineas, polar: next }))}
                    {color("apolar", t("cy_pres_apolar_interaction_lines"), value.colores_lineas.apolar, "#F59E0B", next => update("colores_lineas", { ...value.colores_lineas, apolar: next }))}
                  </div>

                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    {(["etiquetas", "contactos", "muestra_anterior"] as const).map(key => key === "muestra_anterior" && scene !== "busqueda" ? null : (
                      <label key={key} className="flex min-h-9 cursor-pointer items-center gap-2 text-xs text-[var(--text)]">
                        <input
                          type="checkbox"
                          checked={value[key]}
                          onChange={e => update(key, e.target.checked)}
                          className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                        />
                        {key === "etiquetas" ? t("cy_pres_show_labels") : key === "contactos" ? t("cy_pres_show_contacts") : t("cy_pres_show_previous_sample")}
                      </label>
                    ))}
                  </div>
                </fieldset>

                {scene === "ensamble" && (
                  <fieldset disabled={disabled} className="mt-4 border-t border-[var(--border)] pt-4 disabled:opacity-60">
                    <legend className="text-xs font-semibold text-[var(--text)]">
                      {t(mode === "foto" ? "cy_pres_ensemble_photo_variant" : "cy_pres_ensemble_motion_trial")}
                    </legend>
                    <div className="mt-2 grid gap-2">
                      {(["lenta", "detallada", "referencia"] as const).map((item, index) => (
                        <label key={item} className="flex min-h-10 cursor-pointer items-center gap-2.5 border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2 text-xs text-[var(--text)]">
                          <input
                            type="radio"
                            name={`${uid}-ensemble`}
                            checked={ensembleVariant === item}
                            onChange={() => onEnsembleVariant(item)}
                            className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                          />
                          <span>{index === 0 ? t("cy_pres_1_uniform_continuous_motion") : index === 1 ? t("cy_pres_2_torsion_emphasis") : t("cy_pres_reference_previous_recorded_scene")}</span>
                        </label>
                      ))}
                    </div>
                    <p className="mt-2.5 text-xs leading-5 text-[var(--text-secondary)]">
                      {t(mode === "foto" ? "cy_pres_ensemble_photo_note" : "cy_pres_both_trials_combine_internal_torsions_and_spatial_or")}
                    </p>
                  </fieldset>
                )}
              </div>

              {previewMeta && (
                <div className="flex flex-col items-center justify-center border border-[var(--border)] bg-[var(--bg-alt)] p-4">
                  <ConceptualPreview
                    sceneNumber={previewMeta.sceneNumber}
                    format={previewMeta.format}
                    presentacion={value}
                    sourceName={previewMeta.sourceName}
                    playbackLabel={previewMeta.playbackLabel}
                  />
                </div>
              )}
            </div>

            <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border)] bg-[var(--bg-card)] px-5 py-3.5">
              <button
                type="button"
                disabled={disabled}
                onClick={reset}
                className="min-h-10 cursor-pointer border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3.5 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] disabled:opacity-50"
              >
                {t("cy_pres_restore_automatic")}
              </button>
              <button
                type="button"
                data-testid="molcy-presentation-close"
                onClick={() => setOpen(false)}
                className="button-primary min-h-10 cursor-pointer px-5 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
              >
                {t("cy_pres_done")}
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}

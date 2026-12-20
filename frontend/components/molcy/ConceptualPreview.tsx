"use client";
/* Hallmark · pre-emit critique: P5 H4 E4 S5 R5 V4 */
import { Aperture } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import type { MolcyPresentacion } from "@/lib/molcy";

export type ConceptualFormat = "vertical" | "horizontal" | "previsualizacion";

interface ConceptualPreviewProps {
  sceneNumber: string;
  format: ConceptualFormat;
  presentacion: MolcyPresentacion;
  sourceName?: string | null;
  playbackLabel: string;
}

/**
 * Esquema previo de encuadre y estilo de Molcy (CY-10).
 * Refleja título, visibilidad del receptor, etiquetas, contactos y colores
 * configurados antes de lanzar Blender, declarando siempre que no es un
 * fotograma renderizado.
 */
export function ConceptualPreview({
  sceneNumber,
  format,
  presentacion,
  sourceName,
  playbackLabel,
}: ConceptualPreviewProps) {
  const { t } = useLanguage();
  const aspectLabel = format === "vertical" ? "9:16" : format === "previsualizacion" ? "1:1" : "16:9";
  const frameClass = format === "vertical"
    ? "aspect-[9/16] max-w-[300px]"
    : format === "previsualizacion"
      ? "aspect-square max-w-[400px]"
      : "aspect-video max-w-[520px]";
  const ringSize = format === "horizontal" ? "size-24 sm:size-28" : "size-36 sm:size-40";
  const displayTitle = presentacion.titulo?.trim() || sourceName || null;
  const receptorHidden = presentacion.receptor === "oculto";
  const receptorStatus = presentacion.receptor === "visible"
    ? t("cy_pres_show_receptor")
    : presentacion.receptor === "oculto"
      ? t("cy_pres_hide_receptor")
      : t("cy_pres_automatic_visibility");

  const swatches: { key: string; label: string; color: string | null }[] = [
    { key: "receptor", label: t("cy_preview_sw_receptor"), color: presentacion.color_receptor },
    { key: "residuos", label: t("cy_preview_sw_residues"), color: presentacion.color_residuos },
    { key: "polar", label: t("cy_preview_sw_polar"), color: presentacion.colores_lineas.polar },
    { key: "apolar", label: t("cy_preview_sw_apolar"), color: presentacion.colores_lineas.apolar },
  ];

  return (
    <div
      data-testid="molcy-conceptual-preview"
      className={`relative flex max-h-[520px] w-full flex-col overflow-hidden border border-[var(--border-light)] bg-[var(--bg-secondary)] transition-[aspect-ratio] duration-300 ${frameClass}`}
    >
      <div
        className="absolute inset-0 opacity-50"
        style={{ backgroundImage: "radial-gradient(var(--border-light) 0.7px, transparent 0.7px)", backgroundSize: "22px 22px" }}
      />

      {/* Cabecera de proporción y título visual */}
      <div className="relative z-10 flex items-start justify-between gap-2 px-4 pt-3 font-mono text-[10px] uppercase tracking-[0.13em] text-[var(--text-secondary)]">
        <span>Molcy / {sceneNumber}</span>
        <span>{aspectLabel}</span>
      </div>
      {displayTitle && (
        <p
          data-testid="molcy-preview-title"
          className="relative z-10 truncate px-4 pt-1 text-center font-display text-sm font-bold text-[var(--text)]"
          title={displayTitle}
        >
          {displayTitle}
        </p>
      )}

      {/* Esquema central reactivo a visibilidad del receptor, contactos y colores */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-4 py-2">
        <div
          className={`relative flex max-w-full items-center justify-center rounded-full border-2 transition-all ${ringSize} ${receptorHidden ? "border-dashed opacity-35" : "border-solid"}`}
          style={{ borderColor: presentacion.color_receptor ?? "var(--border-light)" }}
          aria-hidden="true"
        >
          <div
            className="absolute inset-3.5 rounded-full border-2 border-dashed transition-colors"
            style={{ borderColor: presentacion.color_residuos ?? "var(--border-light)" }}
          />
          <div
            className={`absolute inset-7 rounded-full border-2 transition-opacity ${presentacion.contactos ? "opacity-90" : "opacity-15"}`}
            style={{
              borderTopColor: presentacion.colores_lineas.polar ?? "var(--accent-strong)",
              borderRightColor: presentacion.colores_lineas.polar ?? "var(--accent-strong)",
              borderBottomColor: presentacion.colores_lineas.apolar ?? "var(--accent)",
              borderLeftColor: presentacion.colores_lineas.apolar ?? "var(--accent)",
            }}
          />
          <Aperture size={format === "horizontal" ? 24 : 30} strokeWidth={1.25} className="text-[var(--accent-strong)]" />
        </div>

        <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px] font-medium">
          <span
            data-testid="molcy-preview-receptor-state"
            className="border border-[var(--border-light)] bg-[var(--bg-card)] px-2 py-0.5 text-[var(--text)]"
          >
            {receptorStatus}
          </span>
          <span className="border border-[var(--border)] bg-[var(--bg-card)] px-2 py-0.5 text-[var(--text-secondary)]">
            {t(presentacion.etiquetas ? "cy_preview_chip_labels_on" : "cy_preview_chip_labels_off")}
          </span>
          <span className="border border-[var(--border)] bg-[var(--bg-card)] px-2 py-0.5 text-[var(--text-secondary)]">
            {t(presentacion.contactos ? "cy_preview_chip_contacts_on" : "cy_preview_chip_contacts_off")}
          </span>
        </div>
      </div>

      {/* Pie con muestras de color activas + aviso honesto */}
      <div className="relative z-10 border-t border-[var(--border)] bg-[var(--bg-card)] px-3.5 py-2.5">
        <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          {swatches.map((sw) => (
            <span key={sw.key} className="inline-flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
              <span
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-light)]"
                style={{ backgroundColor: sw.color ?? "transparent" }}
                aria-hidden="true"
              />
              <span>{sw.label}:</span>
              <span className="font-mono text-[var(--text)]">{sw.color ?? t("cy_pres_automatic")}</span>
            </span>
          ))}
        </div>
        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--accent-strong)]">{playbackLabel}</p>
        <p className="mt-0.5 text-[11px] leading-4 text-[var(--text-secondary)]">{t("cy_preview_conceptual_note")}</p>
      </div>
    </div>
  );
}

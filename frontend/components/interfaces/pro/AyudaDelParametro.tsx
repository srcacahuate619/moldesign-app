"use client";

import React, { useId, useRef } from "react";
import { useModalFocus } from "@/hooks/useModalFocus";
import { ArrowUpRight, X } from "lucide-react";

import { useLanguage } from "../../../context/LanguageContext";
import { ExternalLink } from "../../ui/ExternalLink";

/**
 * Ayuda de un parámetro: el texto que antes ocupaba sitio permanente en el diálogo de
 * «Parámetros de la evaluación» y que ahora se abre con un «?» (decisión del propietario,
 * 2026-10-07). Lo que cambia es dónde se lee, no lo que dice: los párrafos son las mismas
 * claves de traducción de siempre.
 */
export interface TemaDeAyuda {
  /** Nombre del parámetro: titula el diálogo y nombra el botón para los lectores de pantalla. */
  titulo: string;
  /** Párrafos en orden. Llegan ya traducidos. */
  parrafos: readonly string[];
  /** Enlace externo opcional al pie de la ayuda. */
  enlace?: {
    texto: string;
    href: string;
  };
}

// El signo no se traduce. No se usa `auto_5bab61eb5317`, que vale «?» en español pero en inglés
// quedó con una letra de canción (traducción automática); sólo lo pintaba `DockingEnginePanel`
// (retirado en 1.0.4: nadie lo montaba).
const SIGNO_DE_AYUDA = "?";

export function BotonAyuda({
  tema,
  onAbrir,
}: {
  tema: TemaDeAyuda;
  onAbrir: (tema: TemaDeAyuda, origen: HTMLElement) => void;
}) {
  const { t } = useLanguage();
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={t("op_ayuda_sobre", { tema: tema.titulo })}
      onClick={(event) => onAbrir(tema, event.currentTarget)}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-raised)] font-mono text-xs font-bold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-strong)] hover:text-[var(--text)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
    >
      <span aria-hidden="true">{SIGNO_DE_AYUDA}</span>
    </button>
  );
}

/**
 * Se pinta por encima del diálogo de parámetros (`z-50`). Escape y el fondo lo cierran a
 * ÉL y no al diálogo de debajo; al cerrar, el foco vuelve al «?» que lo abrió.
 */
export function DialogoDeAyuda({
  tema,
  origen,
  onCerrar,
}: {
  tema: TemaDeAyuda;
  origen: HTMLElement | null;
  onCerrar: () => void;
}) {
  const { t } = useLanguage();
  const idTitulo = useId();
  const botonCerrar = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef(origen);
  useModalFocus(panel, { onClose: onCerrar, initialFocus: botonCerrar, opener });

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="presentation">
      <div className="absolute inset-0 bg-black/70" onClick={onCerrar} />
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={idTitulo}
        className="relative w-full max-w-lg max-h-[80vh] overflow-y-auto rounded-2xl border border-[var(--border-light)] bg-[var(--surface-panel)] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id={idTitulo} className="text-base font-bold font-mono uppercase tracking-wider text-[var(--text)]">
            {tema.titulo}
          </h2>
          <button
            ref={botonCerrar}
            type="button"
            onClick={onCerrar}
            aria-label={t("op_ayuda_cerrar")}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-1.5 text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-strong)] hover:text-[var(--text)] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
        <div className="mt-3 space-y-3">
          {tema.parrafos.map((parrafo, i) => (
            <p key={i} className="text-sm font-mono leading-relaxed text-[var(--text-secondary)]">
              {parrafo}
            </p>
          ))}
        </div>
        {tema.enlace && (
          <div className="mt-4 border-t border-zinc-800/80 pt-3">
            <ExternalLink
              href={tema.enlace.href}
              className="inline-flex items-center gap-1.5 font-mono text-sm font-bold text-[var(--accent-strong)] underline decoration-current/50 underline-offset-4 transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
            >
              {tema.enlace.texto}
              <ArrowUpRight size={14} aria-hidden="true" />
            </ExternalLink>
          </div>
        )}
      </div>
    </div>
  );
}

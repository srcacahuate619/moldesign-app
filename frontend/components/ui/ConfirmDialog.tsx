"use client";

// =====================================================================
// ConfirmDialog — confirmación accesible para acciones destructivas
// =====================================================================
//
// Reemplaza a `window.confirm` (bloqueante, no traducible, fuera del foco
// accesible de la aplicación). Usa `useModalFocus`: confina el teclado al
// diálogo, cierra con Escape, restaura el foco al disparador y bloquea el
// scroll de fondo. El foco inicial es «Cancelar» por defecto, de modo que
// pulsar Enter sin querer no ejecuta una acción destructiva.
//
// Todo texto visible llega por props (claves ya traducidas por quien monta el
// diálogo). Este componente no escribe cadenas fijas en JSX.

import { useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { useModalFocus } from "@/hooks/useModalFocus";

export interface ConfirmDialogProps {
  readonly open: boolean;
  /** Título accesible del diálogo (aria-labelledby). */
  readonly title: string;
  /** Descripción visible y anunciada (aria-describedby). */
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  /** `true` pinta el botón de confirmar como destructivo. */
  readonly danger?: boolean;
  /** Foco inicial; por defecto «Cancelar» para no confirmar por accidente. */
  readonly initialFocus?: "cancel" | "confirm";
  /** Impide cerrar mientras la acción está en curso. */
  readonly busy?: boolean;
  /** Elemento que abrió el diálogo (para devolverle el foco). */
  readonly opener?: RefObject<HTMLElement | null>;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  danger = false,
  initialFocus = "cancel",
  busy = false,
  opener,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useModalFocus(panelRef, {
    open,
    onClose: onCancel,
    canClose: !busy,
    initialFocus: initialFocus === "confirm" ? confirmRef : cancelRef,
    opener,
  });

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-[230] flex items-center justify-center p-4" role="presentation">
      <div
        className="absolute inset-0 bg-black/75 backdrop-blur-sm"
        aria-hidden="true"
        onClick={() => { if (!busy) onCancel(); }}
      />
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="relative z-10 w-full max-w-[440px] rounded-2xl border border-white/10 bg-[#0d0e12] p-5 shadow-2xl outline-none"
      >
        <div className="flex items-start gap-3">
          {danger && (
            <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-rose-500/25 bg-rose-500/10 text-rose-300">
              <AlertTriangle size={16} aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-sm font-bold text-zinc-100">{title}</h2>
            <div id={descriptionId} className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-zinc-300">
              {description}
            </div>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-10 rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-semibold text-zinc-200 transition-colors hover:border-white/20 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`min-h-10 rounded-lg border px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${
              danger
                ? "border-rose-500/40 bg-rose-600/85 text-white hover:bg-rose-500 focus-visible:outline-rose-300"
                : "border-purple-500/40 bg-purple-600 text-white hover:bg-purple-500 focus-visible:outline-purple-300"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default ConfirmDialog;

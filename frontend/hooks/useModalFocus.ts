import { useLayoutEffect, useRef, type RefObject } from "react";
import { useKeepAliveActive } from "@/context/KeepAliveContext";
import { useScrollLock } from "./useScrollLock";

const selector = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, iframe, [contenteditable="true"], [tabindex]';
const stack: HTMLElement[] = [];

function tabStops(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter((item) => {
    return item.tabIndex >= 0 && !item.matches(":disabled, [data-modal-focus-end]") &&
      !item.closest('[hidden], [inert], [aria-hidden="true"]') &&
      item.checkVisibility?.({ visibilityProperty: true }) !== false;
  });
}

interface ModalFocusOptions {
  open?: boolean;
  onClose: () => void;
  canClose?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  opener?: RefObject<HTMLElement | null>;
}

/** Confinar el teclado al diálogo superior, incluso cuando se monta en un portal. */
export function useModalFocus(
  panelRef: RefObject<HTMLElement | null>,
  { open = true, onClose, canClose = true, initialFocus, opener }: ModalFocusOptions,
) {
  const active = useKeepAliveActive() && open;
  useScrollLock(active);

  // El ciclo de vida del foco sigue a la apertura, no a los cambios en los callbacks.
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = () => { if (canClose) onClose(); };
  }, [onClose, canClose]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!active || !panel) return;
    const previous = opener?.current ?? document.activeElement;
    stack.push(panel);
    const focusFirst = () => (tabStops(panel)[0] ?? panel).focus({ preventScroll: true });
    if (initialFocus?.current) initialFocus.current.focus({ preventScroll: true });
    else if (!panel.contains(document.activeElement)) focusFirst();

    function isTop(target: EventTarget | null) {
      if (stack.at(-1) !== panel) return false;
      // El navegador mueve el foco al diálogo nativo y le entrega su evento cancel.
      const native = target instanceof Element ? target.closest("dialog") : null;
      return !native || native.contains(panel);
    }

    function onFocus(event: FocusEvent) {
      if (!isTop(event.target) || !panel || panel.contains(event.target as Node)) return;
      focusFirst();
    }

    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || !isTop(event.target)) return;
      // Un control puede reservar Escape mientras tiene una interacción abierta.
      const consumer = event.target instanceof Element && event.target.closest("[data-consumes-escape]");
      if (consumer && panel?.contains(consumer)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) close.current();
    }

    function onTab(event: KeyboardEvent) {
      if (event.key !== "Tab" || event.defaultPrevented || !isTop(event.target) || !panel) return;
      const items = tabStops(panel);
      const first = items[0] ?? panel;
      const last = items.at(-1) ?? panel;
      const current = document.activeElement;
      if (!items.some((item) => item === current) || current === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      }
    }

    // Ketcher intercepta Escape en document incluso fuera del editor.
    window.addEventListener("keydown", onEscape, true);
    window.addEventListener("keydown", onTab, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      const wasTop = stack.at(-1) === panel;
      stack.splice(stack.lastIndexOf(panel), 1);
      window.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("keydown", onTab, true);
      document.removeEventListener("focusin", onFocus);
      if (wasTop && previous instanceof HTMLElement && previous.isConnected) {
        const restaurar = () => {
          if (previous.isConnected) previous.focus({ preventScroll: true });
        };
        restaurar();
        // React restaura el foco al elemento que lo tenía antes del commit
        // (restoreSelection) cuando el panel sigue montado durante una salida
        // animada; se corrige en el microtask siguiente si el foco volvió al
        // panel o se perdió en <body>.
        queueMicrotask(() => {
          const actual = document.activeElement;
          if (actual !== previous && (panel.contains(actual) || actual === document.body)) {
            restaurar();
          }
        });
      }
    };
  }, [panelRef, active, initialFocus, opener]);
}

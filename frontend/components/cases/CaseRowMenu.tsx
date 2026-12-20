"use client";

// =====================================================================
// CaseRowMenu — el «⋮» de cada caso del panel
// =====================================================================
//
// Reúne las acciones de un caso en un menú en vez de una fila de iconos: con
// carpeta, archivar, eliminar, fijar y renombrar, los iconos ya no cabían junto
// al nombre en 272 px (propietario, 2026-12-02).
//
// Se pinta en un portal con posición fija: dentro de la lista, que tiene su
// propio scroll, el menú de los últimos casos quedaba recortado. Por eso
// también se cierra si la lista se desplaza, en vez de quedarse flotando lejos
// de su fila.
//
// Teclado: Enter/Espacio abren y llevan el foco a la primera opción; flechas,
// Inicio y Fin recorren; Escape cierra y devuelve el foco al «⋮».

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { EllipsisVertical } from "lucide-react";

export interface CaseRowMenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onSelect: () => void;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** Por qué está desactivada: se enseña como `title` y se anuncia. */
  readonly disabledReason?: string;
}

export interface CaseRowMenuProps {
  /** Etiqueta accesible del «⋮», con el nombre del caso. */
  readonly label: string;
  readonly items: readonly CaseRowMenuItem[];
}

const ANCHO_MENU = 216;

const opcionesDe = (menu: HTMLElement | null) =>
  Array.from(menu?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not([disabled])") ?? []);
const MARGEN = 8;

export function CaseRowMenu({ label, items }: CaseRowMenuProps) {
  const [abierto, setAbierto] = useState(false);
  const [posicion, setPosicion] = useState<{ top: number; left: number } | null>(null);
  const menuId = useId();
  const botonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const cerrar = useCallback((devolverFoco: boolean) => {
    setAbierto(false);
    if (devolverFoco) botonRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!abierto) {
      setPosicion(null);
      return;
    }
    const boton = botonRef.current?.getBoundingClientRect();
    const alto = menuRef.current?.getBoundingClientRect().height ?? 0;
    if (!boton) return;
    const anchoVista = document.documentElement.clientWidth || window.innerWidth;
    const altoVista = document.documentElement.clientHeight || window.innerHeight;
    const left = Math.max(MARGEN, Math.min(boton.right - ANCHO_MENU, anchoVista - ANCHO_MENU - MARGEN));
    const debajo = boton.bottom + 4;
    const top = debajo + alto > altoVista - MARGEN && boton.top - alto - 4 >= MARGEN ? boton.top - alto - 4 : debajo;
    setPosicion({ top, left });
    opcionesDe(menuRef.current)[0]?.focus();
  }, [abierto]);

  useEffect(() => {
    if (!abierto) return;
    const fuera = (evento: MouseEvent) => {
      const destino = evento.target as Node;
      if (menuRef.current?.contains(destino) || botonRef.current?.contains(destino)) return;
      cerrar(false);
    };
    const alDesplazar = (evento: Event) => {
      if (menuRef.current?.contains(evento.target as Node)) return;
      cerrar(false);
    };
    const alRedimensionar = () => cerrar(false);
    document.addEventListener("mousedown", fuera);
    document.addEventListener("scroll", alDesplazar, true);
    window.addEventListener("resize", alRedimensionar);
    return () => {
      document.removeEventListener("mousedown", fuera);
      document.removeEventListener("scroll", alDesplazar, true);
      window.removeEventListener("resize", alRedimensionar);
    };
  }, [abierto, cerrar]);

  const teclaEnMenu = (evento: React.KeyboardEvent<HTMLDivElement>) => {
    const lista = opcionesDe(menuRef.current);
    const actual = lista.indexOf(document.activeElement as HTMLButtonElement);
    let siguiente: number | null = null;
    if (evento.key === "ArrowDown") siguiente = (actual + 1) % lista.length;
    else if (evento.key === "ArrowUp") siguiente = (actual - 1 + lista.length) % lista.length;
    else if (evento.key === "Home") siguiente = 0;
    else if (evento.key === "End") siguiente = lista.length - 1;
    else if (evento.key === "Escape") {
      evento.preventDefault();
      cerrar(true);
      return;
    } else if (evento.key === "Tab") {
      cerrar(false);
      return;
    }
    if (siguiente === null || lista.length === 0) return;
    evento.preventDefault();
    lista[siguiente]?.focus();
  };

  return (
    <>
      <button
        ref={botonRef}
        type="button"
        onClick={() => setAbierto((valor) => !valor)}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-controls={abierto ? menuId : undefined}
        className="rounded p-1 text-zinc-500 transition-colors hover:text-zinc-200 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
      >
        <EllipsisVertical className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {abierto && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={teclaEnMenu}
          style={{ top: posicion?.top ?? 0, left: posicion?.left ?? 0, width: ANCHO_MENU, visibility: posicion ? "visible" : "hidden" }}
          className="fixed z-[120] rounded-lg border border-surface-700 bg-surface-900 p-1 shadow-xl"
        >
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.disabled ? item.disabledReason : undefined}
              onClick={() => {
                cerrar(false);
                item.onSelect();
              }}
              className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 disabled:cursor-not-allowed disabled:opacity-50 ${
                item.danger
                  ? "text-[var(--status-error-text)] hover:bg-red-500/10 focus-visible:bg-red-500/10"
                  : "text-zinc-200 hover:bg-surface-800 focus-visible:bg-surface-800"
              }`}
            >
              <span className="grid h-4 w-4 shrink-0 place-items-center" aria-hidden="true">{item.icon}</span>
              <span className="min-w-0 truncate">{item.label}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

export default CaseRowMenu;

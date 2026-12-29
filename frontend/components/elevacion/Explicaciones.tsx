"use client";

/**
 * La explicación de cada recuadro del visor 2.5D: qué es, para qué sirve y con qué tecla se usa.
 *
 * Una sola tarjeta para todos los botones, pintada en la caja del editor y no dentro de cada
 * barra: las barras recortan lo que se sale de ellas, como las de Ketcher. Tarda un momento
 * en salir la primera vez; al pasar de un botón al de al lado cambia sin esperar.
 */

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

export interface Explicacion {
  titulo: string;
  detalle: string;
  /** Tecla o gesto, si lo hay. */
  atajo?: string;
}

/** Hacia dónde sale la tarjeta desde el botón. */
export type LadoDeExplicacion = "derecha" | "izquierda" | "abajo" | "arriba";

interface Servicio {
  id: string;
  mostrar: (boton: HTMLElement, explicacion: Explicacion, lado: LadoDeExplicacion) => void;
  ocultar: () => void;
}

const Contexto = createContext<Servicio | null>(null);
const PRIMERA_MS = 380;
/** Si se acaba de leer otra, la siguiente sale ya. */
const SEGUIDAS_MS = 500;
const AIRE = 8;

export function Explicaciones({ children }: { children: ReactNode }) {
  const id = useId();
  const [actual, setActual] = useState<{ boton: HTMLElement; explicacion: Explicacion; lado: LadoDeExplicacion } | null>(null);
  const espera = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ultima = useRef(-Infinity);
  const visible = useRef(false);
  const tarjeta = useRef<HTMLDivElement>(null);

  const mostrar = useCallback<Servicio["mostrar"]>((boton, explicacion, lado) => {
    clearTimeout(espera.current);
    const poner = () => { visible.current = true; setActual({ boton, explicacion, lado }); };
    if (visible.current || performance.now() - ultima.current < SEGUIDAS_MS) poner();
    else espera.current = setTimeout(poner, PRIMERA_MS);
  }, []);
  const ocultar = useCallback(() => {
    clearTimeout(espera.current);
    if (visible.current) ultima.current = performance.now();
    visible.current = false;
    setActual(null);
  }, []);
  useEffect(() => () => clearTimeout(espera.current), []);

  // Se coloca antes de pintarse, sin salirse de la caja del editor.
  useLayoutEffect(() => {
    const t = tarjeta.current, caja = t?.offsetParent;
    if (!actual || !t || !caja) return;
    const b = actual.boton.getBoundingClientRect(), c = caja.getBoundingClientRect();
    const w = t.offsetWidth, h = t.offsetHeight;
    const bx = b.left - c.left - caja.clientLeft, by = b.top - c.top - caja.clientTop;
    const centrado = { x: bx + b.width / 2 - w / 2, y: by + b.height / 2 - h / 2 };
    const sitio = {
      derecha: { x: bx + b.width + AIRE, y: centrado.y },
      izquierda: { x: bx - w - AIRE, y: centrado.y },
      abajo: { x: centrado.x, y: by + b.height + AIRE },
      arriba: { x: centrado.x, y: by - h - AIRE },
    }[actual.lado];
    const x = Math.max(4, Math.min(caja.clientWidth - w - 4, sitio.x)), y = Math.max(4, Math.min(caja.clientHeight - h - 4, sitio.y));
    t.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }, [actual]);

  const servicio = useMemo(() => ({ id, mostrar, ocultar }), [id, mostrar, ocultar]);
  return (
    <Contexto.Provider value={servicio}>
      {children}
      {actual && (
        <div
          ref={tarjeta}
          id={id}
          role="tooltip"
          className="pointer-events-none absolute left-0 top-0 z-30 w-max max-w-[236px] rounded-[4px] bg-white px-3 py-2 text-left shadow-[0_4px_16px_rgba(103,104,132,0.32)]"
          style={{ fontFamily: "Arial, Helvetica, sans-serif" }}
        >
          <p className="flex items-baseline justify-between gap-3 text-[13px] font-bold leading-[18px] text-[#333333]">
            {actual.explicacion.titulo}
            {actual.explicacion.atajo && <kbd className="shrink-0 font-sans text-[11px] font-normal text-[#6e7782]">{actual.explicacion.atajo}</kbd>}
          </p>
          <p className="text-[12px] leading-[17px] text-[#585858]">{actual.explicacion.detalle}</p>
        </div>
      )}
    </Contexto.Provider>
  );
}

/** Los gestos que un botón necesita para explicarse. Sin `Explicaciones` alrededor no hacen nada. */
export function useExplicacion(explicacion: Explicacion | undefined, lado: LadoDeExplicacion) {
  const servicio = useContext(Contexto);
  const ocultar = servicio?.ocultar;
  // Un botón que desaparece con el cursor encima no deja su tarjeta flotando.
  useEffect(() => () => ocultar?.(), [ocultar]);
  if (!servicio || !explicacion) return {};
  const mostrar = (e: { currentTarget: HTMLElement }) => servicio.mostrar(e.currentTarget, explicacion, lado);
  return {
    "aria-describedby": servicio.id,
    onMouseEnter: mostrar,
    onMouseLeave: ocultar,
    // Con el teclado también se lee; tras un clic, no: el foco ya estaba explicado.
    onFocus: (e: React.FocusEvent<HTMLElement>) => { if (e.currentTarget.matches(":focus-visible")) mostrar(e); },
    onBlur: ocultar,
    onPointerDown: ocultar,
  };
}

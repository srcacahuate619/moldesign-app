"use client";

/**
 * Los controles del visor 2.5D, con las medidas de los de Ketcher 3.18: botón de 28 px con
 * esquina de 4, icono de 24, gris `#333`, verde `#167782` para lo activo y la misma sombra.
 *
 * Los colores van fijos y no por tema: Ketcher es blanco en claro y en oscuro, y estos
 * botones viven dentro de su caja. Las clases son de Tailwind y no un módulo CSS: el visor se
 * carga con `next/dynamic`, y en el export de Tauri la hoja de un trozo dinámico puede no
 * llegar (ver la nota de `KetcherEditorInner`).
 */

import type { ReactNode } from "react";
import { useExplicacion, type Explicacion, type LadoDeExplicacion } from "./Explicaciones";

export const SOMBRA_KETCHER = "shadow-[0_2px_5px_rgba(103,104,132,0.15)]";
const FOCO = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#167782]";
const ACTIVO = "bg-[#167782] text-white hover:bg-[#188794]";
const REPOSO = "text-[#333333] hover:text-[#188794] active:bg-[#167782] active:text-white";

const TRAZOS = {
  // Arrastrar: un giro alrededor del eje, y la mano de desplazar.
  orbitar: <><ellipse cx="12" cy="12" rx="8.6" ry="3.5" /><path d="M12 3.8v16.4" strokeDasharray="1.6 2.6" /><path d="m17.4 16.9 1.2-2.6 2.6 1.2" /></>,
  mover: <><path d="M12 3.8v16.4M3.8 12h16.4" /><path d="m9.7 6 2.3-2.2L14.3 6M9.7 18l2.3 2.2 2.3-2.2M6 9.7 3.8 12 6 14.3M18 9.7l2.2 2.3-2.2 2.3" /></>,
  numeros: <><text x="3.4" y="17.2" fontSize="14" fontWeight="700" fill="currentColor" stroke="none" fontFamily="Arial, Helvetica, sans-serif">C</text><text x="14.2" y="11.4" fontSize="9.5" fontWeight="700" fill="currentColor" stroke="none" fontFamily="Arial, Helvetica, sans-serif">1</text></>,
  marcas: <><circle cx="12" cy="12" r="8" strokeDasharray="3.2 2.6" /><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" /></>,
  girar: <path d="M8.2 5.6v12.8L18.4 12 8.2 5.6Z" />,
  pausar: <path d="M8.5 5.8v12.4M15.5 5.8v12.4" strokeWidth="2.2" />,
  // El dibujo plano y, al revés, el dibujo que se levanta.
  plano: <><path d="M3.8 15.8 9 10.2h11.2L15 15.8H3.8Z" /><path d="M12 3.6v3.6m0 0-1.9-1.9M12 7.2l1.9-1.9" /></>,
  levantar: <><path d="M3.8 18.6 9 13h11.2L15 18.6H3.8Z" /><path d="M12 9.8V4.2m0 0-2.2 2.2M12 4.2l2.2 2.2" /></>,
  centrar: <><path d="M4.6 8.6v-4h4M15.4 4.6h4v4M19.4 15.4v4h-4M8.6 19.4h-4v-4" /><circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none" /></>,
  acercar: <path d="M12 6v12M6 12h12" />,
  alejar: <path d="M6 12h12" />,
  informacion: <><circle cx="12" cy="12" r="8.2" /><path d="M12 11.2v5" /><circle cx="12" cy="8.1" r="1.05" fill="currentColor" stroke="none" /></>,
  // Cubo isométrico con vértices marcados: el botón que entra y sale del visor.
  cubo: (
    <>
      <path d="M12 2.8 4.5 7.1v8.6L12 20l7.5-4.3V7.1L12 2.8Z" />
      <path d="M4.5 7.1 12 11.4l7.5-4.3" />
      <path d="M12 11.4V20" />
      <circle cx="12" cy="2.8" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="15.7" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="19.5" cy="15.7" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
} as const;

export type NombreDeIcono = keyof typeof TRAZOS;

export function IconoDeKetcher({ nombre, lado = 24 }: { nombre: NombreDeIcono; lado?: number }) {
  return (
    <svg width={lado} height={lado} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {TRAZOS[nombre]}
    </svg>
  );
}

type PropsDeBoton = {
  icono: NombreDeIcono;
  explicacion: Explicacion;
  lado: LadoDeExplicacion;
  onClick: () => void;
  /** Definido, el botón es un conmutador. */
  pulsado?: boolean;
  disabled?: boolean;
};

/** Botón de icono. Apagado se sigue explicando: por eso `aria-disabled`, y no `disabled`, que calla al ratón. */
export function BotonDeBarra({ icono, explicacion, lado, onClick, pulsado, disabled }: PropsDeBoton) {
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      aria-disabled={disabled || undefined}
      aria-label={explicacion.titulo}
      aria-pressed={pulsado}
      className={`flex size-7 shrink-0 items-center justify-center rounded-[4px] transition-colors ${FOCO} ${disabled ? "cursor-not-allowed text-[#333333] opacity-40" : `cursor-pointer ${pulsado ? ACTIVO : REPOSO}`}`}
      {...useExplicacion(explicacion, lado)}
    >
      <IconoDeKetcher nombre={icono} />
    </button>
  );
}

export function BotonDeTexto({ children, pulsado, onClick, explicacion }: { children: ReactNode; pulsado: boolean; onClick: () => void; explicacion: Explicacion }) {
  return (
    <button
      type="button"
      aria-pressed={pulsado}
      onClick={onClick}
      className={`h-7 shrink-0 cursor-pointer whitespace-nowrap rounded-[4px] px-2.5 text-[13px] leading-none transition-colors ${FOCO} ${pulsado ? ACTIVO : REPOSO}`}
      {...useExplicacion(explicacion, "abajo")}
    >
      {children}
    </button>
  );
}

/** Una letra de elemento, como las de la barra derecha de Ketcher. */
export function BotonDeElemento({ simbolo, color, pulsado, explicacion, onMirar, onClick }: {
  simbolo: string;
  color: string;
  pulsado: boolean;
  explicacion: Explicacion;
  onMirar: (mirando: boolean) => void;
  onClick: () => void;
}) {
  return (
    // La envoltura anuncia la mirada; el botón, su explicación: son dos cosas que ocurren con el mismo gesto.
    <span onMouseEnter={() => onMirar(true)} onMouseLeave={() => onMirar(false)} onFocus={() => onMirar(true)} onBlur={() => onMirar(false)}>
      <button
        type="button"
        aria-pressed={pulsado}
        aria-label={explicacion.titulo}
        onClick={onClick}
        className={`flex size-7 cursor-pointer items-center justify-center rounded-[4px] text-[14px] font-semibold leading-none transition-colors ${FOCO} ${pulsado ? ACTIVO : "hover:bg-[#eff2f5]"}`}
        style={pulsado ? undefined : { color }}
        {...useExplicacion(explicacion, "izquierda")}
      >
        {simbolo}
      </button>
    </span>
  );
}

/** Una tarjeta de botones de las barras laterales: 36 px, con 2 de margen y 4 entre botones, como la de Ketcher. */
export function GrupoDeBarra({ etiqueta, children }: { etiqueta: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={etiqueta} className={`flex w-9 shrink-0 flex-col items-center gap-1 rounded-[4px] bg-white py-1 ${SOMBRA_KETCHER}`}>
      {children}
    </div>
  );
}

/**
 * El botón que entra al visor y sale de él. Es el mismo, en el mismo sitio, en las dos vistas:
 * activo mientras se ve la molécula en 2.5D, como las herramientas de Ketcher.
 */
export function BotonDelVisor({ activo, top, right, onClick, explicacion, ...etiquetas }: {
  activo: boolean;
  top: number;
  right: number;
  onClick: () => void;
  explicacion: Explicacion;
  "aria-label": string;
}) {
  return (
    <div className="pointer-events-auto absolute z-10" style={{ top: `${top}px`, right: `${right}px` }}>
      <button
        type="button"
        onClick={onClick}
        aria-pressed={activo}
        className={`flex size-8 cursor-pointer items-center justify-center rounded-[4px] transition-colors ${SOMBRA_KETCHER} ${FOCO} ${activo ? ACTIVO : `bg-white ${REPOSO}`}`}
        {...etiquetas}
        {...useExplicacion(explicacion, "izquierda")}
      >
        <IconoDeKetcher nombre="cubo" lado={19} />
      </button>
    </div>
  );
}

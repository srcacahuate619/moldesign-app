"use client";

/**
 * Monta su contenido cuando está a punto de verse. Hasta entonces ocupa su sitio con una caja vacía.
 *
 * Para listas largas de piezas caras dentro de un panel con scroll: el catálogo de receptores son 381 tarjetas de ~50
 * nodos cada una, y montarlas todas para enseñar nueve costaba entre 1,6 y 2,6 s en WebKitGTK (19.504 nodos).
 * `content-visibility` no lo evitaba: ahorra el trazado de lo que no se ve, no crearlo ni calcularle el estilo.
 *
 * Lo montado se queda montado: desmontarlo al alejarse perdería el foco y los desplegables abiertos.
 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/** Más de una fila de tarjetas por delante: al llegar con el cursor, la rueda o el tabulador ya están ahí. */
const MARGEN = "900px 0px";

interface Vigia {
  readonly observador: IntersectionObserver;
  readonly avisos: Map<Element, () => void>;
}

/** Un solo observador por panel, no uno por pieza. */
const vigias = new WeakMap<Element, Vigia>();

function avisarAlAcercarse(panel: Element, pieza: Element, aviso: () => void): () => void {
  let vigia = vigias.get(panel);
  if (!vigia) {
    const avisos = new Map<Element, () => void>();
    const observador = new IntersectionObserver((entradas) => {
      for (const entrada of entradas) if (entrada.isIntersecting) avisos.get(entrada.target)?.();
    }, { root: panel, rootMargin: MARGEN });
    vigia = { observador, avisos };
    vigias.set(panel, vigia);
  }
  const { observador, avisos } = vigia;
  avisos.set(pieza, aviso);
  observador.observe(pieza);
  return () => {
    avisos.delete(pieza);
    observador.unobserve(pieza);
  };
}

export function MontajeDiferido({ panel, inmediato = false, alto, children }: {
  /** El contenedor con scroll. */
  panel: RefObject<Element | null>;
  /** Para lo que se ve al abrir: sin esto habría un fotograma vacío. */
  inmediato?: boolean;
  /** Alto que se reserva, en píxeles. Cuanto más se parezca al real, menos se mueve la barra de scroll. */
  alto: number;
  children: () => ReactNode;
}) {
  const hueco = useRef<HTMLDivElement>(null);
  // Sin observador no hay forma de saber cuándo llega: se monta todo, que es lento pero completo.
  const [montado, setMontado] = useState(() => inmediato || typeof IntersectionObserver === "undefined");
  if (inmediato && !montado) setMontado(true);

  useEffect(() => {
    if (montado || !panel.current || !hueco.current) return;
    return avisarAlAcercarse(panel.current, hueco.current, () => setMontado(true));
  }, [montado, panel]);

  return montado ? children() : <div ref={hueco} data-montaje-pendiente aria-hidden="true" style={{ minHeight: alto }} />;
}

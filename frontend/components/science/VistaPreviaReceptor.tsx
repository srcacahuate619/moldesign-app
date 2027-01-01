"use client";

/* eslint-disable @next/next/no-img-element -- Export estático: el póster no pasa por la optimización de Next Image. */

/**
 * La vista previa de un receptor del catálogo: en reposo, una imagen fija; al pasar el cursor por su tarjeta o al
 * llegar a ella con el teclado, el bucle de Molcy gira en sitio, como un GIF.
 *
 * Es el mismo gesto que la miniatura de Moldex (`MiniaturaElevable`), con otro motor: aquí no se calcula nada, el
 * bucle ya está renderizado (Blender, 3 s, 90 fotogramas) y se reproduce con un `<video muted loop>`. Reglas:
 *
 * - el `<video>` no existe hasta la primera activación: antes no se pide nada. Al salir se pausa y se desmonta, y
 *   queda el póster, que es su fotograma 1;
 * - suena uno a la vez: el que arranca para al anterior;
 * - con `prefers-reduced-motion: reduce` nunca se anima, y en pantallas táctiles tampoco (no hay cursor: el toque
 *   sigue eligiendo el receptor). El foco sólo cuenta si es de teclado (`:focus-visible`);
 * - si deja de verse (pestaña oculta, scroll, panel cerrado) se para;
 * - es decorativa (`aria-hidden`): el nombre y el PDB ya están en texto. El rótulo dice lo que enseña —el ligando
 *   del depósito o el receptor solo—, nunca una pose acoplada.
 *
 * Quién la activa: la tarjeta que la contiene, marcada con `data-previa-tarjeta`. Sin tarjeta, ella misma.
 */

import { Rotate3d } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { prefiereMenosMovimiento } from "@/lib/elevacion";
import type { PreviaDeReceptor } from "@/lib/previasDeReceptores";
import { bucleEnBlob, elReproductorAbreLaRuta } from "@/lib/videoDePrevia";

/** El fondo exacto de los renders de Molcy (medido en los bucles): sin él, el encuadre `contain` dejaría bandas. */
export const FONDO_DE_PREVIA = "#0b1119";

/** Para la vista previa que esté sonando. Una sola a la vez en toda la aplicación. */
let pararLaQueSuena: (() => void) | null = null;

function esFocoDeTeclado(objetivo: EventTarget | null): boolean {
  if (!(objetivo instanceof Element)) return false;
  try {
    return objetivo.matches(":focus-visible");
  } catch {
    return true;
  }
}

type Motivos = { cursor: boolean; foco: boolean };
const QUIETA: Motivos = { cursor: false, foco: false };

export type VarianteDePrevia = "portada" | "tesela";

export function VistaPreviaReceptor({
  previa,
  variante,
  apagada = false,
  className = "",
  children,
}: {
  previa: PreviaDeReceptor | null;
  variante: VarianteDePrevia;
  /** Receptor que no se puede elegir: póster en gris y sin animación. */
  apagada?: boolean;
  className?: string;
  /** Lo que va encima de la imagen (insignias de la tarjeta). */
  children?: ReactNode;
}) {
  const { t } = useLanguage();
  const raiz = useRef<HTMLSpanElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [motivos, setMotivos] = useState<Motivos>(QUIETA);
  const [posterRoto, setPosterRoto] = useState(false);
  const [videoRoto, setVideoRoto] = useState(false);
  const [enMarcha, setEnMarcha] = useState(false);
  // Se decide tras montar: el export estático se renderiza sin `window`, y la pista «3D» no debe prometer nada que
  // luego no pase.
  const [puedeAnimar, setPuedeAnimar] = useState(false);

  const [blob, setBlob] = useState<{ ruta: string; url: string } | null>(null);

  const parar = useCallback(() => setMotivos(QUIETA), []);
  const activa = !apagada && !videoRoto && (motivos.cursor || motivos.foco);
  // Sólo se mira estando activa, así que siempre en el navegador. En Linux el vídeo llega un instante después.
  const ruta = activa ? previa?.video ?? null : null;
  const porRuta = ruta !== null && elReproductorAbreLaRuta(window.location.protocol);
  const fuente = porRuta ? ruta : ruta !== null && blob?.ruta === ruta ? blob.url : null;

  useEffect(() => {
    if (ruta === null || porRuta) return;
    let vigente = true;
    bucleEnBlob(ruta).then(
      (url) => { if (vigente) setBlob({ ruta, url }); },
      () => { if (vigente) setVideoRoto(true); },
    );
    return () => {
      vigente = false;
      // Al volver se pide otra vez: entre tanto la caché pudo soltar este `blob:`.
      setBlob(null);
    };
  }, [ruta, porRuta]);

  useEffect(() => {
    setPuedeAnimar(!prefiereMenosMovimiento());
  }, []);

  // Escucha a su tarjeta. Los oyentes son nativos para que pasar el cursor por una tarjeta sólo vuelva a pintar su
  // vista previa, no el catálogo entero.
  useEffect(() => {
    const propia = raiz.current;
    if (!propia || !previa || apagada) return;
    const tarjeta = propia.closest<HTMLElement>("[data-previa-tarjeta]") ?? propia;
    const encender = (motivo: keyof Motivos) => {
      if (prefiereMenosMovimiento()) return;
      if (pararLaQueSuena && pararLaQueSuena !== parar) pararLaQueSuena();
      pararLaQueSuena = parar;
      setMotivos((actual) => (actual[motivo] ? actual : { ...actual, [motivo]: true }));
    };
    const apagar = (motivo: keyof Motivos) => setMotivos((actual) => (actual[motivo] ? { ...actual, [motivo]: false } : actual));
    const entrar = (evento: Event) => {
      if ((evento as PointerEvent).pointerType === "touch") return;
      encender("cursor");
    };
    const salir = () => apagar("cursor");
    const enfocar = (evento: FocusEvent) => {
      if (esFocoDeTeclado(evento.target)) encender("foco");
    };
    const desenfocar = (evento: FocusEvent) => {
      if (!(evento.relatedTarget instanceof Node) || !tarjeta.contains(evento.relatedTarget)) apagar("foco");
    };
    tarjeta.addEventListener("pointerenter", entrar);
    tarjeta.addEventListener("pointerleave", salir);
    tarjeta.addEventListener("focusin", enfocar);
    tarjeta.addEventListener("focusout", desenfocar);
    return () => {
      tarjeta.removeEventListener("pointerenter", entrar);
      tarjeta.removeEventListener("pointerleave", salir);
      tarjeta.removeEventListener("focusin", enfocar);
      tarjeta.removeEventListener("focusout", desenfocar);
    };
  }, [previa, apagada, parar]);

  // Al dejar de estar activa (o al desmontarse), deja libre el turno.
  useEffect(() => {
    if (activa) return;
    if (pararLaQueSuena === parar) pararLaQueSuena = null;
  }, [activa, parar]);
  useEffect(() => () => {
    if (pararLaQueSuena === parar) pararLaQueSuena = null;
  }, [parar]);

  // Arranca desde el fotograma 1 y, al salir, se pausa y vuelve a él. Si la tarjeta deja de verse —otra pestaña de
  // la aplicación, el diálogo cerrado, la ventana oculta—, se para: una pestaña oculta no se desmonta.
  useEffect(() => {
    const elemento = video.current;
    if (!activa || !elemento) {
      setEnMarcha(false);
      return;
    }
    elemento.muted = true;
    try {
      elemento.currentTime = 0;
    } catch {
      /* sin metadatos todavía: ya empieza en 0 */
    }
    void Promise.resolve(elemento.play?.()).catch(() => undefined);
    const alOcultarse = () => {
      if (document.visibilityState === "hidden") parar();
    };
    document.addEventListener("visibilitychange", alOcultarse);
    let observador: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined" && raiz.current) {
      observador = new IntersectionObserver((entradas) => {
        if (entradas.some((entrada) => !entrada.isIntersecting)) parar();
      });
      observador.observe(raiz.current);
    }
    return () => {
      document.removeEventListener("visibilitychange", alOcultarse);
      observador?.disconnect();
      elemento.pause?.();
      try {
        elemento.currentTime = 0;
      } catch {
        /* ya desmontado */
      }
    };
  }, [activa, fuente, parar]);

  if (!previa || posterRoto) return null;

  const conLigando = previa.sujeto === "ligando_cocristal";
  const rotulo = t(conLigando ? "cat_previa_ligando" : "cat_previa_receptor_solo");
  const portada = variante === "portada";
  const visible = activa && enMarcha;
  const medio = `absolute inset-0 size-full object-contain transition-transform duration-700 ease-out ${
    activa ? (portada ? "scale-[1.12]" : "scale-[1.06]") : "scale-100"
  }`;

  return (
    <span
      ref={raiz}
      aria-hidden="true"
      title={t(conLigando ? "cat_previa_titulo_ligando" : "cat_previa_titulo_receptor")}
      data-previa={previa.pdbId}
      data-animando={visible ? "true" : "false"}
      className={`relative block overflow-hidden ${apagada ? "opacity-50 grayscale" : ""} ${className}`}
      style={{ backgroundColor: FONDO_DE_PREVIA }}
    >
      {/* Halo del sitio: sube al animar, como un foco que se enciende sobre el escenario. */}
      <span
        className={`pointer-events-none absolute inset-0 transition-opacity duration-500 ${activa ? "opacity-100" : "opacity-0"}`}
        style={{ background: "radial-gradient(60% 60% at 50% 55%, rgba(139, 92, 246, 0.22), transparent 70%)" }}
      />
      <img src={previa.poster} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setPosterRoto(true)} className={medio} />
      {fuente !== null && (
        <video
          ref={video}
          src={fuente}
          muted
          loop
          playsInline
          preload="auto"
          disablePictureInPicture
          disableRemotePlayback
          onPlaying={() => setEnMarcha(true)}
          onError={() => setVideoRoto(true)}
          className={`${medio} transition-opacity duration-200 ${visible ? "opacity-100" : "opacity-0"}`}
        />
      )}
      {/* Viñeta inferior: asienta la imagen sobre la tarjeta. */}
      <span
        className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3"
        style={{ background: `linear-gradient(to top, ${FONDO_DE_PREVIA}cc, transparent)` }}
      />
      {/* En reposo, una pista «3D». Al animar dice lo que enseña: en la portada, en la misma píldora; en una tesela
          estrecha (118 px en la columna de Molcy), en una banda a todo el ancho, como la de Moldex. */}
      {puedeAnimar && !apagada && (portada || !activa) && (
        <span
          className={`pointer-events-none absolute left-2 top-2 inline-flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-full border px-2 py-0.5 font-mono font-bold uppercase tracking-[0.08em] transition-colors duration-300 ${
            portada ? "text-[9px]" : "text-[8px]"
          } ${activa ? "border-[#a78bfa]/40 bg-[#160a2b]/80 text-[#ede9fe]" : "border-[#ffffff]/10 bg-[#000000]/45 text-[#cbd5e1]"}`}
          data-rotulo-previa={activa ? "sujeto" : "pista"}
        >
          <Rotate3d size={portada ? 11 : 10} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{activa ? rotulo : t("cat_previa_3d")}</span>
        </span>
      )}
      {!portada && activa && (
        <span
          className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-[#a78bfa]/30 bg-[#160a2b]/85 px-1 py-0.5 text-center font-mono text-[8px] font-bold uppercase leading-[12px] tracking-[0.04em] text-[#ede9fe]"
          data-rotulo-previa="sujeto"
        >
          {rotulo}
        </span>
      )}
      {children}
    </span>
  );
}

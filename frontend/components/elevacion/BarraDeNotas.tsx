"use client";

/**
 * El pie del visor 2.5D: qué geometría se ve y, al lado, una etiqueta por cada nota.
 *
 * La lista de frases de antes ocupaba hasta un tercio del editor y no decía de qué átomos
 * hablaba. Cada etiqueta anuncia su nota; al señalarla se lee entera y sus átomos se
 * iluminan en la molécula, y al pulsarla se queda abierta. Las frases completas siguen en el
 * documento para un lector de pantalla.
 */

import { memo, useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import type { NotaDelVisor, TonoDeNota } from "../../lib/elevacionNotas";
import { IconoDeKetcher, SOMBRA_KETCHER } from "./ketcherControles";

const TONOS: Record<TonoDeNota, { etiqueta: string; punto: string; color: string }> = {
  neutra: { etiqueta: "bg-[#eff2f5] text-[#333333] hover:bg-[#e1e5ea]", punto: "", color: "#167782" },
  espera: { etiqueta: "bg-[#eff2f5] text-[#333333] hover:bg-[#e1e5ea]", punto: "", color: "#167782" },
  aviso: { etiqueta: "bg-[#fdf1dc] text-[#7a4300] hover:bg-[#fae5c0]", punto: "bg-[#d97706]", color: "#d97706" },
  cambio: { etiqueta: "bg-[#fdf1dc] text-[#7a4300] hover:bg-[#fae5c0]", punto: "bg-[#d97706]", color: "#d97706" },
  detector: { etiqueta: "bg-[#f1ebfd] text-[#5b21b6] hover:bg-[#e5dafb]", punto: "bg-[#7c3aed]", color: "#7c3aed" },
};

type Props = {
  fuente: NotaDelVisor | null;
  notas: readonly NotaDelVisor[];
  /** Lo que se está calculando, o `null`. */
  espera: string | null;
  saliendo: boolean;
  /** Átomo bajo el cursor: destaca las notas que hablan de él. */
  senalado: number | null;
  onResaltar: (atomos: readonly number[], color: string) => void;
};

function Rueda() {
  return <span aria-hidden="true" className="size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-[#167782] border-t-transparent" />;
}

function BarraDeNotas({ fuente, notas, espera, saliendo, senalado, onResaltar }: Props) {
  const { t } = useLanguage();
  const [fijada, setFijada] = useState<string | null>(null);
  const [mirada, setMirada] = useState<string | null>(null);
  const todas = fuente ? [fuente, ...notas] : notas;
  const abierta = todas.find((n) => n.id === (mirada ?? fijada)) ?? null;
  const atomos = abierta?.atomos;
  const color = abierta ? TONOS[abierta.tono].color : "#167782";

  useEffect(() => { onResaltar(atomos ?? [], color); }, [atomos, color, onResaltar]);

  if (!fuente && !espera) return null;
  const gestos = (id: string) => ({
    onPointerEnter: () => setMirada(id),
    onPointerLeave: () => setMirada(null),
    onFocus: () => setMirada(id),
    onBlur: () => setMirada(null),
    onClick: () => setFijada((previa) => (previa === id ? null : id)),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Escape" || !abierta) return;
      e.stopPropagation(); // La primera Escape cierra la nota; sólo la siguiente sale del visor.
      setFijada(null);
      setMirada(null);
    },
    "aria-expanded": abierta?.id === id,
  });

  return (
    <div className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 flex animate-visor-abajo flex-col items-start gap-1.5 p-1.5 transition-[translate,opacity] duration-200 ease-in motion-reduce:animate-none motion-reduce:transition-none ${saliendo ? "translate-y-11 opacity-0" : ""}`}>
      {abierta && (
        <div aria-hidden="true" data-testid="nota-abierta" className="ml-1 max-w-[min(440px,95%)] rounded-[4px] bg-white px-3 py-2 text-[12px] leading-[18px] text-[#333333] shadow-[0_4px_16px_rgba(103,104,132,0.32)]">
          {abierta.lineas.map((linea) => <p key={linea}>{linea}</p>)}
        </div>
      )}
      <div className={`pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-[4px] bg-white p-1 text-[12px] leading-none text-[#333333] ${SOMBRA_KETCHER}`}>
        {fuente && (
          <button
            type="button"
            className="flex h-6 cursor-pointer items-center gap-1 rounded-[4px] pl-0.5 pr-2 transition-colors hover:text-[#188794] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#167782]"
            {...gestos(fuente.id)}
          >
            <IconoDeKetcher nombre="informacion" lado={20} />
            {fuente.corta}
          </button>
        )}
        {espera && <span role="status" className="flex h-6 items-center gap-1.5 px-1.5"><Rueda />{espera}</span>}
        {notas.map((nota) => {
          const tono = TONOS[nota.tono];
          const propia = senalado !== null && nota.atomos.includes(senalado);
          return (
            <button
              key={nota.id}
              type="button"
              className={`flex h-6 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#167782] ${tono.etiqueta} ${propia || fijada === nota.id ? "ring-1 ring-current" : ""}`}
              {...gestos(nota.id)}
            >
              {nota.tono === "espera" ? <Rueda /> : tono.punto && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${tono.punto}`} />}
              {nota.corta}
            </button>
          );
        })}
      </div>
      {todas.length > 0 && (
        <ul className="sr-only" aria-label={t("el_notas")} data-testid="notas-del-modelo">
          {todas.flatMap((n) => n.lineas.map((linea) => <li key={`${n.id}-${linea}`} data-nota={n.id}>{linea}</li>))}
        </ul>
      )}
    </div>
  );
}

export default memo(BarraDeNotas);

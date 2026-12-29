"use client";

/**
 * Las barras laterales del visor 2.5D. Entran por donde salen las de Ketcher y ocupan su sitio:
 * a la izquierda las herramientas, a la derecha los elementos (sólo los de esta molécula).
 */

import { memo } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { colorDeElemento } from "../../lib/elevacionEscena";
import type { ModoDeArrastre } from "../../lib/elevacionMotor";
import { BotonDeBarra, BotonDeElemento, GrupoDeBarra } from "./ketcherControles";

/** Deslizarse: entran con una animación (cada tarjeta un poco después) y salen con una transición. */
const DESLIZA = "transition-[translate,opacity] duration-200 ease-in motion-reduce:animate-none motion-reduce:transition-none";
const RETRASO_MS = 70;

type PropsIzquierda = {
  listo: boolean;
  saliendo: boolean;
  modo: ModoDeArrastre;
  onModo: (modo: ModoDeArrastre) => void;
  girando: boolean;
  onGiro: () => void;
  levantada: boolean;
  onAltura: () => void;
  onCentrar: () => void;
  numeros: boolean;
  onNumeros: () => void;
  marcas: boolean;
  hayMarcas: boolean;
  onMarcas: () => void;
};

export const BarraDeHerramientas = memo(function BarraDeHerramientas(p: PropsIzquierda) {
  const { t } = useLanguage();
  const grupos = [
    <GrupoDeBarra key="arrastre" etiqueta={t("el_grupo_arrastre")}>
      <BotonDeBarra
        icono="orbitar" lado="derecha" pulsado={p.modo === "girar"} onClick={() => p.onModo("girar")}
        explicacion={{ titulo: t("el_modo_girar"), detalle: t("el_modo_girar_detalle") }}
      />
      <BotonDeBarra
        icono="mover" lado="derecha" pulsado={p.modo === "mover"} onClick={() => p.onModo("mover")}
        explicacion={{ titulo: t("el_modo_mover"), detalle: t("el_modo_mover_detalle"), atajo: t("el_tecla_mayus") }}
      />
    </GrupoDeBarra>,
    <GrupoDeBarra key="movimiento" etiqueta={t("el_grupo_movimiento")}>
      <BotonDeBarra
        icono={p.girando ? "pausar" : "girar"} lado="derecha" disabled={!p.listo} onClick={p.onGiro}
        explicacion={p.girando
          ? { titulo: t("el_pausar"), detalle: t("el_pausar_detalle"), atajo: t("el_tecla_espacio") }
          : { titulo: t("el_girar"), detalle: t("el_girar_detalle"), atajo: t("el_tecla_espacio") }}
      />
      <BotonDeBarra
        icono={p.levantada ? "plano" : "levantar"} lado="derecha" disabled={!p.listo} onClick={p.onAltura}
        explicacion={p.levantada
          ? { titulo: t("el_plano"), detalle: t("el_plano_detalle"), atajo: "P" }
          : { titulo: t("el_levantar"), detalle: t("el_levantar_detalle"), atajo: "P" }}
      />
      <BotonDeBarra
        icono="centrar" lado="derecha" disabled={!p.listo} onClick={p.onCentrar}
        explicacion={{ titulo: t("el_centrar"), detalle: t("el_centrar_detalle"), atajo: "0" }}
      />
    </GrupoDeBarra>,
    <GrupoDeBarra key="capas" etiqueta={t("el_grupo_capas")}>
      <BotonDeBarra
        icono="numeros" lado="derecha" pulsado={p.numeros} disabled={!p.listo} onClick={p.onNumeros}
        explicacion={{ titulo: t("el_numeros"), detalle: t("el_numeros_detalle"), atajo: "N" }}
      />
      <BotonDeBarra
        icono="marcas" lado="derecha" pulsado={p.hayMarcas && p.marcas} disabled={!p.hayMarcas} onClick={p.onMarcas}
        explicacion={{ titulo: t("el_marcas"), detalle: p.hayMarcas ? t("el_marcas_detalle") : t("el_marcas_vacias"), atajo: "M" }}
      />
    </GrupoDeBarra>,
  ];
  return (
    <div
      role="toolbar"
      aria-orientation="vertical"
      aria-label={t("el_barra")}
      className="absolute bottom-11 left-0 top-0 z-10 flex w-12 flex-col gap-1.5 overflow-y-auto overflow-x-hidden pb-1 pl-1.5 pt-3 pointer-events-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {grupos.map((grupo, i) => (
        <div
          key={grupo.key}
          className={`pointer-events-auto w-9 animate-visor-izquierda ${DESLIZA} ${p.saliendo ? "-translate-x-13 opacity-0" : ""}`}
          style={{ animationDelay: `${90 + i * RETRASO_MS}ms` }}
        >
          {grupo}
        </div>
      ))}
    </div>
  );
});

/** El orden de la barra de Ketcher. Lo demás, detrás y por orden alfabético. */
const ORDEN = ["C", "N", "O", "S", "P", "F", "Cl", "Br", "I"];

export function elementosDe(atomos: readonly { elemento: string }[]): { simbolo: string; indices: number[] }[] {
  const por = new Map<string, number[]>();
  atomos.forEach((a, i) => {
    if (a.elemento === "H") return;
    const l = por.get(a.elemento);
    if (l) l.push(i); else por.set(a.elemento, [i]);
  });
  const lugar = (s: string) => { const i = ORDEN.indexOf(s); return i < 0 ? ORDEN.length : i; };
  return [...por].map(([simbolo, indices]) => ({ simbolo, indices })).sort((a, b) => lugar(a.simbolo) - lugar(b.simbolo) || a.simbolo.localeCompare(b.simbolo));
}

export const BarraDeElementos = memo(function BarraDeElementos({ elementos, fijado, saliendo, onMirar, onFijar }: {
  elementos: { simbolo: string; indices: number[] }[];
  fijado: string | null;
  saliendo: boolean;
  onMirar: (simbolo: string | null) => void;
  onFijar: (simbolo: string) => void;
}) {
  const { t } = useLanguage();
  if (!elementos.length) return null;
  const nombre = (simbolo: string) => {
    const clave = `el_elemento_${simbolo}`;
    const texto = t(clave);
    return texto === clave ? simbolo : texto;
  };
  return (
    <div className="pointer-events-none absolute bottom-11 right-0 top-0 z-10 w-12 overflow-y-auto overflow-x-hidden pb-1 pr-1.5 pt-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div
        className={`pointer-events-auto ml-auto w-9 animate-visor-derecha ${DESLIZA} ${saliendo ? "translate-x-13 opacity-0" : ""}`}
        style={{ animationDelay: "90ms" }}
      >
        <GrupoDeBarra etiqueta={t("el_grupo_elementos")}>
          {elementos.map(({ simbolo, indices }) => (
            <BotonDeElemento
              key={simbolo}
              simbolo={simbolo}
              color={colorDeElemento(simbolo)}
              pulsado={fijado === simbolo}
              onMirar={(mirando) => onMirar(mirando ? simbolo : null)}
              onClick={() => onFijar(simbolo)}
              explicacion={{
                titulo: nombre(simbolo),
                detalle: indices.length === 1 ? t("el_elemento_uno") : t("el_elemento_varios", { n: String(indices.length) }),
              }}
            />
          ))}
        </GrupoDeBarra>
      </div>
    </div>
  );
});

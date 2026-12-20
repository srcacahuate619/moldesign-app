"use client";

import { useLanguage } from "@/context/LanguageContext";
import type { ReactNode } from "react";
import { useCatalogoDeReceptores } from "@/hooks/useCatalogoDeReceptores";
import type { Target } from "@/lib/api";
import { numeroOGuion } from "@/lib/formatoNumerico";
import { claveDeCondicion, comparacionConElSello, intentosDelReceptor, receptorPorPdbId, seccionDelReceptor, type ParametrosDeCorrida, type VerificacionReceptor } from "@/lib/seccionCatalogo";
import Link from "next/link";
import { ResumenDeIntentos } from "./IntentosDeVerificacion";
import { AyudaDeDemostracion } from "./AyudaDeDemostracion";
import { ChipConDetalle } from "./ChipConDetalle";

type Traductor = ReturnType<typeof useLanguage>["t"];

/** Las cifras, la pose, los parámetros y las condiciones del sello, en ese orden. */
function frasesDelSello(v: VerificacionReceptor, t: Traductor): string[] {
  const frases = [
    t("cat_cifras", { rho: numeroOGuion(v.calibracion.rho, 2), a: numeroOGuion(v.calibracion.ic95[0], 2), b: numeroOGuion(v.calibracion.ic95[1], 2), n: v.calibracion.n, endpoint: v.calibracion.endpoint, panel: v.calibracion.panel }),
    t("cat_pose", { ok: v.pose.semillas_rmsd_ok, semillas: v.pose.semillas }),
    t("cat_parametros", { e: v.protocolo.exhaustiveness, p: v.protocolo.num_poses, s: v.protocolo.semilla }),
    ...v.condiciones.map((codigo) => t(claveDeCondicion(codigo), { codigo })),
  ];
  if (Array.isArray(v.pose.rmsd_top1_A) && v.pose.rmsd_top1_A.length) frases.push(t("cat_rmsd_semillas", { valores: v.pose.rmsd_top1_A.map((rmsd) => numeroOGuion(rmsd, 1)).join(", ") }));
  return frases;
}

/**
 * La tarjeta del catálogo lleva sólo la etiqueta con ρ, como la de demostración lleva
 * la suya. Su diálogo es breve y remite al experimento sellado en la pestaña Ciencia
 * (decisión del propietario, 2026-11-17): las cifras, condiciones e intentos viven allí.
 * `alSalir` cierra lo que tenga abierto quien la pinta (el catálogo modal) antes de navegar.
 */
export function SelloEnTarjeta({ target, alSalir }: { target: Target; alSalir?: () => void }) {
  const { t } = useLanguage();
  const v = target.verificacion;
  if (!v) return null;
  return <ChipConDetalle
    etiqueta={t("cat_verificado_compacta", { rho: numeroOGuion(v.calibracion.rho, 2) })}
    titulo={t("cat_verificado")}
    subtitulo={`${target.pdb_id} · ${target.name}`}
  >
    {(cerrar) => v.experimento ? <p>
      {t("cat_mas_informacion_en")}{" "}
      <Link href={`/ciencia?exp=${encodeURIComponent(v.experimento)}`} onClick={() => { cerrar(); alSalir?.(); }}
        className="font-semibold text-[var(--accent-strong)] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2">
        {v.experimento}
      </Link>
    </p> : <p>{frasesDelSello(v, t)[0]}</p>}
  </ChipConDetalle>;
}

/** El mismo sello acompaña resultados y tarjetas del selector. */
export function SelloVerificado({ verificacion: v, corrida, compacta = false, etiquetaAdicional, plegable = false }: { verificacion: VerificacionReceptor; corrida?: ParametrosDeCorrida | null; compacta?: boolean; etiquetaAdicional?: ReactNode; plegable?: boolean }) {
  const { t } = useLanguage();
  const { difiere, sinDeclarar } = comparacionConElSello(corrida, v);
  const frases = frasesDelSello(v, t);
  const avisos: string[] = [];
  if (difiere.some(campo => campo !== "receptor")) avisos.push(t("cat_parametros_distintos"));
  if (difiere.includes("receptor")) avisos.push(t("cat_receptor_distinto"));
  if (sinDeclarar.includes("receptor")) avisos.push(t("cat_receptor_sin_declarar"));
  if (sinDeclarar.some(campo => campo !== "receptor")) avisos.push(t("cat_parametros_sin_declarar"));
  if (compacta) {
    const textoCompleto = [t("cat_verificado"), ...frases, ...avisos].join(" ");
    return <span role="note" aria-label={textoCompleto} title={textoCompleto} className="mt-1 inline-flex max-w-full whitespace-nowrap rounded border border-[var(--border-light)] px-2 py-0.5 text-xs font-semibold text-[var(--text)]">{t(difiere.length || sinDeclarar.length ? "cat_verificado_compacta_no_describe" : "cat_verificado_compacta", { rho: numeroOGuion(v.calibracion.rho, 2) })}</span>;
  }
  if (plegable) {
    // Sólo el rótulo; el detalle se abre con un clic. Lo que dice que el sello NO
    // describe esta corrida no se esconde: queda a la vista, junto al rótulo.
    const [resumen, ...detalle] = frases;
    return <span role="note" className="mt-2 block text-sm leading-6 text-[var(--text-secondary)]">
      <span className="flex flex-wrap items-center gap-x-2">
        <ChipConDetalle etiqueta={t("cat_verificado")} titulo={t("cat_verificado")} resumen={resumen} aviso={avisos.length > 0}>
          {detalle.map((frase, index) => <p key={index} className="mt-3 text-[var(--text-muted)] [overflow-wrap:anywhere]">{frase}</p>)}
        </ChipConDetalle>
        {etiquetaAdicional}
      </span>
      {avisos.map((frase, index) => <span key={index} className="mt-1 block text-[var(--status-warning-text)] [overflow-wrap:anywhere]">{frase}</span>)}
    </span>;
  }
  return <span role="note" className="mt-2 block text-sm leading-6 text-[var(--text-secondary)]">
    <span className={etiquetaAdicional ? "flex flex-wrap items-center gap-x-2" : undefined}>
      <span className="inline-flex rounded border border-[var(--border-light)] px-2 py-0.5 font-semibold text-[var(--text)]">{t("cat_verificado")}</span>
      {etiquetaAdicional}
    </span>
    {[...frases, ...avisos].map((frase, index) => <span key={index} className="mt-1 block [overflow-wrap:anywhere]">{frase}</span>)}
  </span>;
}

/** Resultado, corrida y caso leen la misma regla y el mismo catálogo en caché. */
export function InsigniaDelCatalogo({ pdbId, target, corrida, compacta = false, comprobando = false, motivo, etiquetaAdicional, ayudaFlotante = false }: { pdbId?: string | null; target?: Target | null; corrida?: ParametrosDeCorrida | null; compacta?: boolean; comprobando?: boolean; motivo?: string; etiquetaAdicional?: ReactNode; ayudaFlotante?: boolean }) {
  const { t } = useLanguage();
  const catalogo = useCatalogoDeReceptores(!target && Boolean(pdbId));
  const receptor = target ?? receptorPorPdbId(pdbId, catalogo);
  const seccion = seccionDelReceptor(receptor);
  if (seccion === "propios") return etiquetaAdicional ? <span className="flex flex-wrap items-center gap-x-2">{etiquetaAdicional}</span> : null;
  if (seccion === "verificado" && compacta && comprobando) {
    const texto = t("cat_verificado_compacta_comprobando");
    const ayuda = motivo ? `${texto}. ${motivo}` : texto;
    return <span role="note" aria-label={ayuda} title={ayuda} className="mt-1 inline-flex max-w-full rounded border border-[var(--border-light)] px-2 py-0.5 text-xs font-semibold text-[var(--text)]">{texto}</span>;
  }
  if (seccion === "verificado" && receptor?.verificacion) return <>
    <SelloVerificado verificacion={receptor.verificacion} corrida={corrida} compacta={compacta} etiquetaAdicional={etiquetaAdicional} plegable />
    {!compacta && comprobando && <span role="status" className="mt-1 block text-xs text-[var(--text-secondary)]">{t("cat_verificado_compacta_comprobando")}</span>}
    {!compacta && motivo && <span role="alert" className="mt-1 block text-xs text-[var(--text-secondary)]">{motivo}</span>}
  </>;
  const ayuda = t(intentosDelReceptor(receptor).length ? "cat_intento_ayuda" : "cat_insignia_ayuda");
  if (compacta) {
    const textoCompleto = `${t("cat_demostracion")}. ${ayuda}`;
    return <span role="note" aria-label={textoCompleto} title={textoCompleto} className="mt-1 inline-flex max-w-full whitespace-nowrap rounded border border-[var(--border-light)] px-2 py-0.5 text-xs font-semibold text-[var(--text)]">{t("cat_demostracion")}</span>;
  }
  return <span role="note" className="mt-2 block text-sm leading-6 text-[var(--text-secondary)]">
    <span className={etiquetaAdicional || ayudaFlotante ? "flex flex-wrap items-center gap-x-2" : undefined}>
      {ayudaFlotante
        ? <AyudaDeDemostracion etiqueta={t("cat_demostracion")} texto={ayuda} />
        : <span className="inline-flex rounded border border-[var(--border-light)] px-2 py-0.5 font-semibold text-[var(--text)]">{t("cat_demostracion")}</span>}
      {etiquetaAdicional}
    </span>
    {!ayudaFlotante && <span className="mt-1 block">{ayuda}</span>}
    <ResumenDeIntentos target={receptor} />
  </span>;
}

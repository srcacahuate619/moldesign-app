/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V4 */
"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { animateElements, cancelAnimations } from "@/lib/webAnimation";
import { createPortal } from "react-dom";
import { BookOpen, ExternalLink, FileCode2, FileText, Lock, Scale, Shield, X } from "lucide-react";

import { useModalFocus } from "@/hooks/useModalFocus";
import { LICENSE_HIGHLIGHTS, PRODUCT, type LicenseHighlight } from "@/lib/softwareCatalog";
// Alias `EnlaceExterno` para no chocar con el icono `ExternalLink` de lucide.
import { ExternalLink as EnlaceExterno } from "@/components/ui/ExternalLink";
import { LocalDocViewer, type LocalDoc } from "@/components/ui/LocalDocViewer";

/**
 * Documentos que viajan EMPAQUETADOS y deben poder leerse sin red.
 *
 * No se mandan al navegador del sistema: son assets de la propia aplicacion y
 * la licencia obliga a ponerlos a disposicion aunque no haya conexion. Se abren
 * en una vista interna con «Volver», sin abandonar el modal ni perder estado.
 */
const DOCUMENTOS_LOCALES: readonly LocalDoc[] = [
  { path: PRODUCT.noticesUrl, title: "lg_doc_inventario" },
  { path: PRODUCT.sourceOfferUrl, title: "lg_doc_fuente" },
  { path: PRODUCT.commercialLicenseUrl, title: "lg_doc_comercial" },
] as const;

type Tab = "terms" | "privacy" | "licenses";

interface LegalModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: Tab;
}

// `label` lleva la CLAVE: estas constantes viven fuera de React y no pueden
// llamar a `t()`. La traduce quien las pinta, que es lo que permite cambiar de
// idioma sin recargar.
const TABS: Array<{ id: Tab; label: string; icon: ReactNode }> = [
  { id: "terms", label: "lg_pestana_terminos", icon: <Shield size={13} aria-hidden="true" /> },
  { id: "privacy", label: "lg_pestana_privacidad", icon: <Lock size={13} aria-hidden="true" /> },
  { id: "licenses", label: "lg_pestana_licencias", icon: <BookOpen size={13} aria-hidden="true" /> },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-[12px] font-semibold text-white/85">{title}</h3>
      <div className="text-[12px] leading-relaxed text-white/60">{children}</div>
    </section>
  );
}

function TermsContent() {
  const { t } = useLanguage();
  return (
    <div className="space-y-5">
      <header>
        <h3 className="text-sm font-bold text-white/90">{t("lg_terminos_titulo")}</h3>
        <p className="mt-1 text-[12px] leading-relaxed text-white/60">{t("lg_terminos_intro")}</p>
      </header>
      <Section title={t("lg_terminos_1_titulo")}>
        {t("lg_terminos_1")}
      </Section>
      <Section title={t("lg_terminos_2_titulo")}>
        {t("lg_terminos_2")}
      </Section>
      <Section title={t("lg_terminos_3_titulo")}>
        {t("lg_terminos_3")}
      </Section>
      <Section title={t("lg_terminos_4_titulo")}>
        {t("lg_terminos_4_a")} {PRODUCT.license} {t("lg_terminos_4_b")}
      </Section>
      <Section title={t("lg_terminos_5_titulo")}>
        {t("lg_terminos_5")}
      </Section>
      <Section title={t("lg_terminos_6_titulo")}>
        {t("lg_terminos_6")}
      </Section>
      <p className="border-t border-white/[0.07] pt-3 font-mono text-[10px] text-[var(--color-zinc-400)]">{t("lg_version_vigente", { version: PRODUCT.version, fecha: t("lg_fecha_vigencia") })}</p>
    </div>
  );
}

function PrivacyContent() {
  const { t } = useLanguage();
  return (
    <div className="space-y-5">
      <header>
        <h3 className="text-sm font-bold text-white/90">{t("lg_privacidad_titulo")}</h3>
        <p className="mt-1 text-[12px] leading-relaxed text-white/60">{t("lg_privacidad_intro")}</p>
      </header>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {["lg_privacidad_sello_casos", "lg_privacidad_sello_analitica", "lg_privacidad_sello_red"].map((label) => <div key={label} className="rounded-lg border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-center text-[10px] font-semibold text-white/65">{t(label)}</div>)}
      </div>
      <Section title={t("lg_privacidad_1_titulo")}>
        {t("lg_privacidad_1")}
      </Section>
      <Section title={t("lg_privacidad_2_titulo")}>
        {t("lg_privacidad_2")}
      </Section>
      <Section title={t("lg_privacidad_3_titulo")}>
        {t("lg_privacidad_3")}
      </Section>
      <Section title={t("lg_privacidad_4_titulo")}>
        {t("lg_privacidad_4")}
      </Section>
      <p className="border-t border-white/[0.07] pt-3 font-mono text-[10px] text-[var(--color-zinc-400)]">{t("lg_version_vigente", { version: PRODUCT.version, fecha: t("lg_fecha_vigencia") })}</p>
    </div>
  );
}

const ATTENTION_LABEL: Record<NonNullable<LicenseHighlight["attention"]>, string> = {
  copyleft: "lg_atencion_copyleft",
  attribution: "lg_atencion_atribucion",
  blocked: "lg_atencion_bloqueo",
};

/**
 * Cómo se combina cada componente con MolDesign.
 *
 * Sin esta línea, «GPL-2.0-only · Copyleft» junto a un producto bajo PolyForm deja
 * al lector con la pregunta abierta y sin el dato que la contesta. Que Open
 * Babel viaje en el mismo instalador no significa que se cargue como
 * biblioteca; ver `docs/79_ADR_FRONTERA_OPEN_BABEL.md`.
 */
// Clave, no texto: este Record vive fuera de React. Lo traduce `LicenseRow`.
const LINKAGE_LABEL: Record<NonNullable<LicenseHighlight["linkage"]>, string> = {
  subproceso: "lg_programa_independiente",
  biblioteca: "lg_enlazado",
  metodo: "lg_metodo_adaptado",
};

/**
 * Rol y versión de cada fila, traducidos. El catálogo los guarda en castellano y la fila los enseñaba tal cual,
 * también con la interfaz en inglés. Una prueba exige una clave por fila.
 */
export const TEXTOS_DE_LA_FILA: Record<string, { rol: string; version?: string }> = {
  "Open Babel": { rol: "lg_rol_open_babel" },
  "Motor Molcy": { rol: "lg_rol_molcy" },
  MolChat: { rol: "lg_rol_molchat" },
  Blender: { rol: "lg_rol_blender" },
  "Molecular Nodes": { rol: "lg_rol_molecular_nodes", version: "lg_version_molecular_nodes" },
  Meeko: { rol: "lg_rol_meeko" },
  MDAnalysis: { rol: "lg_rol_mdanalysis" },
  GridDataFormats: { rol: "lg_rol_griddataformats" },
  paramiko: { rol: "lg_rol_paramiko" },
  gemmi: { rol: "lg_rol_gemmi" },
  xTB: { rol: "lg_rol_xtb" },
  "rpc-websockets": { rol: "lg_rol_rpc_websockets" },
  TabPFN: { rol: "lg_rol_tabpfn" },
  ReportLab: { rol: "lg_rol_reportlab" },
  "Microsoft Visual C++ Runtime": { rol: "lg_rol_vcruntime" },
  ESMFold: { rol: "lg_rol_esmfold" },
  "llama.cpp": { rol: "lg_rol_llama" },
  TinyASR: { rol: "lg_rol_tinyasr" },
  "AutoDock Vina": { rol: "lg_rol_vina" },
  RTMScore: { rol: "lg_rol_rtmscore", version: "lg_version_rtmscore" },
  "RCSB Protein Data Bank / wwPDB": { rol: "lg_rol_rcsb", version: "lg_version_rcsb" },
  UniProtKB: { rol: "lg_rol_uniprot", version: "lg_version_uniprot" },
  MolTalk: { rol: "lg_rol_moltalk" },
};

function LicenseRow({ item }: { item: LicenseHighlight }) {
  const { t } = useLanguage();
  const blocked = item.attention === "blocked";
  const textos = TEXTOS_DE_LA_FILA[item.name];
  return (
    <article className={`rounded-lg border p-3 ${blocked ? "border-red-500/30 bg-red-500/[0.05]" : "border-white/[0.08] bg-white/[0.02]"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-[12px] font-semibold text-white/85">{item.nameKey ? t(item.nameKey) : item.name} <span className="font-mono text-[10px] font-normal text-white/45">{textos?.version ? t(textos.version) : item.version}</span></h4>
          <p className="mt-0.5 text-[10px] text-white/45">{textos ? t(textos.rol) : item.role}</p>
        </div>
        <span className={`rounded border px-1.5 py-0.5 font-mono text-[9px] ${blocked ? "border-red-500/30 text-red-300" : "border-purple-500/25 text-purple-200"}`}>{item.license}</span>
      </div>
      {item.linkage ? (
        <p className="mt-1.5 text-[10px] leading-relaxed text-white/45">{t(LINKAGE_LABEL[item.linkage])}</p>
      ) : null}
      <div className="mt-2 flex items-center justify-between gap-3">
        <span className={`text-[10px] ${blocked ? "font-semibold text-red-300" : "text-white/45"}`}>{item.attention ? t(ATTENTION_LABEL[item.attention]) : t("lg_aviso_incluido")}</span>
        <EnlaceExterno href={item.sourceUrl} className="flex items-center gap-1 whitespace-nowrap text-[10px] text-purple-300 hover:text-purple-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400">{t("pr_preflight_source")} <ExternalLink size={9} aria-hidden="true" /></EnlaceExterno>
      </div>
    </article>
  );
}

function LicensesContent({ onAbrirDoc }: { onAbrirDoc: (doc: LocalDoc) => void }) {
  const { t } = useLanguage();
  return (
    <div className="space-y-5">
      <header>
        <h3 className="text-sm font-bold text-white/90">{t("lg_licencias_titulo")}</h3>
        <p className="mt-1 text-[12px] leading-relaxed text-white/60">{t("lg_licencias_intro")}</p>
      </header>
      <div className="rounded-lg border border-purple-500/25 bg-purple-500/[0.06] p-3">
        <p className="text-[12px] font-semibold text-purple-100">{PRODUCT.name} · {PRODUCT.licenseDisplayName}</p>
        <p className="mt-1 text-[11px] leading-relaxed text-white/60">{t("lg_nota_licencia_propia")}</p>
      </div>
      <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-3">
        <p className="text-[12px] font-semibold text-amber-200">{t("z_creado_tabpfn")}</p>
        <p className="mt-1 text-[10px] leading-relaxed text-white/55">{t("lg_nota_tabpfn")}</p>
      </div>
      <section className="space-y-2" aria-labelledby="license-highlights-title">
        <h3 id="license-highlights-title" className="text-[12px] font-semibold text-white/80">{t("lg_componentes_destacados")}</h3>
        {LICENSE_HIGHLIGHTS.map((item) => <LicenseRow key={item.name} item={item} />)}
      </section>
      <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.05] p-3">
        <div className="flex items-start gap-2"><BookOpen size={14} className="mt-0.5 shrink-0 text-emerald-300" aria-hidden="true" /><div><p className="text-[11px] font-semibold text-emerald-200">{t("auto_febafe98186f")}</p><p className="mt-1 text-[10px] leading-relaxed text-white/55">{t("lg_nota_upstream")}</p></div></div>
      </div>
      {/* Botones, no enlaces: estos documentos NO salen de la aplicacion. Son
          assets empaquetados que deben leerse sin red, y mandarlos al navegador
          —o navegar a ellos— sustituiria la app por un Markdown crudo. */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <button type="button" onClick={() => onAbrirDoc(DOCUMENTOS_LOCALES[0])} className="flex min-h-11 items-center justify-between rounded-lg border border-white/[0.1] px-3 text-[11px] font-semibold text-white/70 hover:border-purple-500/35 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400"><span className="flex items-center gap-2"><Scale size={13} aria-hidden="true" />{t("lg_boton_inventario")}</span><FileText size={10} aria-hidden="true" /></button>
        <button type="button" onClick={() => onAbrirDoc(DOCUMENTOS_LOCALES[1])} className="flex min-h-11 items-center justify-between rounded-lg border border-white/[0.1] px-3 text-[11px] font-semibold text-white/70 hover:border-purple-500/35 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400"><span className="flex items-center gap-2"><FileCode2 size={13} aria-hidden="true" />{t("lg_doc_fuente")}</span><FileText size={10} aria-hidden="true" /></button>
        <button type="button" onClick={() => onAbrirDoc(DOCUMENTOS_LOCALES[2])} className="flex min-h-11 items-center justify-between rounded-lg border border-amber-500/20 px-3 text-[11px] font-semibold text-amber-200 hover:border-amber-400/40 hover:text-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"><span className="flex items-center gap-2"><Scale size={13} aria-hidden="true" />{t("lg_boton_comercial")}</span><FileText size={10} aria-hidden="true" /></button>
      </div>
      <p className="text-[10px] leading-relaxed text-white/40">{t("lg_no_es_asesoria")}</p>
    </div>
  );
}

export function LegalModal({ isOpen, onClose, initialTab = "terms" }: LegalModalProps) {
  const { t } = useLanguage();
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [activeTab, setActiveTab] = useState<Tab>(initialTab);
  // Documento empaquetado en pantalla, o `null` si se ven las pestanas. El
  // modal NO se cierra al abrirlo: el estado de la aplicacion se conserva y
  // «Volver» devuelve exactamente a donde se estaba.
  const [docAbierto, setDocAbierto] = useState<LocalDoc | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    setDocAbierto(null);
    if (isOpen) setActiveTab(initialTab);
  }, [initialTab, isOpen]);
  useEffect(() => {
    const backdrop = backdropRef.current;
    const panel = panelRef.current;
    if (!isOpen || !panel || !backdrop) return;
    cancelAnimations(backdrop);
    cancelAnimations(panel);
    backdrop.style.opacity = "0";
    panel.style.opacity = "0";
    panel.style.transform = "translateY(12px) scale(0.98)";
    animateElements(backdrop, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, fill: "forwards", easing: "ease-out" });
    animateElements(panel, [
      { opacity: 0, transform: "translateY(12px) scale(0.98)" },
      { opacity: 1, transform: "translateY(0) scale(1)" },
    ], { duration: 240, fill: "forwards", easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
  }, [isOpen]);

  const handleClose = () => {
    const backdrop = backdropRef.current;
    const panel = panelRef.current;
    if (!panel || !backdrop) { onClose(); return; }
    cancelAnimations(backdrop);
    cancelAnimations(panel);
    animateElements(backdrop, [{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: "forwards", easing: "ease-in" });
    animateElements(panel, [
      { opacity: 1, transform: "translateY(0) scale(1)" },
      { opacity: 0, transform: "translateY(8px) scale(0.98)" },
    ], { duration: 180, fill: "forwards", easing: "ease-in", onComplete: onClose });
  };

  const volverALicencias = () => {
    setDocAbierto(null);
    panelRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  };
  useModalFocus(panelRef, {
    open: isOpen && mounted,
    onClose: docAbierto ? volverALicencias : handleClose,
    initialFocus: closeButtonRef,
  });

  if (!isOpen || !mounted) return null;
  const content: Record<Tab, ReactNode> = { terms: <TermsContent />, privacy: <PrivacyContent />, licenses: <LicensesContent onAbrirDoc={setDocAbierto} /> };

  return createPortal(
    <div className="fixed inset-0 z-[210] flex items-center justify-center p-2 sm:p-4" role="presentation" onMouseDown={(event) => event.stopPropagation()}>
      <div ref={backdropRef} className="absolute inset-0 bg-black/75 backdrop-blur-sm" onClick={handleClose} />
      <section ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="legal-title" className="relative z-10 flex max-h-[92vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0d0e12] shadow-2xl" style={{ opacity: 0 }}>
        <header className="flex shrink-0 items-center justify-between px-4 pb-3 pt-4 sm:px-5 sm:pt-5">
          <div className="flex items-center gap-2.5"><div className="rounded-lg border border-purple-500/25 bg-purple-500/[0.07] p-1.5"><Scale size={15} className="text-purple-300" aria-hidden="true" /></div><div><h2 id="legal-title" className="text-sm font-bold text-white/90">{t("lg_privacy_legal_title")}</h2><p className="font-mono text-[10px] text-white/45">{PRODUCT.name} · v{PRODUCT.version}</p></div></div>
          <button ref={closeButtonRef} type="button" onClick={handleClose} aria-label={t("lg_cerrar")} className="rounded-lg border border-white/[0.08] p-2 text-white/55 hover:border-white/20 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400"><X size={15} aria-hidden="true" /></button>
        </header>
        <div className="shrink-0 px-3 pb-3 sm:px-4"><div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.06] bg-white/[0.02] p-1" role="tablist" aria-label={t("lg_titulo")}>{TABS.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={activeTab === tab.id} onClick={() => { setDocAbierto(null); setActiveTab(tab.id); }} className={`flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-purple-400 ${activeTab === tab.id ? "border-purple-500/25 bg-purple-500/10 text-purple-200" : "border-transparent text-white/50 hover:text-white/80"}`}>{tab.icon}<span>{t(tab.label)}</span></button>)}</div></div>
        <div className="h-px shrink-0 bg-white/[0.06]" />
        <div className="flex-1 overflow-y-auto px-4 py-5 custom-scrollbar sm:px-5" role="tabpanel">{docAbierto ? <LocalDocViewer doc={{ ...docAbierto, title: t(docAbierto.title) }} onClose={volverALicencias} /> : content[activeTab]}</div>
        <footer className="flex shrink-0 flex-col gap-2 border-t border-white/[0.06] bg-[#0a0b0f] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5"><p className="text-[10px] text-white/45">{t("lg_pie_local_first")}</p><EnlaceExterno href={PRODUCT.sourceUrl} className="flex items-center gap-1 whitespace-nowrap text-[10px] text-purple-300 hover:text-purple-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400">{t("lg_repositorio")} <ExternalLink size={9} aria-hidden="true" /></EnlaceExterno></footer>
      </section>
    </div>,
    document.body,
  );
}

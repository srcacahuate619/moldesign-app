"use client";
/* Hallmark · pre-emit critique: P5 H5 E4 S5 R5 V4 · existing MolDesign tokens */
import {useEffect,useId,useRef} from "react";
import { Gauge } from "lucide-react";
import { LiquidOrb } from "./LiquidOrb";
import { Ayuda } from "../../ui/Ayuda";
import {useLanguage} from "@/context/LanguageContext";
import {numeroOGuion} from "@/lib/formatoNumerico";
import {etiquetaPPB} from "@/lib/admetEtiquetas";
import type {EvaluationProperties} from "./ProParametersTab";
import styles from "./ResultPanels.module.css";

export function ResultPropertiesPanel({
  result,
  physicochemical,
  drugRules,
  admetAbsent,
  abrirAdmet = 0,
  moleculeId = null,
  onRequestAdmet,
  admetRunning = false,
  admetDone = false,
  admetError = null,
}:{
  result:EvaluationProperties;
  physicochemical:Array<{key?:string;label:string;value:string}>;
  drugRules:Array<{label:string;passed?:boolean|null;extra?:string;isNeutral?:boolean}>;
  admetAbsent:boolean;
  /** Contador de peticiones «ve al ADMET»: >0 abre la sección y lleva la vista hasta ella. */
  abrirAdmet?:number;
  moleculeId?:string|null;
  onRequestAdmet?:()=>void;
  admetRunning?:boolean;
  admetDone?:boolean;
  admetError?:string|null;
}){
  const {t}=useLanguage();const uid=useId();
  const admetRef=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    const nodo=admetRef.current;
    if(abrirAdmet<=0||!nodo)return;
    nodo.open=true;
    nodo.scrollIntoView?.({block:"start",behavior:"smooth"});
  },[abrirAdmet]);
  useEffect(()=>{
    const nodo=admetRef.current;
    if((admetRunning||admetError)&&nodo)nodo.open=true;
  },[admetRunning,admetError]);
  const anyAdmet=!admetAbsent||result.blood_cns_mpo!=null||Boolean(result.blood_bbb_motivo)
    ||Boolean(result.blood_systemic_reactivity?.length)||result.blood_tabpfn_estado==="evaluado";
  const admetCalculado=admetDone||result.blood_viability_score!=null;
  const admetPartial=anyAdmet&&[
    result.blood_viability_score,result.blood_solubility_logs,result.blood_ppb_category,
    result.blood_hia_permeable,result.blood_bbb_permeable,
  ].some(value=>value==null);
  const booleanValue=(value:boolean|null|undefined,yes:string,no:string)=>value==null?t("c_no_registrado"):value?yes:no;
  // SA Score ya se muestra arriba en Descriptores (RDKit): se omite aquí para evitar duplicidad (EV-20).
  const admetRows=[
    {label:t("pr_param_ppb"),value:etiquetaPPB(result.blood_ppb_category, t)??t("c_no_registrado")},
    {label:t("pr_param_hia"),value:booleanValue(result.blood_hia_permeable,t("auto_96ebe42068b8"),t("auto_d22dcefc76d7")),state:result.blood_hia_permeable==null?"not_evaluated":result.blood_hia_permeable?"passed":"failed"},
    {label:"BBB",value:booleanValue(result.blood_bbb_permeable,t("pr_param_permeable"),t("auto_f7139777c977")),state:result.blood_bbb_permeable==null?"not_evaluated":result.blood_bbb_permeable?"passed":"failed"},
    {label:t("pr_param_cns_mpo"),value:numeroOGuion(result.blood_cns_mpo,2," / 6")},
  ];
  return <div>
    <details open className={styles.section} aria-labelledby={`${uid}-descriptors`}>
      <summary id={`${uid}-descriptors`} className={styles.sectionSummary}>
        <span className={styles.sectionTitle} role="heading" aria-level={4}>{t("ux_descriptors")}</span>
        <span className={`${styles.source} ${styles.descriptorSource}`}>RDKit</span>
      </summary>
      <div className={styles.sectionBody}>
        <p className={styles.intro}>{t("ux_descriptors_scope")}</p>
        <dl className={styles.metrics}>
          <div className={styles.metric}><dt>{t("auto_a9c8b18d6386")}</dt><dd>{numeroOGuion(result.qed,3)}</dd></div>
          <div className={styles.metric}><dt>{t("auto_dec25aafa6fd")}</dt><dd>{numeroOGuion(result.sa_score,2)}</dd></div>
        </dl>
        <dl className={`${styles.rows} ${styles.descriptorRows}`}>
          {[...physicochemical.filter(item=>!item.key),{label:t("auto_d7687bae4a5c"),value:numeroOGuion(result.fsp3,2)}].map(item=><div key={item.label} className={styles.row}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}
        </dl>
        {Boolean(result.sa_reasons?.length)&&<details className={styles.details}><summary>{t("ux_synthetic_notes")} ({result.sa_reasons!.length})</summary><ul className={styles.note}>{result.sa_reasons!.map((reason,index)=><li key={index}>{reason}</li>)}</ul></details>}
        <details className={styles.details}>
          <summary>{t("ux_docking_measures")}</summary>
          <p className={styles.note}>{t("ux_docking_measures_scope")}</p>
          <dl className={`${styles.rows} ${styles.protocolRows}`}>{physicochemical.filter(item=>item.key).map(item=><div key={item.key} className={styles.row}><dt>
            {item.label}
            {item.key==="ligand_efficiency"&&<Ayuda titulo={t("pr_param_le")}>{t("ux_ligand_efficiency_help")}</Ayuda>}
          </dt><dd>{item.value}</dd></div>)}</dl>
        </details>
      </div>
    </details>

    <details className={styles.section} aria-labelledby={`${uid}-rules`}>
      <summary id={`${uid}-rules`} className={styles.sectionSummary}>
        <span className={styles.sectionTitle} role="heading" aria-level={4}>{t("ux_rules")}</span>
      </summary>
      <div className={styles.sectionBody}>
        <p className={styles.intro}>{t("ux_rules_scope")}</p>
        <dl className={styles.rows}>
          {drugRules.filter(rule=>!rule.isNeutral).map(rule=><div key={rule.label} className={styles.row}>
            <dt>{rule.label}</dt>
            <dd className={styles.ruleResult}>
              {rule.extra&&<span className={styles.ruleExtra}>{rule.extra}</span>}
              <span className={styles.badge} data-state={rule.passed==null?"not_evaluated":rule.passed?"passed":"failed"}>{rule.passed==null?t("c_no_registrado"):t(rule.passed?"ux_rule_pass":"ux_rule_fail")}</span>
            </dd>
          </div>)}
          <div className={styles.row}><dt>{t("pr_param_pains")}</dt><dd><span className={styles.badge} data-state={result.is_pains==null?"not_evaluated":result.is_pains?"review":"passed"}>
            {result.is_pains==null?t("c_no_registrado"):result.is_pains?`${result.pains_matches?.length??0} ${t((result.pains_matches?.length??0)===1?"pr_param_coincidencia":"pr_param_coincidencias")}`:t("pr_param_no")}
          </span></dd></div>
        </dl>
        {Boolean(result.pains_matches?.length)&&<ul className={styles.warning}>{result.pains_matches!.map((match,index)=>{
          const rawDesc = match && typeof match === "object" && typeof (match as { description?: unknown }).description === "string"
            ? (match as { description: string }).description
            : "";
          const desc = rawDesc === "PAINS substructure match" ? t("pr_pains_subestructura_match") : rawDesc;
          const label = typeof match === "string"
            ? match
            : match && typeof match === "object"
              ? [
                  typeof (match as { name?: unknown }).name === "string" ? (match as { name: string }).name : "",
                  desc,
                ].filter(Boolean).join(" — ") || JSON.stringify(match)
              : String(match);
          return <li key={index}>{label}</li>;
        })}</ul>}
      </div>
    </details>

    <details ref={admetRef} className={styles.section} aria-labelledby={`${uid}-admet`} data-admet-section="true">
      <summary id={`${uid}-admet`} className={styles.sectionSummary}>
        <span className={styles.sectionTitle} role="heading" aria-level={4}>{t("ux_admet_title")}</span>
        <span className={`${styles.badge} ${styles.sectionStatus}`} data-admet-status={admetCalculado?"available":"absent"}>{t(admetPartial?"ux_admet_partial":anyAdmet?"ux_analysis_available":"ux_analysis_absent")}</span>
      </summary>
      <div className={styles.sectionBody}>
        <p className={styles.intro}>{t("ux_admet_scope")}</p>

        {/* Disparo post-docking unificado en Propiedades (EV-10): se calcula y lee en el mismo sitio. */}
        {onRequestAdmet && (
          <section
            data-admet-trigger-panel="true"
            aria-labelledby={`${uid}-admet-post-title`}
            className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 max-w-[70ch]">
                <div className="flex items-center gap-2">
                  <Gauge size={16} className="text-[var(--accent-strong)]" aria-hidden="true" />
                  <h4 id={`${uid}-admet-post-title`} className="font-sans text-base font-semibold text-[var(--text)]">
                    {t("pr_calcular_admet")}
                  </h4>
                </div>
                <p className="mt-1.5 text-sm leading-6 text-[var(--text-secondary)] font-sans">
                  {t("pr_admet_predice")}{" "}
                  <strong className="font-semibold text-[var(--text)]">{t("pr_solo_smiles")}</strong>{t("pr_admet_no_repite")}
                </p>
                <p className="mt-1 text-sm leading-6 text-[var(--status-warning-text)] font-sans">
                  {t("pr_admet_predicciones")}
                </p>
                {admetCalculado && !admetError && (
                  <p className="mt-1.5 text-sm leading-6 text-[var(--accent-strong)] font-sans">
                    {t("auto_1171a79e25ba")}{" "}
                    <strong className="font-semibold">{t("pr_tab_properties")}</strong> {t("pr_viaja_en_dossier")}
                  </p>
                )}
                {admetError && (
                  <p role="alert" className="mt-2 rounded-lg border border-amber-500/30 bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-sm leading-6 text-[var(--status-warning-text)] font-sans">
                    {admetError}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onRequestAdmet}
                disabled={!moleculeId || admetRunning || admetCalculado}
                className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-purple-500/40 bg-purple-500/15 px-3 py-2 font-sans text-sm font-bold text-[var(--accent-strong)] transition-colors hover:bg-purple-500/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Gauge size={14} aria-hidden="true" />
                {admetRunning ? t("c_calculando") : admetCalculado ? t("pr_admet_available") : t("pr_admet_calculate")}
              </button>
            </div>
            {!moleculeId && (
              <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)] font-sans">{t("ev_admet_requiere_corrida")}</p>
            )}
          </section>
        )}

        {admetAbsent&&!onRequestAdmet&&<div role="status" className={styles.admetUnavailable}>
          <p><strong>{t("pr_param_admet_no_disponible")}</strong></p>
          <p>{t("ux_admet_unavailable")}</p>
          <p><strong>{t("pn_puedes_calcularlo")}</strong>{t("pn_solo_smiles_no_repite")}</p>
        </div>}
        <div className={styles.detailBody}>
          <div className={styles.admetOrbs}>
            <div className={styles.admetOrb}>
              <LiquidOrb
                value={result.blood_viability_score??0}
                unavailable={result.blood_viability_score==null}
                unavailableNote={t(admetAbsent?"auto_2ab36069225c":"ux_admet_value_absent")}
                absolute={numeroOGuion(result.blood_viability_score,0," / 100")}
                label={t("z_perfil_sanguineo")}
                source={t("pr_frontend_108")}
              />
            </div>
            <div className={styles.admetOrb}>
              {/* Escala del orbe: -5..+5 logS → 0..100 lineal (50 + logS*10);
                  fuera de ese rango se satura en 0/100. La etiqueta accesible
                  dice el valor real en logS, no la posición saturada. */}
              <LiquidOrb
                value={result.blood_solubility_logs!=null?Math.max(0,Math.min(100,50+result.blood_solubility_logs*10)):0}
                unavailable={result.blood_solubility_logs==null}
                unavailableNote={t(admetAbsent?"auto_2ab36069225c":"ux_admet_value_absent")}
                absolute={result.blood_solubility_logs!=null?`${result.blood_solubility_logs.toFixed(2)} logS`:"—"}
                label={t("pr_param_solubilidad")}
                source={t("pr_param_admet_ai")}
                ariaLabel={result.blood_solubility_logs!=null
                  ?t("ux_admet_solubility_orb_aria",{value:numeroOGuion(result.blood_solubility_logs,2)})
                  :t("ux_admet_solubility_orb_absent")}
              />
            </div>
          </div>
          <dl className={`${styles.rows} ${styles.admetMetricRows}`}>{admetRows.map(item=><div key={item.label} className={styles.row}><dt>{item.label}</dt><dd data-state={item.state}>{item.value}</dd></div>)}</dl>
          {result.blood_bbb_motivo&&<p className={styles.note}><strong>BBB · </strong>{result.blood_bbb_motivo}</p>}
          <section className={styles.section} aria-labelledby={`${uid}-reactivity`}>
            <div className={styles.sectionHeader}><h4 id={`${uid}-reactivity`}>{t("pn_reactividad_sistemica")}</h4></div>
            {result.blood_systemic_reactivity?.length
              ?<ul className={styles.warning}>{result.blood_systemic_reactivity.map((message,index)=><li key={index}>{message}</li>)}</ul>
              :<p className={styles.note}>{t(result.blood_systemic_reactivity==null?"ux_reactivity_absent":"ux_reactivity_empty")}</p>}
            <p className={styles.note}>{t("pn_reactividad_tabpfn")}</p>
          </section>
        </div>
      </div>
    </details>
  </div>;
}

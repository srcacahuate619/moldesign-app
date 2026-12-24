"use client";

import { useLanguage } from "@/context/LanguageContext";
import { numeroOGuion } from "../../../lib/formatoNumerico";
import { ResultPropertiesPanel } from "./ResultPropertiesPanel";

interface Props {
  result: {
    // Básicos
    qed?: number | null;
    sa_score?: number | null;
    molecular_weight?: number | null;
    log_p?: number | null;
    sa_reasons?: string[] | null;
    // ADMET
    //
    // `| null` NO ES DECORACIÓN. El backend, cuando ADMET-AI no está disponible
    // en el equipo, pone TODOS estos campos a `null` a propósito
    // (`chem/blood_viability.py::calculate_blood_viability`, rama
    // `admet_unavailable_skipping`) para no fabricar valores. Este tipo los
    // declaraba sólo como `boolean | undefined`, así que la comprobación de
    // «no hay dato» se escribió `=== undefined` y `null` se colaba por la rama
    // negativa: una aspirina sin predicción salía en rojo como «✗ No permeable»
    // y «✗ Baja». Eso no es degradar: es afirmar lo contrario de lo que se sabe.
    blood_viability_score?: number | null;
    blood_solubility_logs?: number | null;
    blood_ppb_category?: string | null;
    blood_hia_permeable?: boolean | null;
    blood_bbb_permeable?: boolean | null;
    // Por qué salió ese veredicto de BBB. El booleano solo no distingue «lo dijo
    // el modelo con p = 0.98» de «lo dijo una regla de polaridad contra el
    // modelo», y esa diferencia es justo la que el usuario necesita para saber
    // cuánto fiarse. Ver `backend/chem/bbb_consenso.py`.
    blood_bbb_motivo?: string | null;
    blood_cns_mpo?: number | null;
    blood_systemic_reactivity?: string[] | null;
    /** "evaluado" | "fallo" | "no_evaluado"; null en evaluaciones anteriores
     *  al 2026-09-04, en las que TabPFN nunca llego a clasificar. */
    blood_tabpfn_estado?: string | null;
    // Drug-likeness
    lipinski_pass?: boolean | null;
    veber_pass?: boolean | null;
    ghose_pass?: boolean | null;
    egan_pass?: boolean | null;
    muegge_pass?: boolean | null;
    muegge_score?: number | null;
    fsp3?: number | null;
    is_pains?: boolean | null;
    pains_matches?: string[] | null;
    // Propiedades FQ
    tpsa?: number | null;
    hbd?: number | null;
    hba?: number | null;
    rotatable_bonds?: number | null;
    heavy_atom_count?: number | null;
    ring_count?: number | null;
    ligand_efficiency?: number | null;
    ligand_lipophilicity_efficiency?: number | null; // LLE: clave del contrato backend
    affinity_threshold?: number | null;
    // Contexto de scoring (F-21): modelo usado (target_family y pesos de
    // stacking YA se renderizan en el DOT de ProEvaluation — no duplicar)
    model_used?: string | null;
    engine_used?: string | null;
  } | null | undefined;
}

export type EvaluationProperties = NonNullable<Props["result"]>;

export function ProParametersTab({
  result,
  abrirAdmet = 0,
  moleculeId = null,
  onRequestAdmet,
  admetRunning = false,
  admetDone = false,
  admetError = null,
}: Props & {
  abrirAdmet?: number;
  moleculeId?: string | null;
  onRequestAdmet?: () => void;
  admetRunning?: boolean;
  admetDone?: boolean;
  admetError?: string | null;
}) {
  const { t } = useLanguage();
  if (!result) {
    return (
      <div className="space-y-3 animate-in fade-in duration-200">
        <div className="text-center text-slate-400 text-sm py-12 font-mono">
          {t("pn_sin_datos_simulacion")}
        </div>
      </div>
    );
  }

  // ── ¿Corrió ADMET-AI en este equipo? ─────────────────────────────────────
  //
  // El backend no manda una bandera; manda ausencia. Cuando el modelo no está
  // disponible pone a `null` los cinco campos del bloque a la vez, así que la
  // señal más fiel a lo que ocurrió es que NINGUNO tenga valor. Con eso se
  // decide una sola cosa —¿hubo predicción, sí o no?— y todo el bloque se pinta
  // en consecuencia, en vez de que cada campo invente su propio veredicto.
  const admetAusente =
    result.blood_viability_score == null &&
    result.blood_solubility_logs == null &&
    result.blood_ppb_category == null &&
    result.blood_hia_permeable == null &&
    result.blood_bbb_permeable == null;

  const drugRules = [
    { label: t("pr_param_filtro_lipinski"), passed: result.lipinski_pass },
    { label: t("pr_param_filtro_veber"), passed: result.veber_pass },
    { label: t("pr_param_filtro_ghose"), passed: result.ghose_pass },
    { label: t("pr_param_filtro_egan"), passed: result.egan_pass },
    { label: t("pr_param_filtro_muegge"), passed: result.muegge_pass, extra: result.muegge_score != null ? `${result.muegge_score}/9` : undefined },
    { label: t("auto_d7687bae4a5c"), extra: result.fsp3?.toFixed(2), isNeutral: true },
  ];

  const physicochemical = [
    { label: t("pr_param_mw"), value: numeroOGuion(result.molecular_weight, 1, " g/mol") },
    { label: t("pr_param_logp"), value: numeroOGuion(result.log_p, 2) },
    { label: t("pr_param_tpsa"), value: numeroOGuion(result.tpsa, 1, " Å²") },
    { label: t("pr_param_hbd_hba"), value: `${result.hbd ?? "—"} / ${result.hba ?? "—"}` },
    { label: t("pr_param_rotatable_bonds"), value: result.rotatable_bonds?.toString() || "—" },
    { label: t("pn_atomos_pesados"), value: result.heavy_atom_count?.toString() || "—" },
    { label: t("pr_param_rings"), value: result.ring_count?.toString() || "—" },
    // La eficiencia de ligando (LE) se muestra con dos decimales y su unidad
    // explícita: es una magnitud derivada del score de Vina, no una constante.
    { key: "ligand_efficiency", label: t("pr_param_le"), value: numeroOGuion(result.ligand_efficiency, 2, t("pr_param_le_unidad")) },
    { key: "ligand_lipophilicity_efficiency", label: t("pr_param_lle"), value: numeroOGuion(result.ligand_lipophilicity_efficiency, 2) },
    { key: "affinity_threshold", label: t("auto_e5d485629017"), value: numeroOGuion(result.affinity_threshold, 2, " kcal/mol") },
  ];

  return (
    <ResultPropertiesPanel
      result={result}
      physicochemical={physicochemical}
      drugRules={drugRules}
      admetAbsent={admetAusente}
      abrirAdmet={abrirAdmet}
      moleculeId={moleculeId}
      onRequestAdmet={onRequestAdmet}
      admetRunning={admetRunning}
      admetDone={admetDone}
      admetError={admetError}
    />
  );
}

"use client";

import React, { useMemo } from "react";
import { useLanguage } from "../../../context/LanguageContext";
import type { EvaluationResult } from "../../../lib/types";
import { fichasDeModelos } from "../../../lib/fichasDeModelos";
import { ContactMapPanel } from "./ContactMapPanel";
import { ShapContributionChart } from "./ShapContributionChart";
import resultStyles from "./ResultPanels.module.css";

/**
 * «Explicabilidad»: reúne en una sola vista las dos explicaciones disponibles
 * sin mezclar sus planos científicos (EV-10):
 *  1) Contactos 2D de la pose (ProLIF, geometría del complejo acoplado);
 *  2) Contribuciones SHAP del modelo de regresión sobre descriptores de entrada.
 */
interface Props {
  moleculeId?: string | null;
  taskId?: string | null;
  poses?: readonly {rank:number}[] | null;
  result?: EvaluationResult | null;
  visible?: boolean;
}

export function ProXaiTab({ moleculeId, taskId, poses, result, visible }: Props) {
  const { t } = useLanguage();
  const regresor = useMemo(() => fichasDeModelos(result).regresor, [result]);

  return (
    <div className="space-y-6">
      <ContactMapPanel
        key={`${moleculeId??""}:${taskId??""}`}
        moleculeId={moleculeId}
        taskId={taskId}
        poses={poses}
        visible={visible}
      />
      {regresor?.shap ? (
        <div className="border-t border-[var(--border)] pt-5" data-xai-shap-section="true">
          <p className={`${resultStyles.intro} mb-3`}>{t("rx_xai_shap_lead")}</p>
          <ShapContributionChart
            values={regresor.shap}
            shapOutput={regresor.salidaDelShap}
            inApplicabilityDomain={regresor.enDominio}
            mostrarAvisoDeDominio
          />
        </div>
      ) : regresor ? (
        <div className="border-t border-[var(--border)] pt-5" data-xai-shap-section="absent">
          <p className={resultStyles.note} data-model-shap="absent">{t("mod_reg_no_shap")}</p>
        </div>
      ) : null}
    </div>
  );
}

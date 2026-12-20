"use client";

import { presentError } from "../../lib/frontendError";

import { useEffect, useId, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { useKeepAliveActive } from "../../context/KeepAliveContext";
import type { ConsultarResultadoDeLote } from "../../lib/resultadosDeLote";
import { getEvaluationResult } from "../../lib/api";
import type { EvidenceMolecule } from "../../lib/cohorts";
import type { EvaluationResult } from "../../lib/types";
import { numeroOGuion } from "../../lib/formatoNumerico";
import { InsigniaDelCatalogo } from "../science/InsigniaDelCatalogo";
import { useCatalogoDeReceptores } from "../../hooks/useCatalogoDeReceptores";
import { receptorPorPdbId, seccionDelReceptor } from "../../lib/seccionCatalogo";

/** Sólo consulta el snapshot identificado. Una referencia antigua no abre la proyección actual. */
export function BatchRowResult({ row, pdbId, consultarResultado }: {
  row: EvidenceMolecule; pdbId?: string; consultarResultado?: ConsultarResultadoDeLote;
}) {
  const { t } = useLanguage();
  const activa = useKeepAliveActive();
  const id = useId();
  const catalogo = useCatalogoDeReceptores(Boolean(pdbId));
  const verificado = seccionDelReceptor(receptorPorPdbId(pdbId, catalogo)) === "verificado";
  let identidad: string | null = null;
  try { identidad = window.localStorage.getItem("moldesign_auth"); } catch { /* Almacenamiento no disponible. */ }
  const [expanded, setExpanded] = useState(false);
  const consultar = expanded || verificado;
  const [savedDetail, setDetail] = useState<{ identidad: string | null; pdbId?: string; moleculeId: string; taskId: string; result?: EvaluationResult; error?: string | null } | null>(null);
  const taskId = row.task_id;
  const moleculeId = row.molecule_id;
  const detail = savedDetail?.identidad === identidad && savedDetail?.pdbId === pdbId && savedDetail?.moleculeId === moleculeId && savedDetail?.taskId === taskId ? savedDetail : null;
  useEffect(() => {
    if (!activa || !consultar || !taskId || !moleculeId) return;
    let alive = true;
    const recibir = ({ result, error }: { result?: EvaluationResult; error?: unknown }) => {
      if (!alive) return;
      const ids = { identidad, pdbId, moleculeId, taskId };
      setDetail(result ? { ...ids, result } : {
        ...ids, error: error instanceof Error ? presentError(error, t) : null,
      });
    };
    const dejarDeConsultar = consultarResultado?.(moleculeId, taskId, recibir);
    if (!consultarResultado) {
      void getEvaluationResult(moleculeId, taskId).then(result => recibir({ result }), error => recibir({ error }));
    }
    return () => {
      alive = false;
      dejarDeConsultar?.();
    };
  }, [activa, consultar, consultarResultado, identidad, pdbId, moleculeId, taskId, t]);
  const motivo = detail && detail.error !== undefined ? detail.error || t("lo_operacion_fallida") : undefined;
  return <div className="mt-2">
    <div className="flex flex-wrap items-center gap-2 [&>[role=note]]:mt-0">
      <InsigniaDelCatalogo compacta pdbId={pdbId} corrida={detail?.result} comprobando={!detail?.result} motivo={motivo} />
      <button type="button" disabled={!taskId || !moleculeId}
        title={!taskId ? t("lo_result_no_task") : undefined}
        aria-expanded={expanded} aria-controls={id}
        className="cursor-pointer text-xs underline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => { setExpanded((value) => !value); }}>
        {t("lo_view_run_result")}
      </button>
    </div>
    {!taskId && <p className="mt-1 text-xs text-[var(--text-dim)]">{t("lo_result_no_task")}</p>}
    {expanded && <div id={id} className="mt-2 max-w-sm border border-[var(--border)] p-3">
      {detail === null ? <p role="status">{t("ca_recuperando_resultado")}</p> : motivo ?
        <p role="alert">{motivo}</p> : detail.result ? <>
          <InsigniaDelCatalogo pdbId={pdbId} corrida={detail.result} />
          <dl className="space-y-2">
            <div><dt>{t("lo_th_afinidad_vina")}</dt><dd>{numeroOGuion(detail.result.affinity_kcal, 2, " kcal/mol")}</dd></div>
            <div><dt>{t("ca_history_poses")}</dt><dd>{detail.result.docking_poses?.length ?? 0}</dd></div>
            <div><dt>{t("c_motor")}</dt><dd>{detail.result.vina_version ?? t("lo_no_disponible")}</dd></div>
            <div><dt>{t("se_gen_seed")}</dt><dd>{detail.result.vina_random_seed ?? t("lo_no_disponible")}</dd></div>
          </dl>
          <p className="mt-2 break-all font-mono">{taskId}</p>
          <p className="mt-2 text-xs">{t("lo_result_limit")}</p>
        </> : null}
    </div>}
  </div>;
}

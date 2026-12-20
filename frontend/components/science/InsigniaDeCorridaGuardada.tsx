"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useCatalogoDeReceptores } from "@/hooks/useCatalogoDeReceptores";
import { getEvaluationResult } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { receptorPorPdbId, seccionDelReceptor } from "@/lib/seccionCatalogo";
import type { EvaluationResult } from "@/lib/types";
import { InsigniaDelCatalogo } from "./InsigniaDelCatalogo";

/** Las vistas con sólo IDs consultan el snapshot exacto si hay un sello que comparar. */
export function InsigniaDeCorridaGuardada({ pdbId, moleculeId, taskId }: {
  pdbId?: string | null;
  moleculeId?: string | null;
  taskId?: string | null;
}) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const userId = user?.user_id;
  const catalogo = useCatalogoDeReceptores(Boolean(pdbId));
  const verificado = seccionDelReceptor(receptorPorPdbId(pdbId, catalogo)) === "verificado";
  const [recibido, setRecibido] = useState<{
    userId?: string; pdbId?: string | null; moleculeId: string; taskId: string; result?: EvaluationResult;
  } | null>(null);
  const identificada = Boolean(moleculeId && taskId);
  const lectura = recibido?.userId === userId && recibido?.pdbId === pdbId &&
    recibido?.moleculeId === moleculeId && recibido?.taskId === taskId ? recibido : null;
  const motivo = !identificada ? t("cat_verificado_sin_identificadores")
    : lectura && !lectura.result ? t("cat_verificado_lectura_fallida") : undefined;
  useEffect(() => {
    if (!verificado || !moleculeId || !taskId) return;
    let vigente = true;
    const ids = { userId, pdbId, moleculeId, taskId };
    getEvaluationResult(moleculeId, taskId).then(result => {
      if (vigente) setRecibido({ ...ids, result });
    }, () => { if (vigente) setRecibido(ids); });
    return () => { vigente = false; };
  }, [verificado, pdbId, moleculeId, taskId, userId]);
  return <InsigniaDelCatalogo
    pdbId={pdbId} corrida={lectura?.result}
    comprobando={verificado && identificada && !lectura} motivo={motivo}
  />;
}

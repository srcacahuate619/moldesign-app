"use client";

import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import {
  compararConElDibujo, corridaConSmiles, dibujoEnVezDeSmiles, type Parecido,
} from "../../lib/cases/recuperarLigando";
import type { CaseInputs, CaseRun } from "../../lib/cases/types";
import { formatRunMoment } from "../cases/CaseRunHistoryModal";

const BOTON = "inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border border-current px-3 py-1 text-sm font-medium "
  + "hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] "
  + "disabled:cursor-not-allowed disabled:opacity-50";

type Estado = "comprobando" | "corresponde" | "otra_configuracion" | "pendiente";
interface Resultado { readonly estado: Estado; readonly smiles: string; readonly huella: string | null }

/**
 * Aviso de un caso cuyo SMILES quedó sustituido por el dibujo, con el botón que lo recupera de su última corrida.
 *
 * Dice qué pasó, qué hará el botón y si el dibujo guardado es la misma molécula. Sin pulsarlo, el caso no cambia.
 */
export function RecuperarLigando({ inputs, huellaVigente, caseRuns, ocupado, onRecuperar }: {
  inputs?: CaseInputs;
  /** Huella de la comprobación previa del caso, si sigue vigente. */
  huellaVigente?: string;
  caseRuns?: readonly CaseRun[];
  /** Hay una evaluación en marcha: no se cambia el ligando bajo sus pies. */
  ocupado: boolean;
  /** Restituye el SMILES y repite la comprobación previa. Devuelve su huella, o `null` si no se pudo comprobar. */
  onRecuperar: (smiles: string) => Promise<string | null>;
}) {
  const { t, locale } = useLanguage();
  const dibujo = dibujoEnVezDeSmiles(inputs);
  const corrida = dibujo ? corridaConSmiles(caseRuns) : null;
  const smiles = corrida?.ligandSmiles ?? null;
  const [parecido, setParecido] = useState<Parecido | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const montado = useRef(true);
  useEffect(() => { montado.current = true; return () => { montado.current = false; }; }, []);

  useEffect(() => {
    if (!dibujo || !smiles) return;
    const control = new AbortController();
    setParecido(null);
    void compararConElDibujo(smiles, dibujo, control.signal).then((p) => { if (!control.signal.aborted) setParecido(p); });
    return () => control.abort();
  }, [dibujo, smiles]);

  const recuperar = async () => {
    if (!corrida) return;
    setResultado({ estado: "comprobando", smiles: corrida.ligandSmiles, huella: null });
    const huella = await onRecuperar(corrida.ligandSmiles);
    if (!montado.current) return;
    const estado = !huella || !corrida.inputFingerprint ? "pendiente"
      : huella === corrida.inputFingerprint ? "corresponde" : "otra_configuracion";
    setResultado({ estado, smiles: corrida.ligandSmiles, huella });
  };

  const estado = resultado?.estado;
  const danado = dibujo !== null && estado !== "comprobando";
  // Lo que se dijo al recuperar deja de valer en cuanto se cambia la molécula o la configuración: se retira, no se queda.
  const vigente = estado === "comprobando" || (resultado !== null && inputs?.ligand?.inputSmiles === resultado.smiles
    && (estado === "pendiente" || huellaVigente === resultado.huella));
  if (!danado && !vigente) return null;
  return (
    <div
      role="status"
      data-testid="recuperar-ligando"
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 text-sm leading-6 sm:px-6 ${danado
        ? "border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] text-[var(--status-warning-text)]"
        : "border-[var(--border-light)] bg-[var(--surface-raised)] text-[var(--text)]"}`}
    >
      {danado ? (
        <>
          <div className="min-w-0 flex-1 basis-80 space-y-1">
            <p className="font-semibold">{t("ev_rescate_titulo")}</p>
            <p>{t("ev_rescate_que_paso")}{corrida && <> {t("ev_rescate_corridas_intactas")}</>}</p>
            {corrida ? (
              <>
                <p>{t("ev_rescate_que_hace", { fecha: formatRunMoment(corrida.startedAt, locale, t) })}</p>
                <p className="line-clamp-2 break-all font-mono text-xs leading-5" title={corrida.ligandSmiles}>{corrida.ligandSmiles}</p>
                <p className={parecido === "distinto" ? "font-semibold" : undefined}>
                  {t(parecido === "igual" ? "ev_rescate_igual" : parecido === "distinto" ? "ev_rescate_distinto"
                    : parecido === "sin_comprobar" ? "ev_rescate_sin_comprobar" : "ev_rescate_comparando")}
                </p>
              </>
            ) : <p>{t("ev_rescate_sin_corrida")}</p>}
          </div>
          {corrida && (
            <button type="button" className={BOTON} disabled={ocupado} onClick={() => void recuperar()}>
              <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t(parecido === "distinto" ? "ev_rescate_boton_distinto" : "ev_rescate_boton")}
            </button>
          )}
        </>
      ) : (
        <>
          <p className="min-w-0 flex-1">
            {t("ev_rescate_hecho")}{" "}
            {t(estado === "comprobando" ? "ev_rescate_comprobando" : estado === "corresponde" ? "ev_rescate_corresponde"
              : estado === "otra_configuracion" ? "ev_rescate_otra_configuracion" : "ev_rescate_pendiente")}
          </p>
          {estado !== "comprobando" && (
            <button type="button" className={BOTON} onClick={() => setResultado(null)}>{t("c_cerrar")}</button>
          )}
        </>
      )}
    </div>
  );
}

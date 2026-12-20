"use client";


import { useLanguage } from "@/context/LanguageContext";
/**
 * El resultado de M5-Zn tal como la corrida lo persistió. Sin recalcular nada.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * LA REGLA QUE ESTE COMPONENTE OBEDECE
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Sólo un resultado con estado explícito VALIDATED puede alimentar una
 *   decisión derivada. Cualquier otro estado queda excluido.
 *
 * Aquí eso significa dos cosas concretas:
 *
 *   1. **El estado se pinta, no se deduce.** Si el backend manda
 *      `REVIEW_INVALID_BENCHMARK_SITE`, esto muestra exactamente eso —aunque
 *      haya un número al lado y aunque el número sea alto—. La interfaz no
 *      "mejora" el estado, no lo interpreta y no lo oculta.
 *
 *   2. **El número no se presenta como conclusión.** Se muestra bajo un
 *      encabezado de auditoría, con su estado y su motivo pegados. Ocultarlo
 *      sería peor: dejaría de poder auditarse justo cuando hace falta.
 *
 * `m5_score` NO entra en `total_score`, ni en el ranking, ni en la
 * recomendación, ni en el veredicto — eso lo garantiza el backend y lo fija
 * `tests/test_invariante_solo_validated_decide.py`.
 */

import type { EvaluationResult } from "../../lib/types";

/** El único estado que habilita una conclusión. Lista blanca de un elemento. */
const ESTADO_HABILITANTE = "VALIDATED";

/** Los estados persistidos seleccionan el texto, incluso cuando llevan un score. */
const CLAVES_DE_ESTADO = new Map([
  ["VALIDATED", "pr_m5_estado_validado"],
  ["NOT_EVALUATED_MISSING_COMPONENT", "pr_m5_estado_falta_componente"],
  ["NOT_EVALUATED_PROTOCOL_NOT_EXECUTED", "pr_m5_estado_sin_ejecucion"],
  ["REVIEW_OUT_OF_VALIDATED_TARGET", "pr_m5_estado_otra_diana"],
  ["REVIEW_OUT_OF_VALIDATED_STRUCTURE", "pr_m5_estado_otra_estructura"],
  ["REVIEW_INVALID_BENCHMARK_SITE", "pr_m5_estado_sitio_incorrecto"],
  ["REVIEW_BENCHMARK_PROVENANCE_INCOMPLETE", "pr_m5_estado_procedencia_incompleta"],
  ["REVIEW_BENCHMARK_TOP1_NOT_METAL_COORDINATING", "pr_m5_estado_pose_sin_coordinacion"],
  ["BLOCKED_PROTOCOL_NOT_AVAILABLE", "pr_m5_estado_sin_protocolo"],
]);

export function ProtocoloM5Zn({ resultado }: { resultado: EvaluationResult }) {
  const { t } = useLanguage();
  const estado = resultado.m5_scientific_status;
  // Sin estado no hay bloque: la corrida no ejecutó M5-Zn.
  if (!estado) return null;

  const habilitado = estado === ESTADO_HABILITANTE;
  // Un estado desconocido tampoco habilita una conclusión.
  const clave = CLAVES_DE_ESTADO.get(estado) ?? "pr_m5_estado_desconocido";

  return (
    <section
      aria-label={t("pr_m5_protocol_label")}
      className="rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] p-4"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--text)]">
          {t(habilitado ? "pr_m5_applied_profile" : "pr_m5_applicability_check")}
        </h3>
        {resultado.m5_protocol_id && (
          <span className="break-all font-mono text-sm text-[var(--text)]">
            {resultado.m5_protocol_id}
          </span>
        )}
      </header>

      <p
        className={`mt-3 font-sans text-base font-bold leading-6 ${
          habilitado ? "text-[var(--status-ok-text)]" : "text-[var(--status-warning-text)]"
        }`}
      >
        {t(`${clave}_titulo`, { estado })}
      </p>
      <p className="mt-1 text-base leading-6 text-[var(--text)] font-sans">
        {t(`${clave}_detalle`)}
      </p>

      {resultado.m5_missing_components && resultado.m5_missing_components.length > 0 && (
        <p className="mt-2 font-sans text-base text-[var(--status-warning-text)] leading-6">
          {t("auto_ae7a55091885")} {resultado.m5_missing_components.join(", ")}
        </p>
      )}

      {resultado.m5_score != null && (
        <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3">
          <p className="font-sans text-sm uppercase tracking-wider text-[var(--text-secondary)]">
            {habilitado ? t("pr_m5_composite_score") : t("auto_0d93be49ed45")}
          </p>
          <p className="mt-1 font-sans text-lg text-[var(--text-secondary)]">
            {resultado.m5_score.toFixed(4)}
          </p>
          {!habilitado && (
            <p className="mt-1 text-base leading-6 text-[var(--status-warning-text)] font-sans">
              {t("pn_m5zn_no_entra")}
            </p>
          )}
        </div>
      )}

      {resultado.ums_warhead != null && (
        <p className="mt-3 font-sans text-base text-[var(--text)] leading-6">
          {t("auto_ff7cabb9c513")}{" "}
          <span className="text-[var(--text-secondary)]">
            {resultado.ums_warhead.toFixed(4)}
          </span>{" "}
          {t("auto_c8b9d71daaca")}
        </p>
      )}
    </section>
  );
}

export default ProtocoloM5Zn;

"use client";


import { useLanguage } from "@/context/LanguageContext";
import React from "react";
import { PuntoDeAnillo, angulosDeAnillo } from "./OrbeDeEvaluacion";

export type StageState = "pending" | "running" | "done" | "error" | "skipped";

export interface Stage {
  id: string;
  label: string;
  labelKey?: string;
  color: string;
  optional?: boolean; // se atenúa visualmente (no siempre corre en el pipeline)
}

/** Etiqueta del orb `properties` cuando la corrida NO pidió ADMET-AI. */
export const PROPERTIES_LABEL = "Propiedades";
/** Etiqueta del orb `properties` cuando la corrida SÍ pidió ADMET-AI. */
export const PROPERTIES_ADMET_LABEL = "Propiedades / ADMET";

// Orbs por defecto. `id` es el ID del ORB (no el stage_id SSE del backend);
// ProEvaluation mapea stage_id SSE → orb id (docking → vina, etc.).
//
// El orb `properties` va ANTES de `conformer` porque ése es su sitio en el
// registro del backend (`registry.py`: conformer depende de properties) y
// porque es donde de verdad se gasta el tiempo cuando ADMET-AI está activo.
// La etiqueta por defecto es la que NO afirma nada: sin una configuración que
// pida ADMET explícitamente, esta etapa es sólo el cálculo local de
// descriptores, y decir «ADMET» ahí sería atribuirle a la corrida un modelo
// que no llegó a cargarse.
export const DEFAULT_STAGES: Stage[] = [
  { id: "validation",  label: "Curación",         labelKey: "auto_e8ce83629e9c", color: "#94a3b8" },
  { id: "properties",  label: PROPERTIES_LABEL,   labelKey: "pr_tab_properties", color: "#818cf8" },
  { id: "conformer",   label: "3D ETKDG",         color: "#22d3ee" },
  { id: "vina",        label: "Vina",             color: "#a78bfa" },
  { id: "xgb",         label: "XGBoost",          color: "#60a5fa" },
  { id: "clgnn",       label: "CL-GNN",           color: "#34d399" },
  { id: "openmm",      label: "OpenMM",           color: "#f59e0b" },
  { id: "mmgbsa",      label: "MM-GBSA",          color: "#ec4899" },
];

export function stagesForPipeline(config?: {
  readonly enabled_stages?: readonly string[];
  readonly pro_mmgbsa?: boolean;
  readonly stage_params?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}): Stage[] {
  const enabled = new Set(
    config?.enabled_stages ??
      ["validation", "properties", "conformer", "docking", "xgb", "clgnn"],
  );
  // ADMET es opt-in, y aquí se lee igual que lo lee el backend
  // (`queue_handler.py`: `stage_params.properties.run_admet_ai`, ausente →
  // False). Sólo un `true` explícito cambia la etiqueta; cualquier otra cosa
  // —ausente, false, basura de un manifiesto viejo— deja «Propiedades».
  const admet = config?.stage_params?.properties?.run_admet_ai === true;
  return DEFAULT_STAGES.filter((stage) => {
    if (stage.id === "vina") return enabled.has("docking");
    if (stage.id === "mmgbsa") return config?.pro_mmgbsa === true;
    return enabled.has(stage.id);
  }).map((stage) =>
    stage.id === "properties"
      ? { ...stage, label: admet ? PROPERTIES_ADMET_LABEL : PROPERTIES_LABEL, labelKey: admet ? "pr_properties_admet" : "pr_tab_properties" }
      : stage,
  );
}

interface Props {
  stages?: Stage[];
  /** Estado por orb id: pending | running | done | error | skipped */
  stageStates?: Record<string, StageState>;
  /** Mensaje por orb id: error del stage o razón del skip */
  stageMessages?: Record<string, string>;
  isDone?: boolean;
  failed?: boolean;
  statusLabel?: string;
}

/** Puntos del anillo de cada etapa, cada 45°. */
const PUNTOS_POR_ETAPA = 8;
const ANGULOS_DE_ETAPA = angulosDeAnillo(PUNTOS_POR_ETAPA);

/**
 * El anillo de una etapa (2026-10-10). Simétrico: ocho puntos fijos a 45°, del mismo tamaño y a la misma distancia. Sólo
 * gira el de la etapa EN CURSO, con una estela de brillo; las pendientes lo enseñan quieto y tenue, así se ve cuál
 * trabaja. Antes giraban todas por igual y cada partícula variaba su radio y su brillo en cada fotograma desde
 * JavaScript (por eso el círculo se deformaba).
 */
function AnilloDeEtapa({ color, girando }: { color: string; girando: boolean }) {
  return (
    <div aria-hidden="true" data-testid="anillo-etapa" data-girando={girando}
      className={`absolute inset-0 ${girando ? "motion-safe:animate-giro" : ""}`} style={girando ? { animationDuration: "1.2s" } : undefined}>
      {ANGULOS_DE_ETAPA.map((angulo, j) => (
        <PuntoDeAnillo key={angulo} angulo={angulo} radio={22} tam={3} color={color}
          opacidad={girando ? 0.2 + (0.8 * j) / (PUNTOS_POR_ETAPA - 1) : 0.3}
          brillo={girando ? `0 0 6px ${color}80` : undefined} />
      ))}
    </div>
  );
}

export function PipelineTimeline({
  stages = DEFAULT_STAGES,
  stageStates = {},
  stageMessages = {},
  isDone = false,
  failed = false,
  statusLabel,
}: Props) {
  const { t } = useLanguage();
  const finishedCount = stages.filter((s) => stageStates[s.id] === "done" || stageStates[s.id] === "error" || stageStates[s.id] === "skipped").length;

  return (
    <div className="w-full max-w-[1100px] flex flex-col items-center gap-10 py-16">
      {/* Timeline */}
      <div className="relative flex w-full flex-wrap items-start justify-center gap-x-6 gap-y-5 px-4 sm:px-8">
        {/* Connector line under all nodes (static base) */}
        <div className="absolute left-8 right-8 top-1/2 -translate-y-1/2 h-px bg-[var(--surface-raised)] z-0" />

        {/* Brillo que recorre la línea mientras corre: CSS, se apaga al terminar */}
        {!isDone && !failed && (
          <div aria-hidden="true" data-testid="barrido" className="absolute left-8 right-8 top-1/2 -translate-y-1/2 h-px overflow-hidden z-0">
            <div className="h-full w-1/4 bg-gradient-to-r from-transparent via-[var(--accent-strong)] to-transparent opacity-60 motion-safe:animate-barrido" />
          </div>
        )}

        {/* Nodes */}
        {stages.map((s) => {
          const state = stageStates[s.id] ?? "pending";
          const isRunning = state === "running";
          const isDoneNode = state === "done";
          const isError = state === "error";
          const isSkipped = state === "skipped";
          const message = stageMessages[s.id];

          return (
            <div
              key={s.id}
              data-etapa={s.id}
              className="relative z-10 flex flex-col items-center gap-3"
            >
              {/* Orbiting particles container */}
              <div className="relative w-[56px] h-[56px] flex items-center justify-center">
                {/* Glow halo */}
                <div
                  className="absolute inset-0 rounded-full"
                  style={{
                    background: isError
                      ? "radial-gradient(circle, #ef444422 0%, transparent 65%)"
                      : isSkipped
                      ? "radial-gradient(circle, #64748b22 0%, transparent 65%)"
                      : `radial-gradient(circle, ${s.color}22 0%, transparent 65%)`,
                  }}
                />

                {/* Anillo: gira sólo en la etapa en curso; no hay en done/error/skipped */}
                {!isDoneNode && !isError && !isSkipped && <AnilloDeEtapa color={s.color} girando={isRunning} />}

                {/* Central dot (node core) — estado visual */}
                {isDoneNode ? (
                  <div className="relative w-6 h-6 rounded-full z-10 flex items-center justify-center bg-[var(--status-ok-bg)] border border-[var(--status-ok-text)]">
                    <span className="text-[var(--status-ok-text)] font-black text-sm leading-none">✓</span>
                  </div>
                ) : isError ? (
                  <div className="relative w-6 h-6 rounded-full z-10 flex items-center justify-center bg-[var(--status-error-bg)] border border-[var(--status-error-text)]">
                    <span className="text-[var(--status-error-text)] font-black text-sm leading-none">✕</span>
                  </div>
                ) : isSkipped ? (
                  <div className="relative w-2.5 h-2.5 rounded-full z-10" style={{ backgroundColor: "#64748b", boxShadow: "0 0 8px #64748b60" }} />
                ) : (
                  <div
                    className={`relative w-2 h-2 rounded-full z-10 ${isRunning ? "motion-safe:animate-respira" : ""}`}
                    style={{
                      backgroundColor: s.color,
                      boxShadow: isRunning
                        ? `0 0 12px ${s.color}, 0 0 24px ${s.color}90`
                        : `0 0 8px ${s.color}, 0 0 16px ${s.color}60`,
                    }}
                  />
                )}
              </div>

              {/* Label + estado */}
              <span
                className={`text-sm font-sans font-bold uppercase tracking-wider whitespace-nowrap ${isDoneNode ? "text-[var(--status-ok-text)]" : isError ? "text-[var(--status-error-text)]" : isSkipped ? "text-[var(--text-secondary)]" : "text-[var(--accent-strong)]"}`}
              >
                {t(s.labelKey ?? s.label)}
              </span>

              {isRunning && <span className="text-xs text-[var(--text-secondary)]">{t("auto_bbaf37d0b894")}</span>}

              {/* Mensaje de error / razón de skip */}
              {(isError || isSkipped) && message && (
                <span
                  className={`text-sm font-mono leading-tight max-w-[140px] text-center ${isError ? "text-[var(--status-error-text)]" : "text-[var(--text-secondary)]"}`}
                >
                  {message}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Status pill */}
      <div
        className={`flex items-center gap-2 px-4 py-1.5 rounded-full border ${
          failed
            ? "bg-[var(--status-error-bg)] border-[var(--status-error-text)]"
            : isDone
            ? "bg-[var(--status-ok-bg)] border-[var(--status-ok-text)]"
            : "bg-[var(--surface-raised)] border-[var(--border-light)]"
        }`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full ${!isDone && !failed ? "bg-[var(--accent-fill)] animate-pulse" : failed ? "bg-[var(--status-error-text)]" : "bg-[var(--status-ok-text)]"}`}
        />
        <span className={`text-sm font-sans uppercase tracking-widest ${failed ? "text-[var(--status-error-text)]" : isDone ? "text-[var(--status-ok-text)]" : "text-[var(--accent-strong)]"}`}>
          {statusLabel ?? (failed ? t("auto_68203f940913") : isDone ? t("pn_flow_pipeline_completed") : t("auto_7f1be5e1eb6d"))}
        </span>
        {!isDone && !failed && finishedCount > 0 && (
          <span className="text-sm font-mono text-[var(--text-secondary)]">
            {finishedCount}/{stages.length} {t("pr_timeline_etapas")}
          </span>
        )}
      </div>
    </div>
  );
}

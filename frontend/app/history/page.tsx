"use client";

import { presentError } from "../../lib/frontendError";

/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V4
 * Historial: jerarquía editorial para datos reales, con todas las operaciones existentes. */

import { useLanguage } from "../../context/LanguageContext";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ClipboardCheck, Download, X } from "lucide-react";

import { GUEST_TRANSFERRED_EVENT } from "../../lib/traspaso";
import { useAuth } from "../../lib/auth";
import { useKeepAliveActive } from "../../context/KeepAliveContext";
import { getEvaluationHistory, getUserStats, downloadCertificate } from "../../lib/api";
import { downloadRunReceipt } from "../../lib/history";
import { pedirPreparacion } from "@/lib/peticionDePreparacion";
import { pedirMoldex } from "@/lib/peticionDeMoldex";
import type { EvaluationSummary, HistoryResponse, UserStats } from "../../lib/types";
import { EmptyState } from "../../components/ui/EmptyState";
import { formatearAfinidad } from "../../lib/formatoNumerico";

// Con hora: una molécula se evalúa varias veces el mismo día y cada corrida es su
// propia fila. Sin la hora, dos corridas de la misma molécula con cifras iguales
// se veían como una fila repetida (o como una evaluación sobrescrita).
function formatDate(dateStr: string, locale: string) {
  return new Date(dateStr).toLocaleString(locale === "en" ? "en-US" : "es-MX", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function HistoryPage() {
  const { t, locale } = useLanguage();
  const { user, isGuest, isLoading: authLoading } = useAuth();
  // FIX (keep-alive): /history no se desmonta (KeepAliveLayout). Recargar al
  // volver a esta ruta para que las evaluaciones recién hechas aparezcan.
  const isActive = useKeepAliveActive();
  const [historyResult, setHistoryResult] = useState<{ userId: string; data: HistoryResponse } | null>(null);
  // Conservar la tabla durante una actualización, sólo si pertenece a esta cuenta.
  const history = historyResult?.userId === user?.user_id ? historyResult?.data ?? null : null;
  const [statsResult, setStatsResult] = useState<{ userId: string; data: UserStats } | null>(null);
  const stats = statsResult?.userId === user?.user_id ? statsResult?.data : null;
  const [intento, setIntento] = useState(0);
  const [copyResult, setCopyResult] = useState<{ userId: string; copied: boolean } | null>(null);
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState("created_at");
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");
  const [statusFilter, setStatusFilter] = useState<"" | "evaluated" | "failed">("");
  const [targetInput, setTargetInput] = useState("");
  const [targetFilter, setTargetFilter] = useState("");
  const [smilesInput, setSmilesInput] = useState("");
  const [smilesFilter, setSmilesFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Refresco silencioso: si falla al volver a la pestaña se conserva la tabla
  // visible, pero se declara que puede estar desactualizada y se ofrece reintentar.
  const [staleRefreshFailed, setStaleRefreshFailed] = useState(false);
  const [lastSuccessfulRefreshAt, setLastSuccessfulRefreshAt] = useState<number | null>(null);
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const lastRefreshAttemptRef = useRef(0);

  const hasActiveFilters = Boolean(statusFilter || targetFilter || smilesFilter);
  const hasDraftFilters = Boolean(statusFilter || targetInput.trim() || smilesInput.trim());

  // Debounce de entradas de texto para no lanzar una petición por cada tecla.
  useEffect(() => {
    const nextTarget = targetInput.trim();
    const nextSmiles = smilesInput.trim();
    if (nextTarget === targetFilter && nextSmiles === smilesFilter) return;
    const timer = setTimeout(() => {
      setTargetFilter(nextTarget);
      setSmilesFilter(nextSmiles);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [targetInput, smilesInput, targetFilter, smilesFilter]);

  const clearFilters = () => {
    setStatusFilter("");
    setTargetInput("");
    setTargetFilter("");
    setSmilesInput("");
    setSmilesFilter("");
    setPage(1);
  };

  const fetchHistoryPage = () => hasActiveFilters
    ? getEvaluationHistory(page, 20, sortBy, sortOrder, statusFilter || undefined, {
        targetPdbId: targetFilter || undefined,
        smilesContains: smilesFilter || undefined,
      })
    : getEvaluationHistory(page, 20, sortBy, sortOrder);

  const copiar = async (taskId: string) => {
    if (!user) return;
    let copied = false;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(taskId);
        copied = true;
      }
    } catch { /* El mensaje distingue el fallo de una copia confirmada. */ }
    setCopyResult({ userId: user.user_id, copied });
  };

  // Al cambiar de página u orden, conservar las filas hasta recibir la respuesta.
  // El indicador de carga sustituye la tabla sólo en la primera consulta.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    fetchHistoryPage()
      .then((data) => {
        if (!cancelled) {
          setHistoryResult({ userId: user.user_id, data });
          setLastSuccessfulRefreshAt(Date.now());
          setStaleRefreshFailed(false);
        }
      })
      .catch((e) => { if (!cancelled) setLoadError(presentError(e, t)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, page, sortBy, sortOrder, statusFilter, targetFilter, smilesFilter, t, intento]);

  // Fetch stats
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    getUserStats()
      .then((data) => { if (!cancelled) setStatsResult({ userId: user.user_id, data }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user, intento]);

  useEffect(() => {
    const onTransferred = () => {
      setIntento((n) => n + 1);
    };
    window.addEventListener(GUEST_TRANSFERRED_EVENT, onTransferred);
    return () => window.removeEventListener(GUEST_TRANSFERRED_EVENT, onTransferred);
  }, []);

  // Al VOLVER a la pestaña (keep-alive) se refresca en silencio: la tabla que había se queda hasta que llega la nueva,
  // sin «cargando». Antes `isActive` no cambiaba nunca (el layout no daba el contexto) y una evaluación nueva no
  // aparecía al volver; con el contexto y el «cargando» de siempre, cada vuelta habría parpadeado.
  // Un fallo aquí ya no se silencia: se marca `staleRefreshFailed` y se muestra un aviso con reintento.
  const vistaAntes = useRef(isActive);
  useEffect(() => {
    const volvio = isActive && !vistaAntes.current;
    vistaAntes.current = isActive;
    const reintentoPedido = refreshAttempt !== lastRefreshAttemptRef.current;
    if (reintentoPedido) lastRefreshAttemptRef.current = refreshAttempt;
    if ((!volvio && !reintentoPedido) || !user) return;
    let cancelled = false;
    const refrescar = async () => {
      const [historial, estadisticas] = await Promise.allSettled([
        fetchHistoryPage(),
        getUserStats(),
      ]);
      if (cancelled) return;
      let completo = true;
      if (historial.status === "fulfilled") {
        setHistoryResult({ userId: user.user_id, data: historial.value });
      } else {
        completo = false;
      }
      if (estadisticas.status === "fulfilled") {
        setStatsResult({ userId: user.user_id, data: estadisticas.value });
      } else {
        completo = false;
      }
      if (completo) {
        setStaleRefreshFailed(false);
        setLastSuccessfulRefreshAt(Date.now());
      } else {
        setStaleRefreshFailed(true);
      }
    };
    void refrescar();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, user, page, sortBy, sortOrder, statusFilter, targetFilter, smilesFilter, refreshAttempt]);

  // ── ESTADO 1/3: Auth cargando (ThinkingOrb processing, cohesivo con /moldex loader) ──
  if (authLoading) {
    return (
      <EmptyState
        orbState="processing"
        title={t("pg_hist_verificando")}
      />
    );
  }

  // ── ESTADO 2/3: No autenticado (ThinkingOrb idle, ritual de autenticación) ──
  if (!user) {
    return (
      <EmptyState
        orbState="idle"
        title={t("pg_hist_acceso_bloqueado")}
        description={
          <>
            {t("pg_hist_privado")}
          </>
        }
        ritual={[
          { n: "1", t: t("pg_hist_ritual_inicia"),  d: t("auto_121e3999ff64") },
          { n: "2", t: t("pg_hist_ritual_conecta"), d: t("pg_hist_ritual_solana") },
          { n: "3", t: t("pg_hist_ritual_accede"),  d: t("pg_hist_ritual_firmado") },
        ]}
        ctaHref="/login"
        ctaLabel={t("c_iniciar_sesion")}
        footerStatus={t("pg_hist_footer_sesiones")}
      />
    );
  }

  return (
    <div className="bg-[var(--bg)] text-[var(--text)]">
      <div className="mx-auto flex min-h-[calc(100dvh-3.5rem-1px)] max-w-[1500px] flex-col px-4 pb-16 pt-8 sm:px-7 lg:px-10">
      {/* ── Header ── */}
      <section className="mb-10 flex flex-wrap items-end justify-between gap-6 border-b border-[var(--border)] pb-8">
        <div className="max-w-3xl">
          <p className="mb-3 font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-[var(--accent-strong)]">Moldex / {t("pg_hist_titulo")}</p>
          <h1 className="font-display text-3xl font-bold leading-[1.08] tracking-tight sm:text-4xl lg:text-5xl">{t("pg_hist_titulo")}</h1>
          <p className="mt-4 max-w-2xl text-sm leading-6 text-[var(--text-secondary)]">
          {t("pg_hist_descripcion")} <span className="font-medium">Moldex</span>.
          </p>
          <p className="mt-2 max-w-2xl text-xs leading-5 text-[var(--text-secondary)]">{t("pg_hist_vina_condition")}</p>
        </div>
        {history && (
          <div className="border-l-2 border-[var(--accent-strong)] pl-4 text-right">
            <span className="block font-display text-3xl font-bold tabular-nums">{history.total}</span>
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pg_hist_stat_total")}</span>
          </div>
        )}
      </section>

      {/* ── Stats ── */}
      {stats && (
        <section aria-label={t("pg_hist_titulo")} className="mb-9 grid grid-cols-2 border border-[var(--border)] bg-[var(--bg-card)] sm:grid-cols-4">
          <StatCard label={t("pg_hist_stat_total")} value={stats.total_evaluations} />
          <StatCard label={t("lo_filtro_completadas")} value={stats.completed_evaluations} color="text-[var(--categoria-hallazgo)]" />
          <StatCard label={t("lo_filtro_fallidas")} value={stats.failed_evaluations} color="text-[var(--categoria-refutacion)]" />
          <StatCard label={t("pg_hist_targets_unicos")} value={stats.unique_targets} />
        </section>
      )}

      {/* ── Controls ── */}
      <section className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pg_hist_ordenar")}</span>
          {[
            { key: "created_at", label: t("pg_hist_orden_fecha") },
            { key: "affinity_kcal", label: t("c_afinidad") },
          ].map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={sortBy === opt.key}
              onClick={() => { setSortBy(opt.key); setPage(1); }}
              className={`min-h-9 cursor-pointer border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] ${
                sortBy === opt.key
                  ? "border-[var(--accent-strong)] bg-[var(--bg-secondary)] text-[var(--text)]"
                  : "border-[var(--border)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:border-[var(--border-light)] active:bg-[var(--bg-secondary)]"
              }`}
            >
              {opt.label}
            </button>
          ))}
          <button
            type="button"
            aria-label={t(sortOrder === "desc" ? "pg_hist_orden_desc" : "pg_hist_orden_asc")}
            title={t(sortOrder === "desc" ? "pg_hist_orden_desc" : "pg_hist_orden_asc")}
            onClick={() => { setSortOrder((prev) => (prev === "desc" ? "asc" : "desc")); setPage(1); }}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 border border-[var(--border)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-light)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
          >
            {sortOrder === "desc" ? <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{t(sortOrder === "desc" ? "pg_hist_orden_desc" : "pg_hist_orden_asc")}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="history-filter-target" className="sr-only">{t("pg_hist_filtrar_receptor")}</label>
          <input
            id="history-filter-target"
            type="text"
            value={targetInput}
            onChange={(e) => setTargetInput(e.target.value)}
            placeholder={t("pg_hist_receptor_placeholder")}
            aria-label={t("pg_hist_filtrar_receptor")}
            className="min-h-9 w-32 border border-[var(--text-dim)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-xs text-[var(--text)] placeholder:text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
          />

          <label htmlFor="history-filter-status" className="sr-only">{t("pg_hist_filtrar_estado")}</label>
          <select
            id="history-filter-status"
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value as "" | "evaluated" | "failed"); setPage(1); }}
            aria-label={t("pg_hist_filtrar_estado")}
            className="min-h-9 cursor-pointer border border-[var(--text-dim)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
          >
            <option value="">{t("pg_hist_estado_todos")}</option>
            <option value="evaluated">{t("lo_filtro_completadas")}</option>
            <option value="failed">{t("lo_filtro_fallidas")}</option>
          </select>

          <label htmlFor="history-filter-smiles" className="sr-only">{t("pg_hist_filtrar_smiles")}</label>
          <input
            id="history-filter-smiles"
            type="search"
            value={smilesInput}
            onChange={(e) => setSmilesInput(e.target.value)}
            placeholder={t("pg_hist_smiles_placeholder")}
            aria-label={t("pg_hist_filtrar_smiles")}
            className="min-h-9 w-44 border border-[var(--text-dim)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-xs text-[var(--text)] placeholder:text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] sm:w-52"
          />

          {hasDraftFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] transition-colors hover:border-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("pg_hist_limpiar_filtros")}</span>
            </button>
          )}
        </div>
      </section>

      {/* ── Error ── */}
      {copyResult && copyResult.userId === user?.user_id && <p role="status" className="mb-4 text-sm text-[var(--text-secondary)]">{t(copyResult.copied ? "pg_hist_id_copiado" : "pg_hist_copia_fallida")}</p>}
      {loadError && <section className="mb-4 border border-[var(--border-light)] bg-[var(--bg-secondary)] p-4">
        <p role="alert" className="whitespace-pre-wrap text-xs text-[var(--text)]">{loadError}</p>
        <button type="button" onClick={() => setIntento((value) => value + 1)} className="mt-2 text-sm font-semibold underline focus-visible:outline-2">{t("c_reintentar")}</button>
      </section>}
      {error && (
        <section role="alert" className="mb-4 border border-[var(--border-light)] bg-[var(--bg-secondary)] p-4">
          <pre className="whitespace-pre-wrap text-xs text-[var(--text)]">{error}</pre>
        </section>
      )}
      {staleRefreshFailed && (
        <section
          role="status"
          className="mb-4 flex flex-wrap items-center gap-3 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-4 py-3 text-xs leading-relaxed text-[var(--text)]"
        >
          <span className="min-w-0 flex-1">
            {t("pg_hist_desactualizado")}
            {lastSuccessfulRefreshAt !== null && (
              <> {t("pg_hist_desactualizado_hora", {
                hora: formatDate(new Date(lastSuccessfulRefreshAt).toISOString(), locale),
              })}</>
            )}
          </span>
          <button
            type="button"
            onClick={() => setRefreshAttempt((value) => value + 1)}
            className="min-h-8 shrink-0 cursor-pointer border border-[var(--border-light)] bg-[var(--bg-card)] px-3 py-1 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
          >
            {t("c_reintentar")}
          </button>
        </section>
      )}

      {/* ── Loading ── */}
      {loading && !history && (
        <div className="flex items-center gap-3 border border-[var(--border)] bg-[var(--bg-card)] px-5 py-8 text-sm text-[var(--text-secondary)]" role="status">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-[var(--accent-strong)] border-t-transparent" />
          {t("pg_hist_cargando")}
        </div>
      )}

      {/* ── Table / ── EmptyState para logueado sin evaluaciones ── */}
      {history && (
        <div aria-busy={loading} className={history.items.length === 0 ? "flex flex-1 flex-col" : undefined}>
          {history.items.length === 0 ? (
            hasActiveFilters ? (
              <div className="flex flex-col items-start gap-3 border border-[var(--border)] bg-[var(--bg-card)] p-6">
                <p className="text-sm text-[var(--text-secondary)]">{t("pg_hist_sin_coincidencias")}</p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3 py-1.5 text-xs font-semibold text-[var(--text)] transition-colors hover:border-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("pg_hist_limpiar_filtros")}</span>
                </button>
              </div>
            ) : (
            // ── ESTADO 3/3: Logueado, sin historial (ThinkingOrb idle, ritual de workflow) ──
            <EmptyState
              orbState="idle"
              title={t("pg_hist_en_espera")}
              className="flex-1"
              description={
                <>
                  {t("pg_hist_vacio")}
                </>
              }
              ritual={[
                { n: "1", t: t("mx_paso_disena"), d: t("mx_paso_disena_d") },
                { n: "2", t: t("mx_paso_acopla"),  d: t("mx_paso_acopla_vina_d") },
                { n: "3", t: t("mx_paso_guarda"), d: t("pg_hist_ritual_conservar") },
              ]}
              ctaHref="/evaluation"
              ctaLabel={t("c_lanzar_pipeline")}
              footerStatus={t("pg_hist_footer_evaluaciones", { user: isGuest ? t("pg_nav_sesion_local") : (user?.email ?? user?.username ?? "local") })}
            />
            )
          ) : (
            <div className="overflow-x-auto border border-[var(--border)] bg-[var(--bg-card)]">
              <table className="w-full min-w-[700px] table-fixed border-collapse text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--bg-secondary)]">
                  <tr>
                    <th className="px-4 py-4 text-left font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">SMILES</th>
                    <th className="w-20 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">{t("pg_hist_th_target")}</th>
                    <th className="w-24 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">{t("c_estado")}</th>
                    <th className="w-28 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">{t("pg_hist_th_corrida")}</th>
                    <th className="w-32 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">{t("pg_hist_afinidad_vina")}</th>
                    <th className="hidden w-16 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)] xl:table-cell">{t("pg_hist_th_mw")}</th>
                    <th className="hidden w-20 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)] xl:table-cell">Lipinski</th>
                    <th className="hidden w-16 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)] xl:table-cell">QED</th>
                    <th className="w-24 px-2 py-4 text-center font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">{t("pg_hist_th_recibo")}</th>
                    <th className="w-32 px-3 py-4 text-right font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">{t("pg_hist_th_fecha")}</th>
                  </tr>
                </thead>
                <tbody>
                  {history.items.map((item: EvaluationSummary) => (
                    <tr
                      key={item.task_id ?? item.molecule_id}
                      className="border-b border-[var(--border)] transition-colors last:border-b-0 hover:bg-[var(--bg-secondary)]"
                    >
                      <td className="max-w-[240px] px-4 py-4 font-mono text-[11px] text-[var(--text)]">
                        <span className="block truncate" title={item.smiles}>{item.smiles}</span>
                        <dl className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-[10px] text-[var(--text-secondary)] xl:hidden">
                          <div><dt className="inline">{t("pg_hist_th_mw")}</dt> <dd className="inline">{item.molecular_weight?.toFixed(0) ?? "—"}</dd></div>
                          <div><dt className="inline">Lipinski</dt> <dd className="inline">{item.lipinski_pass == null ? "—" : item.lipinski_pass ? "✓" : "✗"}</dd></div>
                          <div><dt className="inline">QED</dt> <dd className="inline">{item.qed?.toFixed(2) ?? "—"}</dd></div>
                        </dl>
                        {item.is_saved && (
                          <Link
                            href="/moldex"
                            onClick={() => pedirMoldex({ moleculeId: item.molecule_id, taskId: item.task_id ?? undefined })}
                            className="mt-1 inline-flex items-center gap-1 border border-[var(--accent)] px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-[var(--accent-strong)] transition-colors hover:bg-[var(--bg-secondary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                            title={t("pg_hist_promovida_moldex")}
                            aria-label={t("pg_hist_abrir_moldex_label")}
                          >
                            Moldex
                          </Link>
                        )}
                      </td>
                      <td className="px-3 py-4 text-center font-mono font-semibold text-[var(--text-secondary)]">{item.target_pdb_id}</td>
                      <td className="px-2 py-4 text-center">
                        <StatusBadge status={item.status} />
                      </td>
                      {/*
                        HIST-INT-004 + HI-05. La corrida es la identidad con la que se recupera el
                        snapshot inmutable (EVAL-P0-02): permite copiar su task_id o pasarla a
                        Preparación para auditar el caso que la contiene.
                      */}
                      <td className="px-2 py-4 text-center">
                        {item.task_id ? (
                          <div className="flex flex-col items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void copiar(item.task_id as string)}
                              className="cursor-pointer whitespace-nowrap border border-transparent px-1 py-0.5 font-mono text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-light)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                              title={t("pg_hist_copiar_id", { taskId: item.task_id })}
                              aria-label={t("pg_hist_copiar_id_corto", { taskId: item.task_id })}
                            >
                              {item.task_id.slice(0, 8)}…
                            </button>
                            {ESTADOS_COMPLETADOS.has(item.status) && (
                              <Link
                                href="/preparacion"
                                onClick={() => pedirPreparacion({
                                  taskId: item.task_id as string,
                                  etiqueta: `${item.target_pdb_id} · ${(item.task_id as string).slice(0, 8)}`,
                                })}
                                className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--accent-strong)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                                title={t("pg_hist_abrir_preparacion_label", { taskId: item.task_id })}
                                aria-label={t("pg_hist_abrir_preparacion_label", { taskId: item.task_id })}
                              >
                                <ClipboardCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>{t("pg_hist_abrir_preparacion")}</span>
                              </Link>
                            )}
                          </div>
                        ) : (
                          <span
                            className="font-mono text-xs text-[var(--text-dim)]"
                            title={t("pg_hist_anterior_task_id")}
                          >
                            —
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-4 text-center font-mono tabular-nums text-[var(--text)]">
                        {formatearAfinidad(item.affinity_kcal, " kcal/mol")}
                        {/* La afinidad conserva la condición del protocolo de origen. */}
                        {item.protocolo_vigente === false && (
                          <span className="mt-1 block text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--categoria-corrigendum)]" title={t("pg_hist_protocolo_d")}>
                            {t("pg_protocolo_anterior")}
                          </span>
                        )}
                      </td>
                      <td className="hidden px-3 py-4 text-center font-mono tabular-nums text-[var(--text-secondary)] xl:table-cell">
                        {item.molecular_weight != null ? item.molecular_weight.toFixed(0) : "—"}
                      </td>
                      <td className="hidden px-3 py-4 text-center xl:table-cell">
                        {item.lipinski_pass != null ? (
                          item.lipinski_pass ? (
                            <span className="font-bold text-[var(--categoria-hallazgo)]">✓</span>
                          ) : (
                            <span className="font-bold text-[var(--categoria-refutacion)]">✗</span>
                          )
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="hidden px-3 py-4 text-center font-mono tabular-nums text-[var(--text-secondary)] xl:table-cell">
                        {item.qed != null ? item.qed.toFixed(2) : "—"}
                      </td>
                      <td className="px-3 py-4 text-center">
                        {item.blockchain_tx_id ? (
                          <button
                            type="button"
                            onClick={() => { void (item.task_id ? downloadRunReceipt(item.task_id) : downloadCertificate(item.molecule_id)).catch((cause) => setError(presentError(cause, t))); }}
                            className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 border border-[var(--border-light)] px-2 py-1 text-xs font-bold text-[var(--text)] transition-colors hover:border-[var(--accent-strong)] hover:text-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                            title={t("pg_hist_descargar_recibo")}
                            aria-label={t("pg_hist_descargar_recibo")}
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              PDF
                          </button>
                        ) : (
                          <span className="text-xs text-[var(--text-dim)]">{t("pg_hist_sin_recibo")}</span>
                        )}
                      </td>
                      <td className="px-3 py-4 text-right font-mono text-[11px] text-[var(--text-dim)]">
                        {item.created_at ? formatDate(item.created_at, locale) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* ── Pagination ── */}
          {history.total > history.page_size && (
            <div className="mt-5 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={loading || page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="min-h-9 cursor-pointer border border-[var(--border-light)] bg-[var(--bg-card)] px-3 py-1.5 text-xs text-[var(--text)] transition-colors hover:border-[var(--accent)] active:bg-[var(--bg-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("auto_87b0f80933cd")}
              </button>
              <span className="font-mono text-[11px] tabular-nums text-[var(--text-dim)]">
                {t("auto_b3a7f96a26dc")} {history.page} {t("auto_600ccd1b7156")} {Math.ceil(history.total / history.page_size)}
              </span>
              <button
                type="button"
                disabled={loading || !history.has_next}
                onClick={() => setPage((p) => p + 1)}
                className="min-h-9 cursor-pointer border border-[var(--border-light)] bg-[var(--bg-card)] px-3 py-1.5 text-xs text-[var(--text)] transition-colors hover:border-[var(--accent)] active:bg-[var(--bg-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("auto_c6e084bf5a4a")}
              </button>
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
}

// ── Sub-components ──

function StatCard({
  label,
  value,
  color = "text-[var(--text)]",
}: {
  label: string;
  value: string | number;
  color?: string;
}) {
  return (
    <div className="flex min-h-[108px] flex-col justify-between border-b border-r border-[var(--border)] p-4 last:border-r-0 lg:border-b-0">
      <div className="font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">{label}</div>
      <div className={`font-display text-2xl font-bold tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

/**
 * HIST-FE-003. Los estados que la DB produce son los de `MoleculeStatus`, en minúscula:
 * `pending`, `validated`, `docking`, `evaluated`, `failed`. El mapa anterior sólo conocía
 * nombres de tarea Celery —`SUCCESS`, `FAILURE`, `PENDING`, `running`, `completed`—, así
 * que el estado MÁS común, una evaluación terminada, caía al `??` y se pintaba crudo y en
 * inglés: «evaluated» en Historial contra «Completada» en Evaluación, para la misma corrida.
 *
 * Las claves antiguas se conservan porque una respuesta heredada aún puede traerlas.
 */
const ESTADOS_COMPLETADOS = new Set(["evaluated", "completed", "SUCCESS"]);

const ESTADO_MOLECULA: Record<string, { bg: string; text: string; clave: string }> = {
  // MoleculeStatus — core/models.py
  pending: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-corrigendum)]", clave: "c_pendiente" },
  validated: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--text-secondary)]", clave: "pg_hist_estado_validada" },
  docking: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-medicion)]", clave: "pg_hist_estado_en_curso" },
  evaluated: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-hallazgo)]", clave: "pg_hist_estado_completada" },
  failed: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-refutacion)]", clave: "pg_hist_estado_fallida" },
  // Nombres de tarea heredados
  completed: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-hallazgo)]", clave: "pg_hist_estado_completada" },
  SUCCESS: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-hallazgo)]", clave: "pg_hist_estado_completada" },
  FAILURE: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-refutacion)]", clave: "pg_hist_estado_fallida" },
  running: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-medicion)]", clave: "pg_hist_estado_en_curso" },
  PENDING: { bg: "bg-[var(--bg-secondary)]", text: "text-[var(--categoria-corrigendum)]", clave: "c_pendiente" },
};

function StatusBadge({ status }: { status: string }) {
  const { t } = useLanguage();
  const c = ESTADO_MOLECULA[status];
  return (
    <span
      className={`inline-block max-w-full border border-[var(--border)] px-1.5 py-1 font-mono text-[10px] font-semibold uppercase [overflow-wrap:anywhere] ${
        c ? `${c.bg} ${c.text}` : "bg-[var(--bg-secondary)] text-[var(--text-secondary)]"
      }`}
    >
      {c ? t(c.clave) : status}
    </span>
  );
}

"use client";

// =====================================================================
// CaseSidebar — casos persistentes, no una lista de moléculas
// =====================================================================
//
// Modelo mental de espacio de trabajo persistente: la barra guarda CASOS, y un
// caso sobrevive a la sesión. No lista moléculas ni corridas — ésas viven
// dentro del caso.
//
// UN CASO ROTO SIGUE SIENDO UN CASO. Las filas `unavailable` se muestran con su
// razón visible y con las acciones que tienen sentido para ESE fallo. Omitirlas
// —lo que hacía la versión anterior— hacía desaparecer un caso sin explicación
// y sin forma de recuperarlo.
//
// Escritorio: columna fija de 272 px. Móvil: el contenedor la convierte en
// panel; aquí sólo se garantiza que nada fuerce scroll horizontal (`min-w-0` +
// `truncate` en cada fila).

import { useEffect, useMemo, useRef, useState } from "react";
import { useLanguage, type ValoresDeTraduccion } from "../../context/LanguageContext";
import {
  AlertTriangle, Archive, ArchiveRestore, FolderOpen, PanelLeftClose, Pencil, Pin, PinOff, Plus, Search, Trash2,
} from "lucide-react";

import { CaseRowMenu, type CaseRowMenuItem } from "./CaseRowMenu";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { separarFijados } from "../../lib/cases/fijados";
import { filterCaseEntries } from "../../lib/cases/repository";
import { presentError } from "../../lib/frontendError";
import {
  isTerminalRunState,
  presentCaseErrorDetail,
  type CaseIndexEntry,
  type CaseRecoveryAction,
} from "../../lib/cases/types";

export interface CaseSidebarProps {
  readonly cases: readonly CaseIndexEntry[];
  readonly activeCaseId: string | null;
  readonly loading: boolean;
  readonly onSelect: (id: string) => void;
  readonly onCreate: () => void;
  readonly onArchive: (id: string, archived: boolean) => void;
  readonly onReveal?: (id: string) => void;
  readonly onDelete?: (id: string) => void;
  readonly onRecover: (id: string, action: CaseRecoveryAction) => void;
  /** Cambia el nombre visible del caso; `false` si no se pudo (el error lo enseña el área de trabajo). */
  readonly onRename?: (id: string, name: string) => Promise<boolean>;
  /** Ids fijados, en el orden de la subsección «Fijados». */
  readonly pinnedIds?: readonly string[];
  readonly onTogglePin?: (id: string) => void;
  /**
   * Si se ve «Nuevo caso» en la cabecera. Mientras el área central enseña su
   * «Crear un caso», este se oculta: dos botones con la misma acción hacen
   * dudar de cuál es el bueno (propietario, 2026-11-16 y 2026-12-02).
   */
  readonly showCreate?: boolean;
  readonly canReveal: boolean;
  /** Bloquea toda operación que reemplace el caso activo, y lo explica. */
  readonly workLocked: boolean;
  readonly workLockedReason?: string;
  /**
   * Pliega el panel. Va aquí, en su cabecera, y no flotando encima: un botón
   * superpuesto tapaba «Nuevo caso».
   */
  readonly onCollapse?: () => void;
}

type Translator = (key: string, values?: ValoresDeTraduccion) => string;

export function formatRelative(iso: string, now: number, t: Translator, locale: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed) || parsed === 0) return "—";
  const deltaMs = Math.max(0, now - parsed);
  const minutes = Math.floor(deltaMs / 60000);
  if (minutes < 1) return t("ca_time_just_now");
  if (minutes < 60) return t("ca_time_minutes_ago", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("ca_time_hours_ago", { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t("ca_time_days_ago", { count: days });
  return new Date(parsed).toLocaleDateString(locale);
}

export function formatEvaluationActivity(entry: CaseIndexEntry, now: number, t: Translator, locale: string): string {
  if (!entry.activeRun) return t("ca_case_activity_no_evaluations");
  const relative = formatRelative(entry.activeRun.startedAt, now, t, locale);
  if (relative === "—") return t("ca_case_activity_undated");
  const state = entry.activeRun.executionState;
  const key =
    state === "completed"
      ? "ca_case_activity_evaluated"
      : state === "cancelled"
        ? "ca_case_activity_cancelled"
        : state === "failed"
          ? "ca_case_activity_failed"
          : isTerminalRunState(state)
            ? "ca_case_activity_evaluated"
            : "ca_case_activity_started";
  return t(key, { time: relative });
}

export function CaseSidebar({
  cases,
  activeCaseId,
  loading,
  onSelect,
  onCreate,
  onArchive,
  onReveal,
  onDelete,
  onRecover,
  onRename,
  pinnedIds = [],
  onTogglePin,
  showCreate = true,
  canReveal,
  workLocked,
  workLockedReason,
  onCollapse,
}: CaseSidebarProps) {
  const { t, locale } = useLanguage();
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  // Renombrar en la propia fila: Enter o salir del campo guardan, Escape deja el nombre como estaba.
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const renameDone = useRef(false);
  const [pendingDelete, setPendingDelete] = useState<CaseIndexEntry | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const deleteOpenerRef = useRef<HTMLElement | null>(null);

  // El reloj es puramente visual. Nunca escribe en el caso ni altera su orden.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const { pinned, active, archived } = useMemo(() => {
    // El nombre generado pertenece a la interfaz, no al manifiesto: la búsqueda
    // debe usar el mismo texto que ve la persona en el idioma actual.
    const visibles = cases.map((entry) => entry.generatedName
      ? { ...entry, name: t("ca_diag_generated_name", { id: entry.id.slice(0, 8) }) }
      : entry);
    const filtered = filterCaseEntries(visibles, query);
    const { fijados, resto } = separarFijados(filtered, pinnedIds);
    return {
      pinned: fijados,
      active: resto.filter((entry) => !entry.archived),
      archived: resto.filter((entry) => entry.archived),
    };
  }, [cases, query, t, pinnedIds]);
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const startRename = (entry: CaseIndexEntry) => {
    renameDone.current = false;
    setRenaming({ id: entry.id, draft: entry.name });
  };
  const finishRename = (save: boolean) => {
    // Enter guarda y desmonta el campo, y el desmontaje dispara también su blur: sólo cuenta el primero.
    if (!renaming || renameDone.current) return;
    renameDone.current = true;
    const { id, draft } = renaming;
    const original = cases.find((entry) => entry.id === id)?.name;
    setRenaming(null);
    if (save && onRename && draft.trim() && draft.trim() !== original) void onRename(id, draft.trim());
  };

  const menuItems = (entry: CaseIndexEntry, isPinned: boolean): CaseRowMenuItem[] => {
    const items: CaseRowMenuItem[] = [];
    if (onTogglePin && !entry.archived) {
      items.push({
        key: "pin",
        label: t(isPinned ? "ca_desfijar" : "ca_fijar"),
        icon: isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />,
        onSelect: () => onTogglePin(entry.id),
      });
    }
    if (onRename) {
      items.push({ key: "rename", label: t("ca_renombrar"), icon: <Pencil className="h-3.5 w-3.5" />, onSelect: () => startRename(entry) });
    }
    if (canReveal && entry.path && onReveal) {
      items.push({ key: "reveal", label: t("ca_mostrar_en_explorador"), icon: <FolderOpen className="h-3.5 w-3.5" />, onSelect: () => onReveal(entry.id) });
    }
    items.push({
      key: "archive",
      label: t(entry.archived ? "ca_sidebar_restore" : "ca_sidebar_archive"),
      icon: entry.archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />,
      onSelect: () => onArchive(entry.id, !entry.archived),
    });
    if (onDelete && entry.storageMode === "folder") {
      items.push({
        key: "delete",
        label: t("ca_eliminar_papelera"),
        icon: <Trash2 className="h-3.5 w-3.5" />,
        onSelect: () => {
          const activeEl = typeof document !== "undefined" ? document.activeElement : null;
          deleteOpenerRef.current =
            activeEl instanceof HTMLElement && activeEl !== document.body
              ? activeEl
              : searchInputRef.current;
          setPendingDelete(entry);
        },
        danger: true,
        disabled: workLocked,
        disabledReason: workLockedReason,
      });
    }
    return items;
  };

  const descripcionBorrado = (entry: CaseIndexEntry): string => {
    if (typeof entry.runCount === "number") {
      const clave = entry.runCount === 1
        ? "ca_eliminar_papelera_desc_una"
        : "ca_eliminar_papelera_desc_varias";
      return t(clave, { nombre: entry.name, count: entry.runCount });
    }
    return t("ca_eliminar_papelera_desc", { nombre: entry.name });
  };

  const confirmarBorrado = () => {
    const entry = pendingDelete;
    // La fila eliminada se desmonta; devolver foco al buscador del panel en vez de body.
    deleteOpenerRef.current = searchInputRef.current;
    setPendingDelete(null);
    if (entry) onDelete?.(entry.id);
  };

  const renderUnavailable = (entry: CaseIndexEntry) => (
    <li key={entry.id} className="min-w-0">
      <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-2">
        <div className="flex min-w-0 items-start gap-1.5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <span className="block truncate text-sm text-zinc-300">{entry.name}</span>
            <span className="mt-0.5 block font-mono text-[10px] uppercase tracking-wider text-[var(--status-warning-text)]">
              {t("c_no_disponible")}
            </span>
          </div>
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
          {entry.unavailable?.error ? presentError(entry.unavailable.error, t) : entry.unavailable?.message}
        </p>
        {entry.unavailable?.detail && (
          <p className="mt-1 break-all font-mono text-[10px] leading-relaxed text-[var(--text-dim)]">
            {entry.unavailable.error ? presentCaseErrorDetail(entry.unavailable.error, t) : entry.unavailable.detail}
          </p>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {entry.unavailable?.actions.map((action) => (
            <button
              key={action}
              type="button"
              onClick={() => onRecover(entry.id, action)}
              className="whitespace-nowrap rounded border border-surface-700 px-2 py-0.5 text-[11px] text-zinc-300 transition-colors hover:border-surface-600 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
            >
              {t(`ca_recovery_${action}`)}
            </button>
          ))}
        </div>
      </div>
    </li>
  );

  const renderRow = (entry: CaseIndexEntry) => {
    if (entry.unavailable) return renderUnavailable(entry);
    const isActive = entry.id === activeCaseId;
    const lockedForThis = workLocked && !isActive;
    const isPinned = pinnedSet.has(entry.id) && !entry.archived;
    const isRenaming = renaming?.id === entry.id;
    return (
      <li key={entry.id} className="min-w-0">
        <div
          className={`group flex min-w-0 items-start gap-1 rounded-md border px-2 py-2 transition-colors ${
            isActive
              ? "border-brand-500/40 bg-brand-600/10"
              : "border-transparent hover:border-surface-700 hover:bg-surface-800/40"
          }`}
        >
          {isRenaming ? (
            <div className="min-w-0 flex-1">
              <label htmlFor={`case-rename-${entry.id}`} className="sr-only">{t("ca_renombrar_campo", { nombre: entry.name })}</label>
              <input
                id={`case-rename-${entry.id}`}
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
                value={renaming?.draft ?? ""}
                maxLength={120}
                onChange={(event) => setRenaming({ id: entry.id, draft: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter") { event.preventDefault(); finishRename(true); }
                  else if (event.key === "Escape") { event.preventDefault(); finishRename(false); }
                }}
                onBlur={() => finishRename(true)}
                className="w-full min-w-0 rounded border border-brand-500 bg-surface-900 px-1.5 py-0.5 text-sm text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand-500"
              />
              <span className="mt-1 block text-[10px] leading-snug text-zinc-500">{t("ca_renombrar_nota")}</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onSelect(entry.id)}
              disabled={lockedForThis}
              aria-current={isActive ? "page" : undefined}
              aria-describedby={lockedForThis ? "case-work-lock-reason" : undefined}
              className="min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-1 focus-visible:ring-offset-surface-950 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="block truncate text-sm text-[var(--text)]">{entry.name}</span>
              <span className="mt-0.5 block truncate font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                {t(`ca_case_status_${entry.status}`)} · {formatEvaluationActivity(entry, now, t, locale)}
                {entry.recoveredFromBackup ? t("auto_53678bc8e56b") : ""}
              </span>
            </button>
          )}

          {!isRenaming && <div className="flex shrink-0 items-center gap-0.5">
            {/* Un caso fijado enseña su chincheta siempre; los demás, al pasar el ratón o con el foco. */}
            {onTogglePin && !entry.archived && (
              <button
                type="button"
                onClick={() => onTogglePin(entry.id)}
                aria-pressed={isPinned}
                aria-label={t(isPinned ? "ca_desfijar_caso" : "ca_fijar_caso", { nombre: entry.name })}
                title={t(isPinned ? "ca_desfijar" : "ca_fijar")}
                className={`rounded p-1 transition-colors focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 ${
                  isPinned
                    ? "text-brand-300 hover:text-zinc-200"
                    : "text-zinc-500 opacity-100 hover:text-zinc-200 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"
                }`}
              >
                {isPinned ? <Pin className="h-3.5 w-3.5 fill-current" aria-hidden="true" /> : <Pin className="h-3.5 w-3.5" aria-hidden="true" />}
              </button>
            )}
            <div className="opacity-100 transition-opacity lg:opacity-0 lg:focus-within:opacity-100 lg:group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100">
              <CaseRowMenu label={t("ca_menu_caso", { nombre: entry.name })} items={menuItems(entry, isPinned)} />
            </div>
          </div>}
        </div>
      </li>
    );
  };

  return (
    <>
    <nav aria-label={t("ca_sidebar_cases")} className="flex h-full min-w-0 flex-col border-r border-surface-800 bg-surface-950">
      <div className="flex items-center justify-between gap-2 border-b border-surface-800 px-3 py-3">
        <h2 className="truncate text-xs font-semibold uppercase tracking-wider text-zinc-400">{t("ca_sidebar_cases")}</h2>
        {/* Sin ningún caso, el único botón para crear uno es el de la pantalla
            central (decisión del propietario, 2026-11-16): dos botones con la
            misma acción hacen dudar de cuál es el bueno. */}
        {showCreate && cases.length > 0 && <button
          type="button"
          onClick={onCreate}
          disabled={workLocked}
          aria-describedby={workLocked ? "case-work-lock-reason" : undefined}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-surface-700 px-2 py-1 text-xs text-zinc-300 transition-colors hover:border-brand-500/40 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-surface-700"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {t("ca_sidebar_new_case")}
        </button>}
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            aria-expanded
            aria-controls="case-sidebar-panel"
            aria-label={t("ca_ocultar_panel")}
            title={t("ca_ocultar_casos")}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-zinc-500 transition-colors hover:bg-surface-800 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="border-b border-surface-800 px-3 py-2">
        <label htmlFor="case-search" className="sr-only">{t("ca_sidebar_search_cases")}</label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-secondary)]"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            id="case-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("ca_sidebar_search")}
            className="w-full min-w-0 rounded-md border border-[var(--text-dim)] bg-surface-900 py-1.5 pl-7 pr-2 text-xs text-zinc-200 placeholder:text-[var(--text-secondary)] focus-visible:border-brand-500 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand-500"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {loading ? (
          <p className="px-2 py-3 text-xs text-[var(--text-dim)]">{t("auto_c1e9de8900fc")}</p>
        ) : pinned.length === 0 && active.length === 0 && archived.length === 0 ? (
          <p className="px-2 py-3 text-xs leading-relaxed text-[var(--text-dim)]">
            {query ? t("auto_46c73e4fa1e0") : t("auto_da7c1fdae98a")}
          </p>
        ) : (
          <>
            {pinned.length > 0 && (
              <>
                <h3 className="flex items-center justify-between px-2 pb-1 pt-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  <span>{t("ca_sidebar_pinned")}</span>
                  <span aria-label={t("ca_sidebar_count", { n: pinned.length })}>{pinned.length}</span>
                </h3>
                <ul aria-label={t("ca_sidebar_pinned")} className="space-y-0.5">{pinned.map(renderRow)}</ul>
              </>
            )}
            {active.length > 0 && (
              <>
                <h3 className={`flex items-center justify-between px-2 pb-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] ${pinned.length > 0 ? "pt-4" : "pt-1"}`}>
                  <span>{t("ca_sidebar_active_cases")}</span>
                  <span aria-label={t("ca_sidebar_count", { n: active.length })}>{active.length}</span>
                </h3>
                <ul aria-label={t("ca_sidebar_active_cases")} className="space-y-0.5">{active.map(renderRow)}</ul>
              </>
            )}
            {archived.length > 0 && (
              <>
                <h3 className="px-2 pb-1 pt-4 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  {t("ca_sidebar_archived")}
                </h3>
                <ul aria-label={t("ca_sidebar_archived")} className="space-y-0.5 opacity-70">{archived.map(renderRow)}</ul>
              </>
            )}
          </>
        )}
      </div>

      {workLocked && workLockedReason && (
        <p
          id="case-work-lock-reason"
          className="border-t border-surface-800 px-3 py-2 text-[11px] leading-relaxed text-[var(--status-warning-text)]"
        >
          {workLockedReason}
        </p>
      )}
    </nav>
    <ConfirmDialog
      open={pendingDelete !== null}
      title={t("ca_eliminar_papelera_titulo")}
      description={pendingDelete ? descripcionBorrado(pendingDelete) : ""}
      confirmLabel={t("ca_eliminar_papelera_confirmar")}
      cancelLabel={t("c_cancelar")}
      onConfirm={confirmarBorrado}
      onCancel={() => setPendingDelete(null)}
      danger
      initialFocus="cancel"
      opener={deleteOpenerRef}
    />
    </>
  );
}

export default CaseSidebar;

"use client";


import { useLanguage } from "@/context/LanguageContext";
import { useMemo, useRef, useState } from "react";
import { useModalFocus } from "@/hooks/useModalFocus";
import { FlaskConical, Loader2, X } from "lucide-react";

import { createTargetVariant, type Target } from "../../../lib/api";

interface ReceptorVariantModalProps {
  readonly parent: Target;
  readonly onClose: () => void;
  readonly onSuccess: (target: Target) => void;
}

function numericTriple(values: readonly string[]): [number, number, number] | null {
  const parsed = values.map((value) => Number(value));
  return parsed.every(Number.isFinite)
    ? [parsed[0], parsed[1], parsed[2]]
    : null;
}

export function ReceptorVariantModal({ parent, onClose, onSuccess }: ReceptorVariantModalProps) {
  const { t } = useLanguage();
  const defaultCenter = useMemo(() => [
    String(parent.grid_center_x ?? 0),
    String(parent.grid_center_y ?? 0),
    String(parent.grid_center_z ?? 0),
  ], [parent]);
  const defaultSize = useMemo(() => [
    String(parent.grid_size_x ?? 20),
    String(parent.grid_size_y ?? 20),
    String(parent.grid_size_z ?? 20),
  ], [parent]);

  const [name, setName] = useState(() => t("pn_variante_nombre_inicial", { nombre: parent.name }));
  const [chain, setChain] = useState(parent.chain || "A");
  const [center, setCenter] = useState(defaultCenter);
  const [size, setSize] = useState(defaultSize);
  const [cofactors, setCofactors] = useState((parent.cofactors_whitelist ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const panelRef = useRef<HTMLFormElement>(null);
  useModalFocus(panelRef, { onClose, canClose: !busy });

  const setCoordinate = (
    setter: (values: string[]) => void,
    current: readonly string[],
    index: number,
    value: string,
  ) => setter(current.map((item, itemIndex) => itemIndex === index ? value : item));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const gridCenter = numericTriple(center);
    const gridSize = numericTriple(size);
    if (!name.trim() || !chain.trim() || !gridCenter || !gridSize) {
      setError(t("auto_aa8a3c091711"));
      return;
    }
    if (gridSize.some((value) => value < 5 || value > 80)) {
      setError(t("auto_1856b6561e91"));
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const target = await createTargetVariant(parent.pdb_id, {
        name: name.trim(),
        chain_id: chain.trim().toUpperCase(),
        grid_center: gridCenter,
        grid_size: gridSize,
        cofactors_whitelist: cofactors
          .split(",")
          .map((value) => value.trim().toUpperCase())
          .filter(Boolean),
      });
      onSuccess(target);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("auto_34d105ded9d6"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
      <form
        ref={panelRef}
        tabIndex={-1}
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="variant-title"
        className="w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--border-light)] bg-[var(--surface-panel)] shadow-2xl"
      >
        <header className="flex items-start justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="flex gap-3">
            <span className="rounded-lg border border-[var(--border-light)] bg-[var(--surface-raised)] p-2 text-[var(--accent-strong)]">
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id="variant-title" className="text-sm font-semibold text-[var(--text)]">{t("pn_variante_titulo")}</h2>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                {t("auto_2def3ff0a99f")} {parent.name} ({parent.pdb_id}{t("auto_1765f4131521")}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label={t("c_cerrar")} className="rounded-lg p-2 text-[var(--text-secondary)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-5 p-5">
          <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
            <label className="text-xs text-[var(--text-secondary)]">
              <span className="mb-1.5 block font-medium text-[var(--text)]">{t("pn_variante_nombre")}</span>
              <input value={name} onChange={(event) => setName(event.target.value)} maxLength={200} className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-[var(--text)] outline-none focus:border-[var(--border-light)]" />
            </label>
            <label className="text-xs text-[var(--text-secondary)]">
              <span className="mb-1.5 block font-medium text-[var(--text)]">{t("c_cadena")}</span>
              <input value={chain} onChange={(event) => setChain(event.target.value)} maxLength={4} className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-[var(--text)] outline-none focus:border-[var(--border-light)]" />
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {[
              [t("auto_1daed134ce8c"), center, setCenter],
              [t("auto_a3f6d7df9f9f"), size, setSize],
            ].map(([label, values, setter]) => (
              <fieldset key={label as string} className="rounded-xl border border-[var(--border)] p-3">
                <legend className="px-1 text-xs font-medium text-[var(--text)]">{label as string}</legend>
                <div className="mt-1 grid grid-cols-3 gap-2">
                  {(values as string[]).map((value, index) => (
                    <label key={index} className="text-[10px] uppercase text-[var(--text-secondary)]">
                      {"XYZ"[index]}
                      <input type="number" step="0.1" value={value} onChange={(event) => setCoordinate(setter as (values: string[]) => void, values as string[], index, event.target.value)} className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-1.5 text-xs text-[var(--text)] outline-none focus:border-[var(--border-light)]" />
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>

          <label className="block text-xs text-[var(--text-secondary)]">
            <span className="mb-1.5 block font-medium text-[var(--text)]">{t("pn_variante_metales")}</span>
            <input value={cofactors} onChange={(event) => setCofactors(event.target.value)} placeholder={t("auto_32224014a333")} className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-[var(--text)] outline-none focus:border-[var(--border-light)]" />
            <span className="mt-1.5 block leading-relaxed text-[var(--text-secondary)]">
              {t("pn_variante_separados")}
            </span>
          </label>

          {error && <p role="alert" className="rounded-lg border border-[var(--status-error-text)] bg-[var(--status-error-bg)] px-3 py-2 text-xs text-[var(--status-error-text)]">{error}</p>}
        </div>

        <footer className="flex justify-end gap-2 border-t border-[var(--border)] px-5 py-4">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--text)] hover:bg-[var(--surface-raised)] disabled:opacity-50">{t("c_cancelar")}</button>
          <button type="submit" disabled={busy} className="button-primary inline-flex items-center gap-2 rounded-lg border border-[var(--border-light)]  px-4 py-2 text-xs font-medium   ">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {busy ? t("auto_744d1b5d3397") : t("pn_variante_crear")}
          </button>
        </footer>
      </form>
    </div>
  );
}

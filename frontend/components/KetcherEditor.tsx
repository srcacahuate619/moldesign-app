"use client";


import { useLanguage } from "@/context/LanguageContext";
import dynamic from "next/dynamic";
import { useCallback, useRef, useState, useEffect } from "react";
import type { PreparacionDeLaCorrida } from "../lib/elevacion";

const VisorElevacionEditor = dynamic(() => import("./elevacion/VisorElevacionEditor"), { ssr: false });

function KetcherEditorLoading() {
  const { t } = useLanguage();
  return (
    <div className="flex items-center justify-center rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50"
      style={{ height: 550 }}
    >
      <div className="flex items-center gap-3 text-sm font-medium text-zinc-500">
        <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-300 dark:border-zinc-600 border-t-transparent" />
        {t("c_loading_molecular_editor")}
      </div>
    </div>
  );
}

const KetcherEditorInner = dynamic(() => import("./KetcherEditorInner"), {
  ssr: false,
  loading: () => <KetcherEditorLoading />,
});

type Props = {
  caseId?: string;
  onSmilesChange?: (smiles: string) => void;
  initialSmiles?: string;
  height?: number | string;
  showSmilesInput?: boolean;
  /** pH y tautómero de la corrida que se va a lanzar: la vista «Se acoplará» del visor 3D prepara con ellos. */
  preparacion?: PreparacionDeLaCorrida;
};

export function KetcherEditor({ caseId, onSmilesChange, initialSmiles, height = 750, showSmilesInput = true, preparacion }: Props) {
  const { t } = useLanguage();
  const [textSmiles, setTextSmiles] = useState(initialSmiles || "");
  const [ketcherError, setKetcherError] = useState<string | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  // Ketcher es el editor; la elevación 3D es una vista alternativa, como Web3D
  // frente a Mol*. Se alterna con el botón de la esquina.
  const [vista, setVista] = useState<"ketcher" | "elevacion">("ketcher");
  // El visor se monta al primer uso y después sólo se oculta: volver a él no lo reinicia.
  const [visorUsado, setVisorUsado] = useState(false);
  // El dibujo de Ketcher se lee al abrir el visor: el levantamiento parte de él.
  const leerDibujo = useRef<(() => Promise<string | null>) | null>(null);
  const [molfile, setMolfile] = useState<string | null>(null);
  const editorBoxRef = useRef<HTMLDivElement>(null);
  // Acoplamos el botón 3D al borde superior de la barra derecha de Ketcher (misma filosofía
  // que los botones nativos acoplados a `.msp-viewport-controls-buttons` en Mol*).
  const [ketcherDock, setKetcherDock] = useState<{ top: number; right: number }>({ top: 56, right: 54 });

  useEffect(() => {
    const box = editorBoxRef.current;
    if (!box || vista !== "ketcher") return;

    const measure = () => {
      const boxRect = box.getBoundingClientRect();
      if (boxRect.width === 0 || boxRect.height === 0) return;
      const rightBar = box.querySelector<HTMLElement>('[class*="RightToolbar-module_root"]');
      if (rightBar) {
        const r = rightBar.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          const top = Math.max(44, Math.round(r.top - boxRect.top));
          const right = Math.max(46, Math.round(boxRect.right - r.left + 8));
          setKetcherDock((prev) => (prev.top === top && prev.right === right ? prev : { top, right }));
          return;
        }
      }
      const topBar = box.querySelector<HTMLElement>('[class*="TopToolbar"], header');
      if (topBar) {
        const t = topBar.getBoundingClientRect();
        if (t.height > 0) {
          const top = Math.max(44, Math.round(t.bottom - boxRect.top + 10));
          setKetcherDock((prev) => (prev.top === top ? prev : { top, right: 54 }));
        }
      }
    };

    const raf = window.requestAnimationFrame(measure);
    const resizeObs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    resizeObs?.observe(box);
    const mutObs = typeof MutationObserver !== "undefined" ? new MutationObserver(measure) : null;
    mutObs?.observe(box, { childList: true, subtree: true });
    return () => {
      window.cancelAnimationFrame(raf);
      resizeObs?.disconnect();
      mutObs?.disconnect();
    };
  }, [vista]);

  const abrirVisor = useCallback(async () => {
    setVisorUsado(true);
    setVista("elevacion");
    const leido = leerDibujo.current ? await leerDibujo.current() : null;
    setMolfile(leido);
  }, []);

  useEffect(() => {
    if (initialSmiles !== undefined && initialSmiles !== textSmiles) {
      setTextSmiles(initialSmiles);
      setMolfile(null);
    }
  }, [initialSmiles, textSmiles]);

  const handleTextChange = useCallback(
    (value: string) => {
      setTextSmiles(value);
      onSmilesChange?.(value);
    },
    [onSmilesChange],
  );

  const handleKetcherSmiles = useCallback(
    (smiles: string) => {
      if (smiles !== textSmiles && !isFocused) {
        setTextSmiles(smiles);
        onSmilesChange?.(smiles);
      }
    },
    [onSmilesChange, textSmiles, isFocused],
  );

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        {ketcherError ? (
          <div className="flex items-center justify-center rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-12">
            <div className="text-center">
              <div className="mb-3 text-4xl grayscale opacity-80">⚠️</div>
              <p className="text-sm font-semibold text-zinc-900 dark:text-white">
                {t("pn_editor_no_cargo")}
              </p>
              <p className="mt-1 text-xs text-zinc-500">{ketcherError}</p>
            </div>
          </div>
        ) : (
          // `isolate`: el visor 3D y su botón se apilan sólo dentro del editor.
          // Sin él, su z-index competía con la cabecera fija del caso
          // (Evaluación / Informe, `sticky z-20`) y la tapaba al desplazar.
          <div ref={editorBoxRef} className="relative isolate rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-white">
            {/* Ketcher sigue montado bajo el visor 3D: volver no lo reinicia ni pierde el dibujo. */}
            <KetcherEditorInner
              caseId={caseId}
              requestedSmiles={initialSmiles}
              initialSmiles={textSmiles}
              onSmilesChange={handleKetcherSmiles}
              height={height}
              onLectorDelDibujo={(leer) => { leerDibujo.current = leer; }}
            />
            {visorUsado && (
              <VisorElevacionEditor
                smiles={textSmiles}
                activo={vista === "elevacion"}
                preparacion={preparacion}
                molfile={molfile}
                onSwitchViewer={() => setVista("ketcher")}
              />
            )}
            {vista === "ketcher" && (
              <div
                className="pointer-events-auto absolute z-10"
                style={{ top: `${ketcherDock.top}px`, right: `${ketcherDock.right}px` }}
              >
                <button
                  type="button"
                  onClick={() => { void abrirVisor(); }}
                  aria-label={t("pr_viewer_switch_label", { viewer: "3D" })}
                  title={t("pr_viewer_switch_to", { viewer: "3D" })}
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[4px] border border-[#e6eaef] bg-white text-[#333333] shadow-[0_2px_5px_rgba(103,104,132,0.18)] transition-colors hover:bg-[#eff2f5] hover:text-[#188794] active:bg-[#e1f1f3] active:text-[#167782] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#188794]"
                >
                  {/* Cubo isométrico + ejes con el mismo trazo limpio que los iconos nativos de Ketcher. */}
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 2.8 4.5 7.1v8.6L12 20l7.5-4.3V7.1L12 2.8Z" />
                    <path d="M4.5 7.1 12 11.4l7.5-4.3" />
                    <path d="M12 11.4V20" />
                    <circle cx="12" cy="2.8" r="1.2" fill="currentColor" stroke="none" />
                    <circle cx="4.5" cy="15.7" r="1.2" fill="currentColor" stroke="none" />
                    <circle cx="19.5" cy="15.7" r="1.2" fill="currentColor" stroke="none" />
                  </svg>
                </button>
              </div>
            )}
          </div>
        )}
        {showSmilesInput && (
          <div className="flex items-center gap-3">
            <label className="text-[11px] font-bold uppercase tracking-widest text-zinc-500">SMILES</label>
            <input
              type="text"
              value={textSmiles}
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              onChange={(e) => handleTextChange(e.target.value)}
              className="flex-1 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-700 dark:text-zinc-300 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600 transition-colors"
              placeholder={t("pn_editor_smiles")}
            />
          </div>
        )}
      </div>
    </div>
  );
}

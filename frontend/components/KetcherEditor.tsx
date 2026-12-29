"use client";


import { useLanguage } from "@/context/LanguageContext";
import dynamic from "next/dynamic";
import { useCallback, useRef, useState, useEffect } from "react";
import type { PreparacionDeLaCorrida } from "../lib/elevacion";
import type { DibujoDeKetcher } from "../lib/elevacionEscena";
import { Explicaciones } from "./elevacion/Explicaciones";
import { BotonDelVisor } from "./elevacion/ketcherControles";
import type { LectorDelDibujo } from "./KetcherEditorInner";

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
  /** pH y tautómero de la corrida que se va a lanzar: la vista «Se acoplará» del visor 2.5D prepara con ellos. */
  preparacion?: PreparacionDeLaCorrida;
};

export function KetcherEditor({ caseId, onSmilesChange, initialSmiles, height = 750, showSmilesInput = true, preparacion }: Props) {
  const { t } = useLanguage();
  const [textSmiles, setTextSmiles] = useState(initialSmiles || "");
  const [ketcherError, setKetcherError] = useState<string | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  // Ketcher es el editor; el visor 2.5D es una vista alternativa, como Web3D
  // frente a Mol*. Se alterna con el botón de la esquina.
  const [vista, setVista] = useState<"ketcher" | "elevacion">("ketcher");
  // El visor se monta al primer uso y después sólo se oculta: volver a él no lo reinicia.
  const [visorUsado, setVisorUsado] = useState(false);
  // El dibujo de Ketcher se lee al abrir el visor: el levantamiento parte de él.
  const lector = useRef<LectorDelDibujo | null>(null);
  const [dibujo, setDibujo] = useState<{ molfile: string | null; enPantalla: DibujoDeKetcher | null; leyendo: boolean }>(
    { molfile: null, enPantalla: null, leyendo: false },
  );
  // Las barras de Ketcher se apartan mientras el visor está abierto, y vuelven en cuanto empieza a cerrarse.
  const [visorAbierto, setVisorAbierto] = useState(false);
  const editorBoxRef = useRef<HTMLDivElement>(null);
  // Acoplamos el botón 2.5D al borde superior de la barra derecha de Ketcher (misma filosofía
  // que los botones nativos acoplados a `.msp-viewport-controls-buttons` en Mol*).
  const [ketcherDock, setKetcherDock] = useState<{ top: number; right: number }>({ top: 56, right: 54 });

  useEffect(() => {
    const box = editorBoxRef.current;
    if (!box || vista !== "ketcher") return;

    // Con `offset*` y no con la caja en pantalla: al volver del visor las barras llegan deslizándose, y a media
    // transición la caja da un sitio que no es el suyo. `offset*` no ve las transformaciones.
    const sitio = (el: HTMLElement) => {
      let top = 0, left = 0;
      for (let e: HTMLElement | null = el; e && e !== box; e = e.offsetParent as HTMLElement | null) {
        top += e.offsetTop;
        left += e.offsetLeft;
      }
      return { top, left };
    };
    const measure = () => {
      if (!box.clientWidth || !box.clientHeight) return;
      const rightBar = box.querySelector<HTMLElement>('[class*="RightToolbar-module_root"]');
      if (rightBar && rightBar.offsetWidth > 0 && rightBar.offsetHeight > 0) {
        const r = sitio(rightBar);
        const top = Math.max(44, r.top);
        const right = Math.max(46, box.clientWidth - r.left + 8);
        setKetcherDock((prev) => (prev.top === top && prev.right === right ? prev : { top, right }));
        return;
      }
      const topBar = box.querySelector<HTMLElement>('[class*="TopToolbar"], header');
      if (topBar && topBar.offsetHeight > 0) {
        const top = Math.max(44, sitio(topBar).top + topBar.offsetHeight + 10);
        setKetcherDock((prev) => (prev.top === top ? prev : { top, right: 54 }));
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
    setVisorAbierto(true);
    // Dónde está cada átomo se lee ya; el molfile lo escribe Indigo y tarda. El visor espera a los dos.
    const caja = editorBoxRef.current;
    const enPantalla = caja ? lector.current?.enPantalla(caja) ?? null : null;
    setDibujo((previo) => ({ molfile: previo.molfile, enPantalla, leyendo: true }));
    const molfile = (await lector.current?.molfile()) ?? null;
    setDibujo({ molfile, enPantalla, leyendo: false });
  }, []);

  useEffect(() => {
    if (initialSmiles !== undefined && initialSmiles !== textSmiles) {
      setTextSmiles(initialSmiles);
      setDibujo((previo) => (previo.leyendo ? previo : { molfile: null, enPantalla: null, leyendo: false }));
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
          // `isolate`: el visor 2.5D y su botón se apilan sólo dentro del editor.
          // Sin él, su z-index competía con la cabecera fija del caso
          // (Evaluación / Informe, `sticky z-20`) y la tapaba al desplazar.
          <div ref={editorBoxRef} data-visor25d={visorAbierto ? "abierto" : undefined} className="relative isolate rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-white">
            <Explicaciones>
            {/* Ketcher sigue montado bajo el visor 2.5D: volver no lo reinicia ni pierde el dibujo. */}
            <KetcherEditorInner
              caseId={caseId}
              requestedSmiles={initialSmiles}
              initialSmiles={textSmiles}
              onSmilesChange={handleKetcherSmiles}
              height={height}
              onLectorDelDibujo={(nuevo) => { lector.current = nuevo; }}
            />
            {visorUsado && (
              <VisorElevacionEditor
                smiles={textSmiles}
                activo={vista === "elevacion"}
                preparacion={preparacion}
                molfile={dibujo.molfile}
                dibujo={dibujo.enPantalla}
                leyendoDibujo={dibujo.leyendo}
                boton={ketcherDock}
                onSalir={() => setVisorAbierto(false)}
                onSwitchViewer={() => setVista("ketcher")}
              />
            )}
            {vista === "ketcher" && (
              <BotonDelVisor
                activo={false}
                top={ketcherDock.top}
                right={ketcherDock.right}
                onClick={() => { void abrirVisor(); }}
                aria-label={t("pr_viewer_switch_label", { viewer: "2.5D" })}
                explicacion={{ titulo: t("pr_viewer_switch_label", { viewer: "2.5D" }), detalle: t("el_abrir_detalle") }}
              />
            )}
            </Explicaciones>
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

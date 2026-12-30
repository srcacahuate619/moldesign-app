"use client";

/**
 * Inner Ketcher Editor component.
 *
 * This is loaded dynamically (no SSR) by KetcherEditor.tsx because:
 * - Ketcher uses browser-only APIs (DOM, Web Workers, WASM)
 * - The Indigo WASM module cannot run in Node.js
 *
 * Ketcher is developed by EPAM Systems under Apache 2.0 License.
 * https://github.com/epam/ketcher
 */

import { useEffect, useRef, useState } from "react";

import { Editor } from "ketcher-react";
import { StandaloneStructServiceProvider } from "ketcher-standalone";
import { provideEditorInstance, type Ketcher, type StructServiceProvider } from "ketcher-core";
import { claimEditorExport, editorInstanceId, registerEditorReader, type EditorSnapshot } from "../lib/editorSnapshot";
import { vigilarKetcher, type VigiaDeKetcher } from "../lib/ketcherOyentes";
import { retenerFocoAlArrancar } from "../lib/ketcherFocoAlArrancar";
import { conIndigoEnFila } from "../lib/indigoEnFila";
import { protegerWorkerDeIndigo } from "../lib/indigoSinFuga";
import { leerMolfile, leerSmiles } from "../lib/lecturasDeKetcher";
import { protegerReactRefresh } from "../lib/reactRefreshSinFuga";
import { dibujoEnPantalla } from "../lib/ketcherEnPantalla";
import type { DibujoDeKetcher } from "../lib/elevacionEscena";

// El worker de Indigo pierde ~1,3 MB por conversión si lleva la biblioteca de monómeros (`lib/indigoSinFuga.ts`). Se
// protege antes de que Ketcher lo cree: este módulo se carga antes que cualquier editor.
if (typeof Worker !== "undefined") protegerWorkerDeIndigo(Worker.prototype);

// Sólo en desarrollo: React Refresh retiene la raíz de React de cada Ketcher desmontado (`lib/reactRefreshSinFuga.ts`).
// En el export no existe React Refresh, y esta línea desaparece al compilar.
if (process.env.NODE_ENV === "development") protegerReactRefresh();

// El CSS de Ketcher NO se importa aqui. Ver `app/layout.tsx`.
//
// EL FALLO QUE ARREGLA. Este archivo se carga con `next/dynamic`, asi que
// importar aqui su hoja la manda a un chunk CSS aparte (174 KB) que el HTML
// exportado NO enlaza: dependia de que Webpack inyectara el <link> en tiempo
// de ejecucion, ya dentro del WebView. En el export estatico de Tauri eso
// dejo a Ketcher pintando sin estilos, con un SVG de la interfaz creciendo
// hasta ocupar todo el lienzo: la figura diagonal de la primera build.
//
// El JavaScript, el worker y el WASM de Indigo SIGUEN siendo carga dinamica,
// que es lo que de verdad hay que diferir. Una hoja de estilos cuesta poco y
// no puede permitirse llegar tarde.

type Props = {
  caseId?: string;
  requestedSmiles?: string;
  initialSmiles?: string;
  onSmilesChange?: (smiles: string) => void;
  height?: number | string;
  /**
   * Recibe, al iniciarse Ketcher, cómo leer su dibujo: el molfile y dónde está cada
   * átomo en pantalla. Se lee sólo cuando se pide —al abrir el visor 2.5D—, nunca en un
   * temporizador: el molfile pasa por el worker de Indigo (ver la fuga del sondeo en AGENTS.md).
   */
  onLectorDelDibujo?: (lector: LectorDelDibujo) => void;
};

export interface LectorDelDibujo {
  molfile: () => Promise<string | null>;
  /** Posiciones en px dentro de `caja`. No pasa por Indigo. */
  enPantalla: (caja: HTMLElement) => DibujoDeKetcher | null;
}

// Singleton service provider — reused across remounts. Con las peticiones a Indigo en fila: sin ella, dos a la vez podían
// recibir la misma respuesta, y un caso guardó un molfile como SMILES (`lib/indigoEnFila.ts`).
let structServiceProvider: StructServiceProvider | null = null;

function getStructServiceProvider() {
  if (!structServiceProvider) {
    structServiceProvider = conIndigoEnFila(new StandaloneStructServiceProvider());
  }
  return structServiceProvider;
}

export default function KetcherEditorInner({
  caseId,
  requestedSmiles,
  initialSmiles,
  onSmilesChange,
  height = 750,
  onLectorDelDibujo,
}: Props) {
  const ketcherRef = useRef<Ketcher | null>(null);
  const [ready, setReady] = useState(false);
  // Ketcher deja oyentes en `window` y `document` al desmontarse, y con ellos retenido el DOM de todo el caso
  // (`lib/ketcherOyentes.ts`). Aquí se le vigila desde antes de que arranque y se limpia al desmontar de verdad.
  const envoltura = useRef<HTMLDivElement>(null);
  const vigia = useRef<VigiaDeKetcher | null>(null);
  useEffect(() => {
    // `let`, y se suelta al terminar: los cierres de este efecto los conserva Ketcher, y la caja arrastra la pantalla
    // entera del caso (sus padres siguen enlazados aunque el conjunto ya no esté en el documento).
    let caja: HTMLDivElement | null = envoltura.current;
    const raiz = caja?.querySelector<HTMLElement>(".Ketcher-root") ?? null;
    if (raiz && !vigia.current) vigia.current = vigilarKetcher(raiz, { editorCentral: provideEditorInstance });
    return () => {
      const actual = caja;
      caja = null;
      // El modo estricto de React (desarrollo) simula un desmontaje sin quitar nada del documento: el editor sigue
      // vivo y no hay que tocarlo. En un desmontaje de verdad, a estas alturas la caja ya no está en el documento.
      if (!actual || actual.isConnected) return;
      // El vigía no se olvida: si Ketcher aún estaba arrancando, su aviso (`handleInit`) llega después y lo necesita.
      vigia.current?.soltar();
      // Ketcher tiene más de una forma de conservar su raíz (su editor de macromoléculas se suscribe en un conjunto
      // estático). Separarla de la caja impide que arrastre consigo el resto de la pantalla del caso.
      actual.replaceChildren();
      ketcherRef.current = null;
    };
  }, []);
  // Mientras Ketcher arranca, el foco que se lleva sin que nadie se lo pida vuelve a su sitio (HI-04: le quitaba el foco
  // al botón al que acababa de volver un diálogo). Se suelta poco después de que la molécula inicial esté cargada.
  const soltarFoco = useRef<(() => void) | null>(null);
  useEffect(() => {
    const caja = envoltura.current;
    if (!caja) return;
    const soltar = retenerFocoAlArrancar(caja);
    soltarFoco.current = soltar;
    return () => {
      soltar();
      if (soltarFoco.current === soltar) soltarFoco.current = null;
    };
  }, []);
  useEffect(() => {
    if (!ready) return;
    const espera = setTimeout(() => {
      soltarFoco.current?.();
      soltarFoco.current = null;
    }, 1_500);
    return () => clearTimeout(espera);
  }, [ready]);
  const lastReportedSmiles = useRef<string | null>(null);
  // Lo que Ketcher devuelve justo después de cargar un SMILES externo. No es una
  // edición del usuario: es su reescritura del texto, y en un macrociclo cambia
  // la molécula (`|c:…|` marca cis todos los dobles enlaces del anillo; la
  // geldanamicina tecleada E,Z,Z volvía al campo como Z,Z,Z). QA-030.
  const ecoDeKetcher = useRef<string | null>(null);

  // Mientras se carga un SMILES de fuera, el «cambio» que anuncia Ketcher es esa carga, no una edición.
  const cargando = useRef(false);
  const pendienteSincronizar = useRef(false);
  const esperaCambioRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSmilesChangeRef = useRef(onSmilesChange);
  onSmilesChangeRef.current = onSmilesChange;
  const revision = useRef(0);
  const instance = useRef<string | null>(null);
  if (instance.current === null) instance.current = editorInstanceId();
  const currentInput = useRef(initialSmiles);
  currentInput.current = initialSmiles;
  const requestedInput = useRef(requestedSmiles);
  requestedInput.current = requestedSmiles;
  const snapshotCache = useRef<{ revision: string; molfile: string; at: number } | null>(null);
  const snapshotExpiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotPending = useRef<Promise<EditorSnapshot> | null>(null);
  const invalidarSnapshot = () => {
    revision.current += 1; snapshotCache.current = null;
    if (snapshotExpiry.current) clearTimeout(snapshotExpiry.current);
    snapshotExpiry.current = null;
  };

  const cargarEnKetcher = async (ketcher: Ketcher, smiles: string) => {
    if (esperaCambioRef.current) {
      clearTimeout(esperaCambioRef.current);
      esperaCambioRef.current = undefined;
    }
    invalidarSnapshot();
    lastReportedSmiles.current = smiles;
    ecoDeKetcher.current = null;
    cargando.current = true;
    try {
      await ketcher.setMolecule(smiles);
      try {
        ecoDeKetcher.current = await leerSmiles(ketcher);
      } catch {
        ecoDeKetcher.current = null;
      }
    } finally {
      if (esperaCambioRef.current) {
        clearTimeout(esperaCambioRef.current);
        esperaCambioRef.current = undefined;
      }
      cargando.current = false;
      pendienteSincronizar.current = false;
    }
  };

  // When Ketcher initializes, store the instance and load initial SMILES
  const handleInit = async (ketcher: Ketcher) => {
    ketcherRef.current = ketcher;
    // Ketcher llama a esto aunque el editor ya se haya desmontado; el vigía lo necesita igual para limpiar.
    let editor: unknown = null;
    try { editor = ketcher.editor; } catch { /* instancia ya destruida */ }
    vigia.current?.listo(editor, ketcher);
    onLectorDelDibujo?.({
      molfile: async () => {
        try {
          return await leerMolfile(ketcher);
        } catch {
          return null;
        }
      },
      enPantalla: (caja) => dibujoEnPantalla(ketcher, caja),
    });
    
    // Enable valency error display and other "free" drawing settings
    ketcher.setSettings({
      "valency-error-display": true,
      "ignore-stereochemistry-errors": true,
      "smart-layout": true,
      "disable-check-on-save": true
    });

    // No se habilita el sondeo hasta que la molécula inicial terminó de
    // cargarse. Ketcher puede responder vacío durante setMolecule(); tratar ese
    // estado transitorio como una edición borraba el ligando persistido.

    // Ketcher enfoca su `.cliparea` al montarse (en el móvil, eso abría el teclado virtual). Lo devuelve a su sitio
    // `retenerFocoAlArrancar`, que sigue activo hasta un momento después de `ready`.

    if (initialSmiles) {
      try {
        await cargarEnKetcher(ketcher, initialSmiles);
      } catch (e) {
        console.warn("Ketcher: could not load initial SMILES", e);
      }
    }
    setReady(true);
  };

  // Ketcher destruye su instancia al desmontarse (un caso nuevo remonta el editor) y entonces `ketcher.editor`
  // lanza «couldn't find ketcher instance N». Un efecto que llega con la instancia ya muerta no debe tirar la
  // pantalla: se queda sin suscribir, y el cierre tampoco lanza.
  const suscribirCambios = (ketcher: Ketcher, alCambiar: () => void): (() => void) | null => {
    try {
      const suscripcion = ketcher.editor.subscribe("change", alCambiar);
      return () => { try { ketcher.editor.unsubscribe("change", suscripcion); } catch { /* instancia ya destruida */ } };
    } catch {
      return null;
    }
  };

  // Del lienzo al campo: sólo cuando Ketcher anuncia un cambio de la estructura.
  //
  // EL FALLO QUE ARREGLA (VM de 1.0.2, 2026-10-12). Esto era un `setInterval` de 500 ms que llamaba a `getSmiles()`
  // para siempre, también con la aplicación quieta y con la pestaña oculta (no se desmonta). Cada `getSmiles()` de
  // Ketcher 3.18 serializa su biblioteca de monómeros entera y la manda al worker de Indigo: 1,57 MB por mensaje, dos
  // por segundo, y esa memoria se queda en el worker, que vive en el mismo proceso que la página. Medido en Edge con
  // el export de producción: +377 MB en 2 min con la app quieta en Molcy tras una evaluación (≈11 GB por hora); con
  // los mensajes al worker bloqueados, −1,6 MB. En la VM de 10 GiB, a la hora: «This page is having a problem · Out of
  // Memory». Ketcher anuncia cada acción con historial (dibujar, borrar, pegar, abrir, deshacer y rehacer) por
  // `editor.subscribe("change")`; quieto, no se le pregunta nada.
  useEffect(() => {
    const ketcher = ketcherRef.current;
    if (!ready || !ketcher) return;

    let vivo = true;
    const leer = async (reintentos: number) => {
      if (!vivo || cargando.current || pendienteSincronizar.current || isProcessing.current) return;
      if (!onSmilesChangeRef.current) return;
      try {
        const smiles = await leerSmiles(ketcher);
        if (
          vivo &&
          !cargando.current &&
          !pendienteSincronizar.current &&
          !isProcessing.current &&
          smiles !== undefined &&
          smiles !== lastReportedSmiles.current &&
          smiles !== ecoDeKetcher.current
        ) {
          ecoDeKetcher.current = null;
          lastReportedSmiles.current = smiles;
          onSmilesChangeRef.current?.(smiles);
        }
      } catch {
        // Una excepción no demuestra que el usuario vació el lienzo: también
        // ocurre mientras Ketcher recalcula o carga una estructura. El borrado
        // real llega como una respuesta válida `""` de getSmiles(). Como ya no
        // hay un sondeo que vuelva a preguntar, se reintenta un par de veces.
        if (vivo && reintentos > 0) {
          esperaCambioRef.current = setTimeout(() => void leer(reintentos - 1), 500);
        }
      }
    };
    // Un trazo genera varios cambios seguidos: se lee una vez, cuando paran.
    const alCambiar = () => {
      if (cargando.current || pendienteSincronizar.current || isProcessing.current) return;
      if (esperaCambioRef.current) clearTimeout(esperaCambioRef.current);
      esperaCambioRef.current = setTimeout(() => void leer(2), 300);
    };
    const desuscribir = suscribirCambios(ketcher, alCambiar);
    if (!desuscribir) return;
    // Lo que cambió entre la carga inicial y la suscripción.
    void leer(2);

    return () => {
      vivo = false;
      if (esperaCambioRef.current) {
        clearTimeout(esperaCambioRef.current);
        esperaCambioRef.current = undefined;
      }
      desuscribir();
    };
  }, [ready]);

  useEffect(() => {
    const ketcher = ketcherRef.current;
    if (!ready || !caseId || !ketcher) return;
    let alive = true;
    const desuscribir = suscribirCambios(ketcher, invalidarSnapshot);
    if (!desuscribir) return;
    const currentRevision = () => `${instance.current}:${revision.current}`;
    const stable = () => alive && !cargando.current && !isProcessing.current && pendingSmiles.current === null &&
      (currentInput.current === undefined || currentInput.current === lastReportedSmiles.current) &&
      (requestedInput.current === undefined || requestedInput.current === lastReportedSmiles.current);
    const reader = {
      snapshot: (): Promise<EditorSnapshot> => {
        if (!stable()) return Promise.resolve({ status: "not_ready" });
        const rev = currentRevision();
        const cache = snapshotCache.current;
        if (cache && cache.revision === rev && Date.now() - cache.at < 300000) return Promise.resolve({ status: "ok", molfile: cache.molfile, revision: rev });
        if (snapshotPending.current) return snapshotPending.current;
        if (!claimEditorExport()) return Promise.resolve({ status: "read_limit" });
        const pending = (async (): Promise<EditorSnapshot> => {
          try {
            const molfile = await leerMolfile(ketcher);
            if (!stable() || currentRevision() !== rev) return { status: "changed" };
            if (typeof molfile !== "string" || !molfile.trim()) return { status: "failed" };
            if (new TextEncoder().encode(molfile).length > 262144) return { status: "too_large" };
            snapshotCache.current = { revision: rev, molfile, at: Date.now() };
            if (snapshotExpiry.current) clearTimeout(snapshotExpiry.current);
            snapshotExpiry.current = setTimeout(() => { snapshotCache.current = null; snapshotExpiry.current = null; }, 300000);
            return { status: "ok", molfile, revision: rev };
          } catch { return { status: "failed" }; }
        })();
        snapshotPending.current = pending;
        void pending.finally(() => { if (snapshotPending.current === pending) snapshotPending.current = null; });
        return pending;
      },
      check: (expected: string) => stable() && currentRevision() === expected,
    };
    const unregister = registerEditorReader(caseId, reader);
    return () => { alive = false; unregister(); snapshotCache.current = null; if (snapshotExpiry.current) clearTimeout(snapshotExpiry.current); snapshotExpiry.current = null; desuscribir(); };
  }, [ready, caseId]);

  const isProcessing = useRef(false);
  const pendingSmiles = useRef<string | null>(null);

  // Internal function to handle the heavy lifting
  const syncToKetcher = async (smiles: string) => {
    if (!ready || !ketcherRef.current) return;
    
    if (isProcessing.current) {
      pendingSmiles.current = smiles;
      return;
    }

    let current = "";
    try {
      try {
        current = await leerSmiles(ketcherRef.current);
      } catch (e) {
        // If it throws, the canvas is empty
        current = "";
      }

      if (current === smiles) {
        lastReportedSmiles.current = smiles;
        pendienteSincronizar.current = false;
      } else {
        // We only proceed if it's empty or looks like a valid SMILES 
        // (simple heuristic: balanced parentheses and numbers)
        const isPotentiallyValid = smiles === "" || (
            (smiles.match(/\(/g) || []).length === (smiles.match(/\)/g) || []).length
        );

        if (isPotentiallyValid) {
            isProcessing.current = true;
            await cargarEnKetcher(ketcherRef.current, smiles);
        } else {
            pendienteSincronizar.current = false;
        }
      }
    } catch (e) {
      // SMILES inválido: el lienzo conserva la estructura anterior. Si
      // `lastReportedSmiles` se quedara con el texto tecleado, el sondeo vería
      // un «cambio» y devolvería la molécula anterior al campo, borrando lo que
      // el usuario escribió sin decírselo: se evaluaba otra molécula (QA-020).
      // Se alinea con el lienzo para que el texto se quede y lo marque la
      // validación.
      lastReportedSmiles.current = current;
    } finally {
      isProcessing.current = false;
      // If a new request came in while we were busy, process the LATEST one now
      if (pendingSmiles.current !== null) {
        const next = pendingSmiles.current;
        pendingSmiles.current = null;
        syncToKetcher(next);
      }
    }
  };

  // Sync external SMILES changes to Ketcher (ONLY if they didn't originate from Ketcher)
  useEffect(() => {
    if (ready && ketcherRef.current && initialSmiles !== undefined) {
      if (initialSmiles === lastReportedSmiles.current) return;

      // EV-02: marcar sincronización pendiente desde el primer instante impide
      // que un eco del lienzo anterior (p. ej. al volver de una corrida histórica)
      // se emita como edición del usuario durante la ventana de 50 ms.
      pendienteSincronizar.current = true;
      if (esperaCambioRef.current) {
        clearTimeout(esperaCambioRef.current);
        esperaCambioRef.current = undefined;
      }

      const timeout = setTimeout(() => {
        void syncToKetcher(initialSmiles);
      }, 50); // Fast 50ms debounce

      return () => {
        clearTimeout(timeout);
        if (!isProcessing.current && !cargando.current) {
          pendienteSincronizar.current = false;
        }
      };
    }
  }, [initialSmiles, ready]);

  return (
    <div
      ref={envoltura}
      className="ketcher-wrapper rounded-xl border border-zinc-800"
      style={{ height: height || 750, position: "relative", overflow: "hidden", maxWidth: "100%" }}
    >
      <Editor
        staticResourcesUrl=""
        structServiceProvider={getStructServiceProvider()}
        onInit={handleInit}
        errorHandler={(message: string) => {
          // Log but don't block
          console.debug("Ketcher notice:", message);
        }}
      />
    </div>
  );
}

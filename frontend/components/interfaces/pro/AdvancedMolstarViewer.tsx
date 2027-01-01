"use client";

import { newlyLoadedStructureRef, structureByRef } from "../../../lib/molstarStructureIdentity";


import { useLanguage } from "@/context/LanguageContext";
import { memo, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Box, Crosshair, Layers, X, Zap } from "lucide-react";
import { buildInteractionDashSdfs, extractPocketPdb } from "../../../lib/molstarBolsillo";
import { pararDibujo, pedirMolstar, reanudarDibujo, type Prestamo } from "../../../lib/molstarResidente";
import { crearMolstarDesechable } from "../../../lib/molstarDesechable";
import { capturarEstadoMolstar, restaurarEstadoMolstar, type EstadoVisorMolstar } from "../../../lib/molstarEstado";
import type { InteractionDatum } from "../../../lib/types";
import { AvisoSinWebGL, NotaRenderPorSoftware } from "./AvisoSinWebGL";
import { VIEWER_LABEL_BUTTON_CLASS } from "./viewerOverlayStyles";

type Props = {
  poseData?: string;     // SDF - Ligando
  /** Rango de pose visible (1..N) para mostrar una etiqueta legible en el tooltip de Mol*. */
  poseRank?: number | null;
  /** Si es true y `poseData` trae múltiples registros SDF (`$$$$`), muestra todas las poses a la vez. */
  showAllPoses?: boolean;
  /** Interacciones no covalentes reales (ProLIF) calculadas por el backend para la pose visible. */
  interactions?: InteractionDatum[];
  proteinData?: string;  // PDB - Receptor
  moleculeId?: string;
  height?: number | string;
  hotspots?: string[];
  hotspotsHit?: string[];
  gnnAttention?: number[];
  onOpenTargetSelector?: () => void;
  // Botón nativo para cambiar de visor (MolStar ↔ Web3D) — renderizado DENTRO
  // del canvas, sobre el WebGL.
  onSwitchViewer?: () => void;
  viewerLabel?: string;
  // Info del grid box del receptor para mostrarla en el visor (coords reales).
  gridInfo?: { centerX: number; centerY: number; centerZ: number; sizeX: number; sizeY: number; sizeZ: number } | null;
  // Sincronización de cámara con Web3D (vista completa position+target):
  // externalCamera → posición de Web3D para adoptar (position + target)
  // onCameraChange → reporta la posición actual para transferir a Web3D
  externalCamera?: { position: [number, number, number]; target: [number, number, number]; distance: number } | null;
  onCameraChange?: (cam: { position: [number, number, number]; target: [number, number, number]; distance: number }) => void;
  // NIVEL 2: cuando el wrapper del KeepAlive pasa a display:none, el canvas
  // WebGL queda congelado (0x0). Al volver a display:block hay que forzar un
  // resize explícito para que Molstar recupere el aspect ratio correcto.
  // Sin esto, el visor aparece negro/colgado hasta que el usuario mueve algo.
  isActive?: boolean;
  /**
   * Mol* no puede dibujar aquí: no arrancó, o el equipo le quitó el contexto y no
   * se lo devolvió. Quien monta el visor decide qué abrir en su lugar; sin este
   * aviso lo único que quedaba era un recuadro con un mensaje.
   */
  onNoDisponible?: (motivo: MotivoSinMolstar) => void;
  /**
   * De dónde sale el visor. `residente` (por defecto, Evaluación): el único Mol* de la sesión, prestado
   * (`lib/molstarResidente.ts`). `desechable` (Moldex): uno propio que se crea al montar y se destruye al desmontar
   * (`lib/molstarDesechable.ts`). Se lee al montar: cambiarlo exige otra `key`.
   */
  instancia?: "residente" | "desechable";
  /**
   * Cómo lo dejó el usuario la última vez. Es una función y se llama al montar el visor (en su efecto, no al pintar):
   * cuando un visor sustituye a otro, React corre la limpieza del que se va —que guarda su estado— antes que los
   * efectos del que llega, así que el nuevo lee lo último. Se aplica una vez, cuando termina de cargarse la escena.
   */
  leerEstadoGuardado?: () => EstadoVisorMolstar | null;
  /** Recibe cómo lo deja el usuario al desmontarse, si la escena llegó a cargarse (y a restaurarse). */
  onGuardarEstado?: (estado: EstadoVisorMolstar) => void;
  /**
   * Dónde poner accesos directos a acciones que Mol* ya tiene (enfocar el ligando, bolsillo, interacciones, restablecer
   * la vista, modo selección y ampliar), como botones de MolDesign. Moldex los lleva a la franja al pie del visor. Sin la
   * prop no hay accesos directos (Evaluación); con `null` todavía no hay dónde y no se pintan.
   */
  ranuraDeControles?: HTMLElement | null;
};

export type MotivoSinMolstar = "sin-contexto" | "contexto-perdido" | "no-cargo";

/**
 * Cuánto se espera a que el navegador devuelva un contexto perdido.
 *
 * Chromium lo restaura solo cuando el proceso de GPU se recupera, y Mol* sabe
 * reconstruirse entonces. Si pasado este tiempo no ha vuelto, no va a volver en
 * esta sesión (el proceso de GPU cayó demasiadas veces) y hay que decirlo.
 */
export const ESPERA_DE_CONTEXTO_MS = 4000;

const loadScript = (src: string, id: string): Promise<void> => {
  if (typeof document === "undefined") return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (document.getElementById(id)) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.id = id;
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error(`Failed to load script ${src}`));
    };
    document.head.appendChild(script);
  });
};

const loadStyle = (href: string, id: string): Promise<void> => {
  if (typeof document === "undefined") return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (document.getElementById(id)) {
      resolve();
      return;
    }
    const link = document.createElement("link");
    link.id = id;
    link.rel = "stylesheet";
    link.href = href;
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(new Error(`Failed to load style ${href}`));
    };
    document.head.appendChild(link);
  });
};

// --- HELPER PARSERS ---

const cleanPdb = (pdbStr: string): string => {
  const standardResidues = new Set(["MSE", "SEP", "TPO", "PTR", "CSX", "CSD", "CSO", "CME"]);
  return pdbStr
    .split("\n")
    .filter((line) => {
      const record = line.slice(0, 6).trim();
      if (record === "HETATM") {
        const resName = line.slice(17, 20).trim();
        return standardResidues.has(resName);
      }
      return true;
    })
    .join("\n");
};

const crystallizationHelpers = new Set([
  // Common Crystallization Helpers & Ions
  "SO4", "PO4", "CL", "NA", "K", "MG", "CA", "ZN", "FE", "NI", "CU", "CO", "MN", "NH4", "LI", "BR", "I",
  "GOL", "EDO", "DMS", "ACT", "PEG", "PG4", "PGE", "IPA", "EOH", "MOH", "TRS", "FMT", "BU3", "MPD", "AZI", 
  "UNX", "DTT", "BME", "CIT", "DIO", "MLI", "PE8", "P33", "P4C"
]);

const extractReferenceLigand = (pdbStr: string): string | null => {
  const standardResidues = new Set(["MSE", "SEP", "TPO", "PTR", "CSX", "CSD", "CSO", "CME"]);
  const lines = pdbStr.split("\n").filter((line) => {
    const record = line.slice(0, 6).trim();
    if (record === "HETATM") {
      const resName = line.slice(17, 20).trim();
      const isWater = ["HOH", "WAT", "DOD", "SOL", "TIP"].includes(resName);
      return !standardResidues.has(resName) && !isWater && !crystallizationHelpers.has(resName);
    }
    return false;
  });
  if (lines.length === 0) return null;
  return lines.join("\n") + "\nEND\n";
};

const normalizeSdfRecord = (rawBlock: string, title: string): string | null => {
  const lines = rawBlock.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const endIdx = lines.findIndex((line) => line.trimEnd() === "M  END");
  if (endIdx < 3) return null;
  // La línea de conteos V2000/V3000 vive en el índice 3 (línea 4). Los SDF de RDKit/Meeko
  // traen la línea 1 (título) en blanco: NO se debe recortar `^\n+`, sólo líneas en blanco
  // sobrantes si `V2000`/`V3000` apareciera desplazada por encima del índice 3.
  const countsIdx = lines.findIndex((line, idx) => idx <= endIdx && (line.includes("V2000") || line.includes("V3000")));
  let startIdx = 0;
  if (countsIdx > 3) {
    while (startIdx < countsIdx - 3 && lines[startIdx].trim() === "") {
      startIdx++;
    }
  }
  const body = lines.slice(startIdx, endIdx + 1);
  if (body.length < 4) return null;
  body[0] = title;
  // Cortar en `M  END` evita que propiedades `>  <meeko>` sin línea en blanco antes de `$$$$`
  // hagan que el parser SDF de Mol* consuma el delimitador del registro siguiente.
  return `${body.join("\n")}\n$$$$\n`;
};

const patchSdfTitle = (sdfStr: string, title = "Ligando"): string => {
  const cleanTitle = title.replace(/[\r\n]+/g, " ").trim() || "Ligando";
  const firstRecord = sdfStr.split(/^\$\$\$\$[ \t]*(?:\r?\n|$)/m)[0] ?? sdfStr;
  const normalized = normalizeSdfRecord(firstRecord, cleanTitle);
  if (normalized) return normalized;
  const lines = sdfStr.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0) {
    lines[0] = cleanTitle;
  }
  return lines.join("\n");
};

const patchMultiSdfTitles = (
  sdfStr: string,
  titleForRank: (rank: number) => string = (rank) => `Pose ${rank}`,
): string => {
  const records = sdfStr
    .split(/^\$\$\$\$[ \t]*(?:\r?\n|$)/m)
    .map((block, index) => normalizeSdfRecord(block, titleForRank(index + 1).replace(/[\r\n]+/g, " ").trim() || `Pose ${index + 1}`))
    .filter((record): record is string => record !== null);
  if (records.length <= 1) {
    return records[0] ?? patchSdfTitle(sdfStr, titleForRank(1));
  }
  return records.join("");
};

/**
 * Sustituye el texto «Unknown Entity» que el parser MOL/SDF de Mol* fija por defecto en
 * `model.entities.data.pdbx_description` por una descripción legible para el tooltip de hover.
 */
const renombrarEntidadDeModelo = (model: any, descripcion: string) => {
  const col = model?.entities?.data?.pdbx_description;
  if (!col || typeof col.rowCount !== "number" || typeof col.value !== "function") return;
  for (let i = 0; i < col.rowCount; i++) {
    const val = col.value(i);
    if (Array.isArray(val)) {
      val.length = 0;
      val.push(descripcion);
    }
  }
};

const renombrarEntidadesDeCelda = (cellOrSelector: any, descripcion: string) => {
  const data = cellOrSelector?.cell?.obj?.data ?? cellOrSelector?.obj?.data;
  if (!data) return;
  if (Array.isArray(data.models)) {
    for (const model of data.models) renombrarEntidadDeModelo(model, descripcion);
  } else {
    renombrarEntidadDeModelo(data, descripcion);
  }
};

const getResidueCoordinates = (pdbStr: string, residueName: string, residueSeq: number, chainId: string = "A") => {
  const lines = pdbStr.split("\n");
  for (const line of lines) {
    const record = line.slice(0, 6).trim();
    if (record === "ATOM" || record === "HETATM") {
      const atomName = line.slice(12, 16).trim();
      const resName = line.slice(17, 20).trim();
      const chain = line.slice(21, 22).trim() || "A";
      const seq = parseInt(line.slice(22, 26).trim());
      if (atomName === "CA" && resName === residueName && seq === residueSeq && chain === chainId) {
        const x = parseFloat(line.slice(30, 38).trim());
        const y = parseFloat(line.slice(38, 46).trim());
        const z = parseFloat(line.slice(46, 54).trim());
        return { x, y, z };
      }
    }
  }
  return null;
};

const createHotspotsPdb = (pdbStr: string, hotspots: string[], hotspotsHit: string[]) => {
  let pdbContent = "";
  let atomIndex = 1;
  for (const hs of hotspots) {
    const match = hs.match(/(?:([A-Z]):)?([A-Z]{3})\s*(\d+)/i);
    if (!match) continue;
    const chain = match[1] || "A";
    const resn = match[2].toUpperCase();
    const resi = parseInt(match[3]);

    const coords = getResidueCoordinates(pdbStr, resn, resi, chain);
    if (coords) {
      const x = coords.x.toFixed(3).padStart(8);
      const y = coords.y.toFixed(3).padStart(8);
      const z = coords.z.toFixed(3).padStart(8);

      const isHit = hotspotsHit.includes(hs);
      const element = isHit ? "MG" : "O";
      const atomName = isHit ? "MG " : "O  ";
      const resName = isHit ? "MG " : "HOH";
      pdbContent += `HETATM${atomIndex.toString().padStart(5)}  ${atomName} ${resName} ${chain}${resi.toString().padStart(4)}    ${x}${y}${z}  1.00 20.00          ${element.padStart(2)}\n`;
      atomIndex++;
    }
  }
  if (pdbContent === "") return null;
  return pdbContent + "END\n";
};

const createGnnAttentionPdb = (sdfStr: string, attention: number[]) => {
  const lines = sdfStr.split("\n");
  let pdbContent = "";
  let atomIndex = 1;
  let inAtoms = false;
  
  for (const line of lines) {
    if (line.includes("V2000") || line.includes("V3000")) {
       inAtoms = true;
       continue;
    }
    if (inAtoms && line.includes("M  END")) break;
    
    if (inAtoms && line.length >= 30) {
       const match = line.match(/^\s*([+-]?\d+\.\d+)\s+([+-]?\d+\.\d+)\s+([+-]?\d+\.\d+)\s+([A-Za-z]+)/);
       if (match) {
         const x = parseFloat(match[1]).toFixed(3).padStart(8);
         const y = parseFloat(match[2]).toFixed(3).padStart(8);
         const z = parseFloat(match[3]).toFixed(3).padStart(8);
         
         const att = attention[atomIndex - 1] || 0.0;
         
         // Mapeo de color: O (Rojo/Magenta) para < 0.3, CL (Verde oscuro) para 0.3-0.7, MG (Verde claro/limón) para > 0.7
         let element = "O";
         let atomName = "O  ";
         if (att >= 0.7) {
           element = "MG";
           atomName = "MG ";
         } else if (att >= 0.3) {
           element = "CL";
           atomName = "CL ";
         }
         
         pdbContent += `HETATM${atomIndex.toString().padStart(5)}  ${atomName} XAI A   1    ${x}${y}${z}  1.00 20.00          ${element.padStart(2)}\n`;
         atomIndex++;
       }
    }
  }
  if (pdbContent === "") return null;
  return pdbContent + "END\n";
};

const NO_HOTSPOTS: string[] = [];
const NO_ATTENTION: number[] = [];

function AdvancedMolstarViewer({ poseData, poseRank = null, showAllPoses = false, interactions, proteinData, height = 500, hotspots = NO_HOTSPOTS, hotspotsHit = NO_HOTSPOTS, gnnAttention = NO_ATTENTION, onOpenTargetSelector, onSwitchViewer, viewerLabel, gridInfo, externalCamera, onCameraChange, isActive = true, onNoDisponible, instancia = "residente", leerEstadoGuardado, onGuardarEstado, ranuraDeControles }: Props) {
  const { t } = useLanguage();
  const etiquetaActual = useEffectEvent((key: string, vars?: Record<string, string | number>) => t(key, vars));
  // En una referencia: el efecto que crea el visor no debe repetirse porque el
  // contenedor pase una función nueva en cada render.
  const avisarNoDisponible = useRef(onNoDisponible);
  avisarNoDisponible.current = onNoDisponible;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const layersMenuRef = useRef<HTMLDivElement>(null);
  const layersMenuId = useId();
  const viewerRef = useRef<any>(null);
  const candidateStructureRef = useRef<string | null>(null);
  // Refs de los nodos raíz por capa en el árbol de Mol*: permiten actualizar ligando, bolsillo 5 Å o
  // interacciones ProLIF de forma incremental sin vaciar el receptor ni mover la cámara.
  const ligandRootRefsRef = useRef<string[]>([]);
  const pocketRootRefsRef = useRef<string[]>([]);
  const interactionRootRefsRef = useRef<string[]>([]);
  const baseSceneRef = useRef<{
    prestamo: Prestamo;
    proteinData: string;
    hotspotsKey: string;
    ligandKey: string;
    pocketKey: string;
    interactionsKey: string;
  } | null>(null);
  const [showPocket, setShowPocket] = useState(true);
  const [showInteractions, setShowInteractions] = useState(true);
  // Para leerlas al desmontar, cuando el estado de React ya no se puede consultar.
  const capasRef = useRef({ bolsillo: showPocket, interacciones: showInteractions });
  capasRef.current = { bolsillo: showPocket, interacciones: showInteractions };
  // Lo que falta por restaurar (se aplica tras la primera carga completa) y a quién avisar al desmontar.
  const restauracionPendienteRef = useRef<EstadoVisorMolstar | null>(null);
  const guardarEstadoRef = useRef(onGuardarEstado);
  guardarEstadoRef.current = onGuardarEstado;
  const leerEstadoGuardadoRef = useRef(leerEstadoGuardado);
  leerEstadoGuardadoRef.current = leerEstadoGuardado;
  const [layersMenuOpen, setLayersMenuOpen] = useState(false);
  // Posición dinámica justo 4 px debajo de `.msp-viewport-controls-buttons` de Mol*,
  // acompañando automáticamente la barra derecha al abrir el panel 🔧, aparecer XR o pasar a pantalla completa.
  const [toolbarDock, setToolbarDock] = useState<{ top: number; right: number }>({ top: 274, right: 10 });
  const [loading, setLoading] = useState(false);

  const interactionGroups = useMemo(
    () => (showAllPoses ? [] : buildInteractionDashSdfs(interactions, (clave) => t(clave))),
    [interactions, showAllPoses, t],
  );
  const interactionGroupsRef = useRef(interactionGroups);
  interactionGroupsRef.current = interactionGroups;
  const totalInteractions = useMemo(
    () => interactionGroups.reduce((acc, g) => acc + g.count, 0),
    [interactionGroups],
  );
  // Clave independiente del idioma (ER-03): cambiar de es ↔ en no recarga estructuras en Mol*.
  const interactionsKey = useMemo(() => {
    if (showAllPoses || !showInteractions || !interactions?.length) return "";
    return interactions
      .map(
        (it) =>
          `${it.type}:${it.residue}:${it.ligand_coords?.x},${it.ligand_coords?.y},${it.ligand_coords?.z}:${it.protein_coords?.x},${it.protein_coords?.y},${it.protein_coords?.z}`,
      )
      .join("|");
  }, [interactions, showInteractions, showAllPoses]);
  const [error, setError] = useState<string | null>(null);
  /**
   * El equipo no pudo dar un contexto 3D.
   *
   * Se separa de `error` porque no es lo mismo: un error es algo que falló y
   * puede reintentarse; esto es una capacidad que la máquina no tiene, y lo que
   * hay que decir entonces no es «ha fallado» sino qué sigue siendo válido.
   */
  const [sinContexto3D, setSinContexto3D] = useState(false);
  const [viewerReady, setViewerReady] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  const handleFocusCandidate = () => {
    const viewer = viewerRef.current;
    if (viewer && viewerReady) {
      try {
        const structures = viewer.plugin.managers.structure.hierarchy.current.structures;
        
        const candidate = structureByRef<any>(structures, candidateStructureRef.current);

        if (candidate && candidate.cell?.obj?.data) {
          const data = candidate.cell.obj.data;
          
          if (data.boundary && data.boundary.sphere) {
            // Focus on the sphere with a slight zoom out for context
            viewer.plugin.managers.camera.focusSphere(data.boundary.sphere);
            
            // Try to highlight it if possible
            if (data.representativeLoci) {
              try {
                viewer.plugin.managers.interactivity.lociHighlights.highlightOnly({ loci: data.representativeLoci });
              } catch (e) { /* ignore highlight error */ }
            }
          } else if (data.representativeLoci) {
            viewer.plugin.managers.camera.focusLoci(data.representativeLoci);
          } else {
            console.warn("No boundary or loci found on candidate data.");
            viewer.plugin.managers.camera.reset();
          }
        } else {
          console.warn("No candidate data object found.");
          viewer.plugin.managers.camera.reset();
        }
      } catch (e) {
        console.error("Error focusing on candidate molecule:", e);
      }
    }
  };

  // 1. Pedir el visor de Mol* y devolverlo al desmontar.
  //
  // El visor es UNO para toda la sesión (`lib/molstarResidente.ts`): no se crea ni se destruye con cada caso. Este
  // efecto corre una vez por montaje; los textos se leen de una referencia para que cambiar de idioma no lo repita.
  const traducir = useRef(t);
  traducir.current = t;
  const prestamoRef = useRef<Prestamo | null>(null);
  useEffect(() => {
    let prestamo: Prestamo | null = null;
    let cancelled = false;
    let sub: any = null;
    let dejarDeVigilarElContexto: (() => void) | null = null;

    // Lo guardado se lee aquí, al montar, y las capas se fijan antes de que exista el visor: así la primera carga ya
    // sale con ellas y no hay una segunda.
    const guardado = leerEstadoGuardadoRef.current?.() ?? null;
    restauracionPendienteRef.current = guardado;
    if (guardado) {
      setShowPocket(guardado.capas.bolsillo);
      setShowInteractions(guardado.capas.interacciones);
    }

    const initMolstar = async () => {
      const destino = containerRef.current;
      if (!destino) return;
      setLoading(true);
      setError(null);

      try {
        // NIVEL 1 (Doc 30 CSP Audit): todo local, cero CDN.
        // Antes: probe CDN jsdelivr primero + fallback local → fetch network 4.8MB
        // por cada montaje. Eliminado: /public/molstar.css (71KB) y /public/molstar.js
        // (4.8MB) ya sirven localmente. Ahorra ~200-1000ms de latency + parse por montaje.
        await loadStyle("/molstar.css", "molstar-css");
        await loadScript("/molstar.js", "molstar-js");

        const molstarGlobal = window.molstar;
        if (!molstarGlobal) {
          throw new Error("Global 'molstar' not found.");
        }
        const Viewer = molstarGlobal.Viewer;
        if (!Viewer) {
          throw new Error("Viewer object not found in global 'molstar'.");
        }
        if (typeof Viewer.create !== "function") {
          throw new Error("Viewer.create is not a function.");
        }

        if (cancelled) return;

        // Con los controles por defecto (ajustes, selección, ampliar). Sólo se llama si aún no hay visor.
        const pedirVisor = instancia === "desechable" ? crearMolstarDesechable : pedirMolstar;
        prestamo = await pedirVisor(destino, (caja) => Viewer.create(caja, {
          layoutIsExpanded: false,
          layoutShowControls: false,
          layoutShowRemoteState: false,
          layoutShowSequence: false,
          layoutShowLog: false,
          viewportShowExpand: true,         // Enable default expand button
          viewportShowSelectionMode: true,  // Enable default selection controls
          viewportShowSettings: true,       // Enable default settings button
          // Sin esto Mol* rechaza el contexto por software y en un equipo sin GPU lanza sin dibujar,
          // aunque `comprobarWebGL` diga que hay contexto. Lo midió la CI pública, que no tiene GPU.
          allowMajorPerformanceCaveat: true,
        }));
        const viewer = prestamo.visor;

        // EL VISOR QUE LLEGA TARDE. Si el componente se desmontó mientras Mol* arrancaba (cambiar de caso deprisa), la
        // limpieza de abajo ya corrió y no tenía nada que devolver. Antes ese visor se quedaba creado, dibujando y
        // sin dueño para el resto de la sesión.
        if (cancelled) {
          prestamo.devolver();
          prestamo = null;
          return;
        }

        // ── Mol* puede «crear» y aun así no dibujar ────────────────────────
        //
        // `Viewer.create` resuelve sin lanzar aunque el contexto 3D no llegue a
        // existir: lo que hace entonces es escribir SU mensaje dentro del
        // contenedor —«WebGL does not seem to be available… or bad weather»—.
        // Ese texto le habla de navegadores desactualizados a alguien que está
        // usando una aplicación de escritorio, y no responde a la única
        // pregunta que importa: ¿he perdido la corrida?
        //
        // Por eso no basta con el `catch`: hay que MIRAR el contenedor. Si Mol*
        // se ha pintado un error, se desecha el visor y se levanta un estado
        // propio, que es lo que ve el usuario.
        const pintado = destino.textContent ?? "";
        const seQuejoDeWebGL = /webgl/i.test(pintado) && !destino.querySelector("canvas");
        // MIRAR EL TEXTO NO BASTABA. Mol* pinta ese mensaje en un render posterior:
        // cuando `Viewer.create` resuelve puede no estar todavía, la guarda de
        // arriba no veía nada, el visor se daba por listo y segundos después
        // aparecía el mensaje crudo de la librería sobre un recuadro blanco.
        // Reproducido en el export (2026-11-09) con un equipo que da contexto a la
        // sonda y se lo niega a Mol*. Lo que sí es cierto al resolver es si Mol*
        // llegó a crear su lienzo 3D: `create` espera a ese intento antes de volver.
        const sinLienzo3D = !viewer?.plugin?.canvas3d;
        if (seQuejoDeWebGL || sinLienzo3D) {
          // Un visor sin lienzo no se guarda para el caso siguiente.
          prestamo.descartar();
          prestamo = null;
          setSinContexto3D(true);
          avisarNoDisponible.current?.("sin-contexto");
          return;
        }

        // Subscribe to layout changes to reactively update the outer container's size
        sub = viewer.plugin.layout.events.updated.subscribe(() => {
          if (viewer.plugin && viewer.plugin.layout) {
            setIsExpanded(!!viewer.plugin.layout.state.isExpanded);
          }
        });

        // ── El contexto se puede perder con el visor abierto ──────────────
        //
        // Pasa cuando el proceso de GPU se reinicia: un driver que se cuelga, la
        // pantalla de una máquina virtual que se apaga, o memoria de vídeo
        // agotada. Mol* escucha los dos eventos y se reconstruye solo si el
        // navegador devuelve el contexto. Lo que no cubría nadie es que NO lo
        // devuelva: el lienzo se quedaba en negro, sin mensaje y sin salida.
        const lienzo = destino.querySelector("canvas");
        if (lienzo) {
          let espera: ReturnType<typeof setTimeout> | null = null;
          const alPerder = () => {
            if (espera) clearTimeout(espera);
            espera = setTimeout(() => {
              espera = null;
              if (cancelled) return;
              // Este visor ya no va a dibujar: no se le pasa al caso siguiente ni a «Reintentar 3D».
              prestamo?.descartar();
              prestamo = null;
              prestamoRef.current = null;
              viewerRef.current = null;
              setViewerReady(false);
              setSinContexto3D(true);
              avisarNoDisponible.current?.("contexto-perdido");
            }, ESPERA_DE_CONTEXTO_MS);
          };
          const alRecuperar = () => {
            if (espera) clearTimeout(espera);
            espera = null;
          };
          lienzo.addEventListener("webglcontextlost", alPerder);
          lienzo.addEventListener("webglcontextrestored", alRecuperar);
          dejarDeVigilarElContexto = () => {
            if (espera) clearTimeout(espera);
            lienzo.removeEventListener("webglcontextlost", alPerder);
            lienzo.removeEventListener("webglcontextrestored", alRecuperar);
          };
        }

        viewerRef.current = viewer;
        prestamoRef.current = prestamo;
        setViewerReady(true);
      } catch (err) {
        if (!cancelled) {
          console.error("Error al inicializar Molstar:", err);
          // Un fallo de contexto 3D no es «la librería no cargó»: se distingue
          // para poder explicar qué sigue siendo válido en vez de dar un error.
          if (/webgl|context|gpu/i.test(String(err))) {
            setSinContexto3D(true);
            avisarNoDisponible.current?.("sin-contexto");
          } else {
            setError(traducir.current("auto_fafd22a23afe"));
            avisarNoDisponible.current?.("no-cargo");
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    initMolstar();

    return () => {
      cancelled = true;
      // Cómo lo deja el usuario, antes de soltar nada. Sólo si la escena llegó a cargarse y lo guardado ya se aplicó:
      // un visor que se cierra a medio cargar enseña la vista por defecto, y guardarla pisaría la del usuario.
      const guardar = guardarEstadoRef.current;
      if (guardar && viewerRef.current && baseSceneRef.current && !restauracionPendienteRef.current) {
        const estado = capturarEstadoMolstar(viewerRef.current, capasRef.current);
        if (estado) guardar(estado);
      }
      setViewerReady(false);
      viewerRef.current = null;
      prestamoRef.current = null;
      baseSceneRef.current = null;
      ligandRootRefsRef.current = [];
      pocketRootRefsRef.current = [];
      interactionRootRefsRef.current = [];
      candidateStructureRef.current = null;
      dejarDeVigilarElContexto?.();
      if (sub) {
        try { sub.unsubscribe(); } catch (e) { /* ignore */ }
      }
      if (prestamo) {
        // Mol* ampliado a toda la ventana no puede quedarse así para el siguiente que lo pida.
        try {
          const disposicion = prestamo.visor?.plugin?.layout;
          if (disposicion?.state?.isExpanded) disposicion.setProps({ isExpanded: false });
        } catch { /* se queda como esté */ }
        prestamo.devolver();
      }
    };
  }, []);

  // 2. Cargar las estructuras cuando cambian los datos (sin crear otro visor).
  //
  // Va por la cola del visor (`prestamo.cargar` / `prestamo.actualizar`):
  // - Al cambiar el receptor o los hotspots (o la primera vez de este préstamo): carga limpia desde visor vacío.
  // - Al cambiar SÓLO la pose, el bolsillo 5 Å o las interacciones ProLIF sobre el mismo receptor ya cargado:
  //   actualiza únicamente los nodos de la(s) capa(s) que cambiaron y restaura al instante la cámara del usuario.
  useEffect(() => {
    const prestamo = prestamoRef.current;
    if (!prestamo || !viewerReady) return;

    let cancelled = false;
    const proteinNorm = proteinData && proteinData.trim().length > 10 ? proteinData : "";
    const hotspotsKey = `${hotspots.join(",")}|${hotspotsHit.join(",")}`;
    const hasProtein = proteinNorm.length > 0;
    const hasLigand = !!poseData && poseData.trim().length > 10;
    if (!hasProtein && !hasLigand) {
      baseSceneRef.current = null;
      setLoading(false);
      return;
    }
    const ligandKey = hasLigand
      ? `${showAllPoses ? "all" : `one:${poseRank ?? ""}`}|${poseData}|${showAllPoses ? "" : gnnAttention.join(",")}`
      : "";
    const pocketKey = hasProtein && hasLigand && showPocket && !showAllPoses ? poseData! : "";

    const puedeReemplazarCapas = (viewer: any) =>
      typeof viewer?.plugin?.builders?.data?.rawData === "function" &&
      typeof viewer?.plugin?.builders?.structure?.parseTrajectory === "function" &&
      typeof viewer?.plugin?.builders?.structure?.hierarchy?.applyPreset === "function" &&
      typeof viewer?.plugin?.state?.data?.build === "function";

    const puedeAgregarRepresentacion = (viewer: any) =>
      puedeReemplazarCapas(viewer) &&
      typeof viewer?.plugin?.builders?.structure?.createModel === "function" &&
      typeof viewer?.plugin?.builders?.structure?.createStructure === "function" &&
      typeof viewer?.plugin?.builders?.structure?.representation?.addRepresentation === "function";

    const eliminarRefs = async (viewer: any, refs: string[]) => {
      if (refs.length === 0) return;
      const builder = viewer.plugin.state.data.build();
      for (const ref of refs) {
        builder.delete(ref);
      }
      await builder.commit();
    };

    const cargarDatoConRef = async (
      viewer: any,
      data: string,
      format: "sdf" | "pdb",
      dataLabel: string,
      allModels = false,
    ): Promise<string | null> => {
      if (puedeReemplazarCapas(viewer)) {
        const raw = await viewer.plugin.builders.data.rawData({ data, label: dataLabel });
        const traj = await viewer.plugin.builders.structure.parseTrajectory(raw, format);
        if (allModels) {
          await viewer.plugin.builders.structure.hierarchy.applyPreset(traj, "all-models", { useDefaultIfSingleModel: true });
        } else {
          await viewer.plugin.builders.structure.hierarchy.applyPreset(traj, "default");
        }
        return typeof raw?.ref === "string" ? raw.ref : null;
      }
      await viewer.loadStructureFromData(data, format, { dataLabel });
      return null;
    };

    const cargarLigando = async (viewer: any, sigue: () => boolean) => {
      candidateStructureRef.current = null;
      ligandRootRefsRef.current = [];
      if (!hasLigand) return;

      const before = viewer.plugin.managers.structure.hierarchy.current.structures.map((structure: any) => structure.cell.transform.ref);
      const etiquetaEntidad = etiquetaActual("pr_viewer_ligand_docked");
      const tituloPose = (rank: number) => etiquetaActual("ev_mmgbsa_pose_numero", { rank });
      const tituloUnico = poseRank != null ? tituloPose(poseRank) : etiquetaEntidad;
      const patchedSdf = showAllPoses
        ? patchMultiSdfTitles(poseData!, tituloPose)
        : patchSdfTitle(poseData!.split("$$$$")[0] + "\n$$$$\n", tituloUnico);
      const ligRef = await cargarDatoConRef(viewer, patchedSdf, "sdf", etiquetaEntidad, showAllPoses);
      if (ligRef) ligandRootRefsRef.current.push(ligRef);
      if (!sigue()) return;

      const afterStructures = viewer.plugin.managers.structure.hierarchy.current.structures;
      const known = new Set(before);
      for (const structure of afterStructures) {
        const ref = structure?.cell?.transform?.ref;
        if (typeof ref === "string" && !known.has(ref)) {
          renombrarEntidadesDeCelda(structure, etiquetaEntidad);
        }
      }

      const singleRef = newlyLoadedStructureRef(before, afterStructures);
      if (singleRef) {
        candidateStructureRef.current = singleRef;
      } else {
        const firstAdded = afterStructures
          .map((structure: any) => structure.cell?.transform?.ref)
          .find((ref: unknown): ref is string => typeof ref === "string" && !known.has(ref));
        candidateStructureRef.current = firstAdded ?? null;
      }

      // Load GNN Attention overlay only for a single pose (attributions belong to one pose, not an ensemble)
      if (!showAllPoses && gnnAttention && gnnAttention.length > 0) {
        const singlePoseData = poseData!.split("$$$$")[0] + "\n$$$$\n";
        const attPdb = createGnnAttentionPdb(singlePoseData, gnnAttention);
        if (attPdb) {
          const attRef = await cargarDatoConRef(viewer, attPdb, "pdb", etiquetaActual("pr_frontend_081"));
          if (attRef) ligandRootRefsRef.current.push(attRef);
        }
      }
    };

    const cargarBolsillo = async (viewer: any, sigue: () => boolean) => {
      pocketRootRefsRef.current = [];
      if (!pocketKey || !puedeAgregarRepresentacion(viewer)) return;

      const pocketPdb = extractPocketPdb(cleanPdb(proteinNorm), pocketKey, 5.0);
      if (!pocketPdb || !sigue()) return;

      const etiquetaBolsillo = etiquetaActual("pr_viewer_pocket_5a");
      const raw = await viewer.plugin.builders.data.rawData({
        data: pocketPdb,
        label: etiquetaBolsillo,
      });
      if (!sigue()) return;
      const traj = await viewer.plugin.builders.structure.parseTrajectory(raw, "pdb");
      const model = await viewer.plugin.builders.structure.createModel(traj);
      renombrarEntidadesDeCelda(model, etiquetaBolsillo);
      const structure = await viewer.plugin.builders.structure.createStructure(model);
      renombrarEntidadesDeCelda(structure, etiquetaBolsillo);
      await viewer.plugin.builders.structure.representation.addRepresentation(structure, {
        type: "ball-and-stick",
        typeParams: { sizeFactor: 0.16, ignoreHydrogens: true },
      });
      if (typeof raw?.ref === "string") pocketRootRefsRef.current.push(raw.ref);
    };

    const cargarInteracciones = async (viewer: any, sigue: () => boolean) => {
      interactionRootRefsRef.current = [];
      if (!interactionsKey || !puedeAgregarRepresentacion(viewer)) return;

      for (const group of interactionGroupsRef.current) {
        if (!sigue()) return;
        const etiquetaGrupo = `${etiquetaActual(group.claveEtiqueta)} · ProLIF`;
        const raw = await viewer.plugin.builders.data.rawData({
          data: group.sdf,
          label: etiquetaGrupo,
        });
        if (!sigue()) return;
        const traj = await viewer.plugin.builders.structure.parseTrajectory(raw, "sdf");
        const model = await viewer.plugin.builders.structure.createModel(traj);
        renombrarEntidadesDeCelda(model, etiquetaGrupo);
        const structure = await viewer.plugin.builders.structure.createStructure(model);
        renombrarEntidadesDeCelda(structure, etiquetaGrupo);
        await viewer.plugin.builders.structure.representation.addRepresentation(structure, {
          type: "ball-and-stick",
          typeParams: {
            visuals: ["intra-bond"],
            sizeFactor: 0.065,
            sizeAspectRatio: 1.0,
            ignoreHydrogens: false,
          },
          color: "uniform",
          colorParams: { value: group.colorInt },
        });
        if (typeof raw?.ref === "string") interactionRootRefsRef.current.push(raw.ref);
      }
    };

    const baseActual = baseSceneRef.current;
    const mismoReceptor =
      hasProtein &&
      baseActual !== null &&
      baseActual.prestamo === prestamo &&
      baseActual.proteinData === proteinNorm &&
      baseActual.hotspotsKey === hotspotsKey &&
      puedeReemplazarCapas(prestamo.visor);

    if (mismoReceptor) {
      const cambioLigando = baseActual.ligandKey !== ligandKey;
      const cambioBolsillo = baseActual.pocketKey !== pocketKey;
      const cambioInteracciones = baseActual.interactionsKey !== interactionsKey;
      if (!cambioLigando && !cambioBolsillo && !cambioInteracciones) return;

      void prestamo.actualizar(async (viewer, vigente) => {
        const sigue = () => vigente() && !cancelled;
        try {
          const camMgr = viewer.plugin?.managers?.camera;
          const camaraPrevia = camMgr?.getSnapshot?.() ?? null;

          const refsPorQuitar: string[] = [];
          if (cambioLigando) {
            refsPorQuitar.push(...ligandRootRefsRef.current);
            ligandRootRefsRef.current = [];
            candidateStructureRef.current = null;
          }
          if (cambioBolsillo) {
            refsPorQuitar.push(...pocketRootRefsRef.current);
            pocketRootRefsRef.current = [];
          }
          if (cambioInteracciones) {
            refsPorQuitar.push(...interactionRootRefsRef.current);
            interactionRootRefsRef.current = [];
          }
          await eliminarRefs(viewer, refsPorQuitar);
          if (!sigue()) return;

          if (cambioLigando) {
            await cargarLigando(viewer, sigue);
            if (!sigue()) return;
          }
          if (cambioBolsillo) {
            await cargarBolsillo(viewer, sigue);
            if (!sigue()) return;
          }
          if (cambioInteracciones) {
            await cargarInteracciones(viewer, sigue);
            if (!sigue()) return;
          }

          baseSceneRef.current = {
            prestamo,
            proteinData: proteinNorm,
            hotspotsKey,
            ligandKey,
            pocketKey,
            interactionsKey,
          };

          // Restaurar la cámara instantáneamente (durationMs = 0) para observar cada cambio desde el mismo ángulo.
          if (camaraPrevia && typeof camMgr?.setSnapshot === "function") {
            camMgr.setSnapshot(camaraPrevia, 0);
          }
        } catch (err) {
          if (sigue()) {
            console.error("Error al actualizar escena en Molstar:", err);
            setError(etiquetaActual("auto_0a42461c773d"));
          }
        }
      });

      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    baseSceneRef.current = null;

    void prestamo.cargar(async (viewer, vigente) => {
      const sigue = () => vigente() && !cancelled;
      try {
        candidateStructureRef.current = null;
        ligandRootRefsRef.current = [];
        pocketRootRefsRef.current = [];
        interactionRootRefsRef.current = [];

        if (hasProtein) {
          // Load cleaned protein receptor structure (no overlapping HETATMs)
          const cleanProt = cleanPdb(proteinNorm);
          await viewer.loadStructureFromData(cleanProt, "pdb", { dataLabel: "Receptor" });

          if (!sigue()) return;

          // Always load crystallographic reference ligand as a separate named structure
          const refLig = extractReferenceLigand(proteinNorm);
          if (refLig) {
            await viewer.loadStructureFromData(refLig, "pdb", { dataLabel: etiquetaActual("pr_frontend_078") });
          }

          if (!sigue()) return;

          // Always load pocket hotspots as a separate named structure
          if (hotspots.length > 0) {
            const hotspotsPdb = createHotspotsPdb(proteinNorm, hotspots, hotspotsHit);
            if (hotspotsPdb) {
              await viewer.loadStructureFromData(hotspotsPdb, "pdb", { dataLabel: etiquetaActual("pr_frontend_079") });
            }
          }
        }

        if (!sigue()) return;
        await cargarLigando(viewer, sigue);
        if (!sigue()) return;
        await cargarBolsillo(viewer, sigue);
        if (!sigue()) return;
        await cargarInteracciones(viewer, sigue);
        if (!sigue()) return;

        if (hasProtein) {
          baseSceneRef.current = {
            prestamo,
            proteinData: proteinNorm,
            hotspotsKey,
            ligandKey,
            pocketKey,
            interactionsKey,
          };
        }

        // Como lo dejó el usuario la última vez: cámara entera, ajustes del lienzo y modo selección.
        const pendiente = restauracionPendienteRef.current;
        if (pendiente && hasProtein) {
          await restaurarEstadoMolstar(viewer, pendiente, sigue);
          if (sigue()) restauracionPendienteRef.current = null;
        }
      } catch (err) {
        if (sigue()) {
          console.error("Error al cargar estructuras en Molstar:", err);
          setError(etiquetaActual("auto_0a42461c773d"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [viewerReady, proteinData, poseData, poseRank, showAllPoses, showPocket, showInteractions, interactionsKey, hotspots, hotspotsHit, gnnAttention]);

  const prevExpandedRef = useRef<boolean>(isExpanded);

  // 3. Reactively Resize Molstar WebGL canvas when layout expanded state changes
  useEffect(() => {
    const viewer = viewerRef.current;
    if (viewer && viewerReady) {
      // Only execute resize logic if expanded state has actually changed (prevents 0x0 canvas collapse on mount)
      if (prevExpandedRef.current !== isExpanded) {
        prevExpandedRef.current = isExpanded;

        const resize = () => {
          try {
            const container = containerRef.current;
            if (container && container.clientWidth > 0 && container.clientHeight > 0) {
              // Trigger layout event
              if (typeof viewer.handleResize === "function") {
                viewer.handleResize();
              }
              // Force WebGL canvas resize and aspect ratio correction
              if (viewer.plugin && viewer.plugin.canvas3d && typeof viewer.plugin.canvas3d.handleResize === "function") {
                viewer.plugin.canvas3d.handleResize();
              }
              // Dispatch window resize event to trigger internal observers in Molstar
              window.dispatchEvent(new Event("resize"));
            }
          } catch (e) {
            console.warn("Resize error on expand state change:", e);
          }
        };

        // NIVEL 3: un único rAF en lugar de 3 setTimeout en cascada.
        // El rAF espera al próximo frame del browser → reflow ya completado.
        // Un setTimeout(300) extra cubre transiciones CSS largas (ej. expand).
        let raf1 = 0;
        let raf2 = 0;
        const scheduleResize = (delay: number) =>
          new Promise<void>(resolve => requestAnimationFrame(() => {
            resize();
            resolve();
          }));

        // Primera resincronización inmediata (próximo frame)
        raf1 = requestAnimationFrame(resize);
        // Segunda resincronización post-transition (300ms cubre CSS transitions típicas)
        const t3 = setTimeout(() => { raf2 = requestAnimationFrame(resize); }, 300);

        return () => {
          cancelAnimationFrame(raf1);
          cancelAnimationFrame(raf2);
          clearTimeout(t3);
        };
      }
    }
  }, [isExpanded, viewerReady]);

  // 4. Sincronización de cámara con Web3D.
  // externalCamera → adoptar posición (target + distancia) cuando llega desde
  // Web3D. onCameraChange → reportar la cámara actual para transferir a Web3D.
  const externalCameraKey = externalCamera
    ? `${externalCamera.position[0].toFixed(2)},${externalCamera.position[1].toFixed(2)},${externalCamera.position[2].toFixed(2)}|${externalCamera.target[0].toFixed(2)},${externalCamera.target[1].toFixed(2)},${externalCamera.target[2].toFixed(2)}`
    : "";
  const lastExternalKey = useRef("");

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !viewerReady) return;
    if (!externalCamera || externalCameraKey === lastExternalKey.current) return;
    lastExternalKey.current = externalCameraKey;

    try {
      const [px, py, pz] = externalCamera.position;
      const [tx, ty, tz] = externalCamera.target;
      const camMgr = viewer.plugin.managers.camera;
      // MolStar: setSnapshot con position + target EXACTOS — reconstruye la
      // vista completa (orientación + zoom) del Web3D, no solo el foco.
      if (camMgr && typeof camMgr.setSnapshot === "function") {
        camMgr.setSnapshot({
          position: [px, py, pz],
          target: [tx, ty, tz],
          radius: externalCamera.distance,
        });
      } else if (camMgr && typeof camMgr.focus === "function") {
        // Fallback: solo focus + radio (orientación por defecto de MolStar)
        camMgr.focus({ target: [tx, ty, tz], radius: externalCamera.distance });
      }
    } catch (e) {
      console.warn("Sync camera MolStar ← Web3D:", e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalCameraKey, viewerReady]);

  // Reportar cámara de MolStar para transferir a Web3D.
  // Usa POLLING (intervalo) en lugar de depender de eventos de interacción:
  // la rotación es con DRAG que NO genera interaction.click, por eso antes
  // Web3D nunca recibía la cámara de MolStar. Con el intervalo capturamos
  // drag/zoom/pan y también el estado inicial.
  // IMPORTANTE: solo reporta cuando MolStar está ACTIVO (visible) — si está
  // oculto (opacity:0), su cámara no es la que el usuario ve y reportarla
  // pisaría la vista de Web3D.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !viewerReady || !onCameraChange || !isActive) return;

    const camMgr = viewer.plugin.managers.camera;
    if (!camMgr) return;

    let lastSent = "";
    const report = () => {
      try {
        const st = camMgr.getSnapshot?.();
        if (!st) return;
        const p = st.position as [number, number, number] | undefined;
        const t = st.target as [number, number, number] | undefined;
        const r = st.radius as number | undefined;
        if (!p || !t || !r) return;
        const key = `${p[0].toFixed(1)},${p[1].toFixed(1)},${p[2].toFixed(1)}|${t[0].toFixed(1)},${t[1].toFixed(1)},${t[2].toFixed(1)}`;
        if (key === lastSent) return; // no cambió → no spamear
        lastSent = key;
        onCameraChange({
          position: [p[0], p[1], p[2]],
          target: [t[0], t[1], t[2]],
          distance: r,
        });
      } catch (e) {
        // silencioso
      }
    };

    // Report inicial (para que Web3D pueda adoptar la vista actual de MolStar)
    const initT = setTimeout(report, 500);
    const interval = setInterval(report, 400);
    return () => {
      clearTimeout(initT);
      clearInterval(interval);
    };
  }, [viewerReady, onCameraChange, isActive, t]);

  // Con la pestaña oculta no se dibuja. Antes del pintado (`useLayoutEffect`): al volver, el fotograma que pide el bucle
  // sale en el mismo refresco en que la pestaña aparece, sin enseñar el anterior.
  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !viewerReady) return;
    if (isActive) reanudarDibujo(viewer);
    else pararDibujo(viewer);
  }, [isActive, viewerReady]);

  // NIVEL 2: Recovery del render loop cuando el wrapper vuelve a ser visible.
  // Cuando el KeepAlive deja el wrapper en display:none, el canvas WebGL pasa
  // a 0x0. Al volver a display:block, Molstar NO se entera solo — hay que forzar
  // un handleResize() para que recupere el aspect ratio. Sin esto, el visor queda
  // "colgado" visualmente hasta que el usuario mueve algo.
  // Estrategia: escuchar el paso false→true en `isActive` y disparar resize.
  const prevActiveRef = useRef<boolean>(isActive);
  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = isActive;
    if (!wasActive && isActive) {
      // Pasó de oculto a visible: re-sync canvas
      const viewer = viewerRef.current;
      if (!viewer || !viewerReady) return;
      const syncResize = () => {
        try {
          const container = containerRef.current;
          if (container && container.clientWidth > 0 && container.clientHeight > 0) {
            if (typeof viewer.handleResize === "function") viewer.handleResize();
            if (viewer.plugin?.canvas3d && typeof viewer.plugin.canvas3d.handleResize === "function") {
              viewer.plugin.canvas3d.handleResize();
            }
          }
        } catch (e) {
          console.warn("Recovery resize error:", e);
        }
      };
      // Doble rAF: el primero espera al commit del DOM (display:block aplicado),
      // el segundo espera al paint para que clientWidth/Height ya sean reales.
      // EL SEGUNDO rAF NO SE CANCELABA. Estaba escrito así:
      //
      //     (syncResize as any)._raf2 = raf2;
      //     return () => cancelAnimationFrame(raf1);
      //
      // El identificador se colgaba del propio callback y no lo leía nadie: el
      // comentario decía «cleanup del segundo rAF» y el cleanup sólo cancelaba
      // el primero. Al desmontar entre los dos frames, `syncResize` corría sobre
      // un visor ya destruido. El `as any` era lo que dejaba escribir una
      // propiedad inventada en una función sin que nada lo señalara.
      let raf2: number | null = null;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(syncResize);
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2 !== null) cancelAnimationFrame(raf2);
      };
    }
  }, [isActive, viewerReady]);

  const hasData = !!(poseData || proteinData);
  const posesDisponibles = useMemo(() => {
    if (!poseData || !poseData.trim()) return 0;
    const bloques = poseData
      .split(/^\$\$\$\$[ \t]*(?:\r?\n|$)/m)
      .filter((bloque) => bloque.trim().length > 0).length;
    return Math.max(1, bloques);
  }, [poseData]);

  // Modo selección de Mol*: se lee de su propio comportamiento, así el acceso directo y el botón de Mol* no discrepan.
  const [seleccionActiva, setSeleccionActiva] = useState(false);
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !viewerReady || ranuraDeControles === undefined) return;
    let sub: { unsubscribe?: () => void } | undefined;
    try {
      sub = viewer.plugin?.behaviors?.interaction?.selectionMode?.subscribe?.((v: boolean) => setSeleccionActiva(v === true));
    } catch { /* sin modo selección */ }
    return () => { try { sub?.unsubscribe?.(); } catch { /* el visor ya no existe */ } };
  }, [viewerReady, ranuraDeControles]);

  const botonAtajo = (activo: boolean) =>
    `min-h-9 cursor-pointer border border-[var(--border-light)] px-3 py-1.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] ${activo ? "bg-[var(--bg-secondary)] text-[var(--accent-strong)]" : "bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text)]"}`;
  const accionMolstar = (accion: (viewer: any) => void) => () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    try { accion(viewer); } catch (e) { console.warn("Acceso directo de Mol*:", e); }
  };
  const atajos = ranuraDeControles && viewerReady && hasData && !error && !sinContexto3D
    ? createPortal(
        <div data-controles-del-visor="molstar" role="group" aria-label={t("pr_atajos_molstar")} className="flex flex-wrap items-center justify-end gap-2">
          {poseData && (
            <button type="button" title={t("pr_atajo_enfocar_desc")} onClick={handleFocusCandidate} className={botonAtajo(false)}>
              {t("pr_atajo_enfocar")}
            </button>
          )}
          {poseData && proteinData && !showAllPoses && (
            <button type="button" aria-pressed={showPocket} title={t("pr_viewer_pocket_5a_title")} onClick={() => setShowPocket((v) => !v)} className={botonAtajo(showPocket)}>
              {t("pr_viewer_pocket_5a")}
            </button>
          )}
          {poseData && proteinData && !showAllPoses && totalInteractions > 0 && (
            <button type="button" aria-pressed={showInteractions} title={t("pr_viewer_interactions_prolif_title")} onClick={() => setShowInteractions((v) => !v)} className={botonAtajo(showInteractions)}>
              {t("pr_viewer_interactions_prolif", { count: totalInteractions })}
            </button>
          )}
          <button type="button" title={t("pr_atajo_restablecer_desc")} onClick={accionMolstar((v) => v.plugin.managers.camera.reset())} className={botonAtajo(false)}>
            {t("pr_atajo_restablecer")}
          </button>
          <button type="button" aria-pressed={seleccionActiva} title={t("pr_atajo_seleccion_desc")} onClick={accionMolstar((v) => { v.plugin.selectionMode = !v.plugin.selectionMode; })} className={botonAtajo(seleccionActiva)}>
            {t("pr_atajo_seleccion")}
          </button>
        </div>,
        ranuraDeControles,
      )
    : null;

  const showLayersControl = hasData && !loading && !error && (Boolean(poseData) || hotspots.length > 0);
  const showDockToolbar = hasData && !loading && !error && (Boolean(onSwitchViewer) || showLayersControl);
  const hasActiveLayer = !showAllPoses && Boolean(poseData && proteinData) && (showPocket || (showInteractions && totalInteractions > 0));

  // Medir la barra derecha nativa de Mol* para acoplar nuestros botones 32×32 exactamente 4 px debajo de su último icono.
  useEffect(() => {
    if (!viewerReady || !showDockToolbar) return;
    const syncDock = () => {
      const wrapper = wrapperRef.current;
      const container = containerRef.current;
      if (!wrapper || !container) return;
      const controlsEl = container.querySelector(".msp-viewport-controls") as HTMLElement | null;
      const buttonsEl = container.querySelector(".msp-viewport-controls-buttons") as HTMLElement | null;
      if (!controlsEl || !buttonsEl) return;
      const wr = wrapper.getBoundingClientRect();
      const cr = controlsEl.getBoundingClientRect();
      const br = buttonsEl.getBoundingClientRect();
      if (wr.width === 0 || br.height === 0) return;
      const nextTop = Math.round(br.bottom - wr.top + 4);
      const nextRight = Math.max(10, Math.round(wr.right - cr.right));
      setToolbarDock((prev) => (prev.top === nextTop && prev.right === nextRight ? prev : { top: nextTop, right: nextRight }));
    };

    const raf = requestAnimationFrame(syncDock);
    const t1 = setTimeout(syncDock, 250);
    const buttonsEl = containerRef.current?.querySelector(".msp-viewport-controls-buttons") as HTMLElement | null;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncDock) : null;
    if (buttonsEl && observer) observer.observe(buttonsEl);
    if (wrapperRef.current && observer) observer.observe(wrapperRef.current);
    window.addEventListener("resize", syncDock);
    const layoutSub = viewerRef.current?.plugin?.layout?.events?.updated?.subscribe?.(() => {
      requestAnimationFrame(syncDock);
    });
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t1);
      observer?.disconnect();
      window.removeEventListener("resize", syncDock);
      try { layoutSub?.unsubscribe?.(); } catch { /* ignore */ }
    };
  }, [viewerReady, showDockToolbar, isExpanded, isActive]);

  // Cerrar el panel desplegable al pulsar fuera (incluidos los botones propios de Mol*) o al pulsar Escape.
  useEffect(() => {
    if (!layersMenuOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (layersMenuRef.current && !layersMenuRef.current.contains(ev.target as Node)) {
        setLayersMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setLayersMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [layersMenuOpen]);

  // Stacking context breakout styles when viewport is expanded
  const wrapperStyle = isExpanded
    ? { position: "fixed" as const, inset: 0, width: "100vw", height: "100vh", zIndex: 9999 }
    : { height, width: "100%", position: "relative" as const };

  const canvasStyle = isExpanded
    ? { position: "relative" as const, width: "100vw", height: "100vh" }
    : { position: "relative" as const, width: "100%", height: "100%", minHeight: height };

  return (
    <div 
      ref={wrapperRef}
      className={
        isExpanded
          ? "bg-[#060a13] w-screen h-screen flex items-center justify-center z-[9999]"
          : "relative isolate overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--bg-secondary)] shadow-2xl"
      }
      style={wrapperStyle}
    >
      <style>{`
        .msp-plugin,
        .msp-plugin-container,
        .msp-viewport {
          width: 100% !important;
          height: 100% !important;
        }
        .msp-viewport canvas {
          width: 100% !important;
          height: 100% !important;
        }
      `}</style>
      {atajos}

      {/* Grupo de controles MolDesign acoplado con estética nativa justo debajo de `.msp-viewport-controls-buttons`.
          Deja las cuatro esquinas del lienzo 3D despejadas: incluye el botón de cambio de visor (cubo 3D + flechas
          de intercambio) y el menú «Capas y vista · MolDesign» (foco, Bolsillo 5 Å, Interacciones ProLIF y leyenda). */}
      {showDockToolbar && (
        <div
          ref={layersMenuRef}
          className="pointer-events-auto absolute z-20 flex flex-col gap-1"
          style={{ top: `${toolbarDock.top}px`, right: `${toolbarDock.right}px` }}
        >
          {showLayersControl && (
            <button
              type="button"
              aria-label={t("pr_viewer_molstar_layers_menu")}
              aria-expanded={layersMenuOpen}
              aria-controls={layersMenuId}
              title={t("pr_viewer_molstar_layers_menu")}
              onClick={() => setLayersMenuOpen((open) => !open)}
              className={`relative flex h-8 w-8 cursor-pointer items-center justify-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#ae5d04] ${
                layersMenuOpen
                  ? "bg-[#e0ddd4] text-[#ae5d04] outline outline-1 -outline-offset-1 outline-[#c9c2b3]"
                  : "bg-[#eeece7]/75 text-[#856e4d] hover:bg-[#e9e6e0] hover:text-[#ae5d04] hover:outline hover:outline-1 hover:-outline-offset-1 hover:outline-[#c9c2b3]"
              }`}
            >
              <Layers size={15} aria-hidden="true" />
              {hasActiveLayer && (
                <span
                  className="pointer-events-none absolute right-1 bottom-1 h-1.5 w-1.5 rounded-full bg-[#ae5d04]"
                  aria-hidden="true"
                />
              )}
            </button>
          )}

          {onSwitchViewer && (
            <button
              type="button"
              onClick={onSwitchViewer}
              aria-label={t("pr_viewer_switch_label", { viewer: viewerLabel ?? "Web3D" })}
              title={viewerLabel ? t("pr_viewer_switch_to", { viewer: viewerLabel }) : t("pr_viewer_switch")}
              className="flex h-8 w-8 cursor-pointer items-center justify-center bg-[#eeece7]/75 text-[#856e4d] transition-colors hover:bg-[#e9e6e0] hover:text-[#ae5d04] hover:outline hover:outline-1 hover:-outline-offset-1 hover:outline-[#c9c2b3] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#ae5d04]"
            >
              {/* Cubo 3D + flechas de intercambio: comunica cambio de motor visual (Mol* ↔ Web3D) con el mismo trazo que los iconos de Mol*. */}
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3 4.5 7.2v8.1L12 19.5l7.5-4.2V7.2L12 3Z" />
                <path d="M4.5 7.2 12 11.4l7.5-4.2" />
                <path d="M12 11.4v8.1" />
                <path d="M16.5 21.5h5m0 0-2-2m2 2-2 2" />
                <path d="M7.5 2.5h-5m0 0 2-2m-2 2 2 2" />
              </svg>
            </button>
          )}

          {layersMenuOpen && (
            <div
              id={layersMenuId}
              className="absolute right-9 top-0 w-[264px] max-w-[calc(100vw-4rem)] border border-[#c9c2b3] bg-[#eeece7] text-[#3b3226] shadow-lg"
            >
              <div className="flex items-center justify-between border-b border-[#d6d0c4] bg-[#e0ddd4] px-2.5 py-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#504637]">
                  {t("pr_viewer_molstar_layers_menu")}
                </span>
                <button
                  type="button"
                  onClick={() => setLayersMenuOpen(false)}
                  aria-label={t("c_cerrar")}
                  className="flex h-5 w-5 cursor-pointer items-center justify-center text-[#7d684a] transition-colors hover:bg-[#d6d0c4] hover:text-[#ae5d04]"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-col divide-y divide-[#ddd7cb]">
                {poseData && (
                  <div className="p-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleFocusCandidate();
                        setLayersMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-center gap-1.5 border border-[#c9c2b3] bg-[#f7f5f0] px-2.5 py-1.5 text-[11px] font-semibold text-[#3b3226] transition-colors hover:border-[#ae5d04]/60 hover:bg-[#e9e6e0] hover:text-[#ae5d04]"
                    >
                      <Crosshair size={13} className="text-[#856e4d]" aria-hidden="true" />
                      <span>{t("z_identificar_diseno")}</span>
                    </button>
                  </div>
                )}

                {poseData && proteinData && !showAllPoses && (
                  <div className="flex flex-col divide-y divide-[#e4dfd5]">
                    <button
                      type="button"
                      aria-pressed={showPocket}
                      onClick={() => setShowPocket((v) => !v)}
                      title={t("pr_viewer_pocket_5a_title")}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-semibold text-[#3b3226] transition-colors hover:bg-[#e6e2da]"
                    >
                      <span className="flex items-center gap-1.5">
                        <Layers size={13} className={showPocket ? "text-[#ae5d04]" : "text-[#9c835f]"} aria-hidden="true" />
                        <span>{t("pr_viewer_pocket_5a")}</span>
                      </span>
                      <span className={`relative h-4 w-7 rounded-full transition-colors ${showPocket ? "bg-[#ae5d04]" : "bg-[#c9c2b3]"}`}>
                        <span className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white transition-transform ${showPocket ? "translate-x-3" : ""}`} />
                      </span>
                    </button>

                    {totalInteractions > 0 && (
                      <button
                        type="button"
                        aria-pressed={showInteractions}
                        onClick={() => setShowInteractions((v) => !v)}
                        title={t("pr_viewer_interactions_prolif_title")}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-semibold text-[#3b3226] transition-colors hover:bg-[#e6e2da]"
                      >
                        <span className="flex items-center gap-1.5">
                          <Zap size={13} className={showInteractions ? "text-[#ae5d04]" : "text-[#9c835f]"} aria-hidden="true" />
                          <span>{t("pr_viewer_interactions_prolif", { count: totalInteractions })}</span>
                        </span>
                        <span className={`relative h-4 w-7 rounded-full transition-colors ${showInteractions ? "bg-[#ae5d04]" : "bg-[#c9c2b3]"}`}>
                          <span className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white transition-transform ${showInteractions ? "translate-x-3" : ""}`} />
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {showInteractions && interactionGroups.length > 0 && (
                  <div className="flex flex-col gap-1.5 bg-[#e6e2da] px-2.5 py-2">
                    <span className="text-[9px] font-bold uppercase tracking-wider text-[#6e5a3e]">
                      {t("pr_viewer_prolif_legend")}
                    </span>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10px] font-semibold text-[#3b3226]">
                      {interactionGroups.map((group) => (
                        <span key={group.tipo} className="flex items-center gap-1.5">
                          <span
                            className="inline-flex h-3 w-6 items-center justify-center rounded-sm bg-[#1b2029] px-0.5"
                            aria-hidden="true"
                          >
                            <span
                              className="block w-full border-t-2 border-dashed"
                              style={{ borderColor: group.colorHex }}
                            />
                          </span>
                          <span>{t(group.claveEtiqueta)}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {hotspots.length > 0 && (
                  <div className="flex items-center gap-3 bg-[#e6e2da] px-2.5 py-2 text-[10px] font-semibold text-[#504637]">
                    <span className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-[#10b981]" />
                      {t("pr_contact_label")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-[#ef4444]" />
                      {t("pr_viewer_omitted")}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Canvas container - forces the WebGL canvas to span full boundaries */}
      <div
        ref={containerRef}
        role="img"
        aria-label={t("pr_viewer_aria_3d", {
          receptor: proteinData?.trim() ? t("pr_viewer_receptor_presente") : t("pr_viewer_receptor_ausente"),
          poses: posesDisponibles,
        })}
        className="w-full h-full [&_canvas]:!w-full [&_canvas]:!h-full [&_.msp-plugin]:!w-full [&_.msp-plugin]:!h-full [&_.msp-plugin-container]:!w-full [&_.msp-plugin-container]:!h-full [&_.msp-viewport]:!w-full [&_.msp-viewport]:!h-full"
        style={canvasStyle}
      />

      {/* Loading HUD */}
      {loading && hasData && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[var(--bg-secondary)] gap-3"
        >
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-[var(--accent-strong)] border-t-transparent" aria-hidden="true" />
          <span className="text-xs font-bold uppercase tracking-[0.16em] text-[var(--accent-strong)]">{t("auto_a90fff31bba0")}</span>
        </div>
      )}

      {/* El 3D lo está dibujando el procesador. No estorba —es una nota, no un
          aviso— pero evita que alguien piense que la aplicación está rota
          cuando lo que pasa es que su máquina no tiene tarjeta gráfica. */}
      {!sinContexto3D && !error && <NotaRenderPorSoftware />}

      {/* Error HUD */}
      {/* El equipo no tiene contexto 3D. Va ANTES que `error` porque es más
          específico: decir «no se pudo cargar el visor» cuando lo que pasa es
          que la máquina no puede dibujar en 3D manda a buscar un fallo que no
          existe. */}
      {sinContexto3D && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#05080f]/95 p-4">
          <AvisoSinWebGL forzar />
          {/* El aviso manda a «el botón del visor», y este panel lo tapa: se
              ofrece aquí mismo. Sin él, el consejo no se podía seguir. */}
          {onSwitchViewer && (
            <button type="button" onClick={onSwitchViewer} className={VIEWER_LABEL_BUTTON_CLASS}>
              <Box size={12} className="text-emerald-400" aria-hidden="true" />
              {t("pn_visor_abrir_ligero")}
            </button>
          )}
        </div>
      )}

      {error && !sinContexto3D && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#05080f]/90 gap-2 p-4 text-center">
          <span className="text-2xl text-rose-500">⚠️</span>
          <p className="text-xs text-rose-400 font-bold">{error}</p>
        </div>
      )}

      {/* No Data HUD */}
      {!hasData && !error && !sinContexto3D && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[var(--bg-secondary)] px-6 text-center text-[var(--text-secondary)]">
          <Box size={36} className="opacity-45 text-[var(--accent-strong)]" aria-hidden="true" />
          <p className="max-w-sm text-sm leading-relaxed text-[var(--text-secondary)]">{t("pn_visor_sin_receptor")}</p>
        </div>
      )}
    </div>
  );
}

export default memo(AdvancedMolstarViewer);

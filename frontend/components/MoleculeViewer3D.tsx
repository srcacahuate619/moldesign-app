"use client";


import { Translated, useLanguage } from "@/context/LanguageContext";
import { memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { crearVisor3D, liberarVisor3D, pdbDelBolsillo, pintarVisor3D } from "../lib/visor3d";
import { residueKeyOf } from "../lib/pdb/parse";
import { comprobarWebGL, type EstadoWebGL } from "../lib/webgl";

type Props = {
  poseData?: string;
  proteinData?: string;
  height?: number | string;
  hotspots?: string[];
  hotspotsHit?: string[];
  hideLegend?: boolean;
  mobileTopOffset?: boolean;
  pocketFocus?: boolean;
  /**
   * Un segundo ligando en la MISMA escena, para superponerlo al primero. Sus coordenadas se dibujan tal cual, sin
   * alinear nada: sólo tiene sentido si las dos poses se calcularon contra el mismo receptor preparado, y eso lo
   * comprueba quien lo pide (el visor no sabe de dónde viene cada archivo).
   */
  overlayPoseData?: string;
  /** Ocultar un ligando cambia su estilo, no recarga la escena: la cámara se queda donde el usuario la dejó. */
  showPrimaryLigand?: boolean;
  showOverlayLigand?: boolean;
  /**
   * Qué átomos de cada ligando son del núcleo común con el otro (índice del registro SDF, desde 0, hidrógenos
   * incluidos; es el `index` que 3Dmol da a los átomos de ese modelo). Con ellos el núcleo se dibuja fino y tenue y lo
   * que cambia —los sustituyentes— grueso y a todo color. Sin la lista, el ligando se dibuja como siempre.
   */
  primaryCoreAtoms?: readonly number[];
  overlayCoreAtoms?: readonly number[];
  /** Segmentos punteados ya calculados (contactos de una pose con el receptor) que quien llama quiere ver. */
  contactLines?: readonly LineaDeContacto[];
  /**
   * Colección completa de poses de una evaluación para dibujarlas juntas sobre el mismo receptor preparado.
   * Cambiar `visible` o `highlightedPoseRank` actualiza sólo el estilo sin recargar modelos ni mover la cámara.
   */
  multiPoses?: ReadonlyArray<PoseEnConjunto>;
  /**
   * Dónde van los controles de vista (Bolsillo, Superficie, Tipos de residuo, alcance, Proximidad polar, Hotspots).
   * Sin la prop, flotan sobre el lienzo, arriba a la derecha. Con ella, se montan en ese elemento (Moldex: la franja al
   * pie del visor); mientras sea `null` —la franja aún no existe— no se pintan.
   */
  ranuraDeControles?: HTMLElement | null;
  /** Rango de pose enfatizado visualmente dentro de `multiPoses` (varillas más gruesas; el resto atenuadas). */
  highlightedPoseRank?: number | null;
  /**
   * Qué complejo se está viendo, para recordar su vista. Quien llama sólo la pasa cuando los datos que da son de ese
   * complejo: mientras carga los de otro, `undefined`. Sin `leerVista`/`onGuardarVista` no se recuerda nada.
   */
  claveDeVista?: string;
  /** La vista guardada de un complejo (o los controles del último, sin cámara, para uno nuevo). */
  leerVista?: (clave: string) => EstadoVisor3Dmol | null;
  /** Recibe la vista del complejo que deja de verse: al pasar a otro y al desmontarse el visor. */
  onGuardarVista?: (clave: string, estado: EstadoVisor3Dmol) => void;
};

export type PoseEnConjunto = {
  readonly rank: number;
  readonly sdf: string;
  readonly color: string;
  readonly visible: boolean;
};

/** Un segmento entre un átomo del ligando y uno del receptor, en el marco del receptor dibujado. */
export type LineaDeContacto = {
  readonly start: { readonly x: number; readonly y: number; readonly z: number };
  readonly end: { readonly x: number; readonly y: number; readonly z: number };
  readonly color: string;
};

type ViewMode = "standard" | "surface" | "charges";
/** Dónde se dibuja la superficie (y su color por tipo de residuo): el sitio activo (≤6 Å del ligando) o todo el receptor. */
type AlcanceDeSuperficie = "sitio" | "receptor";

/**
 * Cómo dejó el usuario el visor en un complejo: la cámara (`getView()` de 3Dmol: posición, giro y zoom) y los controles
 * de vista. Moldex lo guarda por ficha para que, al volver a un complejo o de Mol* a 3Dmol, quede igual.
 */
export type EstadoVisor3Dmol = {
  vista: number[] | null;
  modo: "standard" | "surface" | "charges";
  alcance: AlcanceDeSuperficie;
  proximidad: boolean;
  hotspots: boolean;
};

type ResidueChemClass = "acidic" | "basic" | "polar" | "hydrophobic" | "other";

const RESIDUE_CLASS_MAP: Record<string, ResidueChemClass> = {
  ASP: "acidic",
  GLU: "acidic",
  ARG: "basic",
  LYS: "basic",
  SER: "polar",
  THR: "polar",
  ASN: "polar",
  GLN: "polar",
  CYS: "polar",
  TYR: "polar",
  HIS: "polar",
  HID: "polar",
  HIE: "polar",
  HIP: "polar",
  ALA: "hydrophobic",
  VAL: "hydrophobic",
  LEU: "hydrophobic",
  ILE: "hydrophobic",
  MET: "hydrophobic",
  PRO: "hydrophobic",
  PHE: "hydrophobic",
  TRP: "hydrophobic",
};

const RESIDUE_CLASS_COLOR: Record<ResidueChemClass, string> = {
  acidic: "#ef4444",
  basic: "#3b82f6",
  polar: "#14b8a6",
  hydrophobic: "#eab308",
  other: "#94a3b8",
};

const RESIDUE_CLASS_I18N: Record<ResidueChemClass, string> = {
  acidic: "z_res_class_acidic",
  basic: "z_res_class_basic",
  polar: "z_res_class_polar",
  hydrophobic: "z_res_class_hydrophobic",
  other: "z_res_class_other",
};

function classifyResidue(resn?: string): ResidueChemClass {
  if (!resn) return "other";
  return RESIDUE_CLASS_MAP[resn.trim().toUpperCase()] ?? "other";
}

/** Radios de van der Waals de Bondi (Å) para detectar solapamientos estéricos reales entre átomos pesados. */
const VDW_RADII: Record<string, number> = {
  C: 1.70,
  N: 1.55,
  O: 1.52,
  F: 1.47,
  P: 1.80,
  S: 1.80,
  CL: 1.75,
  BR: 1.85,
  I: 1.98,
  B: 1.92,
  SI: 2.10,
};

const POLAR_ELEMENTS = new Set(["O", "N", "F", "S"]);
const HBOND_ALLOWANCE_ELEMENTS = new Set(["O", "N"]);

/** Solapamiento estérico entre átomos pesados: d < r_vdW(A) + r_vdW(B) - tolerancia (0,6 Å general; 0,85 Å en pares O/N para no marcar puentes H cortos). */
function stericClashOverlap(pElem: string, lElem: string, dist: number): number | null {
  if (!pElem || !lElem || pElem === "H" || pElem === "D" || lElem === "H" || lElem === "D") return null;
  const rp = VDW_RADII[pElem] ?? 1.70;
  const rl = VDW_RADII[lElem] ?? 1.70;
  const allowance = HBOND_ALLOWANCE_ELEMENTS.has(pElem) && HBOND_ALLOWANCE_ELEMENTS.has(lElem) ? 0.85 : 0.6;
  const overlap = rp + rl - dist;
  return overlap > allowance ? overlap : null;
}

/** Evita duplicar una línea de proximidad polar cuando ProLIF (`contactLines`) ya dibuja ese mismo segmento. */
function segmentAlreadyDrawn(p: { x: number; y: number; z: number }, l: { x: number; y: number; z: number }, contactLines?: readonly LineaDeContacto[]): boolean {
  if (!contactLines || contactLines.length === 0) return false;
  const close = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return dx * dx + dy * dy + dz * dz <= 0.09;
  };
  return contactLines.some((line) => (close(line.start, l) && close(line.end, p)) || (close(line.start, p) && close(line.end, l)));
}

type SelectedResidueInfo = {
  readonly chain: string;
  readonly resn: string;
  readonly resi: number;
  readonly chemClass: ResidueChemClass;
  readonly dist: number | null;
};

type ContactGeometry = {
  proteinData?: string;
  poseData?: string;
  /** Con qué ligandos se calculó: el segundo y cuáles estaban visibles. Cambiar cualquiera obliga a recalcular. */
  overlayPoseData?: string;
  ligands?: string;
  protAtoms: any[];
  pocketResis: Set<string>;
  surfacePocketResis: Set<string>;
  pocketSelArray: Array<{ chain: string; resi: number }>;
  polarProximities: Array<{ p: any; l: any; dist2: number }>;
  stericClashes: Array<{ p: any; l: any; dist: number; overlap: number }>;
  nearestAtomByResidue: Map<string, { atom: any; dist2: number }>;
};

/** Índice espacial de 6 Å: en una sola pasada calcula bolsillo de varillas (≤5 Å), cavidad SES (≤6 Å), proximidad polar (≤3,5 Å sin tope) y choques estéricos. */
function calculateContactGeometry(
  protAtoms: any[],
  ligAtoms: any[],
  proteinData?: string,
  poseData?: string,
  overlayPoseData?: string,
  ligands?: string,
): ContactGeometry {
  const pocketResis = new Set<string>();
  const surfacePocketResis = new Set<string>();
  const pocketSelArray: Array<{ chain: string; resi: number }> = [];
  const polarProximities: Array<{ p: any; l: any; dist2: number }> = [];
  const stericClashes: Array<{ p: any; l: any; dist: number; overlap: number }> = [];
  const nearestAtomByResidue = new Map<string, { atom: any; dist2: number }>();
  const cell = (n: number) => Math.floor(n / 6);
  const key = (x: number, y: number, z: number) => `${x}:${y}:${z}`;
  const cells = new Map<string, any[]>();
  for (const atom of ligAtoms) {
    const k = key(cell(atom.x), cell(atom.y), cell(atom.z));
    const bucket = cells.get(k) ?? [];
    bucket.push(atom);
    cells.set(k, bucket);
  }
  for (const p of protAtoms) {
    if (p.hetflag) continue;
    const pElem = p.elem?.trim().toUpperCase() ?? "";
    const px = cell(p.x), py = cell(p.y), pz = cell(p.z);
    for (let x = px - 1; x <= px + 1; x++) {
      for (let y = py - 1; y <= py + 1; y++) {
        for (let z = pz - 1; z <= pz + 1; z++) {
          for (const l of cells.get(key(x, y, z)) ?? []) {
            const dx = p.x - l.x, dy = p.y - l.y, dz = p.z - l.z;
            const dist2 = dx * dx + dy * dy + dz * dz;
            if (dist2 > 36) continue;
            const residue = residueKeyOf(String(p.chain ?? ""), p.resi, String(p.icode ?? ""));
            surfacePocketResis.add(residue);
            if (dist2 > 25) continue;
            const nearest = nearestAtomByResidue.get(residue);
            if (!nearest || dist2 < nearest.dist2) nearestAtomByResidue.set(residue, { atom: p, dist2 });
            if (!pocketResis.has(residue)) {
              pocketResis.add(residue);
              pocketSelArray.push({ chain: p.chain, resi: p.resi });
            }
            const lElem = l.elem?.trim().toUpperCase() ?? "";
            if (dist2 <= 12.25 && POLAR_ELEMENTS.has(lElem) && POLAR_ELEMENTS.has(pElem)) {
              polarProximities.push({ p, l, dist2 });
            }
            if (dist2 <= 12.25) {
              const dist = Math.sqrt(dist2);
              const overlap = stericClashOverlap(pElem, lElem, dist);
              if (overlap !== null) {
                stericClashes.push({ p, l, dist, overlap });
              }
            }
          }
        }
      }
    }
  }
  polarProximities.sort((a, b) => a.dist2 - b.dist2);
  stericClashes.sort((a, b) => b.overlap - a.overlap);
  return {
    proteinData,
    poseData,
    overlayPoseData,
    ligands,
    protAtoms,
    pocketResis,
    surfacePocketResis,
    pocketSelArray,
    polarProximities,
    stericClashes,
    nearestAtomByResidue,
  };
}

/**
 * Lo que el visor tiene cargado. Con la misma proteína, cambiar de pose reemplaza sólo los modelos de ligando
 * (`reemplazable`); si 3Dmol no devolvió los modelos no se pueden quitar uno a uno y el siguiente cambio recarga todo.
 */
type Escena = {
  proteinData?: string;
  hasProtein: boolean;
  hasLigand: boolean;
  ligando: any | null;
  superpuesto: any | null;
  /** Modelos individuales cuando se dibuja `multiPoses`, y clave de sus SDF para evitar recargas al prender/apagar. */
  multiples: any[];
  multiKey: string;
  /**
   * Los residuos a 5 Å del ligando, como un modelo pequeño con su propia clave. Es siempre el ÚLTIMO modelo de la
   * lista: se quita el primero al cambiar de pose y 3Dmol recorta sólo el final, así que los ids de los demás no se
   * mueven. `modelo` es null si 3Dmol no lo devolvió y no se puede quitar.
   */
  bolsillo: { modelo: any | null; clave: string } | null;
  reemplazable: boolean;
};

/** Una lista vacía que no cambia entre renders: con `= []` cada render traía una nueva y los efectos se rehacían. */
const SIN_HOTSPOTS: string[] = [];

/** ¿Hay un registro SDF que dibujar? Mismo umbral que el resto del visor. */
const hayDatos = (datos?: string) => !!datos && datos.trim().length > 10;

export const MoleculeViewer3D = memo(function MoleculeViewer3D({
  poseData,
  proteinData,
  height = 450,
  hotspots = SIN_HOTSPOTS,
  hotspotsHit = SIN_HOTSPOTS,
  hideLegend = false,
  mobileTopOffset = false,
  pocketFocus = false,
  overlayPoseData,
  showPrimaryLigand = true,
  showOverlayLigand = true,
  primaryCoreAtoms,
  overlayCoreAtoms,
  contactLines,
  multiPoses,
  highlightedPoseRank = null,
  ranuraDeControles,
  claveDeVista,
  leerVista,
  onGuardarVista,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { t } = useLanguage();
  const viewerRef    = useRef<any>(null);
  const geometryRef = useRef<ContactGeometry | null>(null);
  const fitCameraRef = useRef(false);
  // Qué hay cargado en el visor y qué estilo tiene la proteína: de eso depende que cambiar de pose sea cambiar el
  // ligando y no volver a construir el receptor entero.
  const escenaRef = useRef<Escena | null>(null);
  const estiloRef = useRef<{ estilo: string; superficie: string } | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>("standard");
  const [alcanceSuperficie, setAlcanceSuperficie] = useState<AlcanceDeSuperficie>("sitio");
  const [showInteractions, setShowInteractions] = useState(false);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [showHotspots, setShowHotspots] = useState(true);

  // ── Recordar la vista por complejo (Moldex) ───────────────────────────
  // `claveEnEscenaRef`: el complejo cuya cámara está en el visor ahora. Se fija al dibujar la escena de esa clave.
  const claveEnEscenaRef = useRef<string | null>(null);
  const leerVistaRef = useRef(leerVista);
  leerVistaRef.current = leerVista;
  const guardarVistaRef = useRef(onGuardarVista);
  guardarVistaRef.current = onGuardarVista;
  const controlesRef = useRef({ modo: viewMode, alcance: alcanceSuperficie, proximidad: showInteractions, hotspots: showHotspots });
  controlesRef.current = { modo: viewMode, alcance: alcanceSuperficie, proximidad: showInteractions, hotspots: showHotspots };
  const guardarVistaDe = (clave: string | null) => {
    const guardar = guardarVistaRef.current;
    const v = viewerRef.current;
    if (!clave || !guardar || !v) return;
    let vista: number[] | null = null;
    try {
      const leida = v.getView?.();
      if (Array.isArray(leida)) vista = [...leida];
    } catch { /* sin cámara que leer */ }
    guardar(clave, { vista, ...controlesRef.current });
  };
  // Al montar, los controles con que el usuario lo dejó (la cámara se aplica al dibujar la escena).
  useEffect(() => {
    const guardado = claveDeVista ? leerVistaRef.current?.(claveDeVista) : null;
    if (!guardado) return;
    setViewMode(guardado.modo);
    setAlcanceSuperficie(guardado.alcance);
    setShowInteractions(guardado.proximidad);
    setShowHotspots(guardado.hotspots);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Otro complejo: se guarda la vista del que se estaba viendo (la escena aún es la suya; la nueva se carga después).
  // Y se olvida que está en escena: mientras llegan los datos del siguiente, la cámara ya no es la suya.
  useEffect(() => {
    const anterior = claveEnEscenaRef.current;
    if (anterior && anterior !== claveDeVista) {
      guardarVistaDe(anterior);
      claveEnEscenaRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claveDeVista]);
  // Al desmontarse (Moldex pasa a Mol*). Va antes que la limpieza que suelta el visor: React las corre en orden.
  useEffect(() => () => guardarVistaDe(claveEnEscenaRef.current), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [selectedHotspot, setSelectedHotspot] = useState<string | null>(null);
  const [selectedResidue, setSelectedResidue] = useState<SelectedResidueInfo | null>(null);
  const [interactionStats, setInteractionStats] = useState<{ polarCount: number; clashCount: number }>({ polarCount: 0, clashCount: 0 });
  const [selectedEduLegend, setSelectedEduLegend] = useState<{title: string, desc: React.ReactNode, icon?: string} | null>(null);

  useEffect(() => {
    setSelectedHotspot(null);
    setSelectedResidue(null);
  }, [proteinData]);

  const [isMobile, setIsMobile] = useState(false);
  const [isInteractive, setIsInteractive] = useState(false);

  // El navegador puede quitarle el contexto WebGL a un visor vivo (límite de contextos, reinicio del proceso de GPU).
  // 3Dmol no lanza: en cada dibujo escribe «could not initialize shader» en la consola. Aquí se detecta, se deja de
  // dibujar y se ofrece reabrir la vista; `reinicio` fuerza al efecto de carga a crear un visor nuevo.
  const [contextoPerdido, setContextoPerdido] = useState(false);
  const [reinicio, setReinicio] = useState(0);

  // ── Sin aceleración 3D no se crea el visor ─────────────────────────────
  //
  // EL FALLO. Este visor llamaba a `$3Dmol.createViewer` sin preguntar si el
  // equipo puede crear un contexto. En la máquina virtual sin GPU virtualizada,
  // 3Dmol falla al construir su renderizador, `modelsLoaded` nunca pasa a true
  // y lo que le queda al investigador es el spinner girando para siempre sobre
  // un recuadro vacío, con los controles «Surface», «Charges» e «Interactions»
  // encima invitando a pulsar botones que no van a hacer nada.
  //
  // La comprobación es la misma que usa Evaluación (`lib/webgl.ts`), no una
  // copia: preguntar por el navegador o por el driver da falsos positivos, y
  // duplicar la detección garantiza que las dos versiones se separen.
  //
  // `null` mientras no se sabe: en render de servidor no hay canvas que probar,
  // y decidir durante el primer render pintaría en el cliente algo distinto de
  // lo que el servidor envió. El efecto lo resuelve en el mismo montaje, así
  // que ese estado dura un render — no es un tercer camino que el usuario vea.
  const [estadoWebGL, setEstadoWebGL] = useState<EstadoWebGL | null>(null);
  useEffect(() => {
    setEstadoWebGL(comprobarWebGL());
  }, []);
  const sinWebGL = estadoWebGL?.disponible === false;

  // ── Liberar la GPU al desmontar ────────────────────────────────────────
  //
  // EL FALLO. El efecto que crea el visor (`$3Dmol.createViewer`) reutiliza a
  // propósito la instancia entre cambios de datos, así que no puede destruirla
  // en su propia limpieza. El resultado era que NADIE la destruía: cada vez que
  // se navegaba entre Evaluación, Estructura e Informe quedaba un contexto
  // WebGL huérfano con sus búferes vivos.
  //
  // Duele especialmente en la máquina virtual sin GPU, que es donde se probó:
  // WebView2 cae al renderizador por software y el proceso pasaba de ~180 MB a
  // más de 600 MB tras varias evaluaciones seguidas. Y hay un límite duro que
  // el tamaño no deja ver: Chromium sólo mantiene ~16 contextos WebGL vivos; al
  // pasarse, pierde el más antiguo y ese visor se queda en negro.
  //
  // `[]` de dependencias: esta limpieza corre SÓLO al desmontar. Con las
  // dependencias del efecto de carga destruiría el visor en cada cambio de
  // pose, que es justo lo que aquel evita.
  useEffect(() => {
    const contenedor = containerRef.current;
    return () => {
      const visor = viewerRef.current;
      viewerRef.current = null;
      escenaRef.current = null;
      estiloRef.current = null;
      geometryRef.current = null;
      liberarVisor3D(contenedor, visor);
    };
  }, []);

  // Desplazamiento libre (pan) con clic derecho, igual que en Mol* y Web3D.
  // Por defecto 3Dmol asigna el clic derecho al zoom vertical (sin movimiento horizontal)
  // y deja el pan sólo para el botón central o Ctrl+clic. Interceptar en fase de captura
  // el clic derecho sin modificadores delega el arrastre a `translateScene(dx, dy)` y
  // mantiene intactos rotación (izquierdo), zoom (rueda / Shift+izquierdo) y slab (Ctrl+derecho).
  useEffect(() => {
    const contenedor = containerRef.current;
    if (!contenedor) return;

    let arrastrando = false;
    let prevX = 0;
    let prevY = 0;

    const alMover = (ev: MouseEvent) => {
      if (!arrastrando) return;
      const v = viewerRef.current;
      const dx = ev.clientX - prevX;
      const dy = ev.clientY - prevY;
      prevX = ev.clientX;
      prevY = ev.clientY;
      if (!v || (dx === 0 && dy === 0)) return;
      if (typeof v.translateScene === "function") {
        v.translateScene(dx, dy);
      } else if (typeof v.translate === "function") {
        v.translate(dx, dy);
      }
    };

    const terminar = () => {
      if (!arrastrando) return;
      arrastrando = false;
      window.removeEventListener("mousemove", alMover);
      window.removeEventListener("mouseup", terminar);
      window.removeEventListener("blur", terminar);
    };

    const alPulsar = (ev: MouseEvent) => {
      if (ev.button !== 2 || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.metaKey) return;
      if (!viewerRef.current) return;
      ev.preventDefault();
      ev.stopPropagation();
      arrastrando = true;
      prevX = ev.clientX;
      prevY = ev.clientY;
      window.addEventListener("mousemove", alMover);
      window.addEventListener("mouseup", terminar);
      window.addEventListener("blur", terminar);
    };

    const alMenuContextual = (ev: MouseEvent) => {
      ev.preventDefault();
    };

    contenedor.addEventListener("mousedown", alPulsar, true);
    contenedor.addEventListener("contextmenu", alMenuContextual, true);
    return () => {
      terminar();
      contenedor.removeEventListener("mousedown", alPulsar, true);
      contenedor.removeEventListener("contextmenu", alMenuContextual, true);
    };
  }, []);

  useEffect(() => {
    const checkMobile = () => {
      const touchScreen = window.matchMedia("(pointer: coarse)").matches;
      const smallScreen = window.innerWidth < 768;
      setIsMobile(touchScreen || smallScreen);
    };
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  useEffect(() => {
    if (!modelsLoaded || !viewerRef.current || !containerRef.current) return;
    const container = containerRef.current;
    let previousWidth = 0;
    let previousHeight = 0;
    const handleResize = () => {
      const v = viewerRef.current;
      if (!v) return;
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height || (width === previousWidth && height === previousHeight)) return;
      previousWidth = width;
      previousHeight = height;
      v.resize();
      setContextoPerdido(!pintarVisor3D(v));
    };
    // Los paneles de Moldex cambian el ancho disponible sin redimensionar la
    // ventana. ResizeObserver mantiene el canvas nítido en ambos casos.
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleResize) : null;
    observer?.observe(container);
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", handleResize);
    };
  }, [modelsLoaded]);

  useEffect(() => {
    // Antes que nada: sin contexto no se monta el motor. Va aquí y no dentro de
    // `loadModels` porque la rama del `setTimeout` volvería a entrar a los 600 ms.
    if (!estadoWebGL?.disponible) return;

    const hasProtein = !!proteinData && proteinData.trim().length > 10;
    const hasMulti = !!multiPoses && multiPoses.length > 0;
    const hasLigand  = hasMulti || (!!poseData && poseData.trim().length > 10);
    // Sin el primer ligando no hay a qué superponer: el segundo solo se dibuja junto al primero.
    const hasOverlay = !hasMulti && hasLigand && hayDatos(overlayPoseData);
    const multiKey = hasMulti ? multiPoses!.map((p) => `${p.rank}:${p.sdf}`).join("\0") : "";

    if (!hasProtein && !hasLigand) {
      setModelsLoaded(false);
      return;
    }

    const $3d = window.$3Dmol;
    if (!$3d) {
      const t = setTimeout(() => {
        const v2 = window.$3Dmol;
        if (v2 && containerRef.current) loadModels(v2);
      }, 600);
      return () => clearTimeout(t);
    }

    loadModels($3d);

    function loadModels($3dmol: any) {
      if (!containerRef.current) return;

      if (!viewerRef.current) {
        // Use a neutral gray/black bg instead of blue-tinted
        const bgColor = document.documentElement.classList.contains('dark') ? "#0a0a0a" : "#ffffff";
        try {
          const creado = crearVisor3D($3dmol, containerRef.current, {
            backgroundColor: bgColor,
            antialias: true,
          });
          if (!creado) {
            setContextoPerdido(true);
            setModelsLoaded(false);
            return;
          }
          viewerRef.current = creado;
        } catch (error) {
          console.error("[MoleculeViewer3D] createViewer failed:", error);
          viewerRef.current = null;
          setContextoPerdido(true);
          setModelsLoaded(false);
          return;
        }
        escenaRef.current = null;
        estiloRef.current = null;
      }
      const v = viewerRef.current;
      const escena = escenaRef.current;

      // En modo `multiPoses`, si ni el receptor ni las coordenadas SDF cambiaron (sólo visibilidad/resalte),
      // no tocamos ningún modelo: el efecto de estilos se encarga al vuelo sin mover la cámara.
      if (hasMulti && escena && escena.proteinData === proteinData && escena.multiKey === multiKey) {
        setModelsLoaded(true);
        return;
      }

      const poseUno = !hasMulti && hasLigand ? poseData!.split('$$$$')[0] + '\n$$$$\n' : null;
      const poseDos = hasOverlay ? overlayPoseData!.split('$$$$')[0] + '\n$$$$\n' : null;

      // CAMBIAR DE POSE NO ES VOLVER A CONSTRUIR EL RECEPTOR. Con la misma proteína sólo se reemplazan los modelos de
      // ligando: no se vuelve a leer la proteína, ni se descarta su geometría en la GPU, ni se mueve la cámara (quien
      // compara poses las quiere ver desde el mismo sitio). Antes, cada cambio hacía `clear()` + `addModel(proteína)`
      // + el estilo entero + reencuadrar.
      //
      // 3Dmol numera cada modelo nuevo con el largo de su lista y, al quitar uno, recorta sólo el final: quitar primero
      // el bolsillo y luego los ligandos en orden inverso deja siempre 0 = proteína y 1..N = ligandos.
      if (
        escena && escena.reemplazable && hasProtein && escena.hasProtein &&
        escena.proteinData === proteinData && typeof v.removeModel === "function" &&
        (!escena.bolsillo || !!escena.bolsillo.modelo)
      ) {
        // El bolsillo es el último modelo: fuera primero. El efecto de estilos lo vuelve a levantar para la pose nueva.
        if (escena.bolsillo?.modelo) v.removeModel(escena.bolsillo.modelo);
        for (let i = escena.multiples.length - 1; i >= 0; i--) {
          if (escena.multiples[i]) v.removeModel(escena.multiples[i]);
        }
        if (escena.superpuesto) v.removeModel(escena.superpuesto);
        if (escena.ligando) v.removeModel(escena.ligando);

        if (hasMulti) {
          const multiples = multiPoses!.map((p) => v.addModel(p.sdf, "sdf"));
          escenaRef.current = {
            ...escena,
            hasLigand: true,
            ligando: null,
            superpuesto: null,
            multiples,
            multiKey,
            bolsillo: null,
            reemplazable: multiples.every(Boolean),
          };
        } else {
          const ligando = poseUno ? v.addModel(poseUno, "sdf") : null;
          const superpuesto = poseDos ? v.addModel(poseDos, "sdf") : null;
          escenaRef.current = {
            ...escena,
            hasLigand,
            ligando,
            superpuesto,
            multiples: [],
            multiKey: "",
            bolsillo: null,
            reemplazable: (!poseUno || !!ligando) && (!poseDos || !!superpuesto),
          };
        }
        // Sin ligando previo no había a dónde mirar: ahora sí.
        if (!escena.hasLigand && hasLigand) fitCameraRef.current = true;
      } else {
        v.clear();
        geometryRef.current = null;
        estiloRef.current = null;
        fitCameraRef.current = true;

        if (hasProtein) {
          v.addModel(proteinData, "pdb");
        }
        if (hasMulti) {
          const multiples = multiPoses!.map((p) => v.addModel(p.sdf, "sdf"));
          escenaRef.current = {
            proteinData,
            hasProtein,
            hasLigand: true,
            ligando: null,
            superpuesto: null,
            multiples,
            multiKey,
            bolsillo: null,
            reemplazable: multiples.every(Boolean),
          };
        } else {
          const ligando = poseUno ? v.addModel(poseUno, "sdf") : null;
          const superpuesto = poseDos ? v.addModel(poseDos, "sdf") : null;
          escenaRef.current = {
            proteinData,
            hasProtein,
            hasLigand,
            ligando,
            superpuesto,
            multiples: [],
            multiKey: "",
            bolsillo: null,
            reemplazable: (!poseUno || !!ligando) && (!poseDos || !!superpuesto),
          };
        }
      }

      setModelsLoaded(true);
    }
  }, [poseData, proteinData, overlayPoseData, multiPoses, estadoWebGL, reinicio]);

  useEffect(() => {
    if (!modelsLoaded || !viewerRef.current) return;
    const v = viewerRef.current;
    const $3d = window.$3Dmol;

    const hasProtein = !!proteinData && proteinData.trim().length > 10;
    const hasMulti = !!multiPoses && multiPoses.length > 0;
    const hasLigand  = hasMulti || (!!poseData && poseData.trim().length > 10);
    const ligIdx = hasProtein ? 1 : 0;
    const hasOverlay = !hasMulti && hasLigand && hayDatos(overlayPoseData);
    // Con dos ligandos, el segundo se carga justo detrás del primero.
    const overlayIdx = ligIdx + 1;
    const pocketModelIdx = hasMulti ? ligIdx + multiPoses!.length : (hasOverlay ? overlayIdx + 1 : overlayIdx);

    // Las formas (contactos pedidos y líneas polares) son baratas y dependen de la pose: se rehacen siempre.
    v.removeAllShapes();

    // ── 1. Geometría de contactos: se mide contra los ligandos que se ven y se reutiliza mientras no cambie nada de eso.
    let geometry: ContactGeometry | null = null;
    if (hasProtein && hasLigand) {
      const m0 = v.getModel(0);
      if (hasMulti && m0) {
        const multiPoseKey = multiPoses!.map((p) => `${p.rank}:${p.sdf}`).join("\0");
        const ligands = multiPoses!.map((p) => (p.visible ? "1" : "0")).join("");
        geometry = geometryRef.current;
        if (
          !geometry ||
          geometry.proteinData !== proteinData ||
          geometry.poseData !== multiPoseKey ||
          geometry.overlayPoseData !== "__multi__" ||
          geometry.ligands !== ligands
        ) {
          let ligAtoms: any[] = [];
          multiPoses!.forEach((p, idx) => {
            if (!p.visible) return;
            const m = v.getModel(ligIdx + idx);
            if (m) ligAtoms = ligAtoms.concat(m.selectedAtoms({}));
          });
          geometry = calculateContactGeometry(m0.selectedAtoms({}), ligAtoms, proteinData, multiPoseKey, "__multi__", ligands);
          geometryRef.current = geometry;
        }
      } else {
        const m1 = v.getModel(ligIdx);
        if (m0 && m1) {
          const ligands = `${showPrimaryLigand ? 1 : 0}${hasOverlay && showOverlayLigand ? 1 : 0}`;
          const overlayKey = hasOverlay ? overlayPoseData : undefined;
          geometry = geometryRef.current;
          if (
            !geometry ||
            geometry.proteinData !== proteinData ||
            geometry.poseData !== poseData ||
            geometry.overlayPoseData !== overlayKey ||
            geometry.ligands !== ligands
          ) {
            let ligAtoms: any[] = showPrimaryLigand ? m1.selectedAtoms({}) : [];
            if (hasOverlay && showOverlayLigand) {
              const m2 = v.getModel(overlayIdx);
              if (m2) ligAtoms = ligAtoms.concat(m2.selectedAtoms({}));
            }
            geometry = calculateContactGeometry(m0.selectedAtoms({}), ligAtoms, proteinData, poseData, overlayKey, ligands);
            geometryRef.current = geometry;
          }
        }
      }
    }

    // Todos los pares de heteroátomos N/O/F/S a ≤3,5 Å (sin tope arbitrario) y choques estéricos entre átomos pesados.
    const resisWithLines = new Set<string>();
    const proximidades = geometry ? geometry.polarProximities : [];
    const choques = geometry ? geometry.stericClashes : [];
    proximidades.forEach(({ p }) => resisWithLines.add(`${p.chain}:${p.resn}${p.resi}`));
    setInteractionStats((prev) => (
      prev.polarCount === proximidades.length && prev.clashCount === choques.length
        ? prev
        : { polarCount: proximidades.length, clashCount: choques.length }
    ));

    const seleccionarResiduoDelBolsillo = (atom: any) => {
      if (!atom || !atom.resn || atom.resi == null) return;
      const chain = String(atom.chain ?? "").trim();
      const nearest = geometryRef.current?.nearestAtomByResidue.get(
        residueKeyOf(chain, atom.resi, String(atom.icode ?? "")),
      );
      setSelectedHotspot(null);
      setSelectedResidue({
        chain,
        resn: String(atom.resn).trim().toUpperCase(),
        resi: Number(atom.resi),
        chemClass: classifyResidue(atom.resn),
        dist: nearest ? Math.sqrt(nearest.dist2) : null,
      });
    };

    // ── 2. La proteína sólo se vuelve a estilar cuando algo de SU estilo cambió: los hotspots o, si el visor no puede
    // quitar modelos, el bolsillo. Estilar un modelo hace que 3Dmol reconstruya su geometría entera, y con el cartoon
    // de un receptor eso es lo caro (crece con el receptor).
    const bolsillo = geometry ? geometry.pocketSelArray.map((s) => `${s.chain}${s.resi}`).join(",") : "";
    const bolsilloSuperficie = geometry ? [...geometry.surfacePocketResis].join(",") : "";
    // Lo normal: las varillas del bolsillo son un modelo aparte y cambiar de pose no toca la proteína. Un visor sin
    // `removeModel` (no es el de 3Dmol empaquetado) las pinta como estilo de la proteína, como se hacía antes.
    const bolsilloComoModelo = typeof v.removeModel === "function";
    const claveEstilo = [
      geometry ? 1 : 0,
      bolsilloComoModelo ? "" : bolsillo,
      // Los hotspots se colorean según haya o no proximidad polar con su residuo: sin hotspots, eso no es estilo.
      showHotspots && hotspots.length > 0 ? `${hotspots.join(",")}#${hotspotsHit.join(",")}#${[...resisWithLines].join(",")}` : "-",
    ].join("|");
    const claveSuperficie = [
      viewMode,
      alcanceSuperficie,
      isMobile ? 1 : 0,
      geometry ? 1 : 0,
      viewMode !== "standard" && alcanceSuperficie === "sitio" ? bolsilloSuperficie : "",
    ].join("|");
    const previo = estiloRef.current;

    if (hasProtein && (!previo || previo.estilo !== claveEstilo)) {
      v.setStyle({ model: 0 }, { cartoon: { color: "spectrum", opacity: 0.50, thickness: 0.30 } });
      if (geometry) {
        if (!bolsilloComoModelo) {
          geometry.pocketSelArray.forEach(sel => {
            v.addStyle({ model: 0, ...sel }, { stick: { colorscheme: "lightgreyCarbon", radius: 0.14, opacity: 0.99 } });
            v.setClickable({ model: 0, ...sel }, true, seleccionarResiduoDelBolsillo);
          });
        }

        if (showHotspots) {
          hotspots.forEach(hs => {
            if (typeof hs !== "string") return;
            const match = hs.match(/(?:([A-Z]):)?([A-Z]{1,3})\s*(\d+)/i);
            if (match) {
              const chain = match[1];
              const resn = match[2].toUpperCase();
              const resi = parseInt(match[3]);
              const isHit = hotspotsHit.includes(hs);
              // Un hotspot es un residuo, no una esfera por cada átomo del
              // residuo. Marcar el átomo más próximo a la pose evita la nube
              // de esferas y sitúa el marcador dentro del bolsillo real.
              const candidates = geometry!.protAtoms.filter((p: any) => p.resn === resn && p.resi === resi && (!chain || p.chain === chain));
              const preferred = candidates.find((p: any) => geometry!.nearestAtomByResidue.get(residueKeyOf(String(p.chain ?? ""), p.resi, String(p.icode ?? "")))?.atom === p)
                ?? candidates.find((p: any) => p.atom === "CA")
                ?? candidates[0];
              if (!preferred?.atom) return;
              // SCI-A-015: atribuir proximidad y marcador a la cadena dibujada.
              const hasLine = resisWithLines.has(`${preferred.chain}:${resn}${resi}`);
              const color = isHit ? (hasLine ? "#10b981" : "#52525b") : "#71717a";
              const radius = hasLine ? 0.65 : 0.5;
              const selector: any = { model: 0, chain: preferred.chain, resn, resi, atom: preferred.atom };
              v.addStyle(selector, { sphere: { color, radius } });
              v.setClickable(selector, true, () => {
                setSelectedResidue(null);
                setSelectedHotspot(`${chain ? chain + ':' : ''}${resn}${resi}`);
              });
            }
          });
        }
      }
    }

    // La superficie es otro objeto, no un estilo: SES recortada al sitio activo (≤6 Å) o, si se elige, sobre todo el
    // receptor; sólo se rehace si cambia la vista, el alcance o (en el sitio) la cavidad.
    if (!previo || previo.superficie !== claveSuperficie) {
      v.removeAllSurfaces();
      if (geometry && viewMode !== "standard") {
        const surfaceType = $3d?.SurfaceType?.SES ?? $3d?.SurfaceType?.VDW;
        const surfaceSelector = alcanceSuperficie === "sitio" && geometry.surfacePocketResis.size > 0
          ? { model: 0, predicate: (atom: any) => geometry!.surfacePocketResis.has(residueKeyOf(String(atom.chain ?? ""), atom.resi, String(atom.icode ?? ""))) }
          : { model: 0 };

        if (viewMode === "surface") {
          v.addSurface(surfaceType, { opacity: isMobile ? 0.35 : 0.45, color: "#cbd5e1" }, surfaceSelector);
        } else if (viewMode === "charges") {
          geometry.protAtoms.forEach((p: any) => {
            p.color = RESIDUE_CLASS_COLOR[classifyResidue(p.resn)];
          });
          v.addSurface(surfaceType, { opacity: isMobile ? 0.45 : 0.55 }, surfaceSelector);
        }
      }
    }
    estiloRef.current = { estilo: claveEstilo, superficie: claveSuperficie };

    // ── 2b. El bolsillo: los residuos a 5 Å de los ligandos que se ven, como varillas sobre el cartoon, en un modelo
    // pequeño aparte. Cambia con cada pose, y reconstruir ~130 átomos cuesta lo que no cuesta reconstruir el receptor.
    // Es el último modelo (3 con dos ligandos, 2 con uno): se quita antes de reemplazar los ligandos y vuelve a
    // levantarse aquí, así los ids de los demás no se mueven.
    const escenaViva = escenaRef.current;
    if (escenaViva && hasProtein && bolsilloComoModelo) {
      const claveBolsillo = geometry && hasLigand ? bolsillo : "";
      const actual = escenaViva.bolsillo;
      // Si 3Dmol no devolvió el modelo anterior no hay cómo quitarlo: se deja como está en vez de duplicarlo.
      if ((actual?.clave ?? "") !== claveBolsillo && !(actual && !actual.modelo)) {
        if (actual?.modelo) v.removeModel(actual.modelo);
        const pdb = geometry && claveBolsillo ? pdbDelBolsillo(proteinData!, geometry.pocketResis) : "";
        if (pdb) {
          const modelo = v.addModel(pdb, "pdb") ?? null;
          v.setStyle({ model: pocketModelIdx }, { stick: { colorscheme: "lightgreyCarbon", radius: 0.14, opacity: 0.99 } });
          v.setClickable({ model: pocketModelIdx }, true, seleccionarResiduoDelBolsillo);
          escenaViva.bolsillo = { modelo, clave: claveBolsillo };
        } else {
          escenaViva.bolsillo = null;
        }
      }
    }

    // ── 3. Los ligandos: un carbono de color distinto por ligando —el verde de siempre y el magenta, que se separan
    // también con daltonismo rojo-verde—. En modo `multiPoses`, cada pose usa su color de `PALETA_TODAS_LAS_POSES`
    // manteniendo heteroátomos en colores elementales estándar.
    const oculto = { stick: { hidden: true } };
    if (hasMulti) {
      multiPoses!.forEach((pose, idx) => {
        const modelIdx = ligIdx + idx;
        if (!pose.visible) {
          v.setStyle({ model: modelIdx }, oculto);
          return;
        }
        const destacada = highlightedPoseRank !== null && pose.rank === highlightedPoseRank;
        const atenuada = highlightedPoseRank !== null && pose.rank !== highlightedPoseRank;
        const radius = destacada ? 0.27 : atenuada ? 0.14 : 0.2;
        const opacity = atenuada ? 0.65 : 1;
        v.setStyle({ model: modelIdx }, { stick: { colorscheme: "default", radius, opacity } });
        v.setStyle({ model: modelIdx, elem: "C" }, { stick: { color: pose.color, radius, opacity } });
      });
    } else {
      // Con el núcleo conocido, lo que cambia (sustituyentes) va grueso y el núcleo común fino y tenue: el ojo va a la
      // diferencia. Se pinta primero todo el ligando grueso y luego se afina el núcleo, que es la excepción.
      const estiloDelLigando = (index: number, esquema: string, visible: boolean, nucleo?: readonly number[]) => {
        if (!visible) {
          v.setStyle({ model: index }, oculto);
        } else if (!nucleo) {
          v.setStyle({ model: index }, { stick: { colorscheme: esquema, radius: 0.22 } });
        } else {
          const delNucleo = new Set(nucleo);
          v.setStyle({ model: index }, { stick: { colorscheme: esquema, radius: 0.3 } });
          v.setStyle({ model: index, predicate: (atom: any) => delNucleo.has(atom.index) }, { stick: { colorscheme: esquema, radius: 0.13, opacity: 0.7 } });
        }
      };
      if (hasLigand) estiloDelLigando(ligIdx, "greenCarbon", showPrimaryLigand, primaryCoreAtoms);
      if (hasOverlay) estiloDelLigando(overlayIdx, "magentaCarbon", showOverlayLigand, overlayCoreAtoms);
    }

    // ── 4. Contactos que quien llama quiere ver (p. ej. los que una pose gana o pierde frente a la otra) y, si se
    // pidió, la proximidad polar completa (≤3,5 Å sin solaparse con ProLIF) más los choques estéricos reales.
    if (hasProtein && hasLigand) {
      for (const linea of contactLines ?? []) {
        v.addCylinder({ start: linea.start, end: linea.end, radius: 0.05, color: linea.color, dashed: true });
      }
    }
    if (showInteractions) {
      const polarColor = document.documentElement.classList.contains("dark") ? "#38bdf8" : "#0284c7";
      for (const { p, l } of proximidades) {
        if (segmentAlreadyDrawn(p, l, contactLines)) continue;
        v.addCylinder({ start: l, end: p, radius: 0.045, color: polarColor, dashed: true });
      }
      for (const { p, l } of choques) {
        v.addCylinder({ start: l, end: p, radius: 0.065, color: "#ef4444", dashed: true });
      }
    }

    // Un complejo que ya se vio: su cámara, en vez del encuadre automático.
    const claveActual = claveDeVista ?? null;
    if (claveActual !== claveEnEscenaRef.current && (hasProtein || hasLigand)) {
      claveEnEscenaRef.current = claveActual;
      const guardada = claveActual ? leerVistaRef.current?.(claveActual)?.vista : null;
      if (guardada && typeof v.setView === "function") {
        try {
          v.setView(guardada);
          fitCameraRef.current = false;
        } catch { /* se encuadra como siempre */ }
      }
    }
    if (fitCameraRef.current) {
      const pocket = geometryRef.current?.pocketResis;
      if (pocketFocus && hasProtein && hasLigand && pocket?.size) {
        // Encuadrar el bolsillo derivado de la pose, no sólo el ligando. El
        // selector usa los mismos residuos ≤5 Å ya calculados para la vista.
        v.zoomTo({ model: 0, predicate: (atom: any) => pocket.has(`${atom.chain}:${atom.resi}`) });
        v.zoom(0.82);
      } else if (hasMulti) {
        v.zoomTo({ model: multiPoses!.map((_, idx) => ligIdx + idx) });
        v.zoom(0.85);
      } else if (hasLigand) {
        v.zoomTo({ model: hasOverlay ? [ligIdx, overlayIdx] : ligIdx });
        v.zoom(0.85);
      } else {
        v.zoomTo();
      }
      fitCameraRef.current = false;
    }
    setContextoPerdido(!pintarVisor3D(v));
  }, [modelsLoaded, viewMode, alcanceSuperficie, showInteractions, showHotspots, poseData, proteinData, overlayPoseData, multiPoses, highlightedPoseRank, showPrimaryLigand, showOverlayLigand, primaryCoreAtoms, overlayCoreAtoms, contactLines, hotspots, hotspotsHit, isMobile, pocketFocus, claveDeVista]);

  // Reabrir la vista: se suelta el visor (con su contexto) y el efecto de carga crea uno nuevo con los mismos datos.
  const reabrirVisor = () => {
    const visor = viewerRef.current;
    viewerRef.current = null;
    escenaRef.current = null;
    estiloRef.current = null;
    geometryRef.current = null;
    liberarVisor3D(containerRef.current, visor);
    setContextoPerdido(false);
    setModelsLoaded(false);
    setReinicio((n) => n + 1);
  };

  const hasData = !!(poseData || proteinData || (multiPoses && multiPoses.length > 0));
  // Sin la franja de leyenda (Moldex), la de hotspots va sobre el lienzo, y sólo cuando hay hotspots a la vista.
  const leyendaDeHotspotsEnElLienzo = hideLegend && showHotspots && hotspots.length > 0;

  // Los controles de vista: sobre el lienzo o, con `ranuraDeControles`, en otro sitio (Moldex los lleva al pie).
  const controles = (
    <>
              <div className="flex border border-[var(--border-light)] bg-[var(--bg-card)] p-1">
                {(["standard", "surface", "charges"] as ViewMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={viewMode === m}
                    title={m === "standard" ? t("z_view_pocket_desc") : m === "surface" ? t("z_view_surface_desc") : t("z_residue_types_desc")}
                    onClick={() => setViewMode(m)}
                    className={`min-h-8 cursor-pointer px-2.5 py-1.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] ${viewMode === m ? 'bg-[var(--bg-secondary)] text-[var(--text)]' : 'text-[var(--text-dim)] hover:text-[var(--text)]'}`}
                  >
                    {m === "standard" ? t("z_view_pocket") : m === "surface" ? t("z_view_surface") : t("z_view_residues")}
                  </button>
                ))}
              </div>
              {viewMode !== "standard" && (
                <div role="group" aria-label={t("z_alcance_superficie")} className="flex border border-[var(--border-light)] bg-[var(--bg-card)] p-1">
                  {(["sitio", "receptor"] as AlcanceDeSuperficie[]).map((a) => (
                    <button
                      key={a}
                      type="button"
                      aria-pressed={alcanceSuperficie === a}
                      title={t(a === "sitio" ? "z_alcance_sitio_desc" : "z_alcance_receptor_desc")}
                      onClick={() => setAlcanceSuperficie(a)}
                      className={`min-h-8 cursor-pointer px-2.5 py-1.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] ${alcanceSuperficie === a ? 'bg-[var(--bg-secondary)] text-[var(--text)]' : 'text-[var(--text-dim)] hover:text-[var(--text)]'}`}
                    >
                      {t(a === "sitio" ? "z_alcance_sitio" : "z_alcance_receptor")}
                    </button>
                  ))}
                </div>
              )}
              <button type="button" aria-pressed={showInteractions} title={t("z_polar_proximity_desc")} onClick={() => setShowInteractions(!showInteractions)} className={`min-h-9 cursor-pointer border border-[var(--border-light)] px-3 py-1.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] ${showInteractions ? 'bg-[var(--bg-secondary)] text-[var(--accent-strong)]' : 'bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text)]'}`}>
                {t("z_polar_proximity")}
              </button>
              {hotspots.length > 0 && (
                <button type="button" aria-pressed={showHotspots} onClick={() => setShowHotspots(!showHotspots)} className={`min-h-9 cursor-pointer border border-[var(--border-light)] px-3 py-1.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] ${showHotspots ? 'bg-[var(--bg-secondary)] text-[var(--accent-strong)]' : 'bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text)]'}`}>
                  {t("z_view_hotspots")}
                </button>
              )}
    </>
  );

  const posesDisponibles = (() => {
    let total = 0;
    for (const sdf of [poseData, overlayPoseData]) {
      if (sdf && sdf.trim()) {
        total += Math.max(1, sdf.split(/^\$\$\$\$[ \t]*(?:\r?\n|$)/m).filter((bloque) => bloque.trim().length > 0).length);
      }
    }
    if (multiPoses && multiPoses.length > 0) return multiPoses.length;
    return total;
  })();

  return (
    <>
      <div className="relative overflow-hidden border border-[var(--border)] bg-[var(--bg-card)]" style={{ height, width: "100%", position: "relative" }}>
        <div
          ref={containerRef}
          role="img"
          aria-label={t("pr_viewer_aria_3d", {
            receptor: proteinData?.trim() ? t("pr_viewer_receptor_presente") : t("pr_viewer_receptor_ausente"),
            poses: posesDisponibles,
          })}
          style={{ width: "100%", height: "100%" }}
          className="[&_canvas]:!w-full [&_canvas]:!h-full"
        />

        {/* Estado propio, no el fallo de la librería. Lo que hay que responder
            no es «qué pasó con el renderizador» sino «qué de lo mío sigue
            sirviendo»: el visor no calcula nada, sólo dibuja lo ya calculado. */}
        {sinWebGL && (
          <div
            role="status"
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-white px-6 text-center dark:bg-[#0a0a0a]"
          >
            <span className="text-2xl opacity-50 grayscale">🧊</span>
            <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
              <Translated id="z_3d_no_dibuja" />
            </p>
            <p className="max-w-sm text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              <Translated id="auto_6982bfeae501" /> {estadoWebGL?.motivo}
            </p>
            <p className="max-w-sm text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              <Translated id="z_3d_datos" />
            </p>
          </div>
        )}

        {!sinWebGL && contextoPerdido && (
          <div
            role="status"
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-white/90 px-6 text-center dark:bg-[#0a0a0a]/90"
          >
            <p className="max-w-sm text-xs font-semibold leading-relaxed text-zinc-700 dark:text-zinc-300">
              {t("pn_visor3d_perdido")}
            </p>
            <button
              type="button"
              onClick={reabrirVisor}
              className="min-h-9 cursor-pointer border border-[var(--border-light)] bg-[var(--bg-card)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text)] transition-colors hover:bg-[var(--bg-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
            >
              {t("pn_visor3d_reabrir")}
            </button>
          </div>
        )}

        {!sinWebGL && isMobile && !isInteractive && hasData && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-white/80 dark:bg-[#0a0a0a]/80 backdrop-blur-sm gap-2 p-4 transition-all duration-300">
            <span className="text-2xl animate-bounce">🖐️</span>
            <p className="text-[11px] text-zinc-600 dark:text-zinc-400 text-center font-medium px-4">
              {t("z_camera_locked")}
            </p>
            <button
              onClick={() => setIsInteractive(true)}
              className="mt-2 px-4 py-2 bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 rounded-lg text-xs font-semibold hover:bg-zinc-800 dark:hover:bg-zinc-200 transition-colors"
            >
              {t("z_unlock_3d")}
            </button>
          </div>
        )}

        {!sinWebGL && !modelsLoaded && hasData && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-white/50 dark:bg-[#0a0a0a]/50 backdrop-blur-sm">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-900 dark:border-white border-t-transparent" />
          </div>
        )}

        {!sinWebGL && !hasData && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-zinc-400 dark:text-zinc-600 bg-white dark:bg-[#0a0a0a]">
            <span className="text-2xl grayscale opacity-50">🔬</span>
            <p className="text-xs font-medium"><Translated id="z_3d_al_terminar" /></p>
          </div>
        )}

        {!sinWebGL && hasData && (
          <>
            {ranuraDeControles === undefined ? (
              <div className="absolute z-10 flex max-w-[88%] flex-wrap justify-end gap-2 transition-[right] duration-200 ease-out" style={{ top: (isMobile && mobileTopOffset) ? "72px" : "16px", right: "calc(16px + var(--viewer-inset-r, 0px))" }}>
                {controles}
              </div>
            ) : ranuraDeControles ? (
              createPortal(
                <div data-controles-del-visor="3dmol" className="flex flex-wrap items-center justify-end gap-2">{controles}</div>,
                ranuraDeControles,
              )
            ) : null}

            {(leyendaDeHotspotsEnElLienzo || selectedHotspot || selectedResidue || viewMode === "charges" || (showInteractions && !!proteinData && !!(poseData || (multiPoses && multiPoses.length > 0)))) && (
              <div
                style={{
                  left: "calc(16px + var(--viewer-inset-l, 0px))",
                  bottom: "calc(16px + var(--viewer-inset-b, 0px))",
                }}
                className="pointer-events-none absolute z-20 flex max-w-[calc(100%-32px)] flex-col items-start gap-1.5 transition-[left,bottom] duration-200 ease-out"
              >
                {selectedHotspot && (
                  <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-zinc-200 bg-white/85 px-3 py-1.5 font-mono text-[11px] text-zinc-900 shadow-sm backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/85 dark:text-zinc-200">
                    <span>🎯 {selectedHotspot}</span>
                    <button
                      type="button"
                      aria-label={t("z_close_selection")}
                      onClick={() => setSelectedHotspot(null)}
                      className="cursor-pointer text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
                    >
                      ✕
                    </button>
                  </div>
                )}

                {selectedResidue && (
                  <div
                    role="status"
                    className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 bg-white/90 px-3 py-1.5 font-mono text-[11px] text-zinc-900 shadow-sm backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/90 dark:text-zinc-100"
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: RESIDUE_CLASS_COLOR[selectedResidue.chemClass] }}
                    />
                    <span className="font-bold">{selectedResidue.resn}{selectedResidue.resi}</span>
                    {selectedResidue.chain && (
                      <span className="text-zinc-500 dark:text-zinc-400">· {t("z_residue_chain", { chain: selectedResidue.chain })}</span>
                    )}
                    <span className="font-sans text-zinc-700 dark:text-zinc-300">· {t(RESIDUE_CLASS_I18N[selectedResidue.chemClass])}</span>
                    {selectedResidue.dist !== null && (
                      <span className="text-zinc-500 dark:text-zinc-400">· {selectedResidue.dist.toFixed(1)} Å</span>
                    )}
                    <button
                      type="button"
                      aria-label={t("z_close_selection")}
                      onClick={() => setSelectedResidue(null)}
                      className="ml-1 cursor-pointer text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
                    >
                      ✕
                    </button>
                  </div>
                )}

                {leyendaDeHotspotsEnElLienzo && (
                  <div
                    role="note"
                    aria-label={t("z_view_hotspots")}
                    className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-zinc-200 bg-white/85 px-2.5 py-1.5 text-[10px] font-semibold text-zinc-700 shadow-sm backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/85 dark:text-zinc-300"
                  >
                    {([
                      ["bg-[var(--categoria-hallazgo)]", "z_hit", "z_critical_hit", "z_critical_hit_desc"],
                      ["bg-[var(--border-light)]", "z_proximity", "z_proximity_contact", "z_proximity_contact_desc"],
                      ["bg-[var(--text-dim)]", "z_miss", "z_miss", "z_miss_desc"],
                    ] as const).map(([color, etiqueta, titulo, desc]) => (
                      <button
                        key={etiqueta}
                        type="button"
                        onClick={() => setSelectedEduLegend({ title: t(titulo), desc: t(desc) })}
                        className="inline-flex cursor-pointer items-center gap-1.5 hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
                      >
                        <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-full ${color}`} />
                        <span>{t(etiqueta)}</span>
                      </button>
                    ))}
                  </div>
                )}

                {viewMode === "charges" && (
                  <div
                    role="note"
                    title={t(alcanceSuperficie === "sitio" ? "z_res_legend_note" : "z_res_legend_note_receptor")}
                    className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-zinc-200 bg-white/85 px-2.5 py-1.5 text-[10px] font-semibold text-zinc-700 shadow-sm backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/85 dark:text-zinc-300"
                  >
                    {(["acidic", "basic", "polar", "hydrophobic"] as const).map((cls) => (
                      <span key={cls} className="inline-flex items-center gap-1.5">
                        <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: RESIDUE_CLASS_COLOR[cls] }} />
                        <span>{t(RESIDUE_CLASS_I18N[cls])}</span>
                      </span>
                    ))}
                  </div>
                )}

                {showInteractions && !!proteinData && !!(poseData || (multiPoses && multiPoses.length > 0)) && (
                  <div
                    role="status"
                    title={t("z_polar_clashes_note")}
                    className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-zinc-200 bg-white/85 px-2.5 py-1.5 font-mono text-[10px] text-zinc-700 shadow-sm backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-900/85 dark:text-zinc-300"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-sky-500 dark:bg-sky-400" />
                      <span>{t("z_polar_pairs_count", { count: interactionStats.polarCount })}</span>
                    </span>
                    <span className={`inline-flex items-center gap-1.5 ${interactionStats.clashCount > 0 ? "font-bold text-red-600 dark:text-red-400" : ""}`}>
                      <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-red-500" />
                      <span>{t("z_steric_clashes_count", { count: interactionStats.clashCount })}</span>
                    </span>
                  </div>
                )}
              </div>
            )}

            {isMobile && isInteractive && (
              <button
                onClick={() => setIsInteractive(false)}
                className="absolute bottom-4 right-4 z-30 px-3 py-2 bg-white/90 dark:bg-zinc-900/90 text-zinc-600 dark:text-zinc-400 rounded-lg text-[10px] font-bold uppercase tracking-widest border border-zinc-200 dark:border-zinc-800 hover:text-zinc-900 dark:hover:text-white transition-colors backdrop-blur-md shadow-sm"
              >
                {t("z_lock_3d")}
              </button>
            )}
          </>
        )}
      </div>

      {!sinWebGL && !hideLegend && (
        <div style={{ marginLeft: "var(--viewer-inset-l, 0px)", marginRight: "var(--viewer-inset-r, 0px)" }} className="mt-3 flex flex-wrap items-center justify-center gap-4 border border-[var(--border)] bg-[var(--bg-card)] px-4 py-3">
          <button 
            onClick={() => setSelectedEduLegend({
              title: t("z_critical_hit"),
              desc: t("z_critical_hit_desc")
            })}
            className="flex items-center gap-2 group"
          >
            <div className="h-2.5 w-2.5 rounded-full bg-[var(--categoria-hallazgo)]" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text)]">{t("z_hit")}</span>
          </button>
          
          <button 
            onClick={() => setSelectedEduLegend({
              title: t("z_proximity_contact"),
              desc: t("z_proximity_contact_desc")
            })}
            className="flex items-center gap-2 group"
          >
            <div className="h-2.5 w-2.5 rounded-full bg-[var(--border-light)]" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text)]">{t("z_proximity")}</span>
          </button>
          
          <button 
            onClick={() => setSelectedEduLegend({
              title: t("z_miss"),
              desc: t("z_miss_desc")
            })}
            className="flex items-center gap-2 group"
          >
            <div className="h-2.5 w-2.5 rounded-full bg-[var(--text-dim)]" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text)]">{t("z_miss")}</span>
          </button>
        </div>
      )}

      {selectedEduLegend && (
        <div 
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-white/80 dark:bg-[#0a0a0a]/80 backdrop-blur-md"
          onClick={() => setSelectedEduLegend(null)}
        >
          <div 
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-3xl p-8 max-w-md w-full shadow-2xl relative text-left"
            onClick={(e) => e.stopPropagation()}
          >
            <button 
              onClick={() => setSelectedEduLegend(null)}
              className="absolute top-6 right-6 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
            >
              ✕
            </button>
            <div className="mb-4">
              <h3 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-white">{selectedEduLegend.title}</h3>
            </div>
            <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {selectedEduLegend.desc}
            </p>
          </div>
        </div>
      )}
    </>
  );
});

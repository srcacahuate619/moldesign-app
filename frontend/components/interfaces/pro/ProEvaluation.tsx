/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V4
 * Hallmark · component: evaluation structural inputs · genre: modern-minimal · theme: existing MolDesign
 * states: default · hover · focus · active · disabled · loading · error · success
 * contrast: pass · mobile: pass
 */
"use client";

import { presentError } from "../../../lib/frontendError";
import { bloqueoDeEvaluacionDesdeChat, debeEsperarLaPantalla, marcarEtapaDeEvaluacionChat, motivoDeBloqueoDesdeChat } from "../../../lib/evaluacionDesdeChat";
import { AntiDianasAviso } from "./AntiDianasSelector";
import { antiDianasParaEnviar, antiDianasPorDefecto, useAntiDianas } from "@/lib/antiDianas";


import React, { useState, useEffect, useRef, useCallback, useMemo, useId } from "react";
import { useLanguage } from "../../../context/LanguageContext";
import { ChipsDelSitio } from "../../science/ChipsDelSitio";
import { DetalleDelSitio } from "../../science/DetalleDelSitio";
import { EstimacionDeCorrida } from "../../evaluation/EstimacionDeCorrida";
import { ConfigurationPresentation, ConfigurationSystem } from "../../evaluation/ConfigurationPresentation";
import configurationStyles from "../../evaluation/ConfigurationPresentation.module.css";
import { PipelineDeLaCorrida } from "../../science/PipelineDeLaCorrida";
import { animateElements, cancelAnimations } from "../../../lib/webAnimation";
import { seleccionAplicada, seleccionInicial, seleccionParaGuardar } from "../../../lib/seleccionDeResiduos";
import {
  Database, Play, Download, Activity,
  FileText, Eye, ExternalLink as IconoEnlaceExterno, Settings, FlaskConical, AlertTriangle, X,
  History, ChevronDown,
} from "lucide-react";
import { KetcherEditor } from "../../KetcherEditor";
import { OrbeDeEvaluacion } from "./OrbeDeEvaluacion";
import { useKeepAliveActive } from "../../../context/KeepAliveContext";
import dynamic from "next/dynamic";
const AdvancedMolstarViewer = dynamic(() => import("./AdvancedMolstarViewer"), { ssr: false });
import { comprobarWebGL, reiniciarComprobacionWebGL } from "../../../lib/webgl";
const Web3DViewer = dynamic(() => import("./Web3DViewer"), { ssr: false });
// Una sola lista vacía: una nueva en cada render hacía que Web3D volviera a leer el PDB entero cada vez.
const SIN_HOTSPOTS_DEL_RESULTADO: never[] = [];
// Importación directa, no diferida: es el visor al que se cae cuando los demás
// fallan, y no puede depender de que se descargue otro trozo de la aplicación.
import VisorSinWebGL from "./VisorSinWebGL";
import { FronteraDelVisor } from "./FronteraDelVisor";
import { siguienteVisor, type Motor3D, type Visor } from "../../../lib/cadenaDeVisores";
import { InsigniaDelCatalogo } from "@/components/science/InsigniaDelCatalogo";
import TargetSelectorModal from "./TargetSelectorModal";
import ProOptionsModal, { DEFAULT_GRID } from "./ProOptionsModal";
import { PDFReportViewer } from "../../PDFReportViewer";
import { CertificationModal } from "../../CertificationModal";
import type { DockingEngineConfig, GridBoxConfig, AdvancedConfig } from "./ProOptionsModal";
import { ProAnalysisTabs } from "./ProAnalysisTabs";
import { EvaluationEvidencePanel } from "./EvaluationEvidencePanel";
import { EvaluationActionBar } from "./EvaluationActionBar";
import resultStyles from "./ResultReadingPresentation.module.css";
import { ResultReadingPresentation } from "./ResultReadingPresentation";
import { PoseComparisonDialog } from "./PoseComparisonDialog";
import { extractPoseFromSdf, posesDeLaCorrida } from "@/lib/comparadorDePoses";
import { etiquetaDeCorrida, fuentesDelCaso } from "../../../lib/comparadorDePoses";
import { PipelineTimeline, stagesForPipeline } from "./PipelineTimeline";
import { getTargetPdb, getPoseFile, getProteinFile, getInteractions, validateSmiles } from "../../../lib/api";
import { leerSelloDelResultado } from "../../../lib/moldex";
import type { Target } from "../../../lib/api";
import { runAdmet } from "../../../lib/proApi";
import { subscribeToPipelineEvents, stageEventToOrbUpdate } from "../../../lib/pipelineStream";
import type { PipelineEvent } from "../../../lib/pipelineStream";
import { PIPELINES_BY_FAMILY, FAMILY_LABELS, FAMILY_LABEL_KEYS, localizePipeline } from "../../../lib/pipelineDefinitions";
import { describirEtapa, etapasAusentes, pesosRegistrados, protocoloRegistrado, tieneSalidaUms } from "../../../lib/procedenciaDeSenales";
import type { JobStatus, MolecularSuggestion, ValidationResult, EvaluationResult, InteractionDatum } from "../../../lib/types";
import type { StageState } from "./PipelineTimeline";
import type { CasePipelineConfig, CaseRun, CaseStructuralSystem } from "../../../lib/cases/types";

import { ExternalLink } from "@/components/ui/ExternalLink";
import { apuntarCursorDelChat } from "@/lib/cursorDelChat";
import { useModalFocus } from "@/hooks/useModalFocus";
import { formatearAfinidad, formatearMmgbsa } from "../../../lib/formatoNumerico";
interface ProEvaluationProps {
  caseId?: string;
  smiles: string;
  smilesDesdeChat?: { requestId: string; smiles: string; deadline: number; onApplied: () => void };
  setSmiles: (smiles: string) => void;
  target: string;
  setTarget: (target: string) => void;
  targets: Target[];
  loadingTargets?: boolean;
  catalogFailed?: boolean;
  onRetryCatalog?: () => void;
  validation?: ValidationResult | null;
  setValidation?: (validation: ValidationResult | null) => void;
  taskId?: string | null;
  setTaskId?: (taskId: string | null) => void;
  status?: JobStatus | null;
  /**
   * La corrida la canceló quien la lanzó. El backend la cierra como `FAILURE`
   * con su motivo; la pantalla no debe decir «falló» por eso.
   */
  cancelled?: boolean;
  /** Estado de rehidratación de una corrida persistida al reabrir el caso. */
  resultRecovery?: {
    readonly state: "recovering" | "blocked";
    readonly message?: string;
    readonly requiresLogin?: boolean;
  } | null;
  onRetryResultRecovery?: () => void;
  setStatus?: (status: JobStatus | null) => void;
  busy?: boolean;
  setBusy?: (busy: boolean) => void;
  error?: string | null;
  setError?: (error: string | null) => void;
  isControl?: boolean;
  setIsControl?: (isControl: boolean) => void;
  isSaved?: boolean;
  setIsSaved?: (isSaved: boolean) => void;
  proteinData?: string | null;
  poseData?: string | null;
  suggestions?: MolecularSuggestion[];
  loadingSuggestions?: boolean;
  handleSave?: (customName?: string) => Promise<void>;
  /** Persiste en el resultado la firma que ya produjo el modal de Solana. */
  handleCertify?: (signature: string) => Promise<void> | void;
  handleDownloadCertificate?: () => Promise<void>;
  /**
   * Notifica el análisis de selectividad en curso fuera de la corrida.
   * Existe para que el workspace de casos pueda impedir el cambio de caso
   * mientras ese calculo corre; sin esto quedaria huerfano al desmontar.
   */
  onLongRunningWorkChange?: (active: boolean) => void;
  handleDownloadComplex?: () => Promise<void>;
  handleValidate?: () => Promise<void>;
  handleSubmit?: (
    gridCenter?: [number, number, number],
    gridSize?: [number, number, number],
    customHotspots?: string[],
    peptideDockingEngine?: "esmfold" | "esmfold-pro" | "esmfold-experimental" | "colabfold",
    pipelineConfig?: CasePipelineConfig
  ) => Promise<void>;
  evaluacionDesdeChat?: { requestId: string; deadline: number; onInvoke: () => void;
    onResult: (result: { status: string; task_id?: string; reason?: string }) => void };
  handleReset?: () => void;
  handleCancel?: () => Promise<void>;
  handleUseSuggestion?: (sug: MolecularSuggestion) => Promise<void>;
  startPolling?: (tid: string) => void;
  stopPolling?: () => void;
  onTargetUploadSuccess?: () => void;
  /** Ancla reproducible del caso después de su primera corrida registrada. */
  structuralSystem?: CaseStructuralSystem;
  /**
   * El ancla está SELLADA: alguna corrida del caso terminó en ella.
   *
   * Separado de `structuralSystem` a propósito. El sistema se escribe al nacer
   * el `taskId` —es el único instante en que la huella y la configuración
   * efectiva son las de esa corrida— pero no queda sellado hasta que una
   * corrida produce evidencia. Antes esto no existía y se bloqueaba en el
   * envío: una primera corrida que fallaba casaba el caso para siempre con una
   * configuración que nunca produjo nada, y la única salida era crear otro caso
   * y perder el nombre, el contexto y las notas.
   */
  structuralSystemSealed?: boolean;
  /** Abre el historial de corridas del caso. Ausente fuera de un caso. */
  onOpenRunHistory?: (opener: HTMLButtonElement) => void;
  /** Cuántas corridas tiene el caso en su libro. */
  runCount?: number;
  /**
   * Panel de «Preparación de la corrida», inyectado por el contenedor.
   *
   * Llega como nodo en vez de construirse aquí porque su estado —el informe
   * del preflight— pertenece al caso, no a esta pantalla de presentación.
   * Duplicarlo aquí daría dos fuentes para la misma comprobación.
   */
  preparationSlot?: React.ReactNode;
  /**
   * Por qué no se puede ejecutar todavía, o `null` si se puede.
   *
   * Un botón deshabilitado sin explicación es un callejón sin salida: este
   * texto es lo que se enseña en su lugar.
   */
  runBlockedReason?: string | null;
  /** Configuración del caso que debe reaparecer al volver a abrirlo. */
  initialRunConfiguration?: {
    readonly center?: readonly [number, number, number];
    readonly size?: readonly [number, number, number];
    readonly customHotspots?: readonly string[];
    readonly dockingEngine?: string;
    readonly exhaustiveness?: number;
    readonly numPoses?: number;
    readonly pipelineConfig?: CasePipelineConfig;
  };
  /**
   * K VIGENTE del caso (confórmeros por molécula), no el congelado en el
   * sistema estructural de la primera corrida.
   *
   * CAS-05: el `onApply` del modal Opciones reconstruía este valor desde
   * `initialRunConfiguration` —que prioriza el sistema sellado de la primera
   * corrida (K=1)—, así que aplicar Opciones sin cambios tras pasar a
   * ensemble pisaba el K=30 del caso y el siguiente submit recibía un 409
   * por una configuración que nadie cambió. El modal edita un borrador de
   * este K; al aplicar se persiste como parte del protocolo del caso.
   *
   * CAS-04: la estimación de duración también lo lee: describir el protocolo
   * que firmará el preflight, no el de la primera corrida.
   */
  activeConformers: number;
  /** Libro de corridas del caso. Alimenta la cohorte histórica del SAR (CAS-02). */
  caseRuns?: readonly CaseRun[];
  /**
   * SOL-10: el caso AÚN no tiene ligando guardado y lo que se ve en el
   * editor es la molécula de muestra, no la hipótesis del usuario.
   *
   * Un caso nuevo inicializa el editor con aspirina SIN escribirla en los
   * inputs — deliberado: persistir la muestra sería atribuirle una decisión
   * que no tomó. La muestra entra al caso en el momento en que alguien pulsa
   * «Ejecutar evaluación» con ella a la vista (ahí sí decide), así que no hace
   * falta editarla antes; la seña le dice que se evaluará tal cual.
   */
  ejemploEnEditor: boolean;
  /** Persiste toda la configuración de docking que invalida la comprobación. */
  onRunConfigurationChange?: (config: {
    center?: [number, number, number];
    size?: [number, number, number];
    /** Ausente = sin decidir (catálogo); `[]` = «ninguno»; lista = sólo esos. */
    customHotspots?: string[];
    dockingEngine: string;
    exhaustiveness: number;
    numPoses: number;
    conformers: number;
    pipelineConfig: CasePipelineConfig;
  }) => void;
  /** Preparación pidió volver a evaluar con este tautómero: se aplica como desde Opciones, una vez por `nonce`. */
  tautomeroPedido?: { modo: "canonico" | "entrada"; nonce: number };
  /**
   * Sincronización explícita de parámetros registrados al abrir una evaluación
   * anterior desde el historial (o al volver a la más reciente).
   */
  runProtocolSync?: {
    readonly nonce: number;
    readonly exhaustiveness?: number;
    readonly numPoses?: number;
    readonly protonationPh?: number;
    readonly tautomerMode?: "canonico" | "entrada";
    readonly peptideEngine?: "esmfold" | null;
    readonly enableSelectivity?: boolean;
  };
}

// ── Pipelines por familia (Family-Gated Stacking) ──
// Definiciones movidas a lib/pipelineDefinitions.ts (exportadas para tests).
// PIPELINES_BY_FAMILY es la fuente única de verdad del DOT.

type CamaraDelVisor = {
  position: [number, number, number];
  target: [number, number, number];
  distance: number;
};

const SMILES_DEBOUNCE_MS = 300;

export default function ProEvaluation({
  caseId,
  smiles,
  smilesDesdeChat,
  setSmiles,
  target,
  setTarget,
  targets,
  loadingTargets,
  catalogFailed,
  onRetryCatalog,
  proteinData,
  poseData,
  onTargetUploadSuccess,
  structuralSystem,
  structuralSystemSealed = false,
  onOpenRunHistory,
  runCount = 0,
  status,
  cancelled = false,
  resultRecovery,
  onRetryResultRecovery,
  setStatus,
  validation,
  busy,
  error,
  setError,
  isSaved,
  taskId,
  handleSave,
  handleCertify,
  handleDownloadCertificate,
  onLongRunningWorkChange,
  handleDownloadComplex,
  handleSubmit,
  evaluacionDesdeChat,
  handleReset,
  handleCancel,
  preparationSlot,
  runBlockedReason,
  initialRunConfiguration,
  tautomeroPedido,
  runProtocolSync,
  activeConformers,
  caseRuns,
  ejemploEnEditor,
  onRunConfigurationChange,
}: ProEvaluationProps) {
  const campoSmiles = useRef<HTMLInputElement>(null);
  // Borrador local del campo SMILES: escribir no debe re-renderizar al padre ni
  // a los visores 3D en cada tecla. Se sincroniza hacia `setSmiles` con debounce
  // y se vuelca de inmediato al salir del campo o antes de evaluar.
  const [smilesDraft, setSmilesDraft] = useState(smiles);
  const smilesDraftRef = useRef(smiles);
  const smilesPropRef = useRef(smiles);
  const smilesEnviadosRef = useRef<string[]>([]);
  const smilesDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitPendienteRef = useRef<{
    smiles: string;
    args: Parameters<NonNullable<ProEvaluationProps["handleSubmit"]>>;
  } | null>(null);
  const submitPendienteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleSubmitRef = useRef(handleSubmit);
  handleSubmitRef.current = handleSubmit;
  const cancelarSubmitPendiente = useCallback(() => {
    if (submitPendienteTimerRef.current !== null) {
      clearTimeout(submitPendienteTimerRef.current);
      submitPendienteTimerRef.current = null;
    }
  }, []);
  const cancelarDebounceSmiles = useCallback(() => {
    if (smilesDebounceRef.current !== null) {
      clearTimeout(smilesDebounceRef.current);
      smilesDebounceRef.current = null;
    }
  }, []);
  const enviarSmilesAlPadre = useCallback((valor: string) => {
    if (valor === smilesPropRef.current) return;
    smilesEnviadosRef.current.push(valor);
    setSmiles(valor);
  }, [setSmiles]);
  const flushSmiles = useCallback((valor?: string) => {
    cancelarDebounceSmiles();
    const actual = valor ?? smilesDraftRef.current;
    smilesDraftRef.current = actual;
    enviarSmilesAlPadre(actual);
  }, [cancelarDebounceSmiles, enviarSmilesAlPadre]);
  const cambiarSmilesDraft = useCallback((valor: string) => {
    setSmilesDraft(valor);
    smilesDraftRef.current = valor;
    cancelarDebounceSmiles();
    smilesDebounceRef.current = setTimeout(() => {
      smilesDebounceRef.current = null;
      flushSmiles(smilesDraftRef.current);
    }, SMILES_DEBOUNCE_MS);
  }, [cancelarDebounceSmiles, flushSmiles]);

  // Cambio externo de la prop `smiles` (MolChat, Ketcher, ejemplo, cambio de caso,
  // carga histórica EV-02): adopta el valor y cancela cualquier debounce pendiente
  // para no re-emitir el borrador viejo. Si el cambio es el eco de nuestro propio
  // flush, sólo se reconoce como eco y se conserva lo que el usuario siga escribiendo.
  useEffect(() => {
    if (smiles === smilesPropRef.current) return;
    smilesPropRef.current = smiles;
    const eco = smilesEnviadosRef.current.indexOf(smiles);
    if (eco >= 0) {
      smilesEnviadosRef.current.splice(0, eco + 1);
      return;
    }
    cancelarDebounceSmiles();
    smilesEnviadosRef.current = [];
    smilesDraftRef.current = smiles;
    setSmilesDraft(smiles);
  }, [smiles, cancelarDebounceSmiles]);

  useEffect(() => () => {
    cancelarDebounceSmiles();
    cancelarSubmitPendiente();
  }, [cancelarDebounceSmiles, cancelarSubmitPendiente]);

  useEffect(() => {
    const pendiente = submitPendienteRef.current;
    if (!pendiente || smiles !== pendiente.smiles) return;
    submitPendienteRef.current = null;
    cancelarSubmitPendiente();
    handleSubmit?.(...pendiente.args);
  }, [smiles, handleSubmit, cancelarSubmitPendiente]);

  // Cuando el chat carga una molécula, la pantalla sube al editor para que se vea qué dibuja el asistente; antes
  // sólo bajaba al botón de ejecutar y el editor quedaba fuera de la vista en cada iteración.
  const editorVisible = useRef<HTMLDivElement>(null);
  const peticionChat = smilesDesdeChat?.requestId;
  // Cuándo se enseñó por última vez el editor con una molécula del chat: la evaluación que llega justo después
  // espera a que se haya visto (EDITOR_A_LA_VISTA_MS) antes de bajar al botón.
  const editorEnseñadoEn = useRef(0);
  useEffect(() => {
    if (!peticionChat) return;
    editorEnseñadoEn.current = Date.now();
    editorVisible.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    apuntarCursorDelChat(editorVisible.current);
  }, [peticionChat]);
  // La molécula que cargó el chat, y cuándo: la evaluación que pida el chat después tiene que ser ESA, aunque Ketcher
  // emita tarde un dibujo anterior (en un ensayo, una corrida fallida y rápida dejó que la tetrabenazina pisara a la
  // valbenazina y se evaluó la molécula equivocada).
  const smilesDelChat = useRef<{ smiles: string; at: number } | null>(null);
  const smilesActual = useRef(smiles);
  smilesActual.current = smiles;
  useEffect(() => {
    if (smilesDesdeChat && Date.now() < smilesDesdeChat.deadline && smiles === smilesDesdeChat.smiles &&
        smilesDraft === smilesDesdeChat.smiles &&
        campoSmiles.current?.value === smilesDesdeChat.smiles) {
      smilesDelChat.current = { smiles: smilesDesdeChat.smiles, at: Date.now() };
      smilesDesdeChat.onApplied();
    }
  }, [smiles, smilesDraft, smilesDesdeChat]);
  // NIVEL 2 KeepAlive recovery: el wrapper del KeepAlive pasa el flag de
  // visibilidad via Context (las Next.js pages no aceptan props custom).
  // El flag viaja a AdvancedMolstarViewer para forzar un handleResize al volver.
  const isActive = useKeepAliveActive();
  // null durante SSR/hidratación: ningún motor 3D se monta hasta comprobar
  // que el WebView puede crear un contexto. Esto evita el error crudo de Mol*.
  const [webglDisponible, setWebglDisponible] = useState<boolean | null>(null);
  useEffect(() => {
    setWebglDisponible(comprobarWebGL().disponible);
  }, []);

  const [showTargetModal, setShowTargetModal] = useState(false);
  // La interfaz se sirve en los dos idiomas que declara el paquete. Todo
  // texto visible pasa por `t()`; una cadena escrita a mano aqui se veria en
  // castellano con el idioma en English, que es motivo de rechazo en Store.
  const { t, locale } = useLanguage();
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const pdfPreviewOpener = useRef<HTMLButtonElement | null>(null);
  const [showCertificationModal, setShowCertificationModal] = useState(false);
  const [receptorPdb, setReceptorPdb] = useState<string | null>(null);
  const [loadingReceptor, setLoadingReceptor] = useState(false);
  const [showResults, setShowResults] = useState(true);
  const [selectivityWorking, setSelectivityWorking] = useState(false);
  const [physicalFocusRequest, setPhysicalFocusRequest] = useState(0);
  const poseComparisonOpener = useRef<HTMLElement | null>(null);
  const [poseComparison, setPoseComparison] = useState<{ leftRank: number; rightRank: number } | null>(null);
  // El sistema PROVISIONAL se enseña pero todavía se puede corregir; el
  // SELLADO ya no. `structuralSystemLocked` congela sólo lo que define el
  // sistema —receptor, caja, residuos—; el protocolo se sigue pudiendo cambiar
  // y cada corrida guarda el suyo.
  //
  // CAS-04: la estimación de duración lee el K VIGENTE del caso
  // (`activeConformers`), no el congelado en el sistema de la primera
  // corrida. Con Ensemble K=30, la pantalla estimaba 7–14 s (K=1) mientras
  // la corrida real tardó ~209 s: un número que describe otro protocolo es
  // peor que ninguno. El mismo K que firmará el preflight es el que se
  // estima.
  const structuralSystemLocked = Boolean(structuralSystem) && structuralSystemSealed;
  const structuralSystemProvisional = Boolean(structuralSystem) && !structuralSystemSealed;

  // ── Estado LIVE del pipeline (alimentado por SSE) ──
  const [stageStates, setStageStates] = useState<Record<string, StageState>>({});
  const [stageMessages, setStageMessages] = useState<Record<string, string>>({});
  const [pipelineDone, setPipelineDone] = useState(false);
  const timelineStages = useMemo(
    () => stagesForPipeline(initialRunConfiguration?.pipelineConfig),
    [initialRunConfiguration?.pipelineConfig],
  );
  // Poses/PDB reales descargados vía /evaluation/files/* (el page no los fetchea)
  const [resourceKey, setResourceKey] = useState<string | null>(null);
  const [resourcePending, setResourcePending] = useState(false);
  const [realPoseData, setRealPoseData] = useState<string | null>(null);
  const [realProteinData, setRealProteinData] = useState<string | null>(null);
  // Interacciones no-covalentes ligando-proteína (ProLIF) compartidas entre Mol* y Web3D (cacheadas por corrida+pose)
  const [viewerPose, setViewerPose] = useState<{ run: string; rank: number | "all" } | null>(null);
  const [viewerContacts, setViewerContacts] = useState<{ run: string; rank: number; items: InteractionDatum[] } | null>(null);
  const viewerContactsCacheRef = useRef(new Map<string, InteractionDatum[]>());

  // Resultado real: solo cuando el polling (autoridad final) dice SUCCESS.
  // Sin resultado real la sección de resultados no se renderiza (estado vacío).
  const realResult: EvaluationResult | null =
    status?.status === "SUCCESS" && status.result ? status.result : null;
  const selectedResultKey = `${realResult?.molecule_id ?? ""}:${realResult?.task_id ?? ""}`;
  const selectedResultRef = useRef(selectedResultKey);
  selectedResultRef.current = selectedResultKey;
  useModalFocus(panelRef, {
    open: showPdfPreview,
    onClose: () => setShowPdfPreview(false),
    opener: pdfPreviewOpener,
  });
  const hasJob = !!status;
  const isRunning = hasJob && status!.status !== "SUCCESS" && status!.status !== "FAILURE";
  const showProcessing = busy === true || isRunning;
  const failed = hasJob && status!.status === "FAILURE";
  const reviewingResult = showResults && !showProcessing && !failed && realResult !== null;
  const [configurationOpen, setConfigurationOpen] = useState(false);
  const preparandoOtraEvaluacion = reviewingResult && !configurationOpen;
  const configurationRef = useRef<HTMLDetailsElement>(null);
  const configurationLabelId = useId();
  useEffect(() => {
    setConfigurationOpen(false);
    if (selectedResultKey !== ":") setShowResults(true);
  }, [selectedResultKey]);
  const recordedProtocol = realResult?.docking_protocol;
  const recordedProtocolFacts = [
    recordedProtocol?.engine ?? realResult?.engine_used,
    typeof recordedProtocol?.exhaustiveness === "number" ? t("pr_ev_protocol_exhaustiveness",{value:recordedProtocol.exhaustiveness}) : null,
    typeof recordedProtocol?.seed === "number" ? t("pr_ev_protocol_seed",{value:recordedProtocol.seed}) : null,
  ].filter(Boolean).join(" · ");

  // FIX (v1.7.5): si el backend reportó SUCCESS pero sin resultado (result
  // null por un fallo de validación silencioso), NO mostrar un resultado
  // inventado — tratar como error honesto.
  const silentResultLoss =
    hasJob && status!.status === "SUCCESS" && !status!.result && !resultRecovery;
  const displayResult: any = silentResultLoss ? null : realResult;
  // Link de blockchain: solo con un resultado real certificado.
  const blockchainTxId = realResult?.blockchain_tx_id ?? null;
  // B-1: el sello puede ser de una corrida anterior de la misma molécula.
  const lecturaDelSello = leerSelloDelResultado(realResult);

  // Mapeo stage_id SSE (registry.py) → orb id del DOT/timeline en
  // lib/pipelineStream.ts (SSE_TO_ORB + stageEventToOrbUpdate — exportados
  // para unit tests). validation→Curación, conformer→3D ETKDG, docking→Vina,
  // xgb→XGBoost, clgnn→CL-GNN, openmm→OpenMM, mmgbsa→MM-GBSA (post-hoc).
  // properties/sa_filter no tienen orb (pre-score, alimentan Parámetros).

  // ── Estados para el modal de Opciones ──
  const [showOptionsModal, setShowOptionsModal] = useState(false);
  // Visor activo: "molstar" (full, poses) | "web3d" (ligero, átomos + grid) |
  // "simple" (lienzo 2D, sin WebGL: sólo se llega a él cuando los otros fallan).
  const [viewerMode, setViewerMode] = useState<Visor>("molstar");
  // ── Cuando un visor no puede dibujar, se abre el siguiente ───────────────
  //
  // Antes cada fallo acababa en un mensaje dentro de un recuadro negro: Mol*
  // que no arranca, un contexto 3D que el equipo retira a media sesión, o
  // three.js lanzando al crear el suyo (y eso último tumbaba la pestaña entera,
  // porque la única frontera de errores era la de toda la aplicación).
  const motoresFallidos = useRef<Set<Motor3D>>(new Set());
  const [cambioAlVisorLigero, setCambioAlVisorLigero] = useState(false);
  // Cámara compartida entre visores (vista COMPLETA: position+target) para
  // sincronizar posición Y orientación al cambiar de visor. Vive en refs: el
  // visor informa de cada gesto de cámara y escribir ahí no debe re-renderizar
  // ProEvaluation ni los visores. Sólo al cambiar de visor se congela una
  // instantánea en estado para que el visor nuevo la adopte una vez.
  const molstarCamera = useRef<CamaraDelVisor | null>(null);
  const web3dCamera = useRef<CamaraDelVisor | null>(null);
  const [initialExternalCamera, setInitialExternalCamera] = useState<CamaraDelVisor | null>(null);
  const cambiarVisor = useCallback((siguiente: Visor) => {
    setInitialExternalCamera(
      siguiente === "web3d" ? molstarCamera.current
        : siguiente === "molstar" ? web3dCamera.current
        : null,
    );
    setViewerMode(siguiente);
  }, []);
  const alFallarElVisor = useCallback((motor: Motor3D) => {
    motoresFallidos.current.add(motor);
    // Lo que el equipo puede dibujar cambia con la sesión abierta —el proceso
    // de GPU puede caerse—: se vuelve a medir en vez de fiarse de lo memorizado.
    reiniciarComprobacionWebGL();
    const disponible = comprobarWebGL().disponible;
    setWebglDisponible(disponible);
    if (!disponible) { setCambioAlVisorLigero(false); return; }
    const siguiente = siguienteVisor(motor, motoresFallidos.current);
    setCambioAlVisorLigero(siguiente === "web3d");
    cambiarVisor(siguiente);
  }, [cambiarVisor]);
  const reintentarVisor3D = useCallback(() => {
    motoresFallidos.current.clear();
    setCambioAlVisorLigero(false);
    reiniciarComprobacionWebGL();
    const disponible = comprobarWebGL().disponible;
    setWebglDisponible(disponible);
    if (disponible) cambiarVisor("molstar");
  }, [cambiarVisor]);
  const mostrarWeb3D = useCallback(() => cambiarVisor("web3d"), [cambiarVisor]);
  const mostrarMolstar = useCallback(() => {
    setCambioAlVisorLigero(false);
    cambiarVisor("molstar");
  }, [cambiarVisor]);
  const noDisponibleMolstar = useCallback(() => alFallarElVisor("molstar"), [alFallarElVisor]);
  const noDisponibleWeb3d = useCallback(() => alFallarElVisor("web3d"), [alFallarElVisor]);
  const alCambiarCamaraMolstar = useCallback((cam: CamaraDelVisor) => {
    molstarCamera.current = cam;
  }, []);
  const alCambiarCamaraWeb3d = useCallback((cam: CamaraDelVisor) => {
    web3dCamera.current = cam;
  }, []);
  const [dockingEngine, setDockingEngine] = useState<DockingEngineConfig>(() => ({
    engine: "vina",
    peptideEngine: null,
    gnnPrecision: "fp32",
  }));
  const [gridBox, setGridBox] = useState<GridBoxConfig>(() => ({
    centerX: initialRunConfiguration?.center?.[0] ?? 0,
    centerY: initialRunConfiguration?.center?.[1] ?? 0,
    centerZ: initialRunConfiguration?.center?.[2] ?? 0,
    sizeX: initialRunConfiguration?.size?.[0] ?? 22.5,
    sizeY: initialRunConfiguration?.size?.[1] ?? 22.5,
    sizeZ: initialRunConfiguration?.size?.[2] ?? 22.5,
    exhaustiveness: initialRunConfiguration?.exhaustiveness ?? 8,
    numModes: initialRunConfiguration?.numPoses ?? 9,
  }));
  // Hotspots del receptor seleccionado que el usuario puede filtrar.
  // Tres estados (ver `lib/seleccionDeResiduos`): `null` = sin decidir (catálogo), `[]` =
  // «ninguno», lista = sólo esos. Antes `[]` se convertía en `null` y la decisión de no usar
  // residuos se perdía al reabrir «Opciones» (QA1-007).
  const [customHotspots, setCustomHotspots] = useState<string[] | null>(() =>
    seleccionInicial(initialRunConfiguration?.customHotspots),
  );

  // Hotspots del target actual (del catálogo calibrado). La selección
  // personalizada se conserva al reabrir el mismo receptor.
  const selectedTargetObj = useMemo(
    () => targets.find((x) => x.pdb_id === target) ?? null,
    [targets, target]
  );
  const canRunEvaluation = Boolean(smilesDraft.trim() && target && validation?.is_valid !== false);
  const targetHotspotsList = useMemo(
    () =>
      (selectedTargetObj?.hotspots ?? []).map((h) => ({
        name: h.name,
        importance: h.importance ?? 0.5,
        // Coordenadas REALES del CA (backend, misma cadena del receptor).
        ...(h.x != null && h.y != null && h.z != null ? { x: h.x, y: h.y, z: h.z } : {}),
      })),
    [selectedTargetObj]
  );
  const [advancedOpts, setAdvancedOpts] = useState<AdvancedConfig>(() => ({
    // Reabrir una corrida guardada tiene que recuperar SU pH, no el por
    // defecto: si no, el panel enseñaría 7.4 sobre un expediente que se acopló
    // a otro pH, y al reejecutar lo cambiaría en silencio.
    protonationPh: Number(initialRunConfiguration?.pipelineConfig?.stage_params?.conformer?.ph ?? 7.4) || 7.4,
    // Como el pH: una corrida guardada reabre con SU modo. Antes del 2026-10-10 el canónico
    // era el defecto y se guardaba sin clave; desde entonces el defecto es el tautómero escrito.
    tautomerMode: ((): "canonico" | "entrada" => {
      const guardado: unknown = initialRunConfiguration?.pipelineConfig?.stage_params?.conformer?.tautomero;
      if (guardado === "canonico" || guardado === "entrada") return guardado;
      return initialRunConfiguration?.pipelineConfig ? "canonico" : "entrada";
    })(),
    numWorkers: initialRunConfiguration?.pipelineConfig?.pro_workers ?? 4,
    parallelDocks: initialRunConfiguration?.pipelineConfig?.pro_parallel_docks ?? 2,
    enableSelectivity: initialRunConfiguration?.pipelineConfig?.pro_selectivity ?? false,
    selectedAntiTargets: [...(initialRunConfiguration?.pipelineConfig?.pro_anti_targets ?? [])],
    antiTargetsPending: initialRunConfiguration?.pipelineConfig?.pro_anti_targets === undefined,
    enableMMGBSA: false,
    mmgbsaSteps: initialRunConfiguration?.pipelineConfig?.pro_mmgbsa_steps ?? 1000,
    // ADMET-AI es OPT-IN. `!== false` encendía el interruptor siempre que la
    // configuración no lo apagara a mano —es decir, casi siempre—, mientras el
    // backend leía la MISMA clave con `.get("run_admet_ai", False)` y corría
    // sin ADMET. La casilla decía una cosa y la corrida hacía otra. Ahora las
    // dos lecturas son la misma: sólo un `true` explícito lo enciende, y una
    // corrida guardada que lo traía sigue apareciendo encendida al reabrirla.
    enableADMET:
      initialRunConfiguration?.pipelineConfig?.stage_params?.properties?.run_admet_ai === true,
  }));

  const anti = useAntiDianas();
  const antiDefaultsInitialized = useRef(false);
  useEffect(() => {
    if (anti.targets && !antiDefaultsInitialized.current) {
      antiDefaultsInitialized.current = true;
      if (initialRunConfiguration?.pipelineConfig?.pro_anti_targets === undefined) {
        setAdvancedOpts((value) => ({ ...value, selectedAntiTargets: antiDianasPorDefecto(anti.targets!), antiTargetsPending: false }));
      }
    }
  }, [anti.targets, initialRunConfiguration]);

  // Aplicar Opciones. Una elección que llega de fuera del modal (Preparación pide otro
  // tautómero) pasa por aquí también: si no, el preflight no la vería.
  const aplicarOpciones = (
    engineRaw: DockingEngineConfig,
    gridRaw: GridBoxConfig,
    adv: AdvancedConfig,
    hotspotsRaw?: readonly string[] | null,
    conformers: number = activeConformers,
  ) => {
    // Con el sistema sellado, la caja y los residuos vuelven al ancla
    // pase lo que pase. El modal ya los deshabilita; esto es la segunda
    // frontera, porque un control deshabilitado protege la pantalla y no
    // la hipótesis. El protocolo —motor, exhaustiveness, poses— sí pasa:
    // es esfuerzo de muestreo y cada corrida sella el suyo.
    const engine = engineRaw;
    const grid = structuralSystemLocked && structuralSystem
      ? {
          ...gridRaw,
          centerX: structuralSystem.grid.center[0],
          centerY: structuralSystem.grid.center[1],
          centerZ: structuralSystem.grid.center[2],
          sizeX: structuralSystem.grid.size[0],
          sizeY: structuralSystem.grid.size[1],
          sizeZ: structuralSystem.grid.size[2],
        }
      : gridRaw;
    const hotspots = structuralSystemLocked && structuralSystem
      ? [...structuralSystem.customHotspots]
      : hotspotsRaw;
    setDockingEngine(engine);
    setGridBox(grid);
    setAdvancedOpts(adv);
    setCustomHotspots(seleccionAplicada(hotspots));
    // Caja, residuos, motor y profundidad forman una sola hipótesis de
    // ejecución. Persistir sólo la caja dejaba cambiar el motor después
    // del preflight sin invalidarlo.
    onRunConfigurationChange?.({
      center: grid.centroSinDefinir ? undefined : [grid.centerX, grid.centerY, grid.centerZ],
      size: grid.centroSinDefinir ? undefined : [grid.sizeX, grid.sizeY, grid.sizeZ],
      customHotspots: seleccionParaGuardar(seleccionAplicada(hotspots)),
      dockingEngine: engine.engine,
      exhaustiveness: grid.exhaustiveness,
      numPoses: grid.numModes,
      conformers,
      pipelineConfig: {
        enabled_stages: ["validation", "properties", "sa_filter", "conformer", "docking", "xgb", "clgnn"],
        stage_params: {
          docking: { exhaustiveness: grid.exhaustiveness, num_poses: grid.numModes },
          properties: { run_admet_ai: adv.enableADMET },
          // `conformers` y `ph` viajan juntos: los dos son del mismo
          // paso. Mandar uno y olvidar el otro dejaba el control de pH
          // de adorno según por dónde se lanzara la corrida.
          //
          // El modal abre con el K vigente, nunca el del sistema
          // congelado. Su borrador aplicado se guarda arriba y aquí
          // en una sola actualización para invalidar el preflight.
          conformer: {
            conformers,
            ph: adv.protonationPh,
            // Siempre explícito: el defecto del backend ya no es el canónico.
            tautomero: adv.tautomerMode ?? "entrada",
          },
        },
        docking_engine: engine.engine,
        pro_workers: adv.numWorkers,
        pro_parallel_docks: adv.parallelDocks,
        pro_selectivity: adv.enableSelectivity,
        pro_anti_targets: [...adv.selectedAntiTargets],
        pro_mmgbsa: false,
        pro_mmgbsa_steps: adv.mmgbsaSteps,
        gnn_precision: engine.gnnPrecision,
        peptide_docking_engine: engine.peptideEngine ?? undefined,
      },
    });
  };

  // Preparación pidió volver a evaluar con este modo: se aplica una vez por petición, cuando
  // las anti-dianas ya están resueltas (aplicarlas pendientes guardaría «ninguna»).
  const tautomeroAplicado = useRef<number | null>(null);
  useEffect(() => {
    if (!tautomeroPedido || tautomeroAplicado.current === tautomeroPedido.nonce) return;
    if (advancedOpts.antiTargetsPending) return;
    tautomeroAplicado.current = tautomeroPedido.nonce;
    aplicarOpciones(dockingEngine, gridBox, { ...advancedOpts, tautomerMode: tautomeroPedido.modo }, customHotspots);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tautomeroPedido, advancedOpts.antiTargetsPending]);

  // Al cambiar explícitamente a una evaluación anterior (o volver a la más
  // reciente), los controles de «Parámetros de la evaluación» adoptan el
  // protocolo y la preparación registrados de esa corrida.
  const protocoloSincronizado = useRef<number | null>(null);
  useEffect(() => {
    if (!runProtocolSync || protocoloSincronizado.current === runProtocolSync.nonce) return;
    protocoloSincronizado.current = runProtocolSync.nonce;
    if (
      runProtocolSync.exhaustiveness !== undefined ||
      runProtocolSync.numPoses !== undefined
    ) {
      setGridBox((prev) => ({
        ...prev,
        ...(runProtocolSync.exhaustiveness !== undefined
          ? { exhaustiveness: runProtocolSync.exhaustiveness }
          : {}),
        ...(runProtocolSync.numPoses !== undefined
          ? { numModes: runProtocolSync.numPoses }
          : {}),
      }));
    }
    if (runProtocolSync.peptideEngine !== undefined) {
      setDockingEngine((prev) => ({
        ...prev,
        peptideEngine: runProtocolSync.peptideEngine ?? null,
      }));
    }
    if (
      runProtocolSync.protonationPh !== undefined ||
      runProtocolSync.tautomerMode !== undefined ||
      runProtocolSync.enableSelectivity !== undefined
    ) {
      setAdvancedOpts((prev) => ({
        ...prev,
        ...(runProtocolSync.protonationPh !== undefined
          ? { protonationPh: runProtocolSync.protonationPh }
          : {}),
        ...(runProtocolSync.tautomerMode !== undefined
          ? { tautomerMode: runProtocolSync.tautomerMode }
          : {}),
        ...(runProtocolSync.enableSelectivity !== undefined
          ? { enableSelectivity: runProtocolSync.enableSelectivity }
          : {}),
      }));
    }
  }, [runProtocolSync]);

  const effectiveAntiTargets = antiDianasParaEnviar(anti.targets, advancedOpts.selectedAntiTargets);
  const antiNeedsReview = advancedOpts.enableSelectivity && (anti.targets === null || anti.error || effectiveAntiTargets.length !== advancedOpts.selectedAntiTargets.length);

  /**
   * Con un sitio entre cadenas el receptor fijado las lleva todas (QA-001):
   * «1HSG · cadena A» contradecía a la tarjeta «Interfaz B·A» de al lado.
   */
  const cadenasDelSistema = useMemo(() => {
    const sitio = selectedTargetObj?.site_chains ?? [];
    if (!structuralSystem || new Set(sitio).size < 2) return null;
    if (selectedTargetObj?.pdb_id?.toUpperCase() !== structuralSystem.receptor.pdbId.toUpperCase()) return null;
    return [...new Set(sitio)].sort().join("+");
  }, [selectedTargetObj, structuralSystem]);

  useEffect(() => {
    onLongRunningWorkChange?.(selectivityWorking);
  }, [selectivityWorking, onLongRunningWorkChange]);

  // ── ADMET-AI post-docking ────────────────────────────────────────────────
  //
  // ADMET-AI es opt-in y la decisión se toma en Opciones ANTES de ejecutar.
  // Quien no lo marcó se quedaba sin perfil para siempre: la única forma de
  // tenerlo era volver a acoplar la molécula entera —minutos de Vina— para
  // recalcular algo que sólo depende del SMILES.
  //
  // Mismo trato que MM-GBSA: se pide después, sobre una corrida que ya existe,
  // y el backend lo PERSISTE, así que el dossier lo verá.
  const [admetState, setAdmetState] = useState<"idle" | "running" | "done" | "error">("idle");
  const [admetError, setAdmetError] = useState<string | null>(null);

  /** Ya hay perfil: del pipeline o de un cálculo post-docking de esta sesión. */
  const admetYaEsta =
    realResult?.blood_viability_score != null || admetState === "done";

  const handleRunAdmet = useCallback(async () => {
    if (admetState === "running") return;
    const moleculeId = realResult?.molecule_id;
    const runId = realResult?.task_id;
    const requestKey = selectedResultKey;
    if (!moleculeId || !runId) {
      setAdmetError(t("ev_admet_requiere_corrida"));
      setAdmetState("error");
      return;
    }
    setAdmetState("running");
    setAdmetError(null);
    try {
      const perfil = await runAdmet(moleculeId, { taskId: runId });
      if (selectedResultRef.current !== requestKey) return;
      if (perfil.task_id !== runId) throw new Error(t("pr_sel_result_identity_mismatch"));
      // El backend lo guarda en la base, pero `status` es la INSTANTÁNEA del
      // trabajo y no se entera sola: sin fusionarlo aquí, el panel de
      // propiedades seguiría diciendo que no hay perfil hasta recargar. Es lo
      // mismo que ya le pasa a MM-GBSA.
      if (status?.result) {
        setStatus?.({
          ...status,
          result: {
            ...status.result,
            blood_viability_score: perfil.blood_viability_score,
            blood_solubility_logs: perfil.blood_solubility_logs,
            blood_ppb_category: perfil.blood_ppb_category,
            blood_bbb_permeable: perfil.blood_bbb_permeable,
            blood_bbb_motivo: perfil.blood_bbb_motivo,
            blood_cns_mpo: perfil.blood_cns_mpo,
            blood_hia_permeable: perfil.blood_hia_permeable,
            blood_systemic_reactivity: perfil.blood_systemic_reactivity,
            blood_tabpfn_estado: perfil.blood_tabpfn_estado,
          },
        } as JobStatus);
      }
      // Se calculó pero no se pudo guardar: el usuario lo ve y el dossier no lo
      // leería. Decirlo es la diferencia entre un número y un número fiable.
      setAdmetError(
        perfil.persistido
          ? null
          : t("ev_admet_no_guardado"),
      );
      setAdmetState("done");
    } catch (err) {
      if (selectedResultRef.current !== requestKey) return;
      setAdmetError(err instanceof Error ? presentError(err, t) : String(err));
      setAdmetState("error");
    }
  }, [admetState, realResult?.molecule_id, realResult?.task_id, selectedResultKey, status, setStatus, t]);

  useEffect(() => {
    setAdmetState("idle"); setAdmetError(null); setPoseComparison(null);
  }, [selectedResultKey]);

  // ── Reactividad del Grid Box con el receptor seleccionado ──
  // Cuando el usuario elige un target, el centro y tamaño del grid box se
  // sincronizan con las coordenadas reales calibradas de ese receptor.
  // Así el usuario nunca ve centro (0,0,0) ni tamaños por defecto que no
  // correspondan al bolsillo real.
  const gridTargetRef = useRef(initialRunConfiguration?.center ? target : null);
  useEffect(() => {
    if (structuralSystemLocked || !target || target.length < 3) return;
    const t = targets.find((x) => x.pdb_id === target);
    if (!t) return;
    // Una caja persistida pertenece a este target y se respeta. La caja del
    // catálogo sólo se carga al elegir OTRO receptor (o al abrir un caso
    // antiguo que todavía no guardaba caja).
    if (gridTargetRef.current === target) return;
    gridTargetRef.current = target;
    setCustomHotspots(null);
    const hasRealCenter =
      t.grid_center_x != null && t.grid_center_y != null && t.grid_center_z != null;
    if (hasRealCenter) {
      setGridBox((prev) => ({
        ...prev,
        centroSinDefinir: false,
        centerX: Number(t.grid_center_x),
        centerY: Number(t.grid_center_y),
        centerZ: Number(t.grid_center_z),
        sizeX: Number(t.grid_size_x ?? prev.sizeX),
        sizeY: Number(t.grid_size_y ?? prev.sizeY),
        sizeZ: Number(t.grid_size_z ?? prev.sizeZ),
      }));
    } else {
      setGridBox((prev) => ({
        ...DEFAULT_GRID,
        exhaustiveness: prev.exhaustiveness,
        numModes: prev.numModes,
        centroSinDefinir: true,
      }));
    }
  }, [structuralSystemLocked, target, targets, t]);

  // Cargar el PDB del receptor inmediatamente al seleccionarlo — sin esperar
  // a que el docking termine. Así el canvas 3D (MolStar) muestra la proteína
  // apenas el usuario elige un target, no solo después de la evaluación.
  useEffect(() => {
    // FIX (Tauri): al cambiar de receptor, descartar los datos de la
    // evaluación ANTERIOR (realPoseData/realProteinData). Sin esto, el PDB de
    // la primera evaluación ganaba la cadena `proteinData ?? realProteinData ??
    // receptorPdb` y el visor MolStar seguía mostrando el receptor viejo.
    if (!target || target.length < 3) {
      setReceptorPdb(null);
      return;
    }
    let cancelled = false;
    setLoadingReceptor(true);
    getTargetPdb(target)
      .then((pdb) => {
        if (!cancelled) setReceptorPdb(pdb);
      })
      .catch((err) => {
        console.warn(`[ProEvaluation] No se pudo cargar PDB del receptor ${target}:`, err);
      })
      .finally(() => {
        if (!cancelled) setLoadingReceptor(false);
      });
    return () => { cancelled = true; };
  }, [target]);

  // ── SSE: alimenta los orbs del PipelineTimeline en vivo ──
  // El endpoint /evaluation/stream/{task_id} hace REPLAY de eventos cacheados,
  // así que suscribirse una vez por taskId alcanza. El polling del page
  // (getJobStatus 2s) sigue siendo la autoridad para el estado final.
  useEffect(() => {
    if (!taskId) return;
    setStageStates({});
    setStageMessages({});
    setPipelineDone(false);
    // La suscripción es asíncrona: la dirección del backend se resuelve contra
    // el puerto que eligió Rust. Si el efecto se limpia antes de que abra, se
    // cierra igual — sin esa bandera quedaría un EventSource huérfano por cada
    // corrida que se cancele rápido.
    let closed = false;
    let close: (() => void) | null = null;
    void subscribeToPipelineEvents(
      taskId,
      (event: PipelineEvent) => {
        // pipeline_done/error cierran el timeline sin importar el orb.
        if (event.type === "pipeline_done" || event.type === "pipeline_error") {
          setPipelineDone(true);
          return;
        }
        // Traducción stage SSE → orb (null para stages sin orb o desconocidos:
        // properties/sa_filter alimentan Parámetros, no el DOT; degradación
        // suave ante stage_ids nuevos del backend).
        const update = stageEventToOrbUpdate(event, t);
        if (!update) return;
        // Destructure a consts: TS no preserva el narrowing de propiedades
        // (update.message) dentro de closures de setState.
        const { orb, state, message } = update;
        setStageStates((prev) => ({ ...prev, [orb]: state }));
        if (message !== undefined) {
          setStageMessages((prev) => ({ ...prev, [orb]: message }));
        }
      },
      () => {
        // SSE cerrado (pipeline_done/error o error de red): el polling decide.
      },
    ).then((unsubscribe) => {
      if (closed) unsubscribe();
      else close = unsubscribe;
    });
    return () => {
      closed = true;
      close?.();
    };
  }, [taskId, t]);

  // Every resource belongs to the selected run. A missing historical snapshot
  // stays missing; the catalogue is only an input preview before a result exists.
  useEffect(() => {
    const mid = realResult?.molecule_id;
    const runId = realResult?.task_id ?? null;
    let cancelled = false;
    setResourceKey(`${mid ?? ""}:${runId ?? ""}`);
    setResourcePending(Boolean(mid));
    setRealPoseData(null); setRealProteinData(null);
    if (!mid || !runId) { setResourcePending(false); return; }
    void getPoseFile(mid, runId).then(sdf => { if (!cancelled) setRealPoseData(sdf || null); }).catch(() => {});
    void getProteinFile(mid, runId).then(pdb => { if (!cancelled) setRealProteinData(pdb || null); }).catch(() => {}).finally(() => { if (!cancelled) setResourcePending(false); });
    return () => { cancelled = true; };
  }, [realResult?.molecule_id, realResult?.task_id, realResult?.poses_file_path]);

  const resourcesMatch = resourceKey === `${realResult?.molecule_id ?? ""}:${realResult?.task_id ?? ""}`;
  const posesDelVisor = useMemo(() => resourcesMatch && realPoseData && realResult?.task_id
    ? posesDeLaCorrida(realPoseData, realResult) : [], [resourcesMatch, realPoseData, realResult]);
  const rankDelVisor: number | "all" =
    viewerPose?.run === selectedResultKey &&
    (viewerPose.rank === "all" || posesDelVisor.some(({ rank }) => rank === viewerPose.rank))
      ? viewerPose.rank
      : posesDelVisor[0]?.rank ?? 1;
  const mostrandoTodasLasPoses = rankDelVisor === "all" && posesDelVisor.length > 1;
  const displayedRunId = realResult?.task_id;
  const displayedMoleculeId = realResult?.molecule_id;
  useEffect(() => {
    if (!displayedRunId || !displayedMoleculeId || typeof rankDelVisor !== "number") return;
    if (viewerMode !== "molstar" && viewerMode !== "web3d") return;
    const cacheKey = `${displayedRunId}:${rankDelVisor}`;
    const cached = viewerContactsCacheRef.current.get(cacheKey);
    if (cached) {
      setViewerContacts({ run: selectedResultKey, rank: rankDelVisor, items: cached });
      return;
    }
    let cancelled = false;
    void getInteractions(displayedMoleculeId, rankDelVisor, displayedRunId).then(report => {
      if (!cancelled && report?.task_id === displayedRunId && report.pose_rank === rankDelVisor) {
        const items = report.interactions ?? [];
        viewerContactsCacheRef.current.set(cacheKey, items);
        setViewerContacts({ run: selectedResultKey, rank: rankDelVisor, items });
      }
    });
    return () => { cancelled = true; };
  }, [displayedRunId, displayedMoleculeId, selectedResultKey, rankDelVisor, viewerMode]);
  const interactions = typeof rankDelVisor === "number" && viewerContacts?.run === selectedResultKey && viewerContacts.rank === rankDelVisor
    ? viewerContacts.items : undefined;
  // Lo que enseña el visor, sea cual sea: con resultado, los archivos de ESA corrida; sin él, el receptor elegido.
  const proteinaDelVisor = realResult ? (resourcesMatch ? realProteinData ?? undefined : undefined) : proteinData ?? receptorPdb ?? undefined;
  const poseDelVisor = realResult
    ? (resourcesMatch && realPoseData
      ? (mostrandoTodasLasPoses
        ? realPoseData
        : extractPoseFromSdf(realPoseData, typeof rankDelVisor === "number" ? rankDelVisor : 1) ?? (rankDelVisor === 1 ? realPoseData : undefined))
      : undefined)
    : poseData ?? undefined;

  const executedBox = realResult?.docking_protocol?.execution_provenance;
  const viewerGrid = useMemo(() => {
    const numericTriple = (value: unknown): value is [number, number, number] =>
      Array.isArray(value) && value.length === 3 && value.every(item => typeof item === "number" && Number.isFinite(item));
    return realResult
      ? numericTriple(executedBox?.box_center) && numericTriple(executedBox?.box_size)
        ? { centerX: executedBox.box_center[0], centerY: executedBox.box_center[1], centerZ: executedBox.box_center[2], sizeX: executedBox.box_size[0], sizeY: executedBox.box_size[1], sizeZ: executedBox.box_size[2] }
        : null
      : gridBox.centerX !== 0 || gridBox.centerY !== 0 || gridBox.centerZ !== 0
        ? { centerX: gridBox.centerX, centerY: gridBox.centerY, centerZ: gridBox.centerZ, sizeX: gridBox.sizeX, sizeY: gridBox.sizeY, sizeZ: gridBox.sizeZ }
        : null;
  }, [realResult, executedBox, gridBox]);

  const heroRef = useRef<HTMLDivElement>(null);
  const dotRef = useRef<HTMLDivElement>(null);
  const verifyRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<HTMLButtonElement>(null);
  const evaluarRef = useRef<HTMLButtonElement>(null);
  // El botón que ejecuta la evaluación (el morado). `evaluarRef` es, pese a su nombre, el de «Ver resultados».
  const ejecutarRef = useRef<HTMLButtonElement>(null);
  const evaluacionChatProcesada = useRef<string | null>(null);
  const evaluacionChatInicio = useRef<{ id: string; at: number } | null>(null);
  const [latidoEvaluacionChat, setLatidoEvaluacionChat] = useState(0);
  const ESPERA_DE_PANTALLA_MS = 30000;
  const EDITOR_A_LA_VISTA_MS = 1500;
  /** Sólo se defiende la molécula del chat si la cargó hace poco: una edición a mano posterior no se deshace. */
  const CARGA_RECIENTE_MS = 120000;
  const verificacionChat = useRef<{ requestId: string; smiles: string; estado: "pendiente" | "igual" | "distinta"; reintentos: number } | null>(null);

  const handleOpenTarget = () => {
    if (structuralSystemLocked) return;
    if (targetRef.current) {
      targetRef.current.animate([{ transform: "scale(0.985)" }, { transform: "scale(1)" }], { duration: 220, easing: "ease-out" });
    }
    setShowTargetModal(true);
  };

  const runReveal = useCallback(() => {
    const sections = [heroRef.current, dotRef.current, verifyRef.current].filter(
      (section): section is HTMLDivElement => Boolean(section),
    );
    if (sections.length === 0) return;

    sections.forEach((section) => {
      cancelAnimations(section);
      section.style.opacity = "0";
      section.style.transform = "translateY(20px)";
      section.style.filter = "blur(4px)";
    });

    const sectionTimings = [
      { duration: 600, delay: 0 },
      { duration: 500, delay: 350 },
      { duration: 350, delay: 700 },
    ];
    sections.forEach((section, index) => {
      const timing = sectionTimings[index] ?? sectionTimings[sectionTimings.length - 1];
      animateElements(section, [
        { opacity: 0, transform: "translateY(20px)", filter: "blur(4px)" },
        { opacity: 1, transform: "translateY(0)", filter: "blur(0px)" },
      ], { ...timing, fill: "forwards", easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    });

    const dots = dotRef.current?.querySelectorAll(".dot-node");
    if (dots) {
      Array.from(dots).forEach((dot, index) => {
        cancelAnimations(dot);
        animateElements(dot, [
          { opacity: 0, transform: "translateY(8px) scale(0.8)" },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ], { duration: 300, delay: 650 + index * 80, fill: "forwards", easing: "ease-out" });
      });
    }
  }, []);

  // Al terminar el procesamiento (resultado real o idle mock) → native reveal.
  // El score animado sale del resultado real; si es null cae a 0 (null-safe).
  useEffect(() => {
    if (showProcessing || !showResults || !displayResult) {
      return;
    }
    const timeout = setTimeout(() => {
      // Deferir native reveal hasta que React commit el DOM
      requestAnimationFrame(() => runReveal());
    }, 60);
    return () => clearTimeout(timeout);
  }, [showProcessing, showResults, selectedResultKey, runReveal]);

  const systemPanel = structuralSystem ? (
    <ConfigurationSystem system={structuralSystem} provisional={structuralSystemProvisional} chains={cadenasDelSistema ?? null} />
  ) : null;

  useEffect(() => {
    const request = evaluacionDesdeChat;
    if (!request || evaluacionChatProcesada.current === request.requestId) return;
    const ahora = Date.now();
    if (evaluacionChatInicio.current?.id !== request.requestId) {
      evaluacionChatInicio.current = { id: request.requestId, at: ahora };
      marcarEtapaDeEvaluacionChat(request.requestId, t("ev_chat_etapa_recibida_pantalla"));
    }
    const blocked = bloqueoDeEvaluacionDesdeChat({ expired: Date.now() >= request.deadline,
      reviewing: reviewingResult && !configurationOpen, exampleLigand: Boolean(ejemploEnEditor),
      canRun: canRunEvaluation, runBlocked: Boolean(runBlockedReason), antiNeedsReview: Boolean(antiNeedsReview),
      hasButton: Boolean(handleSubmit && ejecutarRef.current), busy: Boolean(busy || isRunning || ejecutarRef.current?.disabled) });
    // Con los resultados de una corrida a la vista, el botón sólo abre la configuración (la primera pulsación no evalúa).
    // Para el chat eso no es un rechazo: se hace lo que haría quien mira la pantalla, se abre la configuración y se sigue.
    if (blocked === "needs_review") {
      setConfigurationOpen(true);
      return;
    }
    // Al abrir el caso, el editor y los receptores todavía cargan y el botón aún no responde:
    // no se rinde a la primera. Espera, sin pulsar nada, a que la pantalla esté lista.
    if (debeEsperarLaPantalla(blocked, ahora - (evaluacionChatInicio.current?.at ?? ahora), ESPERA_DE_PANTALLA_MS)) {
      marcarEtapaDeEvaluacionChat(request.requestId, t("ev_chat_etapa_esperando", {
        estado: String(blocked), puede: String(Boolean(canRunEvaluation)), boton: String(Boolean(ejecutarRef.current)),
        ocupada: String(Boolean(busy || isRunning)), deshabilitado: String(Boolean(ejecutarRef.current?.disabled)),
        bloqueo: String(Boolean(runBlockedReason)) }));
      const volver = window.setTimeout(() => setLatidoEvaluacionChat(n => n + 1), 500);
      return () => window.clearTimeout(volver);
    }
    // ¿Sigue en el editor la molécula que cargó el chat? Si el texto cambió, el backend dice si es la misma molécula
    // escrita de otra forma (Ketcher la reescribe) o una distinta; si es distinta, se vuelve a poner la pedida.
    const pedida = smilesDelChat.current;
    if (!blocked && pedida && ahora - pedida.at < CARGA_RECIENTE_MS && smiles !== pedida.smiles) {
      const previa = verificacionChat.current;
      const misma = previa?.requestId === request.requestId;
      if (!misma || previa.smiles !== smiles) {
        const registro = { requestId: request.requestId, smiles, estado: "pendiente" as "pendiente" | "igual" | "distinta",
          reintentos: misma ? previa.reintentos : 0 };
        verificacionChat.current = registro;
        void Promise.all([validateSmiles(pedida.smiles), validateSmiles(smiles)])
          .then(([a, b]) => { registro.estado = a.canonical_smiles && a.canonical_smiles === b.canonical_smiles ? "igual" : "distinta"; })
          .catch(() => { registro.estado = "distinta"; })
          .finally(() => setLatidoEvaluacionChat(n => n + 1));
        return;
      }
      if (previa.estado === "pendiente") return;
      if (previa.estado === "distinta") {
        if (previa.reintentos >= 2) {
          evaluacionChatProcesada.current = request.requestId;
          request.onResult({ status: "busy", reason: t("ev_chat_motivo_editor_cambio") });
          return;
        }
        verificacionChat.current = { ...previa, smiles: pedida.smiles, reintentos: previa.reintentos + 1 };
        setSmiles(pedida.smiles);
        editorEnseñadoEn.current = Date.now();
        editorVisible.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
        const volver = window.setTimeout(() => setLatidoEvaluacionChat(n => n + 1), 300);
        return () => window.clearTimeout(volver);
      }
    }
    // La molécula que cargó el chat se deja a la vista un momento antes de bajar al botón: si no, sube y baja sin que
    // se alcance a ver nada.
    const faltaPorVer = EDITOR_A_LA_VISTA_MS - (ahora - editorEnseñadoEn.current);
    if (!blocked && faltaPorVer > 0) {
      const volver = window.setTimeout(() => setLatidoEvaluacionChat(n => n + 1), faltaPorVer);
      return () => window.clearTimeout(volver);
    }
    evaluacionChatProcesada.current = request.requestId;
    if (blocked) {
      const reason = blocked === "blocked" && runBlockedReason ? runBlockedReason.replace(/[\x00-\x1f]/g, " ").slice(0, 500)
        : blocked === "busy" ? motivoDeBloqueoDesdeChat({ busy: Boolean(busy), buttonDisabled: Boolean(ejecutarRef.current?.disabled), running: Boolean(isRunning) }, t)
        : undefined;
      request.onResult({ status: blocked, ...(reason ? { reason } : {}) });
      return;
    }
    // La pulsación es la del botón real, pero a la vista: se lleva el botón al centro, se
    // resalta y se pulsa un instante después, para que quien mira el chat vea qué se pulsa.
    const boton = ejecutarRef.current;
    marcarEtapaDeEvaluacionChat(request.requestId, t("ev_chat_etapa_resaltado"));
    boton?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    boton?.focus({ preventScroll: true });
    if (boton) boton.style.outline = "3px solid var(--color-accent-400, #a78bfa)";
    apuntarCursorDelChat(boton, true);
    const smilesDecidido = smiles;
    window.setTimeout(() => {
      if (boton) boton.style.outline = "";
      // Si el editor cambió la molécula durante el resaltado, no se pulsa: se vuelve a comprobar desde el principio.
      if (smilesActual.current !== smilesDecidido && smilesDelChat.current) {
        evaluacionChatProcesada.current = null;
        setLatidoEvaluacionChat(n => n + 1);
        return;
      }
      if (!boton?.isConnected || boton.disabled) {
        request.onResult({ status: "busy", reason: t("ev_chat_motivo_boton_perdido") });
        return;
      }
      request.onInvoke();
      marcarEtapaDeEvaluacionChat(request.requestId, t("ev_chat_etapa_pulsado"));
      boton.click();
    }, 900);
  }, [evaluacionDesdeChat, reviewingResult, configurationOpen, ejemploEnEditor, canRunEvaluation,
      runBlockedReason, antiNeedsReview, handleSubmit, busy, isRunning, latidoEvaluacionChat, t, smiles, setSmiles]);

  const selectorDePose = posesDelVisor.length > 1 ? (
    <select
      aria-label={t("ev_pose_visor")}
      className="min-h-9 min-w-0 max-w-full cursor-pointer rounded-md border border-[var(--border-light)] bg-[var(--bg-card)] px-2 text-[13px] font-semibold text-[var(--text)] focus-visible:outline-2"
      value={mostrandoTodasLasPoses ? "all" : rankDelVisor}
      onChange={(event) =>
        setViewerPose({
          run: selectedResultKey,
          rank: event.target.value === "all" ? "all" : Number(event.target.value),
        })
      }
    >
      {posesDelVisor.map(({ rank, affinity }) => (
        <option key={rank} value={rank}>
          {t("ev_mmgbsa_pose_numero", { rank })}
          {affinity != null ? ` · ${formatearAfinidad(affinity, " kcal/mol")}` : ""}
        </option>
      ))}
      <option value="all">{t("ev_pose_visor_todas", { count: posesDelVisor.length })}</option>
    </select>
  ) : null;

  // Comprobación previa + duración estimada. Se pinta en el estado vacío (sin resultados) o dentro
  // del desplegable de configuración (con una corrida): nunca en los dos a la vez.
  const preparacionEnEstadoVacio = showResults && !showProcessing && !failed && realResult === null && !silentResultLoss && !resultRecovery;
  const panelDeConfiguracion = !preparacionEnEstadoVacio && !(showProcessing && realResult === null);
  const contenidoDePreparacion = (enEstadoVacio: boolean) => <>
      {/* Preparación de la corrida.
          Aquí vivía `EvaluationReadinessPanel`, que respondía a esta misma
          pregunta CONJETURANDO desde el navegador: «SMILES presente; se
          validará al ejecutar». Dos respuestas distintas a la misma pregunta,
          y la que ocupaba el sitio era la que no había mirado los archivos.
          Ahora el hueco lo llena la comprobación previa real. */}
      <div className={`${configurationStyles.columns}${enEstadoVacio ? ` ${configurationStyles.emptyColumns}` : ""}`} data-has-preflight={Boolean(preparationSlot)} data-has-estimate={Boolean(canRunEvaluation)}>
        <div>{preparationSlot}</div>

      {/* Cuánto va a tardar, JUSTO antes del botón. Aquí es donde se hace la
          pregunta —no al configurar—, y por eso el estimador que ya existía no
          lo leía nadie: vivía en un panel de opciones que ningún componente
          importaba. Se oculta solo si no hay receptor y ligando: estimar sin
          saber qué se va a correr sería inventar. */}
      {Boolean(canRunEvaluation) && <aside className={configurationStyles.durationColumn}><EstimacionDeCorrida
        visible={Boolean(canRunEvaluation)}
        exhaustiveness={gridBox.exhaustiveness}
        // CAS-04: el K VIGENTE del caso —el que el modal de parámetros
        // acaba de aplicar y el preflight va a firmar—, no el congelado en
        // el sistema de la primera corrida.
        conformers={activeConformers}
        targetPdbId={structuralSystem?.receptor.pdbId ?? target}
        gridSize={[gridBox.sizeX, gridBox.sizeY, gridBox.sizeZ]}
        antiTargets={advancedOpts.enableSelectivity ? effectiveAntiTargets.length : 0}
        mmgbsa={false}
      /></aside>}
      </div>

      {advancedOpts.enableSelectivity && <AntiDianasAviso targets={anti.targets} selected={advancedOpts.selectedAntiTargets} />}
      {advancedOpts.enableSelectivity && (anti.targets === null || anti.error) && <p role="status">{t(anti.error ? "pn_anti_error" : "pn_anti_cargando")}</p>}

  </>;

  return (
    <div className={`${resultStyles.workspace} min-h-full bg-surface-950 p-3 sm:p-4 md:p-8 flex flex-col items-center justify-start space-y-4 sm:space-y-6`}>
      
      {/* Contenedor Principal de Visores: 2D Visor (Izquierda) + 3D Visor (Derecha) */}
      <div className="w-full max-w-[1600px] grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        
        {/* Left Column: 2D Ketcher Visor & Standalone SMILES Element */}
        <div className="space-y-4">
          <div
            ref={editorVisible}
            data-testid="editor-del-caso"
            onPointerDownCapture={() => flushSmiles(smilesDraftRef.current)}
            className="h-[var(--alto-editor)] [--alto-editor:clamp(320px,50vh,460px)] sm:[--alto-editor:clamp(340px,52vh,520px)] xl:[--alto-editor:clamp(420px,56vh,560px)] border border-zinc-800 rounded-xl overflow-hidden bg-black shadow-2xl flex flex-col justify-center"
          >
            <KetcherEditor
              caseId={caseId}
              initialSmiles={smiles}
              onSmilesChange={setSmiles}
              height="calc(var(--alto-editor) - 4px)"
              showSmilesInput={false}
              preparacion={{ ph: advancedOpts.protonationPh, tautomero: advancedOpts.tautomerMode ?? "entrada" }}
            />
          </div>

          {/* Campo SMILES y contexto del sistema que admite esta entrada. */}
          <div className={configurationStyles.smilesField}>
          <div className="h-14 border border-zinc-800 rounded-2xl bg-zinc-950 shadow-lg px-4 flex items-center gap-3">
            <label htmlFor={`${configurationLabelId}-smiles`} className="text-sm font-sans font-bold uppercase tracking-wider text-purple-400 shrink-0">
              SMILES:
            </label>
            <input
              id={`${configurationLabelId}-smiles`}
              ref={campoSmiles}
              aria-describedby={structuralSystem ? `${configurationLabelId}-system-help` : undefined}
              type="text"
              value={smilesDraft}
              onChange={(e) => cambiarSmilesDraft(e.target.value)}
              onBlur={() => flushSmiles(smilesDraftRef.current)}
              className="flex-1 bg-surface-950 border border-surface-700 rounded-xl px-3 py-1.5 font-mono text-sm text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-none focus-visible:border-brand-500 focus-visible:ring-1 focus-visible:ring-brand-500 transition-colors h-9"
              placeholder={t("ev_estructura_smiles")}
            />
          </div>
          {structuralSystem && <p id={`${configurationLabelId}-system-help`} className={configurationStyles.smilesSystemNote} data-system-input-note>
            {t(structuralSystemProvisional ? "ev_sistema_provisional_detalle" : "ev_sistema_fijado_detalle")}
          </p>}
          </div>
          {/* SOL-10: la aspirina de muestra NO se persiste como hipótesis del
              usuario al abrir el caso (decisión documentada arriba); lo honesto
              es decir que es muestra y qué pasa si se evalúa tal cual. La nota
              se apaga sola en cuanto el ligando entra al caso, que ocurre al
              editarlo o al pulsar «Ejecutar evaluación». */}
          {ejemploEnEditor && (
            <p
              role="status"
              className="flex items-start gap-2 rounded-2xl border border-amber-500/25 bg-amber-500/[0.05] px-4 py-2 text-base leading-6 text-amber-800 dark:text-amber-200 font-sans"
            >
              <FlaskConical size={13} className="mt-0.5 shrink-0 text-amber-400" aria-hidden="true" />
              {t("ev_editor_ejemplo")}
            </p>
          )}
        </div>

        {/* Right Column: 3D Visor (MolStar ↔ Web3D) & Standalone Receptor Element */}
        <div className="space-y-4">
          <div className="h-[var(--alto-visor)] [--alto-visor:clamp(320px,50vh,460px)] sm:[--alto-visor:clamp(340px,52vh,520px)] xl:[--alto-visor:clamp(420px,56vh,560px)] border border-zinc-800 rounded-xl overflow-hidden bg-black shadow-2xl relative flex items-center justify-center">
            {/* Sólo se monta el visor activo: evita dos motores WebGL consumiendo
                memoria y contexto GPU a la vez. La cámara de cada modo se
                conserva en el estado del contenedor al cambiar. */}
            {webglDisponible === false ? (
              // Sin WebGL no se monta ningún motor 3D: se dibuja en un lienzo 2D.
              <VisorSinWebGL
                motivo="sin-webgl"
                proteinData={proteinaDelVisor}
                poseData={poseDelVisor}
                gridInfo={viewerGrid}
                onReintentar3D={reintentarVisor3D}
              />
            ) : webglDisponible === null ? (
              <div role="status" className="font-sans text-sm uppercase tracking-wider text-zinc-400">
                {t("ev_comprobando_visor")}
              </div>
            ) : viewerMode === "molstar" ? (
              <FronteraDelVisor key="molstar" onFallo={() => alFallarElVisor("molstar")}>
              <AdvancedMolstarViewer
                proteinData={proteinaDelVisor}
                poseData={poseDelVisor}
                poseRank={typeof rankDelVisor === "number" ? rankDelVisor : null}
                showAllPoses={mostrandoTodasLasPoses}
                interactions={resourcesMatch && interactions?.length ? interactions : undefined}
                height="calc(var(--alto-visor) - 2px)"
                isActive={isActive}
                onSwitchViewer={mostrarWeb3D}
                viewerLabel="Web3D"
                gridInfo={viewerGrid}
                externalCamera={initialExternalCamera}
                onCameraChange={alCambiarCamaraMolstar}
                onNoDisponible={noDisponibleMolstar}
              />
              </FronteraDelVisor>
            ) : viewerMode === "web3d" ? (
              <FronteraDelVisor key="web3d" onFallo={() => alFallarElVisor("web3d")}>
              <Web3DViewer
                proteinData={proteinaDelVisor}
                poseData={poseDelVisor}
                interactions={resourcesMatch && interactions?.length ? interactions : undefined}
                chain={realResult ? undefined : selectedTargetObj?.chain ?? undefined}
                hotspots={realResult ? realResult.target_hotspots ?? SIN_HOTSPOTS_DEL_RESULTADO : targetHotspotsList}
                origenDelReceptor={realResult ? "corrida" : "deposito"}
                gridInfo={viewerGrid}
                onSwitchViewer={mostrarMolstar}
                viewerLabel="MolStar"
                externalCamera={initialExternalCamera}
                onCameraChange={alCambiarCamaraWeb3d}
                active={viewerMode === "web3d"}
                onNoDisponible={noDisponibleWeb3d}
              />
              </FronteraDelVisor>
            ) : (
              <VisorSinWebGL
                motivo="visor-fallo"
                proteinData={proteinaDelVisor}
                poseData={poseDelVisor}
                gridInfo={viewerGrid}
                onReintentar3D={reintentarVisor3D}
              />
            )}
          </div>

          {/* Standalone Receptor Selector Element (Strict h-14 equal height) */}
          <button
            type="button"
            ref={targetRef}
            onClick={structuralSystemLocked ? undefined : handleOpenTarget}
            aria-disabled={structuralSystemLocked || undefined}
            disabled={structuralSystemLocked}
            className={`h-14 w-full border border-zinc-800 rounded-2xl bg-zinc-950 shadow-lg px-4 flex items-center justify-between gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 group ${
              structuralSystemLocked
                ? "cursor-default border-purple-500/30"
                : "cursor-pointer hover:border-purple-500/30"
            }`}
          >
            <div className="flex items-center gap-2.5 truncate">
              <Database size={15} className="shrink-0 text-purple-400 transition-colors group-hover:text-purple-300" />
              <span className="text-sm font-sans font-bold uppercase tracking-wider text-[var(--text)] truncate">
                {loadingReceptor ? (
                  <span className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-purple-400 animate-pulse" />
                    {t("ev_cargando_receptor", { pdbId: target })}
                  </span>
                ) : target ? (
                  t("ev_receptor_elegido", { pdbId: target })
                ) : (
                  t("ev_elige_receptor")
                )}
              </span>
            </div>
            <span className="shrink-0 font-mono text-sm font-semibold text-zinc-200 transition-colors group-hover:text-purple-200">
              {structuralSystemLocked ? t("ev_sistema_fijado_corto") : target ? t("auto_88e384ba325d") : t("auto_a857918b94ae")}
            </span>
          </button>

          {selectedTargetObj ? (
            <div className="px-1">
              <InsigniaDelCatalogo
                ayudaFlotante
                target={selectedTargetObj}
                corrida={realResult}
                etiquetaAdicional={<>
                  <DetalleDelSitio key={selectedTargetObj.pdb_id} target={selectedTargetObj} variante="etiqueta" />
                  {selectorDePose}
                  <ChipsDelSitio target={selectedTargetObj} variante="linea" mostrarEtiquetaDelSitio={false} />
                </>}
              />
            </div>
          ) : selectorDePose}

          {cambioAlVisorLigero && viewerMode === "web3d" && webglDisponible && (
            <p role="status" className="text-sm leading-6 text-[var(--status-warning-text)]">{t("pn_visor_cambio_a_ligero")}</p>
          )}

          {realResult && resourcesMatch && !resourcePending && !realProteinData && <p role="status" className="text-sm leading-6 text-[var(--status-warning-text)]">{t("rx_sin_receptor_exacto")}</p>}
        </div>

        {/* El sistema pertenece al par ligando-receptor, no sólo al receptor.
            En escritorio ocupa ambas columnas; en móvil cae debajo de los dos
            selectores sin introducir desplazamiento horizontal. */}
        {!reviewingResult && systemPanel}

      </div>

      {/* Sin resultados, la comprobación previa y la duración van dentro del estado vacío, en tres
          columnas (decisión del propietario, 2026-12-10): es justo cuando importan, y el desplegable
          las escondía. Con una corrida, el desplegable sigue: su cabecera lleva el protocolo y el
          sistema registrados, y «Preparar siguiente» lo abre para la corrida siguiente. */}
      {panelDeConfiguracion && <details ref={configurationRef} className={`${resultStyles.configuration} ${configurationStyles.disclosure}`} open={configurationOpen}
        onToggle={event => setConfigurationOpen(event.currentTarget.open)} data-evaluation-configuration="true">
        <summary className={configurationStyles.toggle} data-configuration-toggle data-has-system={reviewingResult && Boolean(structuralSystem)}
          aria-labelledby={configurationLabelId}
          aria-describedby={reviewingResult ? `${configurationLabelId}-protocol${structuralSystem ? ` ${configurationLabelId}-system` : ""}` : undefined}>
          <span className={configurationStyles.toggleTitle}><span id={configurationLabelId} className={resultStyles.configurationLabel}>{t("ux_configuration")}</span>
          {reviewingResult && <span id={`${configurationLabelId}-protocol`} className={resultStyles.configurationFacts}>{recordedProtocolFacts || t("pn_no_registrado_corrida")}</span>}</span>
          {reviewingResult && structuralSystem && <ConfigurationSystem system={structuralSystem} provisional={structuralSystemProvisional} chains={cadenasDelSistema ?? null} compact id={`${configurationLabelId}-system`} />}
          <ChevronDown className={configurationStyles.toggleChevron} size={18} aria-hidden="true"/>
        </summary>
        <ConfigurationPresentation>
          {reviewingResult && <p className={configurationStyles.intro}>{t("ux_prepare_note")}</p>}
      {contenidoDePreparacion(false)}
        </ConfigurationPresentation>
      </details>}

      {/* ── Botonera de Control (1 fila balanceada en escritorio, EV-17) ── */}
      <div className="w-full max-w-[1600px] flex flex-wrap items-center justify-center gap-3 p-3.5 border border-zinc-800/80 rounded-2xl bg-[var(--bg-card)] backdrop-blur-xl">
        {displayResult && (
          <button
            ref={evaluarRef}
            onClick={() => setShowResults((v) => !v)}
            className={`flex min-h-11 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 font-sans text-sm font-bold uppercase tracking-wider transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400 cursor-pointer ${
              showResults 
                ? "bg-[var(--bg-secondary)] border border-purple-500/40 text-[var(--accent-strong)] shadow-sm" 
                : "bg-zinc-900 border border-zinc-800 text-[var(--text-secondary)] hover:text-[var(--text)]"
            }`}
          >
            <Activity size={15} className="text-purple-400" />
            {showResults ? t("ev_ocultar_resultados") : t("ev_ver_resultados")}
          </button>
        )}

          <button
            onClick={() => setShowOptionsModal(true)}
            title={
              structuralSystemLocked
                ? t("ev_opciones_fijadas")
                : undefined
            }
            className="flex min-h-11 items-center gap-2 whitespace-nowrap rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 font-sans text-sm font-bold uppercase tracking-wider text-[var(--text-secondary)] transition-colors hover:border-purple-500/30 hover:bg-zinc-800 hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400 cursor-pointer"
          >
            <Settings size={14} />
            {t("ev_parametros_corrida")}
          </button>

          {/* El libro de corridas del caso. Antes no había ninguna puerta: la
              corrida anterior seguía intacta en el backend y el caso había
              perdido el puntero, así que recuperarla exigía buscarla en Moldex
              o en el historial global y repetirla desde cero. */}
          {onOpenRunHistory && (
            <button
              type="button"
              onClick={(event) => onOpenRunHistory(event.currentTarget)}
              disabled={runCount === 0}
              title={
                runCount === 0
                  ? t("ev_sin_evaluaciones_aun")
                  : t("ev_ver_evaluaciones_anteriores")
              }
              className="flex min-h-11 items-center gap-2 whitespace-nowrap rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 font-sans text-sm font-bold uppercase tracking-wider text-[var(--text-secondary)] transition-colors hover:border-purple-500/30 hover:bg-zinc-800 hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400 cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
            >
              <History size={14} />
              {t("ev_evaluaciones_anteriores")}
              {runCount > 0 && (
                <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-sm text-zinc-300">
                  {runCount}
                </span>
              )}
            </button>
          )}

          <button ref={ejecutarRef}
            onClick={() => {
              if (preparandoOtraEvaluacion) {
                setConfigurationOpen(true);
                configurationRef.current?.scrollIntoView({block:"nearest"});
                return;
              }
              if (antiNeedsReview) return;
              // Flush inmediato del borrador de SMILES antes de evaluar. Si el
              // padre aún no tiene el valor (porque el cambio venía del campo y
              // el debounce no había vencido), se espera a que llegue la prop y
              // entonces se invoca el `handleSubmit` ya actualizado.
              const borradorActual = smilesDraftRef.current;
              const smilesYaEnPadre = borradorActual === smilesPropRef.current;
              flushSmiles(borradorActual);
              // Configuración real del pipeline desde el modal de Opciones:
              // grid_center/grid_size del GridBox, engine del docking y
              // avanzadas (selectividad, MMGBSA, workers) del panel Pro.
              const argumentos: Parameters<NonNullable<ProEvaluationProps["handleSubmit"]>> = [
                [gridBox.centerX, gridBox.centerY, gridBox.centerZ],
                [gridBox.sizeX, gridBox.sizeY, gridBox.sizeZ],
                customHotspots ?? undefined,
                dockingEngine.peptideEngine ?? undefined,
                {
                  enabled_stages: ["validation", "properties", "sa_filter", "conformer", "docking", "xgb", "clgnn"],
                  stage_params: {
                    docking: { exhaustiveness: gridBox.exhaustiveness, num_poses: gridBox.numModes },
                    // NO se declara aquí `conformer`. Este objeto llega a
                    // `handleSubmit` como `_pipelineConfig` y se DESCARTA: lo
                    // que se ejecuta es la copia que inspeccionó el preflight,
                    // para que la huella firmada describa la corrida real.
                    // El protocolo del confórmero —número y pH— se escribe en
                    // los inputs del caso: `conformers` desde el panel de
                    // preparación y `ph` al aplicar Opciones. Ponerlo también
                    // aquí no haría nada y sugeriría que sí.
                    // La elección de ADMET viaja SIEMPRE, encendida o apagada.
                    // Omitirla dejaba que el defecto del backend decidiera por
                    // el usuario: el interruptor de Opciones no llegaba a la
                    // corrida y quedaba de adorno.
                    properties: { run_admet_ai: advancedOpts.enableADMET },
                  },
                  docking_engine: dockingEngine.engine,
                  pro_workers: advancedOpts.numWorkers,
                  pro_parallel_docks: advancedOpts.parallelDocks,
                  pro_selectivity: advancedOpts.enableSelectivity,
                  pro_anti_targets: effectiveAntiTargets,
                  pro_mmgbsa: false,
                  pro_mmgbsa_steps: advancedOpts.mmgbsaSteps,
                  gnn_precision: dockingEngine.gnnPrecision,
                  peptide_docking_engine: dockingEngine.peptideEngine ?? undefined,
                },
              ];
              if (smilesYaEnPadre) {
                handleSubmit?.(...argumentos);
              } else {
                submitPendienteRef.current = { smiles: borradorActual, args: argumentos };
                cancelarSubmitPendiente();
                // Respaldo si el contenedor no refleja la prop síncronamente:
                // en React real el efecto de arriba cancela este temporizador.
                submitPendienteTimerRef.current = setTimeout(() => {
                  submitPendienteTimerRef.current = null;
                  const pendiente = submitPendienteRef.current;
                  if (!pendiente) return;
                  submitPendienteRef.current = null;
                  handleSubmitRef.current?.(...pendiente.args);
                }, 0);
              }
            }}
            disabled={busy || isRunning || (!preparandoOtraEvaluacion && (!canRunEvaluation || Boolean(runBlockedReason) || antiNeedsReview))}
            title={
              preparandoOtraEvaluacion ? undefined : runBlockedReason ??
              (!canRunEvaluation ? t("ev_falta_smiles_o_receptor") : undefined)
            }
            aria-describedby={!preparandoOtraEvaluacion && runBlockedReason ? "run-blocked-reason" : undefined}
            className="flex min-h-11 items-center gap-2 whitespace-nowrap rounded-xl border border-purple-400/30 bg-purple-600 px-6 py-2.5 font-sans text-sm font-bold uppercase tracking-wider text-[#fff] shadow-lg shadow-purple-950/50 transition-colors hover:bg-purple-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-300 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy || isRunning ? (
              <>
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white inline-block" />
            {t("ev_evaluando")}
              </>
            ) : (
              <>
                <Play size={14} />
                {t(preparandoOtraEvaluacion ? "ux_prepare_next" : "ev_ejecutar")}
              </>
            )}
          </button>

          {/* Botón Cancelar: mata todos los procesos del pipeline (incl. MM-GBSA) */}
          {(busy || isRunning) && (
            <button
              onClick={() => {
                void handleCancel?.();
              }}
              className="flex min-h-11 items-center gap-2 whitespace-nowrap rounded-xl border border-rose-400/30 bg-rose-600/80 px-5 py-2.5 font-sans text-sm font-bold uppercase tracking-wider text-[#fff] transition-colors hover:bg-rose-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300 cursor-pointer"
              title={t("ev_cancelar_corrida")}
            >
              <X size={14} />
              {t("c_cancelar")}
            </button>
          )}
      </div>

      {/* La razón del bloqueo se ENSEÑA, no sólo se anuncia en un `title`:
          un tooltip no existe para quien navega con teclado ni en móvil. */}
      {runBlockedReason && (
        <p
          id="run-blocked-reason"
          role="status"
          className="w-full max-w-[1600px] rounded-2xl border border-zinc-800 bg-zinc-950/80 px-4 py-3 text-base leading-6 text-zinc-400 font-sans"
        >
          {runBlockedReason}
        </p>
      )}

      {/* ── Banner de error (submit sin target, backend failure, etc.) ── */}
      {(error || (failed && status?.error)) && (
        <div role="alert" aria-live="assertive" className="w-full max-w-[1600px] rounded-2xl border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-sm font-mono text-rose-300 flex items-center gap-2">
          <AlertTriangle size={14} className="shrink-0 text-rose-400" />
          <span className="leading-relaxed">{error ?? status?.error}</span>
        </div>
      )}

      {/* ─── Pantalla de Carga: orbe de la evaluación + Pipeline Timeline LIVE (SSE) ─── */}
      {showProcessing && (
        <div className="w-full max-w-[1600px] flex flex-col items-center justify-center gap-4 animate-in fade-in duration-300">
          <OrbeDeEvaluacion label={t("ev_procesando")} />
          <PipelineTimeline
            stages={timelineStages}
            stageStates={stageStates}
            stageMessages={stageMessages}
            isDone={pipelineDone}
            failed={failed}
            statusLabel={taskId ? `Pipeline · task ${taskId.slice(0, 8)}…` : undefined}
          />
        </div>
      )}

      {/* ─── FALLO: pantalla de error en vez de resultados ─── */}
      {showResults && failed && !showProcessing && (
        <div className={`w-full max-w-[1600px] rounded-2xl border p-10 flex flex-col items-center gap-3 text-center animate-in fade-in duration-300 ${
          cancelled ? "border-zinc-700 bg-zinc-900/40" : "border-rose-500/25 bg-rose-950/20"
        }`}>
          <AlertTriangle size={40} className={cancelled ? "text-zinc-400/70" : "text-rose-400"} />
          <p className={`text-sm font-black uppercase tracking-widest font-sans ${cancelled ? "text-zinc-300" : "text-rose-300"}`}>
            {cancelled ? t("ev_cancelada") : t("ev_fallo")}
          </p>
          <p className="text-base font-sans text-zinc-300 max-w-lg leading-6">
            {status?.error ?? error ?? t("ev_error_pipeline")}
          </p>
          <button
            onClick={() => handleReset?.()}
            className="mt-2 min-h-11 whitespace-nowrap rounded-xl border border-zinc-700 bg-zinc-900 px-5 py-2 font-sans text-sm font-bold uppercase tracking-wider text-zinc-300 transition-colors hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400 cursor-pointer"
          >
            {t("ev_reiniciar")}
          </button>
        </div>
      )}

      {showResults && resultRecovery && realResult === null && !showProcessing && (
        <div
          role={resultRecovery.state === "blocked" ? "alert" : "status"}
          className={`w-full max-w-[1600px] rounded-2xl border p-10 flex flex-col items-center gap-3 text-center animate-in fade-in duration-300 ${
            resultRecovery.state === "blocked"
              ? "border-amber-500/25 bg-amber-950/20"
              : "border-brand-500/25 bg-surface-900"
          }`}
        >
          {resultRecovery.state === "recovering" ? (
            <span className="h-8 w-8 animate-spin rounded-full border-2 border-brand-400/30 border-t-brand-400" aria-hidden="true" />
          ) : (
            <AlertTriangle size={40} className="text-amber-400" aria-hidden="true" />
          )}
          <p className={`text-sm font-black uppercase tracking-widest font-sans ${resultRecovery.state === "blocked" ? "text-amber-800 dark:text-amber-300" : "text-brand-400"}`}>
            {resultRecovery.state === "recovering"
              ? t("ev_recuperando_resultados")
              : t("ev_no_se_abrio_resultado")}
          </p>
          <p className="text-base font-sans text-zinc-300 max-w-xl leading-6">
            {resultRecovery.message ?? t("ev_consultando_evidencia")}
          </p>
          {resultRecovery.state === "blocked" && onRetryResultRecovery && (
            <button
              type="button"
              onClick={onRetryResultRecovery}
              className="mt-2 min-h-11 whitespace-nowrap rounded-xl border border-amber-500/35 bg-amber-500/10 px-5 py-2 font-sans text-sm font-bold uppercase tracking-wider text-amber-800 dark:text-amber-200 transition-colors hover:bg-amber-500/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
            >
              {resultRecovery.requiresLogin ? t("c_iniciar_sesion") : t("ev_reintentar_recuperacion")}
            </button>
          )}
        </div>
      )}

      {/* ─── FIX v1.7.5: SUCCESS sin resultado (pérdida silenciosa) ─── */}
      {showResults && silentResultLoss && !showProcessing && !failed && (
        <div className="w-full max-w-[1600px] rounded-2xl border border-amber-500/25 bg-amber-950/20 p-10 flex flex-col items-center gap-3 text-center animate-in fade-in duration-300">
          <AlertTriangle size={40} className="text-amber-400" />
          <p className="text-sm font-black uppercase tracking-widest text-amber-800 dark:text-amber-300 font-sans">
            {t("ev_sin_resultados_titulo")}
          </p>
          <p className="text-base font-sans text-zinc-300 max-w-lg leading-6">
            {t("ev_sin_resultados_detalle")}
          </p>
          <button
            onClick={() => handleReset?.()}
            className="mt-2 min-h-11 whitespace-nowrap rounded-xl border border-zinc-700 bg-zinc-900 px-5 py-2 font-sans text-sm font-bold uppercase tracking-wider text-zinc-300 transition-colors hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400 cursor-pointer"
          >
            {t("ev_reiniciar")}
          </button>
        </div>
      )}

      {/* ───── SIN RESULTADOS TODAVÍA: estado honesto, sin mock ───── */}
      {preparacionEnEstadoVacio && (
        <div className="w-full max-w-[1600px] overflow-hidden rounded-2xl border border-white/5 bg-white/[0.02] animate-in fade-in duration-300" data-evaluation-empty>
          <div className="flex flex-col items-center gap-3 p-10 text-center">
            <Activity size={32} className="text-zinc-400" />
            <p className="text-sm font-black uppercase tracking-widest text-zinc-400 font-sans">
              {t("ev_sin_resultados_aun")}
            </p>
            <p className="text-base font-sans text-zinc-300 max-w-md leading-6">
              {t("ev_elige_para_empezar")}
            </p>
          </div>
          {/* Sin receptor y molécula no hay nada que comprobar ni que estimar: sólo el mensaje. */}
          {canRunEvaluation && <ConfigurationPresentation>{contenidoDePreparacion(true)}</ConfigurationPresentation>}
        </div>
      )}

      {/* ───── RESULTADOS: HERO → DOT → COLUMNS → VERIFY ───── */}
      {showResults && !showProcessing && !failed && realResult !== null && (
        <ResultReadingPresentation><div className="w-full max-w-[1600px] space-y-6 animate-in fade-in duration-300">

          {/* ─── RESUMEN DE EVIDENCIA ─── */}
          <div ref={heroRef}>
            <EvaluationEvidencePanel
              compact
              result={realResult}
              target={selectedTargetObj}
              onOpenPhysicalControls={() => setPhysicalFocusRequest((value) => value + 1)}
            />

            {/* ── Evidencia estructural (P0-C) ──────────────────────────
                Generación, selección y controles físicos de las poses, con
                los contratos que el backend persiste. Va DEBAJO del resumen
                de evidencia y DENTRO de la misma pestaña: la instrucción del
                sprint es no añadir pestañas principales, y esta lectura
                pertenece al mismo resultado que se está mirando. */}
            <div className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="min-w-0 break-words font-sans text-base text-zinc-300 leading-6">
                {displayResult.target_name ?? "—"} ({selectedTargetObj?.pdb_id ?? "—"}{t("auto_c2afbe19da8c")} {realResult.molecule_id?.slice(0, 8) ?? t("auto_14009a618e8d")} {t("auto_655a8de817b6")}
                {/* B-2: una corrida reabierta de 1.0.1 no se lee en la escala de hoy. */}
                {realResult.protocolo?.vigente === false && (
                  <span className="mt-1 block font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300" title={t("pg_protocolo_anterior_d")}>
                    {t("pg_protocolo_anterior")} · {t("pg_protocolo_anterior_d")}
                  </span>
                )}
              </p>

            </div>
          </div>

            {/* ─── DOT: Pipeline Timeline (family-gated, dinámico) ─── */}

          {/* ─── ANÁLISIS: evidencia estructural · propiedades · post-docking ─── */}
          <section className="mt-6">
            {!realResult.task_id && <p role="status" className="mb-4 text-sm leading-6 text-amber-300">{t("rx_sin_identidad_corrida")}</p>}
            <ProAnalysisTabs

              signalsSlot={(() => {
              // FIX UI-8 (2026-08-04): familia desconocida/no curada debe caer
              // al pipeline "default" (stacking neutro explícito, marcado como
              // no curado), NO a gpcr. Antes `?? PIPELINES_BY_FAMILY.gpcr`
              // hacía que un target auto-ingestado sin structural_family
              // mostrara "M4 GPCR · Vina + XGB + CL-GNN" con pesos que no
              // aplican → resultados engañosos. Ver docs/36 UI-8.
              const famKey =
                displayResult.target_family && displayResult.target_family in PIPELINES_BY_FAMILY
                  ? displayResult.target_family
                  : "default";
              const pipeline =
                localizePipeline(PIPELINES_BY_FAMILY[famKey] ?? PIPELINES_BY_FAMILY.default, t);
              const famLabel = FAMILY_LABEL_KEYS[famKey] ? t(FAMILY_LABEL_KEYS[famKey]) : FAMILY_LABELS[famKey] ?? famKey;

              // La definición de familia ordena las etapas. Los valores y
              // pesos que se presentan como registrados pertenecen a la corrida.
              const realDot: Record<string, { value?: string; weight?: number; sub?: string }> = {};
              const registroDePesos = pesosRegistrados(realResult);
              const perfilM5Calculado = protocoloRegistrado(realResult) === "M5-Zn";
              if (realResult) {
                const vinaAff = realResult.docking_poses?.[0]?.affinity;
                if (vinaAff != null) realDot.vina = { value: formatearAfinidad(vinaAff, " kcal/mol") };
                if (realResult.xgb_score != null) realDot.xgb = { value: t("ev_xgb_salida", { value: realResult.xgb_score.toFixed(2) }) };
                if (realResult.clgnn_score != null) realDot.clgnn = { value: realResult.clgnn_score.toFixed(2) };
                if (realResult.gnn_score != null) realDot.gnn = { value: realResult.gnn_score.toFixed(2) };
                if (realResult.quantum_score != null) realDot.quantum = { value: realResult.quantum_score.toFixed(2) };
                // La señal AUTORIZADA de los tres perfiles M5-Zn es
                // `ums_warhead` (SMARTS puro). `ums_score` es el UMS histórico
                // —warheads + donantes + MolChamb— y sólo se muestra cuando la
                // corrida es anterior a SCHEMA 18, diciendo que es el histórico.
                if (realResult.ums_warhead != null) {
                  realDot.ums = { value: realResult.ums_warhead.toFixed(2), sub: t("ev_smarts_informativa") };
                } else if (realResult.ums_score != null) {
                  realDot.ums = { value: realResult.ums_score.toFixed(2), sub: t("ev_ums_historico") };
                }

                if (realResult.mmgbsa_score != null) {
                  realDot.mmgbsa = { value: formatearMmgbsa(realResult.mmgbsa_score, " kcal/mol") };
                }
                if (!perfilM5Calculado) {
                  for (const [id, weight] of Object.entries(registroDePesos.values)) {
                    realDot[id] = { ...realDot[id], weight };
                  }
                }
              }

              // DOC 71, defectos A3 y A7: la regla vive en
              // `lib/procedenciaDeSenales.ts`, con su prueba. Ver allí por qué
              // «sin salida serializada» sólo puede decirse cuando no hay valor.
              const effectiveStages = pipeline.stages.map((s) => ({
                ...s,
                ...describirEtapa(s, realDot[s.id], t),
                weight: perfilM5Calculado ? 0 : registroDePesos.values[s.id] ?? s.weight,
              }));
              const activeStages = effectiveStages.filter((s) => {
                // MM-GBSA no forma parte de las corridas actuales. No ocupamos
                // espacio con su estado de ausencia: sólo aparecerá si existe
                // un resultado real generado después de la evaluación.
                if (s.id === "mmgbsa" && realDot.mmgbsa?.value == null) return false;
                // quantum solo se muestra si el backend lo calculó (no en legacy)
                if (realResult && s.id === "quantum" && realResult.quantum_score == null) return false;
                // ums solo se muestra si el backend lo calculó (metaloenzimas; evita
                // mostrar 0.5 neutral de targets no-metal / registros legacy)
                if (realResult && s.id === "ums" && !tieneSalidaUms(realResult)) return false;
                return perfilM5Calculado ? s.aporto || s.post_hoc : s.weight > 0 || s.post_hoc;
              });
              // Sólo los pesos persistidos permiten afirmar que faltó una
              // señal ponderada. El diseño de familia no completa el registro.
              const ausentes = perfilM5Calculado ? [] : etapasAusentes(effectiveStages.filter((stage) =>
                registroDePesos.values[stage.id] != null,
              ));
              return (
                <>
                <div className="mb-5">
                  <PipelineDeLaCorrida resultado={realResult} />
                </div>

                <section ref={dotRef} className="border-b border-[var(--border)] pb-5">
                  <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
                    <h3 className="text-sm font-bold text-[var(--text)]">{t("pr_signals_recorded_title")}</h3>
                    <span className="text-sm text-[var(--text)] border border-[var(--border)] rounded px-2 py-1">
                      {t("auto_e198b2927fa4")} {famLabel}
                    </span>
                  </div>
                  {!perfilM5Calculado && <p className="mb-4 break-words text-base leading-6 text-[var(--text)] font-sans">
                    {registroDePesos.source === "missing" ? t("pr_signals_weights_missing")
                      : t(registroDePesos.source === "effective" ? "pr_signals_effective_weights" : "pr_signals_individual_weights", {
                        weights: Object.entries(registroDePesos.values).map(([id, weight]) =>
                          `${pipeline.stages.find((stage) => stage.id === id)?.label ?? id} ${weight.toFixed(4)}`,
                        ).join(" · "),
                      })}
                  </p>}

                  {ausentes.length > 0 && (
                    <div
                      role="status"
                      className="mb-4 rounded-lg border border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] px-3 py-2.5"
                    >
                      <p className="font-sans text-sm font-bold uppercase tracking-wider text-[var(--status-warning-text)] dark:text-[var(--status-warning-text)]">
                        {t("ev_pipeline_degradado")}
                      </p>
                      <p className="mt-1.5 max-w-[78ch] text-base leading-6 text-[var(--status-warning-text)] dark:text-[var(--status-warning-text)] font-sans">
                        {t("pr_signals_missing_weighted", {
                          signals: ausentes.map((etapa) => `${etapa.label} w=${etapa.pesoDeDiseno.toFixed(4)}`).join(" · "),
                        })}
                      </p>
                    </div>
                  )}
                  <div className="flex items-center gap-0 overflow-x-auto">
                    {activeStages.map((node, i, arr) => {
                      const dimmed =
                        node.weight === 0 && !node.post_hoc && !node.degraded;
                      const mmgbsaDone = node.id === "mmgbsa" && realResult?.mmgbsa_score != null;

                      const dotNodeContent = (
                        <>
                          <div
                            className="w-2.5 h-2.5 rounded-full"
                            style={{
                              backgroundColor: node.color,
                              opacity: dimmed ? 0.25 : 1,
                            }}
                          />
                          <span
                            className={`text-sm font-bold uppercase tracking-wider font-sans whitespace-nowrap ${mmgbsaDone ? "text-[var(--status-ok-text)]" : dimmed ? "text-[var(--text-secondary)]" : "text-[var(--text)]"}`}
                          >
                            {node.label}
                          </span>
                          <span
                            className={`text-sm font-bold font-mono ${mmgbsaDone ? "text-[var(--status-ok-text)]" : dimmed ? "text-[var(--text-secondary)]" : "text-[var(--text)]"}`}
                          >
                            {node.value}
                          </span>
                          <span className="text-sm font-mono text-[var(--text-secondary)] whitespace-nowrap">
                            {node.sub}
                          </span>
                          {mmgbsaDone && (
                            <span className="text-sm font-sans uppercase tracking-wider text-[var(--status-ok-text)] border border-[var(--status-ok-text)] rounded px-1 py-0.5">
                              {t("auto_1699d016aa59")}
                            </span>
                          )}
                          {node.post_hoc && (
                            <span className="text-sm font-sans uppercase tracking-wider text-[var(--text-secondary)] border border-[var(--border)] rounded px-1 py-0.5">
                              {t("ev_post_hoc_badge")}
                            </span>
                          )}
                          {!node.post_hoc && node.weight > 0 && node.reportedWeight != null && (
                            <span className="text-sm font-mono text-[var(--accent-strong)]">
                              w={node.reportedWeight.toFixed(2)}
                            </span>
                          )}
                          {!node.post_hoc && node.weight > 0 && node.reportedWeight == null && (
                            <span className="text-sm font-sans uppercase tracking-wider text-[var(--text-secondary)]">
                              {t("ev_peso_no_reportado")}
                            </span>
                          )}
                          {!perfilM5Calculado && node.weight === 0 &&
                            !node.post_hoc &&
                            !node.degraded && (
                              <span className="text-sm font-sans uppercase tracking-wider text-[var(--text-secondary)] border border-[var(--border)] rounded px-1 py-0.5">
                                {t("ev_fuera_de_uso")}
                              </span>
                            )}
                          {!perfilM5Calculado && node.note && (
                            <span className="text-sm font-mono text-[var(--text-secondary)] max-w-[120px] text-center leading-tight mt-0.5">
                              {node.note}
                            </span>
                          )}
                        </>
                      );

                      return (
                        <React.Fragment key={node.id}>
                          <div
                            className="dot-node flex flex-col items-center gap-1.5 px-3 shrink-0 rounded-lg"
                            style={mmgbsaDone ? { border: "1px solid rgba(16,185,129,0.12)", backgroundColor: "rgba(16,185,129,0.03)" } : undefined}
                          >
                            {dotNodeContent}
                          </div>
                          {i < arr.length - 1 && (
                            <div
                              className="flex-1 h-px min-w-[20px] bg-[var(--border)]"
                              style={{ opacity: node.post_hoc || dimmed ? 0.45 : 0.9 }}
                            />
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>
                  {!perfilM5Calculado && <p className="text-base text-[var(--text-secondary)] mt-2 font-sans leading-6">
                    {t("ev_pesos_no_calibrados")}
                  </p>}
                </section>
                </>
              );
            })()}
              provenanceSlot={<EvaluationEvidencePanel result={realResult} target={selectedTargetObj} provenanceOnly onOpenPhysicalControls={() => setPhysicalFocusRequest(value => value + 1)} />}
              status={status?.result ? status : null}
              selectivityResult={
                realResult?.selectivity_ran === true
                  ? {
                      off_targets: realResult?.anti_target_results ?? [],
                      selectivity_ratio: realResult?.selectivity_ratio,
                      selectivity_delta_delta_g: realResult?.selectivity_delta_delta_g,
                      selectivity_verdict: realResult?.selectivity_verdict,
                    }
                  : null
              }
              moleculeId={realResult?.task_id ? realResult.molecule_id : null}
              taskId={realResult?.task_id ?? null}
              caseRuns={caseRuns}
              structuralEvidenceResult={realResult}
              physicalFocusRequest={physicalFocusRequest}
              onComparePoses={realResult?.task_id ? (leftRank, rightRank, opener) => {
                poseComparisonOpener.current = opener;
                setPoseComparison({ leftRank, rightRank });
              } : undefined}
              enableSelectivity={advancedOpts.enableSelectivity}
              onSelectivityWorkChange={setSelectivityWorking}
              onRequestAdmet={handleRunAdmet}
              admetRunning={admetState === "running"}
              admetDone={admetYaEsta}
              admetError={admetError}
            />
          </section>

          <EvaluationActionBar
            onDownloadReport={handleDownloadCertificate}
            onViewReport={() => setShowPdfPreview(true)}
            viewReportButtonRef={pdfPreviewOpener}
            onDownloadComplex={handleDownloadComplex}
            onSave={handleSave ? () => handleSave() : undefined}
            isSaved={isSaved}
            integrityAction={{
              onClick: () => setShowCertificationModal(true),
              disabled: !realResult || lecturaDelSello !== "sin-sello",
              state: lecturaDelSello,
              label: lecturaDelSello === "vigente" ? t("stats_certified")
                : lecturaDelSello === "corrida-anterior" ? t("mx_sello_desfasado")
                  : lecturaDelSello === "indeterminado" ? t("pg_mx_sello_sin_corrida")
                    : t("ev_registrar_integridad_solana"),
              title: lecturaDelSello === "corrida-anterior" ? t("ev_sello_otra_corrida")
                : lecturaDelSello === "indeterminado" ? t("pg_mx_recibo_sin_procedencia")
                  : t("ev_certificar_aviso"),
            }}
          />

          {/* ─── VERIFY: Acciones ─── */}
          {blockchainTxId && <section ref={verifyRef} className="flex flex-wrap items-center gap-4 pt-5 border-t border-white/5">
              <ExternalLink
                href={`https://explorer.solana.com/tx/${blockchainTxId}?cluster=devnet`}
                className="flex min-h-11 items-center gap-2 whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.02] px-5 py-2.5 font-sans text-sm font-bold uppercase tracking-wider text-zinc-400 transition-colors hover:border-purple-500/30 hover:text-purple-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-400"
              >
                <IconoEnlaceExterno size={14} />
                {t("ev_ver_en_solana_explorer")}
              </ExternalLink>
          </section>}

        </div></ResultReadingPresentation>
      )}

      {/* Target Selector Modal */}
      {showTargetModal && !structuralSystemLocked && (
        <TargetSelectorModal
          isOpen={showTargetModal}
          onClose={() => setShowTargetModal(false)}
          targets={targets}
          loading={loadingTargets}
          loadFailed={catalogFailed}
          onRetry={onRetryCatalog}
          onSelect={(tId: string) => {
            setTarget(tId);
            setShowTargetModal(false);
          }}
          selectedTargetId={target}
          onTargetUploadSuccess={onTargetUploadSuccess}
        />
      )}

      {/* ── Modal PDF (Vista Previa del reporte sin salir de la página) ── */}
      {showPdfPreview && realResult?.molecule_id && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          onClick={() => setShowPdfPreview(false)}
          role="presentation"
        >
          <div
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="evaluation-pdf-title"
            className="bg-surface-950 border border-slate-800 rounded-2xl w-full max-w-5xl h-[85vh] shadow-2xl relative flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-surface-800 bg-surface-950 rounded-t-2xl shrink-0">
              <div className="flex items-center gap-3">
                <FileText size={16} className="text-purple-400" />
                <h3 id="evaluation-pdf-title" className="text-sm font-black text-[var(--text)] uppercase tracking-widest">{t("ev_reporte_vista_previa")}</h3>
              </div>
              <button
                onClick={() => setShowPdfPreview(false)}
                aria-label={t("ev_cerrar_vista_previa")}
                className="w-8 h-8 flex items-center justify-center rounded-lg bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-700 transition-colors"
                title={t("c_cerrar")}
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-hidden p-4">
              <PDFReportViewer
                moleculeId={realResult.molecule_id}
                taskId={realResult.task_id ?? null}
                isCertified={!!realResult.blockchain_tx_id}
                onCertify={({ signature }) => {
                  void handleCertify?.(signature);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* ── ProOptions Modal (Motor · Grid Box · Avanzadas) ── */}
      {showCertificationModal && realResult?.molecule_id && (
        <CertificationModal
          moleculeId={realResult.molecule_id}
          taskId={realResult.task_id ?? null}
          onClose={() => setShowCertificationModal(false)}
          onSuccess={({ signature }) => {
            void handleCertify?.(signature);
          }}
        />
      )}

      <ProOptionsModal
        onClose={() => setShowOptionsModal(false)}
        onApply={aplicarOpciones}
        isOpen={showOptionsModal}
        systemSealed={structuralSystemLocked}
        initialEngine={dockingEngine}
        initialConformers={activeConformers}
        initialGridBox={gridBox}
        initialAdvanced={advancedOpts}
        initialHotspots={customHotspots ?? undefined}
        targetHotspots={targetHotspotsList}
      />

      {poseComparison && realResult?.molecule_id && realResult.task_id && (
        <PoseComparisonDialog
          moleculeId={realResult.molecule_id}
          taskId={realResult.task_id}
          opener={poseComparisonOpener}
          leftRank={poseComparison.leftRank}
          rightRank={poseComparison.rightRank}
          runs={fuentesDelCaso(caseRuns, realResult.task_id, (run) => etiquetaDeCorrida(run, t, locale), realResult.molecule_id)}
          onClose={() => setPoseComparison(null)}
        />
      )}

    </div>
  );
}

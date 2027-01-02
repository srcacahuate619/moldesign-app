"use client";

import { presentError } from "../../../lib/frontendError";

/* Hallmark · pre-emit critique: P5 H4 E5 S5 R5 V4
 * Rediseño de cohortes: conserva el flujo y las operaciones existentes. */

// =====================================================================
// Cohortes — define, comprueba, congela, ejecuta, documenta
// =====================================================================
//
// SUSTITUYE al Batch histórico en la interfaz. La ruta se conserva para no
// romper enlaces, pero el flujo es otro y no llama a `/evaluation/batch` en
// ninguna parte.
//
// QUÉ DESAPARECE, Y POR QUÉ:
//
//   ALL / multi-target   dos filas acopladas contra receptores distintos no
//                        son comparables aunque compartan tabla
//   Early Exit           filtraba qué llegaba a docking sin declararlo
//   total_score 0-100    presentaba una puntuación agregada como veredicto
//   «mejor fármaco»      un acoplamiento no demuestra actividad
//   tiempo estimado      el backend no lo mide; inventarlo aquí sería una
//                        cifra sin medida detrás
//
// QUÉ APARECE:
//
//   1 Definir · 2 Comprobar · 3 Guardar · 4 Ejecutar · 5 Evidencia · 6 Informe
//
// EL ESTADO VIVE EN EL BACKEND. Al recargar, la corrida se recupera
// preguntando —no restaurando algo que la pestaña recordaba—, porque la corrida
// es durable y sobrevive al cierre de la aplicación.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { TableVirtuoso, type TableComponents } from "react-virtuoso";
import {
  AlertTriangle, ArrowLeft, CheckCircle2, Download, FileArchive, FileSpreadsheet,
  FileText, Loader2, Play, RefreshCw, Save, Search, XCircle,
} from "lucide-react";
import { iframePdfPareceVacio, soportaVisorPdfEmbebido } from "../../../lib/pdfPreviewSupport";

import {
  CONTROL_ROLE_KEYS, CohortError, ROW_STATUS_KEYS, RUN_STATUS_KEYS,
  SORT_BY_OBSERVED_AFFINITY, cancelRun, createCohort, dossierPackage, dossierPreview,
  getCohort, getEvidence, getLatestRun, getRun, isRunActive, listCohorts, openRun, preflightCohort,
  resumeRun,
  type CohortListItem, type CohortPreflightResult, type CohortRecord, type CohortRun,
  type CohortStudy, type ControlRole, type EvidenceMolecule, type RunEvidence, type RowStatus,
} from "../../../lib/cohorts";
import { BatchRowResult } from "../../../components/evaluation/BatchRowResult";
import { crearConsultaDeResultadosDeLote } from "../../../lib/resultadosDeLote";
import { EstimacionDeCorrida } from "../../../components/evaluation/EstimacionDeCorrida";
import { type Target } from "../../../lib/api";
import { obtenerCatalogo } from "../../../lib/catalogoDeReceptores";
import { saveBlobAs } from "../../../lib/dossier";
import { beginFileDownload, failFileDownload, notifyRunFinished } from "../../../lib/activityNotifications";
import { currentUserId, getUserItem, removeUserItem, setUserItem } from "../../../lib/userStorage";
import { useKeepAliveActive } from "../../../context/KeepAliveContext";
import { InsigniaDelCatalogo } from "@/components/science/InsigniaDelCatalogo";
import { BotonAyuda, DialogoDeAyuda, type TemaDeAyuda } from "../../../components/interfaces/pro/AyudaDelParametro";
import TargetSelectorModal from "../../../components/interfaces/pro/TargetSelectorModal";
import { TRANSLATIONS, useLanguage } from "../../../context/LanguageContext";
import { useAuth } from "../../../lib/auth";
import { registerNativeJobDestinationResolver } from "../../../lib/nativeJobNotifications";
import { formatearAfinidad } from "../../../lib/formatoNumerico";
import { apuntarCursorDelChat } from "@/lib/cursorDelChat";
import type { ProgresoDelChat } from "@/components/ai-host/PilotoAutomatico";

type Paso = "definir" | "comprobar" | "guardar" | "ejecutar" | "evidencia" | "informe";

// Las constantes de modulo no pueden llamar a `t()` —viven fuera de React— asi
// que llevan la CLAVE y la traduce quien las pinta. Es lo que permite que el
// idioma cambie sin recargar: el texto se resuelve en cada render.
const PASOS: readonly { readonly id: Paso; readonly n: number; readonly clave: string }[] = [
  { id: "definir", n: 1, clave: "lo_paso_definir" },
  { id: "comprobar", n: 2, clave: "lo_paso_comprobar" },
  { id: "guardar", n: 3, clave: "lo_paso_guardar" },
  { id: "ejecutar", n: 4, clave: "lo_paso_ejecutar" },
  { id: "evidencia", n: 5, clave: "lo_paso_evidencia" },
  { id: "informe", n: 6, clave: "lo_paso_informe" },
];

const FILTROS: readonly { readonly id: RowStatus | "todas"; readonly clave: string }[] = [
  { id: "todas", clave: "lo_filtro_todas" },
  { id: "completed", clave: "lo_filtro_completadas" },
  { id: "duplicate_reused", clave: "lo_filtro_duplicados" },
  { id: "failed", clave: "lo_filtro_fallidas" },
  { id: "not_evaluated", clave: "lo_filtro_no_evaluadas" },
];

const CAJA = "border border-[var(--border)] bg-[var(--bg-card)]";
function enteroEnRango(valor: number | "", min: number, max: number): valor is number {
  return typeof valor === "number" && Number.isInteger(valor) && valor >= min && valor <= max;
}

const ETIQUETA_TEXTO = "font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--text-dim)]";
const ETIQUETA = `block ${ETIQUETA_TEXTO}`;
const ETIQUETA_FILA = `flex min-h-6 items-center ${ETIQUETA_TEXTO}`;
const INPUT =
  "w-full min-w-0 border border-[var(--text-dim)] bg-[var(--bg)] px-3 py-2.5 text-sm text-[var(--text)] " +
  "outline-none transition-colors placeholder:text-[var(--text-secondary)] hover:border-[var(--accent)] " +
  "focus-visible:border-[var(--accent-strong)] focus-visible:ring-1 focus-visible:ring-[var(--accent-strong)] " +
  "disabled:cursor-not-allowed disabled:opacity-60";
const BOTON =
  "inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 px-4 py-2 text-xs font-bold transition-colors " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] " +
  "disabled:cursor-not-allowed disabled:opacity-40";
const PRIMARIO = `${BOTON} bg-[var(--accent-strong)] text-[var(--bg)] hover:opacity-90 active:opacity-80`;
const SECUNDARIO = `${BOTON} border border-[var(--border-light)] bg-[var(--bg-card)] text-[var(--text)] hover:border-[var(--accent)] active:bg-[var(--bg-secondary)]`;

/**
 * El codigo de la comprobacion previa a su clave de traduccion.
 *
 * Se conserva el codigo del backend tal cual —`lo_msg_ARCHIVO_ILEGIBLE`— para
 * poder cruzarlo de un vistazo con `services/cohort/`. Un codigo que el backend
 * anada y aqui falte cae en `lo_msg_desconocido`, que dice que hay una
 * condicion sin describir en vez de callarla.
 */
/**
 * El rol de control en la lengua de la pantalla, o un guion si la fila no es un control.
 *
 * El índice de fila que la pantalla enseña es el ORDINAL de la molécula en el archivo
 * (1, 2, 3…), el mismo en la comprobación y en la evidencia. El paquete exportado
 * conserva `source_row_index` tal cual lo da el motor, base 0 (QA1-017).
 */
function etiquetaDeControl(rol: ControlRole, t: (clave: string) => string): string {
  const clave = CONTROL_ROLE_KEYS[rol];
  return clave ? t(clave) : "—";
}

function claveDelMensaje(codigo: string): string {
  const clave = `lo_msg_${codigo}`;
  return clave in TRANSLATIONS.es ? clave : "lo_msg_desconocido";
}

/**
 * Texto de un fallo. `t` entra por parametro porque esto vive fuera de React.
 *
 * El mensaje de `CohortError` lo compone el backend y viaja en el idioma en que
 * lo escribio; traducirlo aqui exigiria adivinar su contenido. Lo que si se
 * traduce es el respaldo, que es nuestro.
 */
function mensajeDe(error: unknown, t: (clave: string) => string): string {
  if (error instanceof CohortError) return presentError(error, t);
  return presentError((error as Error), t) || t("lo_operacion_fallida");
}

// Componentes estables para la tabla virtualizada de evidencia: reenvían `ref`
// (requerido por TableVirtuoso para medir filas y cabecera en navegador real),
// conservan la semántica de <table>/<thead>/<tbody>/<tr> y el `data-testid` que
// esperan las pruebas, y no remontan con cada render de la página.
// Por debajo de este umbral renderizamos <table> HTML nativa para conservar
// Ctrl+F del navegador y overflow-x-auto natural; por encima activamos
// TableVirtuoso (revisión 2026-12-24, segunda opinión §2.4).
const UMBRAL_VIRTUALIZACION_TABLA_EVIDENCIA = 100;

type ContextoTablaEvidencia = {
  readonly rowCount: number;
};

const TablaEvidencia = React.forwardRef<
  HTMLTableElement,
  React.ComponentProps<"table"> & { context?: ContextoTablaEvidencia }
>(
  function TablaEvidencia({ className, context, ...props }, ref) {
    return (
      <table
        {...props}
        ref={ref}
        aria-rowcount={context ? context.rowCount + 1 : undefined}
        className={`w-full min-w-[46rem] text-left text-xs tabular-nums ${className ?? ""}`.trim()}
      />
    );
  },
);

const CabeceraTablaEvidencia = React.forwardRef<HTMLTableSectionElement, React.ComponentProps<"thead">>(
  function CabeceraTablaEvidencia({ className, ...props }, ref) {
    return (
      <thead
        {...props}
        ref={ref}
        className={`bg-[var(--bg-secondary)] font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)] ${className ?? ""}`.trim()}
      />
    );
  },
);

const CuerpoTablaEvidencia = React.forwardRef<HTMLTableSectionElement, React.ComponentProps<"tbody">>(
  function CuerpoTablaEvidencia(props, ref) {
    return <tbody {...props} ref={ref} data-testid="tabla-evidencia" />;
  },
);

const COMPONENTES_TABLA_EVIDENCIA: TableComponents<EvidenceMolecule, ContextoTablaEvidencia> = {
  Table: TablaEvidencia,
  TableHead: CabeceraTablaEvidencia,
  TableBody: CuerpoTablaEvidencia,
  TableRow: ({ item: _item, context: _context, ...props }) => {
    void _item;
    void _context;
    return (
      <tr
        {...props}
        className="border-t border-[var(--border)] hover:bg-[var(--bg-secondary)]"
      />
    );
  },
};


export default function CohortesPage() {
  const { user, isLoading } = useAuth();
  if (isLoading) return null;
  // KeepAlive conserva la pestaña, pero cada identidad tiene su propio espacio.
  return <CohortesWorkspace key={user?.user_id ?? "sin-sesion"} ownerId={user?.user_id ?? null} />;
}

function CohortesWorkspace({ ownerId }: { ownerId: string | null }) {
  // Toda la pantalla pasa por `t()`: es la superficie con mas texto de la
  // aplicacion y la que peor tolera una traduccion a medias, porque aqui se
  // declara lo que una corrida NO midio.
  const { t, locale } = useLanguage();
  const activa = useKeepAliveActive();
  const montado = useRef(true);
  const identidadVigente = useCallback(() => montado.current && currentUserId() === ownerId, [ownerId]);

  // ── Definición ────────────────────────────────────────────────────
  const [nombre, setNombre] = useState("");
  const [archivo, setArchivo] = useState<File | null>(null);
  const [pdbId, setPdbId] = useState("");
  const [cadena, setCadena] = useState("");
  const [exhaustividad, setExhaustividad] = useState<number | "">(8);
  // 9 poses, como Evaluación: una molécula evaluada en las dos pantallas con los valores por
  // defecto debe usar el mismo protocolo (decisión del propietario, 2026-10-04; QA1 menor).
  const [poses, setPoses] = useState<number | "">(9);
  const [semilla, setSemilla] = useState<string>("42");
  // Como Evaluación: por defecto se acopla el tautómero escrito (decisión del propietario, 2026-10-10).
  const [tautomero, setTautomero] = useState<"entrada" | "canonico">("entrada");
  const [workers, setWorkers] = useState<number | "">(2);
  const [targets, setTargets] = useState<Target[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(true);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [showTargetModal, setShowTargetModal] = useState(false);
  const [ayuda, setAyuda] = useState<{ tema: TemaDeAyuda; origen: HTMLElement } | null>(null);

  // ── Flujo ─────────────────────────────────────────────────────────
  const [paso, setPaso] = useState<Paso>("definir");
  const [preflight, setPreflight] = useState<CohortPreflightResult | null>(null);
  const [cohorte, setCohorte] = useState<CohortRecord | null>(null);
  const [corrida, setCorrida] = useState<CohortRun | null>(null);
  const [evidencia, setEvidencia] = useState<RunEvidence | null>(null);
  const consultarResultado = useMemo(() => evidencia ? crearConsultaDeResultadosDeLote() : undefined, [evidencia]);
  const [guardadas, setGuardadas] = useState<CohortListItem[]>([]);
  const eleccionCohorte = useRef(0);
  const [filtro, setFiltro] = useState<RowStatus | "todas">("todas");

  const [ocupado, setOcupado] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [pollNonce, setPollNonce] = useState(0);
  const pollEpoch = useRef(0);
  const pollTimer = useRef<number | null>(null);

  // ── Piloto automático desde MolChat ───────────────────────────────
  const nombreInputRef = useRef<HTMLInputElement | null>(null);
  const archivoBoxRef = useRef<HTMLSpanElement | null>(null);
  const pdbInputRef = useRef<HTMLInputElement | null>(null);
  const botonComprobarRef = useRef<HTMLButtonElement | null>(null);
  const botonGuardarRef = useRef<HTMLButtonElement | null>(null);
  const botonLanzarRef = useRef<HTMLButtonElement | null>(null);
  const targetsRef = useRef<Target[]>([]);
  targetsRef.current = targets;
  const molchatBusyRef = useRef(false);
  const molchatRunRef = useRef<{
    runId: string;
    pdbId: string;
    title: string;
    molecules: Array<{ name: string; smiles: string }>;
  } | null>(null);

  // ── Informe ───────────────────────────────────────────────────────
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [pdfNombre, setPdfNombre] = useState<string | null>(null);
  const [pdfFallback, setPdfFallback] = useState<boolean>(() => !soportaVisorPdfEmbebido());
  const pdfIframeRef = useRef<HTMLIFrameElement | null>(null);
  const objectUrl = useRef<string | null>(null);
  useEffect(() => {
    const el = pdfIframeRef.current;
    if (!el || pdfFallback) return;
    const onErr = () => setPdfFallback(true);
    el.addEventListener("error", onErr);
    return () => el.removeEventListener("error", onErr);
  }, [pdfUrl, pdfFallback]);
  const [zipGuardado, setZipGuardado] = useState<string | null>(null);
  const [informePedido, setInformePedido] = useState<{ runId: string; revision: number } | null>(null);

  const publicarPdf = useCallback((url: string | null) => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = url;
    setPdfUrl(url);
    setPdfFallback(!soportaVisorPdfEmbebido());
  }, []);

  useEffect(() => {
    if (!informePedido || informePedido.runId !== corrida?.id) return;
    const controller = new AbortController();
    let vigente = true;
    publicarPdf(null);
    setPdfBlob(null);
    setZipGuardado(null);
    setError(null);
    setOcupado("informe");
    dossierPreview(informePedido.runId, controller.signal).then(({ blob, filename }) => {
      if (!vigente) return;
      publicarPdf(URL.createObjectURL(blob));
      setPdfBlob(blob);
      setPdfNombre(filename);
    }).catch(fallo => {
      if (vigente) setError(mensajeDe(fallo, t));
    }).finally(() => {
      if (vigente) setOcupado(null);
    });
    return () => { vigente = false; controller.abort(); };
  }, [informePedido, corrida?.id, locale, publicarPdf, t]);

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = null;
    };
  }, []);

  const emitirProgresoBatch = useCallback((progreso: ProgresoDelChat | null) => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent<ProgresoDelChat | null>("molchat-batch-progress", { detail: progreso }));
  }, []);

  const pasosBatch = useCallback(
    (activoIdx: number, todosHechos = false): ProgresoDelChat["steps"] => {
      const etiquetas = [
        t("molchat_piloto_batch_paso_definir"),
        t("molchat_piloto_batch_paso_comprobar"),
        t("molchat_piloto_batch_paso_guardar"),
        t("molchat_piloto_batch_paso_ejecutar"),
      ];
      return etiquetas.map((label, idx) => ({
        label,
        state: todosHechos
          ? "done"
          : idx < activoIdx
            ? "done"
            : idx === activoIdx
              ? "running"
              : "pending",
      }));
    },
    [t],
  );

  useEffect(() => {
    const activo = molchatRunRef.current;
    if (!activo) return;
    if (!corrida || corrida.id !== activo.runId) {
      molchatRunRef.current = null;
      emitirProgresoBatch(null);
      return;
    }
    if (!isRunActive(corrida.status)) {
      molchatRunRef.current = null;
      emitirProgresoBatch(null);
      return;
    }
    const p = corrida.progress;
    const hechas = p.completed_rows + p.duplicate_reused_rows + p.failed_rows + p.not_evaluated_rows;
    const total = p.eligible_rows || activo.molecules.length;
    emitirProgresoBatch({
      title: activo.title,
      phase: "rendering",
      now: t("molchat_piloto_batch_corriendo", { hechas, total }),
      steps: pasosBatch(3, false),
      molecules: activo.molecules.slice(0, 12).map((m, idx) => ({
        name: m.name,
        state: idx < hechas ? "done" : idx === hechas ? "running" : "pending",
        vina: null,
        meets: false,
      })),
    });
  }, [corrida, emitirProgresoBatch, pasosBatch, t]);

  const limpiarVistasDeCorrida = useCallback(() => {
    setEvidencia(null);
    setFiltro("todas");
    setInformePedido(null);
    publicarPdf(null);
    setPdfBlob(null);
    setPdfNombre(null);
    setZipGuardado(null);
  }, [publicarPdf]);

  const exhaustividadValida = enteroEnRango(exhaustividad, 1, 128);
  const posesValidas = enteroEnRango(poses, 1, 20);
  const workersValidos = enteroEnRango(workers, 1, 4);
  const semillaValida = enteroEnRango(semilla.trim() ? Number(semilla) : 42, 1, 2147483647);
  const estudio: CohortStudy | null = useMemo(() => {
    const seed = semilla.trim() ? Number(semilla) : 42;
    if (!nombre.trim() || !pdbId.trim() || !semillaValida || !exhaustividadValida || !posesValidas) return null;
    return {
      schema_version: 1,
      name: nombre.trim(),
      receptor: { pdb_id: pdbId.trim().toUpperCase(), ...(cadena.trim() ? { chain: cadena.trim().toUpperCase() } : {}) },
      config: {
        docking_engine: "vina",
        exhaustiveness: exhaustividad,
        num_poses: poses,
        seed,
        tautomero,
      },
    };
  }, [nombre, pdbId, cadena, exhaustividad, poses, semilla, tautomero, semillaValida, exhaustividadValida, posesValidas]);

  const bloqueada = Boolean(preflight && preflight.decision === "blocked");
  const motorGuardado = cohorte?.preflight.normalized_study.config.docking_engine;
  const motorNoDisponible = motorGuardado !== undefined && motorGuardado !== "vina";

  // Batch comparte el catálogo canónico con {t("evaluation")}. El campo manual sigue
  // disponible porque no poder listar el catálogo no invalida un PDB conocido.
  const invalidarDefinicion = useCallback(() => {
    eleccionCohorte.current += 1;
    pollEpoch.current += 1;
    setPreflight(null);
    setCohorte(null);
    setCorrida(null);
    limpiarVistasDeCorrida();
    setError(null);
    setOcupado(actual => actual === "informe" ? null : actual);
    removeUserItem("moldesign_cohort_run", ownerId);
    setPaso("definir");
  }, [limpiarVistasDeCorrida, ownerId]);

  const cargaCatalogo = useRef(0);
  const cargarTargets = useCallback(async () => {
    const id = ++cargaCatalogo.current;
    setLoadingTargets(true);
    setTargetsError(null);
    const vigente = () => id === cargaCatalogo.current && identidadVigente();
    try {
      const receptores = await obtenerCatalogo();
      if (vigente()) setTargets([...receptores]);
    } catch (fallo) {
      if (vigente()) setTargetsError(t("lo_catalogo_no_cargado", { detalle: mensajeDe(fallo, t) }));
    } finally {
      if (vigente()) setLoadingTargets(false);
    }
  }, [identidadVigente, t]);

  useEffect(() => {
    if (activa) void cargarTargets();
  }, [activa, cargarTargets]);

  const seleccionarTarget = useCallback((targetId: string) => {
    if (cohorte) {
      setShowTargetModal(false);
      return;
    }
    const normalizado = targetId.trim().toUpperCase();
    const elegido = targets.find((item) =>
      item.pdb_id.toUpperCase() === normalizado || item.id?.toUpperCase() === normalizado
    );
    const siguientePdbId = (elegido?.pdb_id ?? normalizado).toUpperCase();
    const siguienteCadena = elegido?.chain?.trim().toUpperCase() ?? "";
    if (siguientePdbId !== pdbId || siguienteCadena !== cadena) {
      invalidarDefinicion();
      setPdbId(siguientePdbId);
      setCadena(siguienteCadena);
    }
    setShowTargetModal(false);
  }, [cohorte, targets, pdbId, cadena, invalidarDefinicion]);

  const restaurarDefinicion = useCallback((registro: CohortRecord) => {
    const estudioGuardado = registro.preflight.normalized_study;
    setCohorte(registro);
    setPreflight(registro.preflight);
    setNombre(registro.name);
    setArchivo(null);
    setPdbId(estudioGuardado.receptor.pdb_id);
    setCadena(estudioGuardado.receptor.chain ?? "");
    setExhaustividad(estudioGuardado.config.exhaustiveness);
    setPoses(estudioGuardado.config.num_poses);
    setSemilla(estudioGuardado.config.seed == null ? "" : String(estudioGuardado.config.seed));
    // Una cohorte congelada sin el campo acopló el canónico de RDKit.
    setTautomero(estudioGuardado.config.tautomero === "entrada" ? "entrada" : "canonico");
  }, []);

  const nativeBatchState = useRef({ ownerId, corrida, ocupado });
  nativeBatchState.current = { ownerId, corrida, ocupado };
  const [nativeBatchSelection, setNativeBatchSelection] = useState<{ ownerId: string; jobId: string } | null>(null);
  const nativeBatchAck = useRef<((opened: boolean) => void) | null>(null);
  useEffect(() => {
    if (nativeBatchSelection && corrida?.id === nativeBatchSelection.jobId && identidadVigente() && ownerId === nativeBatchSelection.ownerId) {
      nativeBatchAck.current?.(true); nativeBatchAck.current = null;
    }
  }, [nativeBatchSelection, corrida?.id, identidadVigente, ownerId]);
  useEffect(() => {
    const unregister = registerNativeJobDestinationResolver("batch", async destination => {
      const current = nativeBatchState.current;
      if (!identidadVigente() || !current.ownerId || destination.ownerId !== current.ownerId || !destination.jobId || current.ocupado
        || (current.corrida && isRunActive(current.corrida.status) && current.corrida.id !== destination.jobId)) return false;
      const choice = ++eleccionCohorte.current;
      try {
        const requested = await getRun(destination.jobId);
        if (!identidadVigente() || requested.id !== destination.jobId || choice !== eleccionCohorte.current
          || nativeBatchState.current.ownerId !== destination.ownerId) return false;
        const cohort = await getCohort(requested.cohort_id);
        if (!identidadVigente() || cohort.id !== requested.cohort_id || choice !== eleccionCohorte.current
          || nativeBatchState.current.ownerId !== destination.ownerId || nativeBatchState.current.ocupado
          || (nativeBatchState.current.corrida && isRunActive(nativeBatchState.current.corrida.status)
            && nativeBatchState.current.corrida.id !== destination.jobId)) return false;
        return new Promise<boolean>(resolve => {
          nativeBatchAck.current?.(false);
          const timer = setTimeout(() => { if (nativeBatchAck.current === done) { nativeBatchAck.current = null; resolve(false); } }, 10000);
          const done = (opened: boolean) => { clearTimeout(timer); resolve(opened); };
          nativeBatchAck.current = done;
          restaurarDefinicion(cohort);
          limpiarVistasDeCorrida();
          setCorrida(requested);
          setUserItem("moldesign_cohort_run", requested.id, ownerId);
          setPaso("ejecutar");
          setNativeBatchSelection({ ownerId: destination.ownerId, jobId: requested.id });
        });
      } catch { return false; }
    });
    return () => { unregister(); eleccionCohorte.current += 1; nativeBatchAck.current?.(false); nativeBatchAck.current = null; };
  }, [ownerId, identidadVigente, restaurarDefinicion, limpiarVistasDeCorrida]);

  // ── Lista lateral ─────────────────────────────────────────────────
  const cargaLista = useRef(0);
  const refrescarLista = useCallback(async (signal?: AbortSignal) => {
    if (!identidadVigente()) return;
    const id = ++cargaLista.current;
    try {
      const lista = await listCohorts(signal);
      if (!signal?.aborted && id === cargaLista.current && identidadVigente()) setGuardadas(lista);
    } catch {
      // Un fallo del listado no puede tapar el trabajo de la cuenta.
    }
  }, [identidadVigente]);

  // ── Piloto automático de MolChat en Batch (Definir → Comprobar → Guardar → Ejecutar) ──
  useEffect(() => {
    const pausa = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    const resaltarControl = async (el: HTMLElement | null, pulsa: boolean, esperaMs: number) => {
      if (!el) {
        await pausa(esperaMs);
        return;
      }
      el.scrollIntoView?.({ block: "center", behavior: "smooth" });
      apuntarCursorDelChat(el, pulsa);
      const prevOutline = el.style.outline;
      if (pulsa) el.style.outline = "3px solid var(--color-accent-400, #a78bfa)";
      await pausa(esperaMs);
      if (pulsa && el.isConnected) el.style.outline = prevOutline;
    };

    const alRunCohort = (event: Event) => {
      const detalle = (event as CustomEvent<{
        targetPdbId: string;
        name: string;
        molecules: Array<{ name: string; smiles: string }>;
        owner: string;
        requestId: string;
        deadline: number;
        handled: boolean;
        respond: (result: Record<string, unknown>) => void;
      }>).detail;
      if (!detalle || detalle.handled) return;
      if (!identidadVigente() || !ownerId || detalle.owner !== ownerId) return;
      if (Date.now() >= detalle.deadline) {
        detalle.handled = true;
        detalle.respond({ status: "failed", reason: t("molchat_motivo_plazo_vencido") });
        return;
      }
      detalle.handled = true;
      const current = nativeBatchState.current;
      if (
        molchatBusyRef.current ||
        current.ocupado ||
        (current.corrida && isRunActive(current.corrida.status))
      ) {
        detalle.respond({ status: "busy", reason: t("molchat_motivo_batch_ocupado") });
        return;
      }

      molchatBusyRef.current = true;
      const revision = ++eleccionCohorte.current;
      const vigente = () => revision === eleccionCohorte.current && identidadVigente();

      void (async () => {
        try {
          const pdbNorm = detalle.targetPdbId.trim().toUpperCase();
          let listaReceptores = targetsRef.current;
          if (!listaReceptores.some((item) => item.pdb_id.toUpperCase() === pdbNorm || item.id?.toUpperCase() === pdbNorm)) {
            try {
              listaReceptores = [...(await obtenerCatalogo())];
            } catch { /* sin catálogo: se usa el PDB tal cual */ }
          }
          const elegido = listaReceptores.find(
            (item) => item.pdb_id.toUpperCase() === pdbNorm || item.id?.toUpperCase() === pdbNorm,
          );
          const pdbFinal = (elegido?.pdb_id ?? pdbNorm).toUpperCase();
          const cadenaFinal = elegido?.chain?.trim().toUpperCase() ?? "";
          const tituloPiloto = t("molchat_piloto_batch_titulo", { pdbId: pdbFinal });
          const previewMolecules = detalle.molecules.slice(0, 12).map((m) => ({
            name: m.name,
            state: "pending" as const,
            vina: null,
            meets: false,
          }));
          const smiLines =
            detalle.molecules
              .map((m) => `${m.smiles}\t${m.name.replace(/[\r\n\t]+/g, " ").trim()}`)
              .join("\n") + "\n";
          const archivoGenerado = new File([smiLines], "molchat_batch.smi", { type: "text/plain" });

          // Reiniciar cualquier cohorte previa y volver al paso 1 (Definir).
          setPreflight(null);
          setCohorte(null);
          setCorrida(null);
          limpiarVistasDeCorrida();
          setError(null);
          removeUserItem("moldesign_cohort_run", ownerId);
          setPaso("definir");
          emitirProgresoBatch({
            title: tituloPiloto,
            phase: "running",
            now: t("molchat_piloto_batch_definir", { n: detalle.molecules.length, pdbId: pdbFinal }),
            steps: pasosBatch(0),
            molecules: previewMolecules,
          });
          await pausa(120);
          if (!vigente()) return;

          await resaltarControl(nombreInputRef.current, false, 350);
          if (!vigente()) return;
          setNombre(detalle.name);

          await resaltarControl(archivoBoxRef.current, false, 350);
          if (!vigente()) return;
          setArchivo(archivoGenerado);

          await resaltarControl(pdbInputRef.current, false, 350);
          if (!vigente()) return;
          setPdbId(pdbFinal);
          setCadena(cadenaFinal);
          setExhaustividad(8);
          setPoses(9);
          setSemilla("42");
          setTautomero("entrada");

          const estudioLocal: CohortStudy = {
            schema_version: 1,
            name: detalle.name.trim(),
            receptor: { pdb_id: pdbFinal, ...(cadenaFinal ? { chain: cadenaFinal } : {}) },
            config: {
              docking_engine: "vina",
              exhaustiveness: 8,
              num_poses: 9,
              seed: 42,
              tautomero: "entrada",
            },
          };

          // Paso 2 · Comprobar
          emitirProgresoBatch({
            title: tituloPiloto,
            phase: "running",
            now: t("molchat_piloto_batch_comprobar"),
            steps: pasosBatch(1),
            molecules: previewMolecules,
          });
          await pausa(100);
          if (!vigente()) return;
          await resaltarControl(botonComprobarRef.current, true, 550);
          if (!vigente()) return;
          setOcupado("comprobar");
          const resultado = await preflightCohort(archivoGenerado, estudioLocal);
          if (!vigente()) return;
          setPreflight(resultado);
          setPaso("comprobar");
          setOcupado(null);

          if (resultado.decision !== "ready") {
            emitirProgresoBatch(null);
            detalle.respond({ status: "blocked", reason: t("molchat_motivo_batch_bloqueada") });
            return;
          }

          // Paso 3 · Guardar
          emitirProgresoBatch({
            title: tituloPiloto,
            phase: "running",
            now: t("molchat_piloto_batch_guardar"),
            steps: pasosBatch(2),
            molecules: previewMolecules,
          });
          await pausa(250);
          if (!vigente()) return;
          await resaltarControl(botonGuardarRef.current, true, 550);
          if (!vigente()) return;
          setOcupado("guardar");
          const registro = await createCohort(archivoGenerado, estudioLocal, resultado.cohort_fingerprint);
          if (!vigente()) return;
          setCohorte(registro);
          setPaso("guardar");
          setOcupado(null);
          void refrescarLista();

          // Paso 4 · Ejecutar
          emitirProgresoBatch({
            title: tituloPiloto,
            phase: "running",
            now: t("molchat_piloto_batch_lanzar"),
            steps: pasosBatch(3),
            molecules: previewMolecules,
          });
          await pausa(250);
          if (!vigente()) return;
          await resaltarControl(botonLanzarRef.current, true, 550);
          if (!vigente()) return;
          setOcupado("ejecutar");
          const workersFinal = 2;
          const aceptada = await openRun(registro.id, workersFinal);
          if (!vigente()) return;
          setUserItem("moldesign_cohort_run", aceptada.run_id, ownerId);
          const iniciada = await getRun(aceptada.run_id);
          if (!vigente()) return;
          limpiarVistasDeCorrida();
          molchatRunRef.current = {
            runId: iniciada.id,
            pdbId: pdbFinal,
            title: tituloPiloto,
            molecules: detalle.molecules,
          };
          setCorrida(iniciada);
          setPaso("ejecutar");
          setOcupado(null);

          // Una vez lanzada la corrida, devolvemos el control libre al usuario y dejamos el marco morado en Batch.
          const total = iniciada.progress.eligible_rows || detalle.molecules.length;
          emitirProgresoBatch({
            title: tituloPiloto,
            phase: "rendering",
            now: t("molchat_piloto_batch_corriendo", { hechas: 0, total }),
            steps: pasosBatch(3),
            molecules: previewMolecules,
          });
          detalle.respond({ status: "started", run_id: iniciada.id, cohort_id: registro.id });
        } catch (fallo) {
          if (vigente()) {
            const msg = mensajeDe(fallo, t);
            setError(msg);
            setOcupado(null);
            emitirProgresoBatch(null);
            detalle.respond({ status: "failed", reason: msg.slice(0, 300) });
          } else {
            emitirProgresoBatch(null);
            detalle.respond({ status: "cancelled" });
          }
        } finally {
          molchatBusyRef.current = false;
        }
      })();
    };

    window.addEventListener("molchat-run-cohort", alRunCohort);
    return () => window.removeEventListener("molchat-run-cohort", alRunCohort);
  }, [ownerId, identidadVigente, limpiarVistasDeCorrida, emitirProgresoBatch, pasosBatch, refrescarLista, t]);

  useEffect(() => {
    if (!activa) return;
    const controller = new AbortController();
    void refrescarLista(controller.signal);
    return () => controller.abort();
  }, [activa, refrescarLista]);

  // ── Recuperación al recargar ──────────────────────────────────────
  // La corrida es durable: si esta pestaña recuerda un `run_id`, se le
  // pregunta al backend por su estado real. No se restaura desde localStorage
  // nada que el backend pueda contradecir.
  useEffect(() => {
    if (!ownerId) return;
    const guardado = getUserItem("moldesign_cohort_run", ownerId);
    if (!guardado || corrida) return;
    let vivo = true;
    const eleccionAlMontar = eleccionCohorte.current;
    (async () => {
      try {
        const recuperada = await getRun(guardado);
        if (!vivo || eleccionAlMontar !== eleccionCohorte.current || !identidadVigente()) return;
        const suya = await getCohort(recuperada.cohort_id);
        if (!vivo || eleccionAlMontar !== eleccionCohorte.current || !identidadVigente()) return;
        restaurarDefinicion(suya);
        setCorrida(recuperada);
        setPaso("ejecutar");
      } catch {
        if (vivo && eleccionAlMontar === eleccionCohorte.current && identidadVigente()) removeUserItem("moldesign_cohort_run", ownerId);
      }
    })();
    return () => {
      vivo = false;
    };
    // Sólo al montar: recuperar es una operación de arranque.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restaurarDefinicion, ownerId, identidadVigente]);

  // ── Sondeo del progreso ───────────────────────────────────────────
  useEffect(() => {
    pollEpoch.current += 1;
    const epoch = pollEpoch.current;
    if (pollTimer.current !== null) window.clearTimeout(pollTimer.current);
    pollTimer.current = null;
    setPollError(null);
    if (!corrida || !isRunActive(corrida.status)) return;
    const ownerAtPoll = nativeBatchState.current.ownerId;
    const vigente = () => pollEpoch.current === epoch && identidadVigente();
    let failures = 0;
    // Ocultos en otra pestaña el sondeo sigue para poder notificar el fin, pero
    // como mínimo cada 10 s en vez de cada 2,5 s.
    const intervaloBase = activa ? 2500 : 10_000;
    const schedule = (delay: number) => {
      if (!vigente()) return;
      pollTimer.current = window.setTimeout(() => void poll(), delay);
    };
    const poll = async () => {
      if (!vigente()) return;
      try {
        const next = await getRun(corrida.id);
        if (!vigente()) return;
        failures = 0;
        setPollError(null);
        if (!isRunActive(next.status) && next.status !== "cancelled" && next.status !== "interrupted") {
          notifyRunFinished({
            source: "batch",
            runId: next.id,
            jobId: next.id, ownerId: ownerAtPoll ?? undefined,
            successful: next.status === "completed" || next.status === "completed_with_exceptions",
            withExceptions: next.status === "completed_with_exceptions",
          });
        }
        setCorrida(next);
        if (isRunActive(next.status)) schedule(intervaloBase);
      } catch {
        if (!vigente()) return;
        failures += 1;
        if (failures >= 5) {
          setPollError(t("lo_seguimiento_interrumpido"));
          return;
        }
        schedule(Math.max(intervaloBase, Math.min(15000, 2500 * 2 ** (failures - 1))));
      }
    };
    void poll();
    return () => {
      pollEpoch.current += 1;
      if (pollTimer.current !== null) window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    };
  }, [corrida?.id, corrida?.status, pollNonce, t, identidadVigente, activa]);

  // ── Acciones ──────────────────────────────────────────────────────
  async function ejecutar<T>(clave: string, accion: (vigente: () => boolean) => Promise<T>): Promise<T | null> {
    if (ocupado || !identidadVigente()) return null;
    const revision = eleccionCohorte.current;
    const vigente = () => revision === eleccionCohorte.current && identidadVigente();
    setOcupado(clave);
    setError(null);
    try {
      return await accion(vigente);
    } catch (fallo) {
      if (vigente()) setError(mensajeDe(fallo, t));
      return null;
    } finally {
      setOcupado(null);
    }
  }

  const comprobar = () =>
    ejecutar("comprobar", async (vigente) => {
      if (!archivo || !estudio) return null;
      const resultado = await preflightCohort(archivo, estudio);
      if (!vigente()) return null;
      setPreflight(resultado);
      setCohorte(null);
      setCorrida(null);
      limpiarVistasDeCorrida();
      setPaso("comprobar");
      return resultado;
    });

  const seleccionarArchivo = (siguiente: File | null) => {
    if (cohorte) return;
    // Cancelar el diálogo nativo conserva la selección. Un cambio real invalida la comprobación.
    if (siguiente === archivo) return;
    setArchivo(siguiente);
    invalidarDefinicion();
  };

  const guardar = () =>
    ejecutar("guardar", async (vigente) => {
      if (!archivo || !estudio || !preflight) return null;
      // Una cohorte bloqueada no es una entrada ejecutable: no se guarda.
      if (preflight.decision !== "ready") return null;
      const registro = await createCohort(archivo, estudio, preflight.cohort_fingerprint);
      if (vigente()) {
        setCohorte(registro);
        setPaso("guardar");
      }
      await refrescarLista();
      return registro;
    });

  const lanzar = () =>
    ejecutar("ejecutar", async (vigente) => {
      if (!cohorte || motorNoDisponible || !workersValidos) return null;
      const aceptada = await openRun(cohorte.id, workers);
      if (!vigente()) return null;
      setUserItem("moldesign_cohort_run", aceptada.run_id, ownerId);
      const iniciada = await getRun(aceptada.run_id);
      if (!vigente()) return null;
      limpiarVistasDeCorrida();
      setCorrida(iniciada);
      setPaso("ejecutar");
      return aceptada;
    });

  const cancelar = () =>
    ejecutar("cancelar", async (vigente) => {
      if (!corrida) return null;
      const next = await cancelRun(corrida.id);
      if (!vigente()) return null;
      setCorrida(next);
      if (next.status === "cancelled") notifyRunFinished({ source: "batch", runId: next.id, jobId: next.id,
        ownerId: ownerId ?? undefined, successful: false, outcome: "cancelled" });
      return true;
    });

  const reanudar = () =>
    ejecutar("reanudar", async (vigente) => {
      if (!corrida || motorNoDisponible || !workersValidos) return null;
      await resumeRun(corrida.id, workers);
      if (!vigente()) return null;
      limpiarVistasDeCorrida();
      setPaso("ejecutar");
      const reanudada = await getRun(corrida.id);
      if (!vigente()) return null;
      setCorrida(reanudada);
      return true;
    });

  const verEvidencia = () =>
    ejecutar("evidencia", async (vigente) => {
      if (!corrida) return null;
      const resumen = await getEvidence(corrida.id, SORT_BY_OBSERVED_AFFINITY);
      if (!vigente()) return null;
      setEvidencia(resumen);
      setPaso("evidencia");
      return resumen;
    });

  const verInforme = () => {
    if (!corrida || ocupado) return;
    if (informePedido?.runId === corrida.id && pdfUrl) {
      setPaso("informe");
      return;
    }
    setInformePedido(anterior => ({ runId: corrida.id, revision: (anterior?.revision ?? 0) + 1 }));
    setPaso("informe");
  };

  const descargarPdf = () => {
    if (!pdfBlob) return;
    saveBlobAs(pdfBlob, pdfNombre ?? t("lo_frontend_003"), "batch");
  };

  const exportarZip = () =>
    ejecutar("zip", async () => {
      if (!corrida) return null;
      const proposedName = t("lo_frontend_004", { v0: corrida.id });
      const activityId = beginFileDownload(proposedName, "batch");
      try {
        const { blob, filename } = await dossierPackage(corrida.id);
        if (!identidadVigente()) {
          failFileDownload(activityId, proposedName, "batch");
          return null;
        }
        const nombreZip = filename ?? proposedName;
        saveBlobAs(blob, nombreZip, "batch", activityId);
        setZipGuardado(nombreZip);
        return true;
      } catch (failure) {
        failFileDownload(activityId, proposedName, "batch");
        throw failure;
      }
    });

  const abrirGuardada = (item: CohortListItem) => {
    if (ocupado || !identidadVigente()) return;
    eleccionCohorte.current += 1;
    return ejecutar("abrir", async (vigente) => {
      const registro = await getCohort(item.id);
      if (!vigente()) return null;
      restaurarDefinicion(registro);
      setCorrida(null);
      limpiarVistasDeCorrida();
      removeUserItem("moldesign_cohort_run", ownerId);
      setPaso("guardar");
      try {
        const ultima = await getLatestRun(registro.id);
        if (!vigente()) return null;
        setCorrida(ultima);
        setUserItem("moldesign_cohort_run", ultima.id, ownerId);
        setPaso("ejecutar");
      } catch (fallo) {
        if (!(fallo instanceof CohortError) || fallo.status !== 404) throw fallo;
      }
      return registro;
    });
  };

  // ── Navegación por pasos ──────────────────────────────────────────
  const puedeIrAPaso = useCallback((id: Paso): boolean => {
    switch (id) {
      case "definir":
        return true;
      case "comprobar":
        return preflight !== null;
      case "guardar":
        return cohorte !== null;
      case "ejecutar":
        return corrida !== null;
      case "evidencia":
        return evidencia !== null || (corrida !== null && !isRunActive(corrida.status));
      case "informe":
        return corrida !== null && !isRunActive(corrida.status);
    }
  }, [preflight, cohorte, corrida, evidencia]);

  const pasoDeshabilitado = (id: Paso): boolean => {
    if (!puedeIrAPaso(id)) return true;
    if (id === "evidencia" && !evidencia && Boolean(ocupado)) return true;
    if (id === "informe" && !(informePedido?.runId === corrida?.id && (pdfUrl || ocupado === "informe")) && Boolean(ocupado)) return true;
    return false;
  };

  const irAPaso = (id: Paso) => {
    if (pasoDeshabilitado(id)) return;
    if (id === "evidencia") {
      if (evidencia) {
        setPaso("evidencia");
      } else {
        void verEvidencia();
      }
      return;
    }
    if (id === "informe") {
      if (informePedido?.runId === corrida?.id && (pdfUrl || ocupado === "informe")) {
        setPaso("informe");
      } else {
        verInforme();
      }
      return;
    }
    setPaso(id);
  };

  const pasoRetorno = useMemo(() => {
    if (!cohorte) return null;
    if (informePedido?.runId === corrida?.id && pdfUrl) return PASOS[5];
    if (evidencia) return PASOS[4];
    if (corrida) return PASOS[3];
    return PASOS[2];
  }, [cohorte, corrida, evidencia, informePedido, pdfUrl]);

  // ── Render ────────────────────────────────────────────────────────
  const resumen = preflight?.summary;
  const estudioGuardado = cohorte?.preflight.normalized_study ?? null;
  // QA1-015: la comprobación devolvía qué filas fallan y por qué, y la pantalla sólo enseñaba el
  // recuento («Inválidas 1»). En una cohorte de hasta 500 moléculas eso no deja corregir nada.
  const filasRechazadas = (preflight?.rows ?? []).filter((fila) => fila.eligibility !== "eligible");
  // Cuántos ligandos se van a acoplar DE VERDAD: los elegibles, no las filas
  // del archivo. Estimar sobre el total prometería tiempo por moléculas que la
  // comprobación previa ya descartó.
  const ligandosDeLaCohorte = cohorte?.preflight.summary.eligible_rows ?? resumen?.eligible_rows ?? 0;
  const filas = useMemo<readonly EvidenceMolecule[]>(
    () => evidencia?.molecules ?? [],
    [evidencia],
  );
  const filasVisibles = useMemo<readonly EvidenceMolecule[]>(
    () => (filtro === "todas" ? filas : filas.filter((m) => m.status === filtro)),
    [filas, filtro],
  );

  return (
    <div className="min-h-[calc(100dvh-56px)] bg-[var(--bg)] text-[var(--text)]">
      <div className="mx-auto max-w-[1500px] px-4 pb-16 pt-8 sm:px-7 lg:px-10">
        {/* ── Cabecera ────────────────────────────────────────────── */}
        <header className="flex flex-wrap items-start justify-between gap-5 border-b border-[var(--border)] pb-7">
          <div className="max-w-3xl min-w-0">
            <p className="mb-3 font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-[var(--accent-strong)]">{t("pg_nav_batch")}</p>
            <h1 className="font-display text-3xl font-bold leading-[1.08] tracking-tight sm:text-4xl lg:text-5xl">{t("lo_titulo_cohortes")}</h1>
            <p className="mt-4 max-w-2xl text-sm leading-7 text-[var(--text-secondary)]">{t("pg_lote_intro")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {!motorNoDisponible && (
              <span className="border border-[var(--border-light)] px-3 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">AutoDock Vina</span>
            )}
            <Link href="/evaluation" className={SECUNDARIO}>
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {t("evaluation")}
            </Link>
          </div>
        </header>

        {/* ── Pasos ───────────────────────────────────────────────── */}
        <nav aria-label={t("lo_aria_pasos")} className="mt-7 grid grid-cols-3 gap-px border border-[var(--border)] bg-[var(--border)] lg:grid-cols-6">
          {PASOS.map((p) => {
            const activo = paso === p.id;
            const deshabilitado = pasoDeshabilitado(p.id);
            const cargandoPaso = (p.id === "evidencia" && ocupado === "evidencia") || (p.id === "informe" && ocupado === "informe");
            return (
              <button
                key={p.id}
                type="button"
                data-testid={`paso-${p.id}`}
                aria-current={activo ? "step" : undefined}
                disabled={deshabilitado}
                onClick={() => irAPaso(p.id)}
                className={`flex min-h-16 flex-col justify-center border-b-2 px-4 py-3 text-left font-mono text-[10px] font-bold uppercase tracking-[0.11em] transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent-strong)] ${
                  activo
                    ? "cursor-default border-[var(--accent-strong)] bg-[var(--bg-secondary)] text-[var(--text)]"
                    : deshabilitado
                      ? "cursor-not-allowed border-transparent bg-[var(--bg-card)] text-[var(--text-dim)] opacity-45"
                      : "cursor-pointer border-transparent bg-[var(--bg-card)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text)]"
                }`}
              >
                <span className={`mb-1 flex items-center gap-1.5 ${deshabilitado && !activo ? "text-[var(--text-dim)]" : "text-[var(--accent-strong)]"}`}>
                  <span>0{p.n}</span>
                  {cargandoPaso && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                </span>
                <span>{t(p.clave)}</span>
              </button>
            );
          })}
        </nav>

        {error && (
          <p role="alert" className="mt-4 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm leading-relaxed text-red-800 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </p>
        )}
        {pollError && corrida && (
          <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
            <span className="min-w-0 flex-1">{pollError}</span>
            <button type="button" className={SECUNDARIO} onClick={() => setPollNonce((value) => value + 1)}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t("c_reintentar_seguimiento")}
            </button>
          </div>
        )}

        <div className="mt-7 grid items-start gap-7 xl:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="min-w-0 space-y-7">
            {/* ── 1 · Definir ───────────────────────────────────── */}
            {paso === "definir" && (
              <section className={`${CAJA} p-5 sm:p-7`} aria-labelledby="def">
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent-strong)]">{t("lo_paso_definir")}</p>
                <h2 id="def" className="mt-2 font-display text-xl font-bold">{t("auto_568830f9f57b")}</h2>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--text-secondary)]">
                  {t("pg_lote_receptor_comun")}
                </p>

                {cohorte && pasoRetorno && (
                  <div
                    role="status"
                    data-testid="aviso-cohorte-congelada"
                    className="mt-5 flex flex-wrap items-center justify-between gap-4 border border-[var(--border-light)] border-l-2 border-l-[var(--accent-strong)] bg-[var(--bg-secondary)] px-4 py-4"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--accent-strong)]">
                        {t("lo_cohorte_bloqueada_titulo")}
                      </p>
                      <p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">
                        {t("lo_cohorte_bloqueada_desc", { nombre: cohorte.name })}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className={PRIMARIO}
                        onClick={() => setPaso(pasoRetorno.id)}
                      >
                        {t("lo_volver_a_paso", { n: `0${pasoRetorno.n}`, paso: t(pasoRetorno.clave) })}
                      </button>
                      <button
                        type="button"
                        className={SECUNDARIO}
                        onClick={invalidarDefinicion}
                      >
                        {t("lo_nueva_cohorte")}
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-6 grid gap-5 border-t border-[var(--border)] pt-6 sm:grid-cols-2">
                  <label className="block">
                    <span className={ETIQUETA}>{t("c_nombre")}</span>
                    <input ref={nombreInputRef} className={`${INPUT} mt-1`} value={nombre} disabled={Boolean(cohorte)}
                      onChange={(e) => { if (cohorte) return; invalidarDefinicion(); setNombre(e.target.value); }}
                      placeholder={t("lo_nombre_ejemplo")} aria-label={t("lo_nombre_cohorte")} />
                  </label>

                  <section className="border-l-2 border-[var(--accent)] bg-[var(--bg-secondary)] p-5 sm:col-span-2" aria-labelledby="guia-archivo">
                    <h3 id="guia-archivo" className="font-display text-base font-bold">{t("lo_prepara_archivo")}</h3>
                    <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-xs leading-6 text-[var(--text-secondary)]">
                      <li>{t("lo_limite_moleculas")}</li>
                      <li>{t("lo_csv_recomendaciones")} <code className="font-mono font-semibold text-zinc-900 dark:text-white">smiles</code>{t("lo_tambien_se_aceptan")} <code className="font-mono">canonical_smiles</code> {t("ca_and")} <code className="font-mono">structure</code>.</li>
                      <li>{t("lo_mismo_receptor")}</li>
                    </ol>
                    <p className="mt-4 font-mono text-[10px] font-bold uppercase tracking-[0.13em] text-[var(--text-dim)]">{t("lo_ejemplo_csv")}</p>
                    <pre className="mt-2 overflow-x-auto border border-[var(--border)] bg-[var(--bg-card)] p-4 font-mono text-xs leading-6 text-[var(--text)]"><code>{`smiles,name,active,control_role
CC(=O)Nc1ccc(O)cc1,paracetamol,1,reference
CC(C)Cc1ccc(cc1)C(C)C(=O)O,ibuprofeno,0,none`}</code></pre>
                    <details className="mt-4 text-xs leading-6 text-[var(--text-secondary)]">
                      <summary className="cursor-pointer font-semibold text-[var(--text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]">{t("lo_ver_formatos")}</summary>
                      <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
                        <p><strong>{t("auto_460799387e92")}</strong> {t("lo_formatos_csv_xlsx")} <code className="font-mono">smiles</code>{t("lo_tambien_se_aceptan")} <code className="font-mono">canonical_smiles</code> {t("lo_o")} <code className="font-mono">structure</code>{t("lo_formatos_opcionales")} <code className="font-mono">name</code>, <code className="font-mono">{t("lo_campo_active")}</code> {t("ca_and")} <code className="font-mono">control_role</code>{t("lo_formatos_xlsx_hoja")}</p>
                        <p><strong>{t("auto_e3d883a02cc8")}</strong> {t("lo_formatos_smi")} <code className="font-mono">{t("lo_ejemplo_smi_columnas")}</code>{t("lo_formatos_smi_separador")} <code className="font-mono">#</code> {t("lo_formatos_smi_comentarios")}</p>
                        <p><strong>SDF:</strong> {t("lo_formatos_sdf")} <code className="font-mono">_Name</code>{t("lo_formatos_sdf_propiedades")} <code className="font-mono">{t("lo_campo_active")}</code> {t("ca_and")} <code className="font-mono">control_role</code> {t("lo_formatos_sdf_opcionales")}</p>
                        <p>{t("lo_formatos_para")} <code className="font-mono">{t("lo_campo_active")}</code>, {t("lo_formatos_usa")} <code className="font-mono">1</code> {t("lo_formatos_activa")} <code className="font-mono">0</code> {t("lo_formatos_inactiva")} <code className="font-mono">control_role</code>, {t("lo_formatos_usa")} <code className="font-mono">reference</code>, <code className="font-mono">positive</code>, <code className="font-mono">negative</code> {t("lo_o")} <code className="font-mono">none</code>.</p>
                      </div>
                    </details>
                  </section>

                  <label className="group block">
                    <span className={ETIQUETA}>{t("lo_archivo_moleculas")}</span>
                    <span ref={archivoBoxRef} className={`relative mt-2 flex min-h-11 items-center gap-3 border border-dashed border-[var(--border-light)] bg-[var(--bg-secondary)] p-2 text-xs text-[var(--text-secondary)] group-focus-within:outline-2 group-focus-within:outline-[var(--accent-strong)] ${cohorte ? "cursor-not-allowed opacity-60" : ""}`}>
                      <input type="file" accept=".csv,.xlsx,.sdf,.smi,.txt" aria-label={t("lo_archivo_moleculas")}
                        aria-describedby="cohort-file-name"
                        disabled={Boolean(cohorte)}
                        onChange={(e) => seleccionarArchivo(e.target.files?.[0] ?? null)}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed" />
                      <span aria-hidden="true" className="shrink-0 bg-[var(--border)] px-3 py-2 font-bold text-[var(--text)]">{t("lo_elegir_archivo")}</span>
                      <span id="cohort-file-name" className="min-w-0 break-all">{archivo?.name ?? cohorte?.source.filename ?? t("lo_sin_archivo")}</span>
                    </span>
                  </label>
                  <div className="block">
                    {pdbId && <InsigniaDelCatalogo pdbId={pdbId} />}
                    <label htmlFor="cohort-receptor-pdb" className={ETIQUETA}>{t("lo_receptor_pdb_id")}</label>
                    <div className="mt-1 flex gap-2">
                      <input ref={pdbInputRef} id="cohort-receptor-pdb" className={INPUT} value={pdbId} disabled={Boolean(cohorte)}
                        onChange={(e) => { if (cohorte) return; invalidarDefinicion(); setPdbId(e.target.value); }} placeholder="7E2Y"
                        aria-label={t("lo_receptor_pdb_aria")} />
                      <button
                        type="button"
                        className={`${SECUNDARIO} shrink-0`}
                        disabled={loadingTargets || Boolean(cohorte)}
                        aria-label={targetsError ? t("lo_reintentar_catalogo") : t("lo_abrir_catalogo")}
                        onClick={() => targetsError ? void cargarTargets() : setShowTargetModal(true)}
                      >
                        {loadingTargets ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
                        {loadingTargets ? t("c_cargando") : targetsError ? t("c_reintentar") : t("lo_catalogo_con_cuenta", { n: targets.length })}
                      </button>
                    </div>
                    {targetsError && (
                      <p role="status" className="mt-1.5 text-xs leading-relaxed text-amber-800 dark:text-amber-300/80">
                        {targetsError} {t("auto_03d50be324c8")}
                      </p>
                    )}
                  </div>
                  <label className="block">
                    <span className={ETIQUETA_FILA}>{t("lo_cadena_opcional")}</span>
                    <input className={`${INPUT} mt-1`} value={cadena} disabled={Boolean(cohorte)}
                      onChange={(e) => { if (cohorte) return; invalidarDefinicion(); setCadena(e.target.value); }}
                      placeholder="A" aria-label={t("c_cadena")} />
                  </label>
                  <div className="grid grid-cols-3 items-start gap-2">
                    <label className="block">
                      <span className={ETIQUETA_FILA}>{t("lo_exhaust_label")}</span>
                      <input type="number" min={1} max={128} className={`${INPUT} mt-1`} value={exhaustividad} disabled={Boolean(cohorte)}
                        aria-invalid={!exhaustividadValida} aria-describedby={!exhaustividadValida ? "batch-number-help" : undefined}
                        aria-label={t("c_exhaustividad")}
                        onWheel={(e) => e.currentTarget.blur()}
                        onChange={(e) => { if (cohorte) return; invalidarDefinicion(); setExhaustividad(e.target.value === "" ? "" : e.target.valueAsNumber); }} />
                    </label>
                    <label className="block">
                      <span className={ETIQUETA_FILA}>{t("lo_poses_label")}</span>
                      <input type="number" min={1} max={20} className={`${INPUT} mt-1`} value={poses} disabled={Boolean(cohorte)}
                        aria-invalid={!posesValidas} aria-describedby={!posesValidas ? "batch-number-help" : undefined}
                        aria-label={t("lo_poses_label")}
                        onWheel={(e) => e.currentTarget.blur()}
                        onChange={(e) => { if (cohorte) return; invalidarDefinicion(); setPoses(e.target.value === "" ? "" : e.target.valueAsNumber); }} />
                    </label>
                    <div>
                      <div className="flex min-h-6 items-center justify-between gap-1.5">
                        <label className={ETIQUETA_TEXTO} htmlFor="batch-seed">{t("se_gen_seed")}</label>
                        <BotonAyuda
                          tema={{ titulo: t("se_gen_seed"), parrafos: [t("lo_seed_help")] }}
                          onAbrir={(tema, origen) => setAyuda({ tema, origen })}
                        />
                      </div>
                      <input id="batch-seed" type="number" min={1} max={2147483647} step={1} className={`${INPUT} mt-1`} value={semilla} placeholder="42"
                        disabled={Boolean(cohorte)}
                        aria-label={t("se_gen_seed")} aria-invalid={!semillaValida}
                        aria-describedby={!semillaValida ? "batch-number-help" : undefined}
                        onWheel={(e) => e.currentTarget.blur()}
                        onChange={(e) => { if (cohorte) return; invalidarDefinicion(); setSemilla(e.target.value); }} />
                      {!cohorte && semilla.trim() !== "42" && (
                        <button type="button" className="mt-1.5 cursor-pointer text-xs text-[var(--text-secondary)] underline hover:text-[var(--text)]"
                          onClick={() => { invalidarDefinicion(); setSemilla("42"); }}>
                          {t("lo_seed_default")}
                        </button>
                      )}
                    </div>
                  </div>
                  {(!exhaustividadValida || !posesValidas || !semillaValida) && <p id="batch-number-help" role="alert" className="mt-2 text-xs text-[var(--status-error-text)] sm:col-span-2">{t("lo_limites_numericos")}</p>}
                  <label className="block sm:col-span-2">
                    <span className={ETIQUETA}>{t("op_tautomero")}</span>
                    <select className={`${INPUT} mt-1 block sm:w-[calc(50%-0.625rem)]`} value={tautomero} disabled={Boolean(cohorte)} aria-label={t("op_tautomero")}
                      aria-describedby="batch-tautomer-help"
                      onChange={(e) => { if (cohorte) return; invalidarDefinicion(); setTautomero(e.target.value === "canonico" ? "canonico" : "entrada"); }}>
                      <option value="entrada">{t("op_tautomero_entrada")}</option>
                      <option value="canonico">{t("op_tautomero_defecto")}</option>
                    </select>
                    <span id="batch-tautomer-help" className="mt-2 block text-xs text-[var(--text-dim)]">{t("lo_tautomero_help")}</span>
                  </label>
                </div>

                <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-5">
                  <button ref={botonComprobarRef} type="button" className={PRIMARIO} onClick={comprobar}
                    disabled={Boolean(cohorte) || !archivo || !estudio || ocupado === "comprobar"}>
                    {ocupado === "comprobar" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
                    {t("lo_comprobar_cohorte")}
                  </button>
                  <span className="text-xs text-zinc-500 dark:text-white/60">
                    {t("pg_lote_comprobar_no_ejecuta")}
                  </span>
                </div>
              </section>
            )}

            {/* ── 2 · Comprobar ─────────────────────────────────── */}
            {paso === "comprobar" && preflight && (
              <section className={`${CAJA} p-5 sm:p-7`} aria-labelledby="pre" data-testid="resumen-preflight">
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent-strong)]">{t("lo_paso_comprobar")}</p>
                <h2 id="pre" className="mt-2 font-display text-xl font-bold">{t("lo_titulo_comprobacion")}</h2>
                <p className="mt-1 text-sm text-zinc-600 dark:text-white/60">
                  {t("pg_lote_superarla_no_predice")}
                </p>

                <dl className="mt-5 grid grid-cols-2 gap-px border border-[var(--border)] bg-[var(--border)] sm:grid-cols-4">
                  {[
                    [t("lo_filas"), resumen!.total_rows],
                    [t("lo_elegibles"), resumen!.eligible_rows],
                    [t("lo_invalidas"), resumen!.invalid_rows],
                    [t("lo_filtro_duplicados"), resumen!.duplicate_rows],
                    [t("lo_moleculas_unicas"), resumen!.unique_canonical_ligands],
                    [t("lo_rol_referencia"), resumen!.explicit_reference_controls],
                    [t("lo_rol_positivos"), resumen!.explicit_positive_controls],
                    [t("lo_rol_negativos"), resumen!.explicit_negative_controls],
                  ].map(([etiqueta, valor]) => (
                    <div key={String(etiqueta)} className="bg-[var(--bg-secondary)] px-4 py-3">
                      <dt className={ETIQUETA}>{etiqueta}</dt>
                      <dd className="mt-2 font-mono text-lg font-bold tabular-nums">{valor}</dd>
                    </div>
                  ))}
                </dl>

                <p className="mt-3 text-sm text-zinc-600 dark:text-white/50" data-testid="cobertura-preflight">
                  {t("auto_416ef02a1420")}{" "}
                  {resumen!.input_coverage === null
                    ? t("lo_cobertura_no_medible")
                    : `${(resumen!.input_coverage * 100).toFixed(1)} % · ${t("lo_cobertura_n_de_m", { n: resumen!.eligible_rows, m: resumen!.input_coverage_denominator })}`}
                </p>

                {preflight.blockers.length > 0 && (
                  <div role="alert" data-testid="blockers" className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 dark:border-red-500/25 dark:bg-red-500/10">
                    <p className="text-sm font-semibold text-red-800 dark:text-red-300">
                      <XCircle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
                      {t("pg_lote_bloqueada")}
                    </p>
                    <ul className="mt-1 space-y-0.5">
                      {preflight.blockers.map((b) => (
                        <li key={b} className="text-sm leading-relaxed text-red-800 dark:text-red-100/90">{t(claveDelMensaje(b))}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {preflight.warnings.length > 0 && (
                  <div data-testid="warnings" className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-500/25 dark:bg-amber-500/10">
                    <p className="text-sm font-semibold text-amber-900 dark:text-amber-300">
                      <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
                      {t("pg_lote_avisos")}
                    </p>
                    <ul className="mt-1 space-y-0.5">
                      {preflight.warnings.map((w) => (
                        <li key={w} className="text-sm leading-relaxed text-amber-900 dark:text-amber-100/90">{t(claveDelMensaje(w))}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {filasRechazadas.length > 0 && (
                  <details open={filasRechazadas.length <= 12} data-testid="filas-rechazadas"
                    className="mt-3 rounded-md border border-[var(--border)] bg-[var(--bg-secondary)] px-3 py-2">
                    <summary className="cursor-pointer text-sm font-semibold">
                      {t("lo_filas_rechazadas_titulo", { n: filasRechazadas.length })}
                    </summary>
                    <p className="mt-1 text-xs text-zinc-600 dark:text-white/60">{t("lo_filas_rechazadas_ayuda")}</p>
                    <ul className="mt-2 space-y-1">
                      {filasRechazadas.slice(0, 50).map((fila) => (
                        <li key={fila.row_index} data-testid="fila-rechazada" className="text-xs leading-5">
                          <span className="font-mono font-semibold">{t("lo_fila_numero", { n: fila.row_index + 1 })}</span>
                          {fila.source_name ? ` · ${fila.source_name}` : ""} ·{" "}
                          <span className="break-all font-mono">{fila.input_smiles || "—"}</span>
                          {" — "}
                          {fila.reasons.map((razon) => t(claveDelMensaje(razon))).join(" ")}
                        </li>
                      ))}
                    </ul>
                    {filasRechazadas.length > 50 && (
                      <p className="mt-1 text-xs">{t("lo_y_n_mas", { n: filasRechazadas.length - 50 })}</p>
                    )}
                  </details>
                )}

                <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-5">
                  <button ref={botonGuardarRef} type="button" className={PRIMARIO} onClick={guardar}
                    disabled={bloqueada || Boolean(cohorte) || ocupado === "guardar"}>
                    {ocupado === "guardar" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                    {t("auto_bedef67ee5db")}
                  </button>
                  {cohorte && (
                    <button type="button" className={SECUNDARIO} onClick={() => setPaso("guardar")}>
                      {t("lo_ir_a_paso", { n: "03", paso: t("lo_paso_guardar") })}
                    </button>
                  )}
                  <span className="break-all font-mono text-xs font-medium text-zinc-600 dark:text-white/55">
                    {preflight.cohort_fingerprint}
                  </span>
                </div>
              </section>
            )}

            {/* ── 3 · Guardar ───────────────────────────────────── */}
            {paso === "guardar" && cohorte && estudioGuardado && (
              <section className={`${CAJA} p-5 sm:p-7`} aria-labelledby="saved-cohort-heading" data-testid="cohorte-guardada">
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent-strong)]">{t("lo_paso_guardar")}</p>
                <h2 id="saved-cohort-heading" className="mt-2 font-display text-xl font-bold">{t("lo_titulo_guardada")}</h2>
                <p className="mt-1 break-all font-mono text-xs font-medium text-zinc-600 dark:text-white/60">
                  {cohorte.name} · {t("lo_cohorte_prefijo")} {cohorte.id} · {cohorte.source.filename} · sha256 {cohorte.source.sha256.slice(0, 16)}…
                </p>

                <dl className="mt-5 grid grid-cols-2 gap-px border border-[var(--border)] bg-[var(--border)] sm:grid-cols-3">
                  <div className="bg-[var(--bg-secondary)] px-4 py-3">
                    <dt className={ETIQUETA}>{t("lo_receptor_pdb_id")}</dt>
                    <dd className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-sm font-bold [&>[role=note]]:mt-0">
                      <span>
                        {estudioGuardado.receptor.pdb_id}
                        {estudioGuardado.receptor.chain ? ` · ${estudioGuardado.receptor.chain}` : ""}
                      </span>
                      <InsigniaDelCatalogo compacta sinCorrida pdbId={estudioGuardado.receptor.pdb_id} corrida={evidencia ? { receptor_sha256: evidencia.receptor.prepared_sha256, docking_protocol: evidencia.effective_config } : undefined} />
                    </dd>
                  </div>
                  <div className="bg-[var(--bg-secondary)] px-4 py-3">
                    <dt className={ETIQUETA}>{t("lo_elegibles")}</dt>
                    <dd className="mt-2 font-mono text-sm font-bold tabular-nums">
                      {t("lo_cobertura_n_de_m", { n: cohorte.preflight.summary.eligible_rows, m: cohorte.preflight.summary.total_rows })}
                    </dd>
                  </div>
                  <div className="bg-[var(--bg-secondary)] px-4 py-3">
                    <dt className={ETIQUETA}>{t("lo_exhaust_label")}</dt>
                    <dd className="mt-2 font-mono text-sm font-bold tabular-nums">{estudioGuardado.config.exhaustiveness}</dd>
                  </div>
                  <div className="bg-[var(--bg-secondary)] px-4 py-3">
                    <dt className={ETIQUETA}>{t("lo_poses_label")}</dt>
                    <dd className="mt-2 font-mono text-sm font-bold tabular-nums">{estudioGuardado.config.num_poses}</dd>
                  </div>
                  <div className="bg-[var(--bg-secondary)] px-4 py-3">
                    <dt className={ETIQUETA}>{t("se_gen_seed")}</dt>
                    <dd className="mt-2 font-mono text-sm font-bold tabular-nums">{estudioGuardado.config.seed ?? 42}</dd>
                  </div>
                  <div className="bg-[var(--bg-secondary)] px-4 py-3">
                    <dt className={ETIQUETA}>{t("op_tautomero")}</dt>
                    <dd className="mt-2 text-xs font-semibold text-[var(--text)]">
                      {estudioGuardado.config.tautomero === "entrada" ? t("op_tautomero_entrada") : t("op_tautomero_defecto")}
                    </dd>
                  </div>
                </dl>

                {!corrida ? (
                  <>
                    <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-5">
                      <label className="flex items-center gap-2 text-xs font-medium text-zinc-600 dark:text-white/65">
                        {t("lo_paralelismo")}
                        <input type="number" min={1} max={4} value={workers} aria-label={t("lo_paralelismo")}
                          aria-invalid={!workersValidos} aria-describedby={!workersValidos ? "batch-workers-help" : undefined}
                          onWheel={(e) => e.currentTarget.blur()}
                          onChange={(e) => setWorkers(e.target.value === "" ? "" : e.target.valueAsNumber)}
                          className="w-16 border border-[var(--border-light)] bg-[var(--bg)] px-2 py-2 text-xs text-[var(--text)] outline-none focus-visible:border-[var(--accent-strong)] focus-visible:ring-1 focus-visible:ring-[var(--accent-strong)]" />
                      </label>
                      <button ref={botonLanzarRef} type="button" className={PRIMARIO} onClick={lanzar}
                        disabled={!workersValidos || motorNoDisponible || ocupado === "ejecutar"}>
                        {ocupado === "ejecutar" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                        {ocupado === "ejecutar" ? t("lo_preparando") : t("lo_ejecutar_cohorte")}
                      </button>
                    </div>
                    {!workersValidos && <p id="batch-workers-help" role="alert" className="mt-2 text-xs text-[var(--status-error-text)]">{t("lo_limites_workers")}</p>}

                    {/* Cuánto va a tardar la COHORTE, antes de lanzarla. Aquí es
                        donde más importa: una evaluación suelta que se estima mal
                        cuesta minutos, y una cohorte de cientos de ligandos cuesta
                        horas. Vina conserva su límite local de un proceso. */}
                    {ligandosDeLaCohorte > 0 && (
                      <div className="mt-4">
                        <EstimacionDeCorrida
                          exhaustiveness={estudioGuardado.config.exhaustiveness}
                          targetPdbId={estudioGuardado.receptor.pdb_id}
                          ligandos={ligandosDeLaCohorte}
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-5">
                    <span className="font-mono text-xs text-[var(--text-secondary)]">
                      {t(RUN_STATUS_KEYS[corrida.status])} · {t("lo_run_id_label", { id: corrida.id })}
                    </span>
                    <button type="button" className={PRIMARIO} onClick={() => setPaso("ejecutar")}>
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      {t("lo_ir_a_paso", { n: "04", paso: t("lo_paso_ejecutar") })}
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* ── 4 · Ejecutar ──────────────────────────────────── */}
            {paso === "ejecutar" && cohorte && corrida && (
              <section className={`${CAJA} p-5 sm:p-7`} aria-labelledby="run" data-testid="cohorte-guardada">
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent-strong)]">{t("lo_paso_ejecutar")}</p>
                <h2 id="run" className="mt-2 font-display text-xl font-bold">{t("lo_titulo_ejecucion")}</h2>
                <p className="mt-1 break-all font-mono text-xs font-medium text-zinc-600 dark:text-white/60">
                  {cohorte.name} · {t("lo_cohorte_prefijo")} {cohorte.id} · {cohorte.source.filename} · sha256 {cohorte.source.sha256.slice(0, 16)}…
                </p>

                <div className="mt-5" data-testid="progreso">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium">
                      {t(RUN_STATUS_KEYS[corrida.status])}
                      {corrida.cancel_requested && corrida.status !== "cancelled" && t("lo_cancelacion_pedida")}
                    </span>
                    <span className="break-all font-mono text-xs font-medium text-zinc-600 dark:text-white/55">
                      {t("lo_run_id_label", { id: corrida.id })}
                    </span>
                  </div>

                  <dl className="mt-3 grid grid-cols-3 gap-2 border-y border-[var(--border)] py-4 sm:grid-cols-6">
                    {[
                      [t("lo_progreso_archivo"), corrida.progress.total_rows],
                      [t("lo_elegibles"), corrida.progress.eligible_rows],
                      [t("lo_filtro_completadas"), corrida.progress.completed_rows],
                      [t("lo_filtro_duplicados"), corrida.progress.duplicate_reused_rows],
                      [t("lo_filtro_fallidas"), corrida.progress.failed_rows],
                      [t("lo_filtro_no_evaluadas"), corrida.progress.not_evaluated_rows],
                    ].map(([etiqueta, valor]) => (
                      <div key={String(etiqueta)} className="border-l-2 border-[var(--accent)] py-1 pl-3">
                        <dt className={ETIQUETA}>{etiqueta}</dt>
                        <dd className="mt-1 font-mono text-base font-bold tabular-nums">{valor}</dd>
                      </div>
                    ))}
                  </dl>

                  {corrida.last_error && (
                    <p role="status" className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
                      {corrida.last_error}
                    </p>
                  )}

                  {!isRunActive(corrida.status) && (
                    <>
                      <div className="mt-4 flex flex-wrap items-center gap-3">
                        <label className="flex items-center gap-2 text-xs font-medium text-zinc-600 dark:text-white/65">
                          {t("lo_paralelismo")}
                          <input type="number" min={1} max={4} value={workers} aria-label={t("lo_paralelismo")}
                            aria-invalid={!workersValidos} aria-describedby={!workersValidos ? "batch-workers-help" : undefined}
                            onWheel={(e) => e.currentTarget.blur()}
                            onChange={(e) => setWorkers(e.target.value === "" ? "" : e.target.valueAsNumber)}
                            className="w-16 border border-[var(--border-light)] bg-[var(--bg)] px-2 py-2 text-xs text-[var(--text)] outline-none focus-visible:border-[var(--accent-strong)] focus-visible:ring-1 focus-visible:ring-[var(--accent-strong)]" />
                        </label>
                        <button type="button" className={SECUNDARIO} onClick={lanzar}
                          disabled={!workersValidos || motorNoDisponible || ocupado === "ejecutar"}>
                          {ocupado === "ejecutar" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                          {ocupado === "ejecutar" ? t("lo_preparando") : t("lo_ejecutar_cohorte")}
                        </button>
                      </div>
                      {!workersValidos && <p id="batch-workers-help" role="alert" className="mt-2 text-xs text-[var(--status-error-text)]">{t("lo_limites_workers")}</p>}
                    </>
                  )}

                  <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border)] pt-4">
                    <button type="button" className={SECUNDARIO} onClick={cancelar}
                      disabled={!isRunActive(corrida.status) || ocupado === "cancelar"}>
                      <XCircle className="h-3.5 w-3.5" aria-hidden="true" /> {t("c_cancelar")}
                    </button>
                    <button type="button" className={SECUNDARIO} onClick={reanudar}
                      disabled={
                        !workersValidos || motorNoDisponible ||
                        !(corrida.status === "interrupted" || corrida.status === "completed_with_exceptions") ||
                        ocupado === "reanudar"
                      }>
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t("lo_reanudar")}
                    </button>
                    <button type="button" className={PRIMARIO} onClick={verEvidencia}
                      disabled={isRunActive(corrida.status) || Boolean(ocupado)}>
                      {ocupado === "evidencia" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />} {t("auto_8796008ea42e")}
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* ── 5 · Evidencia ─────────────────────────────────── */}
            {paso === "evidencia" && evidencia && (
              <section className={`${CAJA} p-5 sm:p-7`} aria-labelledby="ev" data-testid="evidencia">
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent-strong)]">{t("lo_paso_evidencia")}</p>
                <h2 id="ev" className="mt-2 font-display text-xl font-bold">{t("auto_cc09f4f40c71")}</h2>
                <InsigniaDelCatalogo pdbId={typeof evidencia.receptor.pdb_id === "string" ? evidencia.receptor.pdb_id : cohorte?.preflight.normalized_study.receptor.pdb_id ?? pdbId} corrida={{ receptor_sha256: evidencia.receptor.prepared_sha256, docking_protocol: evidencia.effective_config }} />
                <p className="mt-1 text-sm text-zinc-600 dark:text-white/60">
                  {t("pg_lote_orden_no_veredicto")}
                </p>

                <dl className="mt-5 grid grid-cols-2 gap-3 border-y border-[var(--border)] py-5 sm:grid-cols-4" data-testid="cobertura-evidencia">
                  {[
                    [t("lo_filas_del_archivo"), evidencia.coverage.source_rows],
                    [t("lo_elegibles"), evidencia.coverage.eligible_rows],
                    [t("lo_moleculas_unicas"), evidencia.coverage.unique_molecules_executed],
                    [t("lo_filtro_completadas"), evidencia.coverage.completed_rows],
                    [t("lo_filtro_duplicados"), evidencia.coverage.duplicate_reused_rows],
                    [t("lo_filtro_fallidas"), evidencia.coverage.failed_rows],
                    [t("lo_filtro_no_evaluadas"), evidencia.coverage.not_evaluated_rows],
                    [t("lo_no_elegibles"), evidencia.coverage.not_eligible_rows],
                  ].map(([etiqueta, valor]) => (
                    <div key={String(etiqueta)} className="border-l-2 border-[var(--accent)] py-1 pl-3">
                      <dt className={ETIQUETA}>{etiqueta}</dt>
                      <dd className="mt-1 font-mono text-base font-bold tabular-nums">{valor}</dd>
                    </div>
                  ))}
                </dl>

                {/* Métricas: evaluables o abstención declarada */}
                <div className="mt-5 border-l-2 border-[var(--accent)] bg-[var(--bg-secondary)] px-4 py-4" data-testid="metricas">
                  <p className={ETIQUETA}>{t("lo_metricas_etiquetadas")}</p>
                  {evidencia.labeled_metrics.status === "evaluated" ? (
                    <>
                      <p className="mt-1 text-sm">
                        ROC-AUC {evidencia.labeled_metrics.roc_auc?.toFixed(4)} ·{" "}
                        {evidencia.labeled_metrics.enrichment_factors
                          .map((ef) => `EF@${Math.round(ef.fraction * 100)}% ${ef.value?.toFixed(2)}`)
                          .join(" · ")}
                      </p>
                      <p className="mt-1 text-xs text-zinc-600 dark:text-white/60">
                        n={evidencia.labeled_metrics.n_total} ({evidencia.labeled_metrics.n_positive} {t("auto_b12b25b7b597")}{" "}
                        {evidencia.labeled_metrics.n_negative} {t("auto_22063fc5d2df")}{" "}
                        {evidencia.labeled_metrics.coverage}
                      </p>
                      <p className="mt-1 text-xs text-zinc-600 dark:text-white/60">
                        {evidencia.labeled_metrics.interpretation_limit}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1 text-sm font-medium text-zinc-700 dark:text-white/70">
                      {t("auto_98a7a2997090")} {evidencia.labeled_metrics.reason}
                    </p>
                  )}
                </div>

                {evidencia.labeled_metrics.controls.length > 0 && (
                  <div className="mt-4 border-l-2 border-[var(--accent)] bg-[var(--bg-secondary)] px-4 py-4" data-testid="controles">
                    <p className={ETIQUETA}>{t("lo_controles_declarados")}</p>
                    <ul className="mt-1 space-y-0.5">
                      {evidencia.labeled_metrics.controls.map((c) => (
                        <li key={c.source_row_index} className="text-xs text-zinc-600 dark:text-white/60">
                          #{c.source_row_index + 1} {c.source_name ?? "—"} · {etiquetaDeControl(c.control_role, t)} ·{" "}
                          {c.observed_vina_affinity_kcal_mol != null
                            ? formatearAfinidad(c.observed_vina_affinity_kcal_mol)
                            : t("lo_sin_afinidad")}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-500/20 dark:bg-amber-500/5">
                  <p className={ETIQUETA}>{t("lo_limites_interpretacion")}</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-xs leading-relaxed text-amber-900 dark:text-amber-100/70">
                    {evidencia.limits.map((limit) => <li key={limit}>{limit}</li>)}
                  </ul>
                </div>

                <div className="mt-5 flex flex-wrap gap-2 border-t border-[var(--border)] pt-5" role="group" aria-label={t("lo_filtrar_por_estado")}>
                  {FILTROS.map((f) => (
                    <button key={f.id} type="button" onClick={() => setFiltro(f.id)}
                      aria-pressed={filtro === f.id}
                      className={`cursor-pointer border px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-[0.1em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] ${
                        filtro === f.id
                          ? "border-[var(--accent-strong)] bg-[var(--bg-secondary)] text-[var(--text)]"
                          : "border-[var(--border)] bg-[var(--bg-card)] text-[var(--text-dim)] hover:border-[var(--border-light)] hover:text-[var(--text)]"
                      }`}>
                      {t(f.clave)}
                    </button>
                  ))}
                </div>

                <div className="mt-4 overflow-x-auto border border-[var(--border)]">
                  {filasVisibles.length === 0 ? (
                    <table className="w-full min-w-[46rem] text-left text-xs tabular-nums">
                      <thead className="bg-[var(--bg-secondary)] font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">
                        <tr>
                          <th className="px-2 py-1.5 font-normal">#</th>
                          <th className="px-2 py-1.5 font-normal">{t("c_nombre")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("c_estado")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_afinidad_vina")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_etiqueta")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_control")}</th>
                        </tr>
                      </thead>
                      <tbody data-testid="tabla-evidencia">
                        <tr>
                          <td colSpan={6} className="border-t border-[var(--border)] px-2 py-6 text-center text-[var(--text-muted)]">
                            {t("pg_lote_sin_estado")}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  ) : filasVisibles.length <= UMBRAL_VIRTUALIZACION_TABLA_EVIDENCIA ? (
                    <table
                      aria-rowcount={filasVisibles.length + 1}
                      className="w-full min-w-[46rem] text-left text-xs tabular-nums"
                    >
                      <thead className="bg-[var(--bg-secondary)] font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-dim)]">
                        <tr>
                          <th className="px-2 py-1.5 font-normal">#</th>
                          <th className="px-2 py-1.5 font-normal">{t("c_nombre")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("c_estado")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_afinidad_vina")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_etiqueta")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_control")}</th>
                        </tr>
                      </thead>
                      <tbody data-testid="tabla-evidencia">
                        {filasVisibles.map((m) => (
                          <tr
                            key={m.source_row_index}
                            className="border-t border-[var(--border)] hover:bg-[var(--bg-secondary)]"
                          >
                            <td className="px-2 py-1.5 text-zinc-500 dark:text-white/60">{m.source_row_index + 1}</td>
                            <td className="px-2 py-1.5">{m.source_name ?? "—"}{m.molecule_id && <BatchRowResult row={m} pdbId={cohorte?.preflight.normalized_study.receptor.pdb_id ?? pdbId} consultarResultado={consultarResultado} />}</td>
                            <td className="px-2 py-1.5">
                              {t(ROW_STATUS_KEYS[m.status])}
                              {m.error_code && (
                                <span className="mt-0.5 block max-w-xs text-xs leading-snug text-zinc-600 dark:text-white/60">
                                  {m.error_detail || t("lo_evaluacion_no_completada")}
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-1.5 font-mono">
                              {m.observed_vina_affinity_kcal_mol != null ? formatearAfinidad(m.observed_vina_affinity_kcal_mol) : (
                                <span className="text-zinc-500 dark:text-white/60">{t("lo_no_disponible")}</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5">
                              {m.active_label === null ? "—" : t(m.active_label ? "lo_etiqueta_activa" : "lo_etiqueta_inactiva")}
                            </td>
                            <td className="px-2 py-1.5">{etiquetaDeControl(m.control_role, t)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <TableVirtuoso
                      style={{
                        height: Math.min(520, Math.max(120, filasVisibles.length * 34 + 40)),
                        overflowX: "auto",
                      }}
                      data={filasVisibles}
                      context={{ rowCount: filasVisibles.length }}
                      components={COMPONENTES_TABLA_EVIDENCIA}
                      computeItemKey={(_, m) => m.source_row_index}
                      fixedHeaderContent={() => (
                        <tr>
                          <th className="px-2 py-1.5 font-normal">#</th>
                          <th className="px-2 py-1.5 font-normal">{t("c_nombre")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("c_estado")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_afinidad_vina")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_etiqueta")}</th>
                          <th className="px-2 py-1.5 font-normal">{t("lo_th_control")}</th>
                        </tr>
                      )}
                      itemContent={(_, m) => (
                        <>
                          <td className="px-2 py-1.5 text-zinc-500 dark:text-white/60">{m.source_row_index + 1}</td>
                          <td className="px-2 py-1.5">{m.source_name ?? "—"}{m.molecule_id && <BatchRowResult row={m} pdbId={cohorte?.preflight.normalized_study.receptor.pdb_id ?? pdbId} consultarResultado={consultarResultado} />}</td>
                          <td className="px-2 py-1.5">
                            {t(ROW_STATUS_KEYS[m.status])}
                            {m.error_code && (
                              <span className="mt-0.5 block max-w-xs text-xs leading-snug text-zinc-600 dark:text-white/60">
                                {m.error_detail || t("lo_evaluacion_no_completada")}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono">
                            {m.observed_vina_affinity_kcal_mol != null ? formatearAfinidad(m.observed_vina_affinity_kcal_mol) : (
                              <span className="text-zinc-500 dark:text-white/60">{t("lo_no_disponible")}</span>
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {m.active_label === null ? "—" : t(m.active_label ? "lo_etiqueta_activa" : "lo_etiqueta_inactiva")}
                          </td>
                          <td className="px-2 py-1.5">{etiquetaDeControl(m.control_role, t)}</td>
                        </>
                      )}
                    />
                  )}
                </div>

                <button type="button" className={`${PRIMARIO} mt-4`} onClick={verInforme} disabled={Boolean(ocupado)}>
                  {ocupado === "informe" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FileText className="h-3.5 w-3.5" aria-hidden="true" />}
                  {t("auto_2f1a6f19a8c3")}
                </button>
              </section>
            )}

            {/* ── 6 · Informe ───────────────────────────────────── */}
            {paso === "informe" && (
              <section className={`${CAJA} p-5 sm:p-7`} aria-labelledby="inf" data-testid="informe">
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent-strong)]">{t("lo_paso_informe")}</p>
                <h2 id="inf" className="mt-2 font-display text-xl font-bold">{t("auto_304a0bfa0894")}</h2>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className={SECUNDARIO} onClick={descargarPdf} disabled={!pdfBlob}>
                    <Download className="h-3.5 w-3.5" aria-hidden="true" /> {t("z_descargar_pdf")}
                  </button>
                  <button type="button" className={SECUNDARIO} onClick={exportarZip} disabled={ocupado === "zip"}>
                    {ocupado === "zip" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FileArchive className="h-3.5 w-3.5" aria-hidden="true" />}
                    {t("c_exportar_zip")}
                  </button>
                </div>
                {zipGuardado && (
                  <p role="status" className="mt-2 text-xs text-zinc-600 dark:text-white/60">
                    {t("pg_lote_paquete_descargado")} <span className="font-mono">{zipGuardado}</span>{t("pg_lote_manifiesto")}
                  </p>
                )}
                <div className="mt-4 h-[70vh] min-h-[24rem] overflow-hidden border border-[var(--border)] bg-[var(--bg-secondary)]">
                  {pdfUrl ? (
                    pdfFallback ? (
                      <div
                        role="region"
                        aria-label={t("ca_pdf_sin_visor_titulo")}
                        data-pdf-fallback
                        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
                      >
                        <FileText className="h-10 w-10 text-[var(--accent-strong)]" aria-hidden="true" />
                        <div className="font-bold text-[var(--text)]">{t("ca_pdf_sin_visor_titulo")}</div>
                        <p className="max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
                          {t("ca_pdf_sin_visor_texto")}
                        </p>
                        {pdfNombre && (
                          <p className="font-mono text-xs text-[var(--text-muted)]">{pdfNombre}</p>
                        )}
                        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                          <button type="button" className={PRIMARIO} onClick={descargarPdf} disabled={!pdfBlob}>
                            <Download className="h-3.5 w-3.5" aria-hidden="true" /> {t("z_descargar_pdf")}
                          </button>
                          <button
                            type="button"
                            className={SECUNDARIO}
                            onClick={() => setPdfFallback(false)}
                          >
                            {t("ca_pdf_intentar_embebido")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <iframe
                        ref={pdfIframeRef}
                        src={`${pdfUrl}#toolbar=0&view=FitH`}
                        title={t("lo_dossier_cohorte")}
                        onError={() => setPdfFallback(true)}
                        onLoad={(ev) => {
                          if (iframePdfPareceVacio(ev.currentTarget)) setPdfFallback(true);
                        }}
                        className="h-full w-full border-none"
                      />
                    )
                  ) : ocupado === "informe" ? (
                    <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-500 dark:text-white/60">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      {t("c_cargando")}
                    </div>
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-zinc-500 dark:text-white/60">
                      {t("pg_lote_dossier_no_cargado")}
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>

          {/* ── Lista lateral ─────────────────────────────────────── */}
          <aside className={`${CAJA} h-fit p-5 xl:sticky xl:top-6`} aria-label={t("lo_cohortes_guardadas")}>
            <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
              <div><p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent-strong)]">{t("lo_paso_guardar")}</p><h2 className="mt-2 font-display text-lg font-bold">{t("lo_cohortes_guardadas")}</h2></div>
              <button type="button" onClick={() => void refrescarLista()} className="flex size-9 cursor-pointer items-center justify-center border border-[var(--border-light)] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]" aria-label={t("lo_refrescar_lista")}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {guardadas.length === 0 ? (
              <p className="mt-5 border border-dashed border-[var(--border-light)] p-5 text-xs leading-6 text-[var(--text-muted)]">{t("lo_ninguna_todavia")}</p>
            ) : (
              <ul className="mt-4 max-h-[50vh] space-y-2 overflow-y-auto">
                {guardadas.map((item) => (
                  <li key={item.id}>
                    <button type="button" onClick={() => abrirGuardada(item)} disabled={Boolean(ocupado)}
                      className={`w-full cursor-pointer border bg-[var(--bg-secondary)] px-3 py-3 text-left transition-colors hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] ${
                        cohorte?.id === item.id ? "border-[var(--accent-strong)]" : "border-[var(--border)]"
                      }`}>
                      <span className="block truncate text-xs font-bold">{item.name}</span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--text-dim)] [&>[role=note]]:mt-0">
                        <InsigniaDelCatalogo compacta sinCorrida pdbId={item.receptor_pdb_id} />
                        <span>{item.receptor_pdb_id} · {item.summary.eligible_rows}/{item.summary.total_rows} {t("lo_elegibles_sufijo")}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-5 border-t border-[var(--border)] pt-4 text-xs leading-6 text-[var(--text-muted)]">
              {t("pg_lote_inmutable")}
            </p>
          </aside>
        </div>

        <p className="mt-7 border-t border-[var(--border)] pt-5 text-xs leading-6 text-[var(--text-muted)]">
          <CheckCircle2 className="mr-1 inline h-3 w-3" aria-hidden="true" />
          {t("pg_lote_sin_merito")}
        </p>
      </div>
      <TargetSelectorModal
        isOpen={showTargetModal}
        onClose={() => setShowTargetModal(false)}
        targets={targets}
        onSelect={seleccionarTarget}
        selectedTargetId={pdbId || null}
        onTargetUploadSuccess={cargarTargets}
      />
      {ayuda && (
        <DialogoDeAyuda tema={ayuda.tema} origen={ayuda.origen} onCerrar={() => setAyuda(null)} />
      )}
    </div>
  );
}

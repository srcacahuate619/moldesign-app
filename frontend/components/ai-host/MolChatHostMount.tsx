"use client";

// Hueco del sidecar MolChat (Fase 6): la UI propia del asistente, embebida.
//
// El panel NO redibuja el chat: incrusta la UI que sirve el sidecar
// (`tools/molchat/ui/dist/`) en un iframe y le pasa la sesión por
// postMessage (orígenes loopback, apretón listo→sesión sin carreras: el
// iframe sólo existe cuando ya tenemos token que darle). Los deep links
// vuelven por el mismo puente con el esquema cerrado de §11.3 y aquí se
// convierten en navegación del escritorio. Sin sandbox a propósito: el
// contenido es el nuestro, verificado por hash antes de arrancar; el
// sandbox sólo rompería su sessionStorage sin amenazar a nadie.

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { Minus, PanelRight, SquareArrowOutUpLeft, X } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme } from "@/context/ThemeContext";
import { getAuthHeaders, type Target } from "@/lib/api";
import { fetchBackend } from "@/lib/backendFetch";
import { emitActivityNotification } from "@/lib/activityNotifications";
import type { MolcyPresentacion } from "@/lib/molcy";
import { useAuth } from "@/lib/auth";
import { invoke, isTauriAvailable } from "@/lib/tauri";
import PilotoAutomatico, { PROGRESO_ENVELOPE, TarjetaDelPlan, pilotoActivo, progresoDelChat, type ProgresoDelChat } from "./PilotoAutomatico";

const TargetSelectorModal = dynamic(
  () => import("@/components/interfaces/pro/TargetSelectorModal"),
  { ssr: false },
);

export const LISTO_ENVELOPE = "molchat-ui-ready";
export const SESION_ENVELOPE = "molchat-host-session";
export const HOST_ENVELOPE = "molchat-host-message";
export const ESTADO_ENVELOPE = "molchat-ui-status";
export const RECONECTAR_ENVELOPE = "molchat-ui-reconnect";
export const DESCONECTADO_ENVELOPE = "molchat-ui-disconnected";

/** Lo que MolChat está haciendo, en una línea, para la burbuja del panel minimizado. */
export type EstadoChat = { state: "attention" | "error" | "working" | "thinking" | "done"; text: string };

/** Valida el estado que manda el chat: un estado de la lista y una línea corta de texto. ``idle`` (o algo mal formado)
 *  apaga la burbuja. El texto se pinta como texto, nunca como HTML. */
export function estadoDelChat(dato: unknown): EstadoChat | null {
  if (typeof dato !== "object" || dato === null) return null;
  const d = dato as Record<string, unknown>;
  if (Object.keys(d).length !== 3 || d.type !== ESTADO_ENVELOPE) return null;
  if (!["attention", "error", "working", "thinking", "done"].includes(d.state as string)) return null;
  if (typeof d.text !== "string" || d.text.length === 0 || d.text.length > 140 || /[\x00-\x1f]/.test(d.text)) return null;
  return { state: d.state as EstadoChat["state"], text: d.text };
}

/** El botón movible no se sale de la ventana: distancia a los bordes derecho e inferior, con un margen de 8 px. */
export function colocar(pos: { right: number; bottom: number }, ancho: number, alto: number, lado = 52): { right: number; bottom: number } {
  const limite = (v: number, max: number) => Math.round(Math.min(Math.max(v, 8), Math.max(8, max - lado - 8)));
  return { right: limite(pos.right, ancho), bottom: limite(pos.bottom, alto) };
}

const POSICION_GUARDADA = "molchat-burbuja-posicion";
const ACOPLADO_GUARDADO = "molchat-panel-acoplado";
const ANCHO_PANEL_MOLCHAT = 420;
const ANCHO_MIN_ACOPLADO = 1024;

/** Emblema «Anillo + Chispa» de MolChat (misma identidad que el panel interno). */
function EmblemaMolChat({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3 19.2 7.2v7.6M15.8 18.8 12 21l-7.2-4.2V7.2L12 3" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <path d="M18.5 15.5v4M16.5 17.5h4" strokeWidth="1.9" />
    </svg>
  );
}

type HostMessage =
  | { kind: "create_case"; request_id: string; name: string }
  | { kind: "load_case_smiles"; request_id: string; case_name: string; smiles: string }
  | { kind: "assign_case_receptor"; request_id: string; case_name: string; pdb_id: string }
  | { kind: "evaluate_case"; request_id: string; case_name: string }
  | { kind: "audit_case_preparation"; request_id: string; case_name: string; task_id: string }
  | { kind: "case_status"; request_id: string; case_name: string }
  | { kind: "molcy_render"; request_id: string; task_id: string; scene: string; format: string; presentation: string }
  | { kind: "run_batch_cohort"; request_id: string; payload: string }
  | { kind: "open_batch"; batch_id: string }
  | { kind: "notify_download"; request_id: string; phase: string; name: string }
  | { kind: "read_editor"; request_id: string; case_name: string; operation: string; revision: string }
  | { kind: "list_cases"; request_id: string }
  | { kind: "pick_receptor"; request_id: string; current_pdb_id: string }
  | { kind: "cancel_pending_action"; request_id: string }
  | { kind: "set_execution_mode"; mode: string }
  | { kind: "set_voice_permission"; request_id: string; state: string }
  | { kind: "open_evaluation"; molecule_id: string }
  | { kind: "open_report"; molecule_id: string }
  | { kind: "open_case"; case_id: string }
  | { kind: "open_molcy"; job_id: string }
  | { kind: "request_platform_approval"; proposal_id: string };

const FORMAS: Record<HostMessage["kind"], string[]> = {
  create_case: ["request_id", "name"],
  load_case_smiles: ["request_id", "case_name", "smiles"],
  assign_case_receptor: ["request_id", "case_name", "pdb_id"],
  evaluate_case: ["request_id", "case_name"],
  audit_case_preparation: ["request_id", "case_name", "task_id"],
  case_status: ["request_id", "case_name"],
  molcy_render: ["request_id", "task_id", "scene", "format", "presentation"],
  run_batch_cohort: ["request_id", "payload"],
  open_batch: ["batch_id"],
  notify_download: ["request_id", "phase", "name"],
  read_editor: ["request_id", "case_name", "operation", "revision"],
  list_cases: ["request_id"],
  pick_receptor: ["request_id", "current_pdb_id"],
  cancel_pending_action: ["request_id"],
  set_execution_mode: ["mode"],
  set_voice_permission: ["request_id", "state"],
  open_evaluation: ["molecule_id"],
  open_report: ["molecule_id"],
  open_case: ["case_id"],
  open_molcy: ["job_id"],
  request_platform_approval: ["proposal_id"],
};

const COLOR = /^#[0-9A-F]{6}$/;
/**
 * La presentación de Molcy que pide el chat, validada campo por campo contra el esquema de la pestaña
 * (`moldesign.presentacion/1`). Lo que no sea exactamente eso se rechaza entero: el chat no puede colar otro ajuste.
 */
export function presentacionDelChat(raw: string): { presentacion: MolcyPresentacion; variante: "lenta" | "detallada" | "referencia" } | null {
  let dato: unknown;
  try { dato = JSON.parse(raw); } catch { return null; }
  if (typeof dato !== "object" || dato === null || Array.isArray(dato)) return null;
  const d = dato as Record<string, unknown>;
  const claves = ["schema", "titulo", "color_receptor", "color_residuos", "colores_lineas", "receptor", "muestra_anterior", "etiquetas", "contactos", "ensamble_variante"];
  if (Object.keys(d).length !== claves.length || !claves.every((k) => k in d)) return null;
  const color = (v: unknown) => v === null || (typeof v === "string" && COLOR.test(v));
  const lineas = d.colores_lineas as Record<string, unknown> | null;
  if (d.schema !== "moldesign.presentacion/1" || !(d.titulo === null || (typeof d.titulo === "string" && d.titulo.length <= 80 && !/[\x00-\x1f]/.test(d.titulo))) ||
      !color(d.color_receptor) || !color(d.color_residuos) || typeof lineas !== "object" || lineas === null ||
      Object.keys(lineas).length !== 2 || !color(lineas.polar) || !color(lineas.apolar) ||
      !["automatico", "visible", "oculto"].includes(d.receptor as string) ||
      typeof d.muestra_anterior !== "boolean" || typeof d.etiquetas !== "boolean" || typeof d.contactos !== "boolean" ||
      !["lenta", "detallada", "referencia"].includes(d.ensamble_variante as string)) return null;
  return {
    presentacion: { schema: "moldesign.presentacion/1", titulo: d.titulo as string | null, color_receptor: d.color_receptor as string | null,
      color_residuos: d.color_residuos as string | null, colores_lineas: { polar: lineas.polar as string | null, apolar: lineas.apolar as string | null },
      receptor: d.receptor as MolcyPresentacion["receptor"], muestra_anterior: d.muestra_anterior as boolean, etiquetas: d.etiquetas as boolean,
      contactos: d.contactos as boolean },
    variante: d.ensamble_variante as "lenta" | "detallada" | "referencia",
  };
}

export type CohorteDelChat = {
  target_pdb_id: string;
  name: string;
  molecules: Array<{ name: string; smiles: string }>;
};

/** Valida el payload JSON de `run_batch_cohort` campo por campo antes de pasarlo a la pestaña Batch. */
export function cohorteDelChat(raw: string): CohorteDelChat | null {
  let dato: unknown;
  try { dato = JSON.parse(raw); } catch { return null; }
  if (typeof dato !== "object" || dato === null || Array.isArray(dato)) return null;
  const d = dato as Record<string, unknown>;
  const claves = ["target_pdb_id", "name", "molecules"];
  if (Object.keys(d).length !== claves.length || !claves.every((k) => k in d)) return null;
  if (typeof d.target_pdb_id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(d.target_pdb_id)) return null;
  if (typeof d.name !== "string" || d.name.trim().length === 0 || d.name.length > 100 || /[\x00-\x1f]/.test(d.name)) return null;
  if (!Array.isArray(d.molecules) || d.molecules.length === 0 || d.molecules.length > 100) return null;
  const molecules: Array<{ name: string; smiles: string }> = [];
  for (const item of d.molecules) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const m = item as Record<string, unknown>;
    if (Object.keys(m).length !== 2 || !("name" in m) || !("smiles" in m)) return null;
    if (typeof m.name !== "string" || m.name.trim().length === 0 || m.name.length > 100 || /[\x00-\x1f]/.test(m.name)) return null;
    if (typeof m.smiles !== "string" || m.smiles.trim().length === 0 || m.smiles.length > 2000 || /[\x00-\x1f\s]/.test(m.smiles)) return null;
    molecules.push({ name: m.name.trim(), smiles: m.smiles.trim() });
  }
  return { target_pdb_id: d.target_pdb_id, name: d.name.trim(), molecules };
}

/** Decide si el marco de piloto automático de un plan de Evaluación corresponde a la ruta visible. */
export function rutaActivaParaProgreso(progreso: ProgresoDelChat, pathname: string): boolean {
  if (!pathname) return true;
  if (pathname.startsWith("/evaluation/batch")) return false;
  if (pathname === "/evaluation" || pathname.startsWith("/evaluation/")) return true;
  if (pathname.startsWith("/preparacion")) {
    return progreso.steps.some((s) => s.state === "running" && /prepar/i.test(s.label));
  }
  if (pathname.startsWith("/molcy")) {
    return progreso.phase === "rendering" || progreso.steps.some((s) => s.state === "running" && /molcy|v[íi]deo|video/i.test(s.label));
  }
  return false;
}

export function esOrigenLoopback(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "127.0.0.1" ||
        url.hostname === "localhost" ||
        url.hostname === "::1" ||
        url.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export function esMensajeHost(value: unknown): value is HostMessage {
  if (typeof value !== "object" || value === null) return false;
  const registro = value as Record<string, unknown>;
  if (typeof registro["kind"] !== "string") return false;
  const campos = FORMAS[registro["kind"] as HostMessage["kind"]];
  if (!campos) return false;
  if (Object.keys(registro).length !== campos.length + 1) return false;
  return campos.every(
    (campo) =>
      typeof registro[campo] === "string" &&
      (registro[campo] as string).length > 0,
  );
}

/** A dónde navega cada deep link (superficies reales; el ítem exacto llega
 *  cuando las páginas acepten parámetros — hasta entonces, la lista). */
export function rutaPara(mensaje: HostMessage): string | null {
  switch (mensaje.kind) {
    case "create_case":
    case "load_case_smiles":
    case "assign_case_receptor":
    case "evaluate_case":
    case "audit_case_preparation":
    case "case_status":
    case "molcy_render":
    case "run_batch_cohort":
    case "notify_download":
    case "read_editor":
    case "list_cases":
    case "pick_receptor":
    case "cancel_pending_action":
    case "set_execution_mode":
    case "set_voice_permission":
      return null;
    case "open_batch":
      return "/evaluation/batch";
    case "open_molcy":
      return "/molcy";
    case "open_evaluation":
    case "open_report":
      return "/history";
    case "open_case":
      return "/moldex";
    case "request_platform_approval":
      return null; // sin superficie de aprobación en el host: aviso
  }
}

type Sesion = { url: string; token: string; expiraEnS: number; desde: number; owner: string };

/**
 * A1/A2 (auditoría 1.0.4): toda acción mutante que llega por el puente desde el
 * iframe de MolChat exige confirmación explícita en una tarjeta del host (fuera
 * del iframe) antes de escribir en un caso o lanzar docking.
 */
type AccionMutantePendiente = {
  id: string;
  resumen: string;
  ejecutar: () => void;
  rechazar: () => void;
};

type ExecutionMode = "review" | "assisted" | "turbo";
const MODO_EJECUCION_PREFIJO = "molchat:exec-mode:v1:";

export default function MolChatHostMount() {
  const { t, locale } = useLanguage();
  const { theme } = useTheme();
  const { user } = useAuth();
  const cuenta = useRef(user?.user_id);
  cuenta.current = user?.user_id;
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const [abierto, setAbierto] = useState(false);
  const [acoplado, setAcoplado] = useState<boolean>(true);
  const [ancho, setAncho] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const botonChat = useRef<HTMLButtonElement>(null);
  const botonMinimizar = useRef<HTMLButtonElement>(null);
  const [fase, setFase] = useState<"cargando" | "ausente" | "error" | "listo">("cargando");
  const [motivo, setMotivo] = useState("");
  const [aviso, setAviso] = useState<string | null>(null);
  const [accionesPendientes, setAccionesPendientes] = useState<AccionMutantePendiente[]>([]);
  // DEC-03: modo de ejecución propiedad del host (nunca auto-escalable por el iframe/LLM).
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("assisted");
  const [confirmandoTurbo, setConfirmandoTurbo] = useState(false);
  const [avisoTurboOculto, setAvisoTurboOculto] = useState(false);
  const executionModeRef = useRef<ExecutionMode>("assisted");
  executionModeRef.current = executionMode;
  useEffect(() => {
    setConfirmandoTurbo(false);
    setAvisoTurboOculto(false);
    // Al cambiar o cerrar cuenta, cerrar también el permiso nativo de micrófono del WebView.
    if (isTauriAvailable()) {
      void invoke("molchat_set_microphone_permission", { enabled: false }).catch(() => {});
    }
    if (!user?.user_id) {
      setExecutionMode("review");
      return;
    }
    try {
      const saved = window.localStorage.getItem(`${MODO_EJECUCION_PREFIJO}${user.user_id}`);
      setExecutionMode(saved === "turbo" ? "turbo" : saved === "review" ? "review" : "assisted");
    } catch {
      setExecutionMode("assisted");
    }
  }, [user?.user_id]);
  useEffect(() => () => {
    if (isTauriAvailable()) {
      void invoke("molchat_set_microphone_permission", { enabled: false }).catch(() => {});
    }
  }, []);
  const fijarModoEjecucion = useCallback((next: ExecutionMode) => {
    setConfirmandoTurbo(false);
    setAvisoTurboOculto(false);
    setExecutionMode(next);
    executionModeRef.current = next;
    try {
      if (cuenta.current) {
        window.localStorage.setItem(`${MODO_EJECUCION_PREFIJO}${cuenta.current}`, next);
      }
    } catch { /* sin almacenamiento: sólo esta sesión */ }
  }, []);
  // Minimizado, el panel se oculta pero el chat sigue trabajando; la burbuja dice en qué está.
  const [estadoChat, setEstadoChat] = useState<EstadoChat | null>(null);
  // El plan que maneja la aplicación, si hay uno: lo enseñan el piloto automático y la burbuja.
  const [progreso, setProgreso] = useState<ProgresoDelChat | null>(null);
  // Progreso de una cohorte en la pestaña Batch iniciada por MolChat (acotado a /evaluation/batch).
  const [progresoBatch, setProgresoBatch] = useState<ProgresoDelChat | null>(null);
  const [visto, setVisto] = useState("");
  useEffect(() => {
    const alProgresoBatch = (event: Event) => {
      const detail = (event as CustomEvent<ProgresoDelChat | null>).detail;
      setProgresoBatch(detail ?? null);
    };
    window.addEventListener("molchat-batch-progress", alProgresoBatch);
    return () => window.removeEventListener("molchat-batch-progress", alProgresoBatch);
  }, []);
  // Selector de receptor del catálogo real de MolDesign abierto a petición de Planes en MolChat.
  const [pickerReceptor, setPickerReceptor] = useState<{
    requestId: string;
    origin: string;
    currentPdbId: string | null;
  } | null>(null);
  const [catalogoTargets, setCatalogoTargets] = useState<Target[]>([]);
  const [catalogoCargando, setCatalogoCargando] = useState(false);
  const [catalogoError, setCatalogoError] = useState(false);
  const cargarCatalogoParaPicker = useCallback(async (forzar = false) => {
    setCatalogoCargando(true);
    setCatalogoError(false);
    try {
      const { obtenerCatalogo } = await import("@/lib/catalogoDeReceptores");
      const lista = await obtenerCatalogo({ forzar });
      setCatalogoTargets([...lista]);
    } catch {
      setCatalogoError(true);
    } finally {
      setCatalogoCargando(false);
    }
  }, []);
  // La posición guardada se lee después de montar: leerla en el primer render pintaba en el cliente otro botón que el
  // del HTML del servidor (React avisaba de una hidratación que no cuadra y no lo corregía).
  const [posicion, setPosicion] = useState<{ right: number; bottom: number } | null>(null);
  useEffect(() => {
    try {
      const dato = JSON.parse(window.localStorage.getItem(POSICION_GUARDADA) ?? "null") as { right?: unknown; bottom?: unknown } | null;
      if (dato && typeof dato.right === "number" && typeof dato.bottom === "number") setPosicion({ right: dato.right, bottom: dato.bottom });
    } catch { /* sin almacenamiento: la esquina de siempre */ }
    try {
      const saved = window.localStorage.getItem(ACOPLADO_GUARDADO);
      if (saved === "0") setAcoplado(false);
      else if (saved === "1") setAcoplado(true);
      else setAcoplado(window.innerWidth >= 1280);
    } catch {
      setAcoplado(window.innerWidth >= 1280);
    }
  }, []);
  useEffect(() => {
    const medir = () => {
      setAncho(window.innerWidth);
      setPosicion((actual) => actual ? colocar(actual, window.innerWidth, window.innerHeight) : null);
    };
    medir();
    window.addEventListener("resize", medir);
    return () => window.removeEventListener("resize", medir);
  }, []);
  const arrastre = useRef<{ x: number; y: number; right: number; bottom: number; movido: boolean } | null>(null);
  const sesion = useRef<Sesion | null>(null);
  const marco = useRef<HTMLIFrameElement | null>(null);
  const peticiones = useRef(new Set<string>());
  const [, horquilla] = useState(0);
  const forzar = useCallback(() => horquilla((n) => n + 1), []);

  const publicarSesion = useCallback(() => {
    const actual = sesion.current;
    const ventana = marco.current?.contentWindow;
    if (!actual || !actual.token || !ventana) return;
    ventana.postMessage(
      { type: SESION_ENVELOPE, token: actual.token, locale, theme, execution_mode: executionMode },
      actual.url,
    );
  }, [executionMode, locale, theme]);

  useEffect(() => {
    publicarSesion();
  }, [publicarSesion]);

  const iniciar = useCallback(async (): Promise<boolean> => {
    setFase("cargando");
    setMotivo("");
    try {
      const owner = cuenta.current;
      if (!owner) throw new Error("sin sesión de usuario");
      const estado = await fetchBackend("/molchat-host/status");
      if (!estado.ok) throw new Error(`status ${estado.status}`);
      const cuerpo = (await estado.json()) as {
        disponible: boolean; motivo: string; version?: string;
      };
      if (!cuerpo.disponible) {
        sesion.current = null;
        setMotivo(cuerpo.motivo || "");
        setFase("ausente");
        return false;
      }
      const resp = await fetchBackend("/molchat-host/session", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
      });
      if (!resp.ok) throw new Error(`session ${resp.status}`);
      const dato = (await resp.json()) as {
        url: string; token: string; expira_en_s: number;
      };
      if (cuenta.current !== owner) throw new Error("la cuenta cambió durante la conexión");
      sesion.current = {
        url: dato.url, token: dato.token,
        expiraEnS: dato.expira_en_s, desde: Date.now(), owner,
      };
      setFase("listo");
      forzar();
      return true;
    } catch (err) {
      sesion.current = null;
      setMotivo(err instanceof Error ? err.message : String(err));
      setFase("error");
      return false;
    }
  }, [forzar]);

  // El puente, escuchando desde antes de que exista ningún iframe.
  useEffect(() => {
    const alMensaje = (event: MessageEvent) => {
      const actual = sesion.current;
      const ventana = marco.current?.contentWindow;
      if (!actual || !ventana || event.source !== ventana) return;
      let origenEsperado: string;
      try {
        origenEsperado = new URL(actual.url).origin;
      } catch {
        return;
      }
      if (!esOrigenLoopback(event.origin) || event.origin !== origenEsperado) return;
      const dato = event.data as { type?: unknown } | null;
      if (!dato || typeof dato !== "object") return;
      if (dato.type === LISTO_ENVELOPE) {
        publicarSesion();
        return;
      }
      if (dato.type === DESCONECTADO_ENVELOPE) {
        if (sesion.current) sesion.current = { ...sesion.current, token: "" };
        setEstadoChat(null);
        if (isTauriAvailable()) {
          void invoke("molchat_set_microphone_permission", {
            enabled: false,
            origin: origenEsperado,
          }).catch(() => {});
        }
        return;
      }
      if (dato.type === RECONECTAR_ENVELOPE) {
        void iniciar().then((ok) => {
          if (ok) publicarSesion();
        });
        return;
      }
      if (dato.type === ESTADO_ENVELOPE) {
        setEstadoChat(estadoDelChat(dato));
        return;
      }
      if (dato.type === PROGRESO_ENVELOPE) {
        setProgreso(progresoDelChat(dato));
        return;
      }
      if (dato.type !== HOST_ENVELOPE) return;
      const { type: _tipo, ...resto } = dato as Record<string, unknown>;
      if (!esMensajeHost(resto)) return;
      if (resto.kind === "list_cases") {
        // Sólo lectura: lista los casos activos de la cuenta actual para elegir de forma determinista en Planes.
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const responder = (items: Array<{ id: string; name: string }>) => {
          if (terminado) return;
          terminado = true;
          const limpios = items
            .filter((it) => typeof it?.id === "string" && it.id.length > 0 && typeof it?.name === "string" && it.name.trim().length > 0)
            .slice(0, 200)
            .map((it) => ({ id: it.id.slice(0, 120), name: it.name.trim().slice(0, 100) }));
          ventana.postMessage({ type: "molchat-cases-result", request_id: resto.request_id, cases: limpios }, origenEsperado);
        };
        const detalle = { owner: actual.owner, handled: false, respond: responder };
        window.dispatchEvent(new CustomEvent("molchat-list-cases", { detail: detalle }));
        if (!detalle.handled) {
          void (async () => {
            try {
              const [{ isTauriAvailable }, browserMod] = await Promise.all([
                import("@/lib/cases/repository"),
                import("@/lib/cases/browserCaseRepository"),
              ]);
              let repo;
              if (isTauriAvailable()) {
                const { createTauriCaseRepository } = await import("@/lib/cases/tauriCaseRepository");
                repo = createTauriCaseRepository({ ownerUserId: actual.owner });
              } else {
                repo = browserMod.createBrowserCaseRepository(actual.owner);
              }
              const entries = await repo.listCases();
              responder(
                entries
                  .filter((entry) => !entry.archived && !entry.unavailable)
                  .map((entry) => ({ id: entry.id, name: entry.name })),
              );
            } catch {
              responder([]);
            }
          })();
        }
        return;
      }
      if (resto.kind === "pick_receptor") {
        // Abre el modal real del catálogo de receptores de MolDesign y devuelve el PDB elegido al iframe.
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) ||
            (resto.current_pdb_id !== "-" && !/^[A-Za-z0-9_-]{1,64}$/.test(resto.current_pdb_id)) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        setPickerReceptor({
          requestId: resto.request_id,
          origin: origenEsperado,
          currentPdbId: resto.current_pdb_id === "-" ? null : resto.current_pdb_id,
        });
        void cargarCatalogoParaPicker(false);
        return;
      }
      if (resto.kind === "read_editor") {
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || resto.case_name.length > 100 ||
            resto.case_name !== resto.case_name.trim() || /[\x00-\x1f]/.test(resto.case_name) ||
            !["snapshot", "check"].includes(resto.operation) || !/^[\w:-]{1,100}$/.test(resto.revision) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const deadline = Date.now() + 25000;
        const responder = (result: { status: string; molfile?: string; revision?: string }) => {
          if (terminado) return;
          terminado = true;
          ventana.postMessage({ type: "molchat-editor-result", request_id: resto.request_id, ...result }, origenEsperado);
        };
        const detalle = { caseName: resto.case_name, operation: resto.operation, revision: resto.revision,
          owner: actual.owner, deadline, handled: false, respond: responder };
        window.dispatchEvent(new CustomEvent("molchat-read-editor", { detail: detalle }));
        if (!detalle.handled && resto.operation === "snapshot") {
          router.push("/evaluation");
          let intentos = 0;
          const espera = window.setInterval(() => {
            if (terminado || ++intentos > 40) { window.clearInterval(espera); if (!terminado) responder({ status: "not_ready" }); return; }
            window.dispatchEvent(new CustomEvent("molchat-read-editor", { detail: detalle }));
            if (detalle.handled) window.clearInterval(espera);
          }, 250);
        } else if (!detalle.handled) responder({ status: "changed" });
        return;
      }
      if (resto.kind === "evaluate_case") {
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || !resto.case_name || resto.case_name.length > 100 ||
            resto.case_name !== resto.case_name.trim() || /[\x00-\x1f]/.test(resto.case_name) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const responder = (result: { status: string; task_id?: string; reason?: string }) => {
          if (terminado) return;
          terminado = true;
          ventana.postMessage({ type: "molchat-evaluation-result", request_id: resto.request_id, ...result }, origenEsperado);
        };
        const ejecutar = () => {
          const detalle = { caseName: resto.case_name, owner: actual.owner, requestId: resto.request_id,
            deadline: Date.now() + 120000, handled: false, respond: responder };
          window.dispatchEvent(new CustomEvent("molchat-evaluate-case", { detail: detalle }));
          if (!detalle.handled) {
            router.push("/evaluation");
            let intentos = 0;
            const espera = window.setInterval(() => {
              if (terminado || ++intentos > 40) {
                window.clearInterval(espera);
                if (!terminado) responder({ status: "failed" });
                return;
              }
              window.dispatchEvent(new CustomEvent("molchat-evaluate-case", { detail: detalle }));
              if (detalle.handled) window.clearInterval(espera);
            }, 250);
          }
        };
        if (executionModeRef.current === "turbo" || executionModeRef.current === "assisted") {
          ejecutar();
          return;
        }
        setAbierto(true);
        setAccionesPendientes((prev) => [
          ...prev,
          {
            id: resto.request_id,
            resumen: t("molchat_confirm_evaluate_case", { caseName: resto.case_name }),
            ejecutar,
            rechazar: () => responder({ status: "failed", reason: "rejected_by_user" }),
          },
        ]);
        return;
      }
      if (resto.kind === "audit_case_preparation") {
        // El asistente pide auditar en Preparación la corrida que acaba de evaluar. La pestaña hace la auditoría
        // a la vista y devuelve la proyección del caso; aquí sólo se valida la forma y se hace de puente.
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || !resto.case_name || resto.case_name.length > 100 ||
            resto.case_name !== resto.case_name.trim() || /[\x00-\x1f]/.test(resto.case_name) ||
            !/^[A-Za-z0-9_.:-]{1,128}$/.test(resto.task_id) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const permitidos = ["audited", "case_not_found", "case_mismatch", "not_auditable", "audit_failed", "busy", "failed", "unknown"];
        const responder = (result: Record<string, unknown>) => {
          if (terminado) return;
          terminado = true;
          const status = typeof result.status === "string" && permitidos.includes(result.status) ? result.status : "unknown";
          const cuerpo: Record<string, unknown> = { status };
          if (status === "audited") {
            // Sólo viaja lo que el paquete necesita: la molécula, el estado que dictó el backend y la proyección.
            cuerpo.molecule_id = result.molecule_id;
            cuerpo.estado = result.estado;
            cuerpo.projection = result.projection;
          } else if (typeof result.reason === "string") cuerpo.reason = result.reason.slice(0, 300);
          ventana.postMessage({ type: "molchat-preparation-result", request_id: resto.request_id, ...cuerpo }, origenEsperado);
        };
        const detalle = { caseName: resto.case_name, taskId: resto.task_id, owner: actual.owner,
          deadline: Date.now() + 120000, handled: false, respond: responder };
        // La pestaña se enseña siempre: es la auditoría a la vista lo que se pide, no un cálculo escondido.
        router.push("/preparacion");
        window.dispatchEvent(new CustomEvent("molchat-audit-preparation", { detail: detalle }));
        if (!detalle.handled) {
          // La primera visita a la pestaña puede tardar (en desarrollo la página se compila): se insiste hasta el
          // plazo de la petición, no 10 s, y si nadie contesta se dice por qué.
          const espera = window.setInterval(() => {
            if (terminado || Date.now() >= detalle.deadline) {
              window.clearInterval(espera);
              if (!terminado) responder({ status: "failed", reason: t("molchat_motivo_preparacion_no_contesta") });
              return;
            }
            window.dispatchEvent(new CustomEvent("molchat-audit-preparation", { detail: detalle }));
            if (detalle.handled) window.clearInterval(espera);
          }, 250);
        }
        return;
      }
      if (resto.kind === "notify_download") {
        // Sólo un aviso: lo que MolChat descarga (el cuaderno, la entrega) o que el vídeo ya entró en la entrega. El
        // nombre se valida y se pinta como texto; la descarga la hace MolChat. Fases: started, done, failed, video_ready.
        const fases: Record<string, { status: "in_progress" | "success" | "error"; titleKey: string; messageKey: string }> = {
          started: { status: "in_progress", titleKey: "nt_molchat_descargando", messageKey: "nt_molchat_descargando_msg" },
          done: { status: "success", titleKey: "nt_molchat_descargado", messageKey: "nt_molchat_descargado_msg" },
          failed: { status: "error", titleKey: "nt_molchat_descarga_fallo", messageKey: "nt_molchat_descarga_fallo_msg" },
          video_ready: { status: "success", titleKey: "nt_molchat_video_listo", messageKey: "nt_molchat_video_listo_msg" },
        };
        const fase = fases[resto.phase];
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || !fase || !/^[A-Za-z0-9._ -]{1,80}$/.test(resto.name) ||
            cuenta.current !== actual.owner) return;
        emitActivityNotification({ id: `molchat-descarga:${resto.request_id}`, source: "general", status: fase.status,
          ownerId: actual.owner, titleKey: fase.titleKey, messageKey: fase.messageKey, params: { name: resto.name },
          progress: null });
        return;
      }
      if (resto.kind === "molcy_render") {
        // El asistente pide un vídeo de una corrida guardada. La pestaña de Molcy lo prepara a la vista (origen, escena,
        // formato) y pulsa su propio botón; aquí sólo se valida la forma, se enseña la pestaña y se hace de puente.
        const presentacion = presentacionDelChat(resto.presentation);
        if (!presentacion || !/^[a-f0-9]{32}$/.test(resto.request_id) || !/^[A-Za-z0-9_.:-]{1,128}$/.test(resto.task_id) ||
            !["resultado", "receptor", "busqueda", "ensamble"].includes(resto.scene) ||
            !["vertical", "horizontal", "previsualizacion"].includes(resto.format) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const permitidos = ["started", "not_found", "unavailable", "busy", "failed", "unknown"];
        const responder = (result: Record<string, unknown>) => {
          if (terminado) return;
          terminado = true;
          const status = typeof result.status === "string" && permitidos.includes(result.status) ? result.status : "unknown";
          const cuerpo: Record<string, unknown> = { status };
          if (status === "started" && typeof result.job_id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(result.job_id)) cuerpo.job_id = result.job_id;
          if (status !== "started" && typeof result.reason === "string") cuerpo.reason = result.reason.slice(0, 300);
          ventana.postMessage({ type: "molchat-molcy-result", request_id: resto.request_id, ...cuerpo }, origenEsperado);
        };
        const detalle = { taskId: resto.task_id, scene: resto.scene, format: resto.format, presentacion: presentacion.presentacion,
          variante: presentacion.variante, owner: actual.owner, deadline: Date.now() + 90000, handled: false, respond: responder };
        router.push("/molcy");
        window.dispatchEvent(new CustomEvent("molchat-molcy-render", { detail: detalle }));
        if (!detalle.handled) {
          const espera = window.setInterval(() => {
            if (terminado || Date.now() >= detalle.deadline) {
              window.clearInterval(espera);
              if (!terminado) responder({ status: "failed", reason: t("molchat_motivo_molcy_no_contesta") });
              return;
            }
            window.dispatchEvent(new CustomEvent("molchat-molcy-render", { detail: detalle }));
            if (detalle.handled) window.clearInterval(espera);
          }, 250);
        }
        return;
      }
      if (resto.kind === "run_batch_cohort") {
        // El asistente lanza una cohorte confirmada en la pestaña Batch a la vista, con piloto automático y cursor.
        const cohorte = cohorteDelChat(resto.payload);
        if (!cohorte || !/^[a-f0-9]{32}$/.test(resto.request_id) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const permitidos = ["started", "blocked", "busy", "failed", "cancelled", "unknown", "unsupported"];
        const responder = (result: Record<string, unknown>) => {
          if (terminado) return;
          terminado = true;
          const status = typeof result.status === "string" && permitidos.includes(result.status) ? result.status : "unknown";
          const cuerpo: Record<string, unknown> = { status };
          if (status === "started" && typeof result.run_id === "string" && /^[A-Za-z0-9_-]{6,80}$/.test(result.run_id)) {
            cuerpo.run_id = result.run_id;
            if (typeof result.cohort_id === "string" && /^[A-Za-z0-9_-]{6,80}$/.test(result.cohort_id)) {
              cuerpo.cohort_id = result.cohort_id;
            }
          } else {
            setProgresoBatch(null);
            if (typeof result.reason === "string") cuerpo.reason = result.reason.slice(0, 300);
          }
          ventana.postMessage({ type: "molchat-batch-result", request_id: resto.request_id, ...cuerpo }, origenEsperado);
        };
        setProgresoBatch({
          title: t("molchat_piloto_batch_titulo", { pdbId: cohorte.target_pdb_id }),
          phase: "running",
          now: t("molchat_piloto_batch_definir", { n: cohorte.molecules.length, pdbId: cohorte.target_pdb_id }),
          steps: [
            { label: t("molchat_piloto_batch_paso_definir"), state: "running" },
            { label: t("molchat_piloto_batch_paso_comprobar"), state: "pending" },
            { label: t("molchat_piloto_batch_paso_guardar"), state: "pending" },
            { label: t("molchat_piloto_batch_paso_ejecutar"), state: "pending" },
          ],
          molecules: cohorte.molecules.slice(0, 12).map((m) => ({
            name: m.name,
            state: "pending" as const,
            vina: null,
            meets: false,
          })),
        });
        const detalle = {
          targetPdbId: cohorte.target_pdb_id,
          name: cohorte.name,
          molecules: cohorte.molecules,
          owner: actual.owner,
          requestId: resto.request_id,
          deadline: Date.now() + 90000,
          handled: false,
          respond: responder,
        };
        router.push("/evaluation/batch");
        window.dispatchEvent(new CustomEvent("molchat-run-cohort", { detail: detalle }));
        if (!detalle.handled) {
          const espera = window.setInterval(() => {
            if (terminado || Date.now() >= detalle.deadline) {
              window.clearInterval(espera);
              if (!terminado) responder({ status: "failed", reason: t("molchat_motivo_batch_no_contesta") });
              return;
            }
            window.dispatchEvent(new CustomEvent("molchat-run-cohort", { detail: detalle }));
            if (detalle.handled) window.clearInterval(espera);
          }, 250);
        }
        return;
      }
      if (resto.kind === "case_status") {
        // Sólo lectura: el asistente pregunta si el caso puede recibir otra molécula (la corrida anterior ya cerró)
        // en vez de adivinarlo probando a cargar. No navega ni cambia nada.
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || !resto.case_name || resto.case_name.length > 100 ||
            resto.case_name !== resto.case_name.trim() || /[\x00-\x1f]/.test(resto.case_name) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const permitidos = ["idle", "busy", "not_found", "ambiguous", "failed", "unknown"];
        const responder = (result: Record<string, unknown>) => {
          if (terminado) return;
          terminado = true;
          const status = typeof result.status === "string" && permitidos.includes(result.status) ? result.status : "unknown";
          const cuerpo: Record<string, unknown> = { status };
          if (typeof result.run_state === "string" && /^[a-z_]{1,32}$/.test(result.run_state)) cuerpo.run_state = result.run_state;
          if (typeof result.task_id === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(result.task_id)) cuerpo.task_id = result.task_id;
          ventana.postMessage({ type: "molchat-case-status-result", request_id: resto.request_id, ...cuerpo }, origenEsperado);
        };
        const detalle = { caseName: resto.case_name, owner: actual.owner, handled: false, respond: responder };
        window.dispatchEvent(new CustomEvent("molchat-case-status", { detail: detalle }));
        // Sin espacio de casos montado no hay nada vivo que bloquee: no se navega para contestar una pregunta.
        if (!detalle.handled) responder({ status: "unknown" });
        return;
      }
      if (resto.kind === "assign_case_receptor") {
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || !resto.case_name || resto.case_name.length > 100 ||
            resto.case_name !== resto.case_name.trim() || /[\x00-\x1f]/.test(resto.case_name) ||
            !/^[A-Za-z0-9_-]{1,64}$/.test(resto.pdb_id) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const responder = (status: string, reason?: string) => {
          if (terminado) return;
          terminado = true;
          ventana.postMessage({ type: "molchat-receptor-result", request_id: resto.request_id, status, ...(reason ? { reason } : {}) }, origenEsperado);
        };
        const ejecutar = () => {
          const detalle = { caseName: resto.case_name, pdbId: resto.pdb_id, owner: actual.owner,
            requestId: resto.request_id, deadline: Date.now() + 40000, handled: false, respond: responder };
          window.dispatchEvent(new CustomEvent("molchat-assign-receptor", { detail: detalle }));
          if (!detalle.handled) {
            router.push("/evaluation");
            let intentos = 0;
            const espera = window.setInterval(() => {
              if (terminado || ++intentos > 40) {
                window.clearInterval(espera);
                if (!terminado) responder("failed");
                return;
              }
              window.dispatchEvent(new CustomEvent("molchat-assign-receptor", { detail: detalle }));
              if (detalle.handled) window.clearInterval(espera);
            }, 250);
          }
        };
        if (executionModeRef.current === "turbo" || executionModeRef.current === "assisted") {
          ejecutar();
          return;
        }
        setAbierto(true);
        setAccionesPendientes((prev) => [
          ...prev,
          {
            id: resto.request_id,
            resumen: t("molchat_confirm_assign_receptor", { caseName: resto.case_name, pdbId: resto.pdb_id }),
            ejecutar,
            rechazar: () => responder("failed", "rejected_by_user"),
          },
        ]);
        return;
      }
      if (resto.kind === "load_case_smiles") {
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || resto.case_name.length > 100 ||
            resto.case_name !== resto.case_name.trim() || /[\x00-\x1f]/.test(resto.case_name) ||
            resto.smiles.length > 2000 || resto.smiles !== resto.smiles.trim() || /[\x00-\x1f]/.test(resto.smiles) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const responder = (status: "applied" | "not_found" | "ambiguous" | "busy" | "failed" | "unknown", reason?: string) => {
          if (terminado) return;
          terminado = true;
          ventana.postMessage({ type: "molchat-smiles-result", request_id: resto.request_id, status, ...(reason ? { reason } : {}) }, origenEsperado);
        };
        const ejecutar = () => {
          const deadline = Date.now() + 40000;
          const detalle = { caseName: resto.case_name, smiles: resto.smiles, owner: actual.owner,
            requestId: resto.request_id, deadline, handled: false, respond: responder };
          window.dispatchEvent(new CustomEvent("molchat-load-smiles", { detail: detalle }));
          if (!detalle.handled) {
            router.push("/evaluation");
            let intentos = 0;
            const espera = window.setInterval(() => {
              if (terminado || ++intentos > 40) {
                window.clearInterval(espera);
                if (!terminado) responder("failed");
                return;
              }
              window.dispatchEvent(new CustomEvent("molchat-load-smiles", { detail: detalle }));
              if (detalle.handled) window.clearInterval(espera);
            }, 250);
          }
        };
        if (executionModeRef.current === "turbo" || executionModeRef.current === "assisted") {
          ejecutar();
          return;
        }
        setAbierto(true);
        setAccionesPendientes((prev) => [
          ...prev,
          {
            id: resto.request_id,
            resumen: t("molchat_confirm_load_smiles", { caseName: resto.case_name, smiles: resto.smiles }),
            ejecutar,
            rechazar: () => responder("failed", "rejected_by_user"),
          },
        ]);
        return;
      }
      if (resto.kind === "set_execution_mode") {
        if (cuenta.current !== actual.owner) return;
        if (resto.mode === "review" || resto.mode === "assisted") {
          fijarModoEjecucion(resto.mode);
        } else if (resto.mode === "turbo") {
          if (executionModeRef.current !== "turbo") {
            setAbierto(true);
            setConfirmandoTurbo(true);
          }
        }
        return;
      }
      if (resto.kind === "set_voice_permission") {
        if (
          !/^[a-f0-9]{32}$/.test(resto.request_id) ||
          (resto.state !== "allowed" && resto.state !== "denied") ||
          peticiones.current.has(resto.request_id) ||
          cuenta.current !== actual.owner
        ) {
          return;
        }
        peticiones.current.add(resto.request_id);
        const enabled = resto.state === "allowed";
        const aplicar = isTauriAvailable()
          ? invoke("molchat_set_microphone_permission", {
              enabled,
              origin: origenEsperado,
            }).catch(() => {})
          : Promise.resolve();
        void aplicar.finally(() => {
          ventana.postMessage(
            {
              type: "molchat-voice-permission-result",
              request_id: resto.request_id,
              enabled,
            },
            origenEsperado,
          );
        });
        return;
      }
      if (resto.kind === "cancel_pending_action") {
        if (/^[a-f0-9]{32}$/.test(resto.request_id)) {
          peticiones.current.add(resto.request_id);
          setAccionesPendientes((prev) => prev.filter((item) => item.id !== resto.request_id));
        }
        return;
      }
      if (resto.kind === "create_case") {
        if (!/^[a-f0-9]{32}$/.test(resto.request_id) || resto.name.length > 100 ||
            resto.name !== resto.name.trim() || /[\x00-\x1f]/.test(resto.name) ||
            peticiones.current.has(resto.request_id) || cuenta.current !== actual.owner) return;
        peticiones.current.add(resto.request_id);
        let terminado = false;
        const responder = (status: "created" | "exists" | "failed" | "unknown", reason?: string) => {
          if (terminado) return;
          terminado = true;
          ventana.postMessage({ type: "molchat-case-result", request_id: resto.request_id, status, ...(reason ? { reason } : {}) }, origenEsperado);
        };
        const ejecutar = () => {
          const detalle = { name: resto.name, owner: actual.owner, handled: false, respond: responder };
          window.dispatchEvent(new CustomEvent("molchat-create-case", { detail: detalle }));
          if (!detalle.handled) {
            router.push("/evaluation");
            let intentos = 0;
            const espera = window.setInterval(() => {
              if (terminado || ++intentos > 40) {
                window.clearInterval(espera);
                if (!terminado) responder("failed");
                return;
              }
              window.dispatchEvent(new CustomEvent("molchat-create-case", { detail: detalle }));
              if (detalle.handled) window.clearInterval(espera);
            }, 250);
          }
        };
        if (executionModeRef.current === "turbo" || executionModeRef.current === "assisted") {
          ejecutar();
          return;
        }
        setAbierto(true);
        setAccionesPendientes((prev) => [
          ...prev,
          {
            id: resto.request_id,
            resumen: t("molchat_confirm_create_case", { name: resto.name }),
            ejecutar,
            rechazar: () => responder("failed", "rejected_by_user"),
          },
        ]);
        return;
      }
      const ruta = rutaPara(resto);
      if (ruta) {
        router.push(ruta);
      } else {
        setAviso(t("molchat_host_aprobacion"));
      }
    };
    window.addEventListener("message", alMensaje);
    return () => window.removeEventListener("message", alMensaje);
  }, [cargarCatalogoParaPicker, fijarModoEjecucion, iniciar, publicarSesion, router, t]);

  const abrir = () => {
    const actual = sesion.current;
    const caducada = !actual || !actual.token || actual.owner !== cuenta.current || Date.now() - actual.desde > (actual.expiraEnS - 30) * 1000;
    setAbierto(true);
    if (estadoChat) setVisto(`${estadoChat.state}:${estadoChat.text}`);
    if (fase === "listo" && !caducada) {
      // El iframe persiste con su oyente: basta re-publicar la sesión.
      setTimeout(publicarSesion, 0);
    } else {
      void iniciar();
    }
  };

  const cerrar = () => {
    const actual = sesion.current;
    if (actual) marco.current?.contentWindow?.postMessage({ type: "molchat-host-hidden" }, actual.url);
    setAbierto(false);
  };
  const esAcoplado = abierto && acoplado && ancho >= ANCHO_MIN_ACOPLADO;
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.style.setProperty(
      "--molchat-dock-width",
      esAcoplado ? `${ANCHO_PANEL_MOLCHAT}px` : "0px",
    );
    return () => {
      document.documentElement.style.setProperty("--molchat-dock-width", "0px");
    };
  }, [esAcoplado]);

  const alternarAcoplado = () => {
    setAcoplado((actual) => {
      const next = !actual;
      try { window.localStorage.setItem(ACOPLADO_GUARDADO, next ? "1" : "0"); } catch { /* noop */ }
      return next;
    });
  };

  // H2-04: el panel de MolChat es no-modal tanto acoplado como flotante para no bloquear
  // el espacio de trabajo subyacente; el cierre por Escape se gestiona explícitamente.
  useEffect(() => {
    if (!abierto || pickerReceptor) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cerrar();
      const restaurarFoco = () => {
        if (botonChat.current?.isConnected && !botonChat.current.hidden) {
          botonChat.current.focus({ preventScroll: true });
        }
      };
      restaurarFoco();
      queueMicrotask(restaurarFoco);
      window.requestAnimationFrame(restaurarFoco);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [abierto, pickerReceptor]);

  // El botón se arrastra a cualquier sitio y recuerda dónde se dejó; un clic sin moverlo abre o minimiza.
  const empezarArrastre = (e: React.PointerEvent<HTMLButtonElement>) => {
    const caja = e.currentTarget.getBoundingClientRect();
    arrastre.current = { x: e.clientX, y: e.clientY, right: window.innerWidth - caja.right, bottom: window.innerHeight - caja.bottom, movido: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const moverArrastre = (e: React.PointerEvent<HTMLButtonElement>) => {
    const a = arrastre.current;
    if (!a) return;
    const dx = e.clientX - a.x, dy = e.clientY - a.y;
    if (!a.movido && Math.hypot(dx, dy) < 5) return;
    a.movido = true;
    setPosicion(colocar({ right: a.right - dx, bottom: a.bottom - dy }, window.innerWidth, window.innerHeight));
  };
  const soltarArrastre = () => {
    const a = arrastre.current;
    arrastre.current = null;
    if (!a || !a.movido) return; // un clic sin moverse lo resuelve onClick
    setPosicion((actual) => {
      if (actual) { try { window.localStorage.setItem(POSICION_GUARDADA, JSON.stringify(actual)); } catch { /* sin almacenamiento: sólo esta sesión */ } }
      return actual;
    });
    soloArrastre.current = true;
  };
  const soloArrastre = useRef(false);

  const claveEstado = estadoChat ? `${estadoChat.state}:${estadoChat.text}` : "";
  // Un resultado ya visto con el panel abierto no se repite; lo que está en marcha o espera a la persona, sí.
  const burbuja = !abierto && estadoChat && !(estadoChat.state === "done" && claveEstado === visto) ? estadoChat : null;
  const lugar: { right: number; bottom: number | null } = posicion ?? { right: 16, bottom: null };
  // En modo flotante abierto, el botón se desplaza a la izquierda del panel (420 px) y vuelve a su esquina al cerrar.
  // En modo acoplado (split-pane), el panel ya tiene su botón de minimizar y el FAB se oculta para no tapar la barra de acciones.
  const rightBoton = abierto && !esAcoplado
    ? Math.min(Math.max(lugar.right, ANCHO_PANEL_MOLCHAT + 16), Math.max(16, (ancho || 1280) - 68))
    : lugar.right;
  const bottomBoton = lugar.bottom === null
    ? "calc(16px + var(--evaluation-actions-height, 0px) + env(safe-area-inset-bottom, 0px))"
    : `max(${lugar.bottom}px, calc(16px + var(--evaluation-actions-height, 0px) + env(safe-area-inset-bottom, 0px)))`;
  // La burbuja se abre hacia el lado con más sitio.
  const aLaIzquierda = lugar.right < ancho / 2;
  const enBatch = pathname.startsWith("/evaluation/batch");
  const progresoBatchActivo = pilotoActivo(progresoBatch);
  const progresoEvalActivo = pilotoActivo(progreso);
  const pilotoProgreso = enBatch
    ? (progresoBatchActivo ? progresoBatch : null)
    : (progresoEvalActivo && rutaActivaParaProgreso(progreso!, pathname) ? progreso : null);
  const pilotoMostrarCursor = enBatch
    ? Boolean(progresoBatch && progresoBatch.phase === "running")
    : true;
  const progresoParaBurbuja = progreso ?? progresoBatch;

  return (
    <>
      <PilotoAutomatico
        progreso={pilotoProgreso}
        activoEnEstaRuta={pilotoProgreso !== null}
        mostrarCursor={pilotoMostrarCursor}
        respetarTextoEnEspera={enBatch}
      />
      {burbuja && (
        <button
          type="button"
          onClick={abrir}
          className={`molchat-burbuja molchat-burbuja--${burbuja.state}${progresoParaBurbuja ? " molchat-burbuja--plan" : ""}`}
          aria-label={`${t("opt_ai_chat_open")}: ${burbuja.text}`}
          style={{
            position: "fixed", zIndex: 50,
            bottom: lugar.bottom === null ? "calc(22px + var(--evaluation-actions-height, 0px) + env(safe-area-inset-bottom, 0px))" : lugar.bottom + 6,
            ...(aLaIzquierda ? { right: lugar.right + 64 } : { left: ancho - lugar.right + 12 }),
          }}
        >
          {progresoParaBurbuja ? <TarjetaDelPlan progreso={progresoParaBurbuja} /> : <span role="status" aria-live="polite">{burbuja.text}</span>}
          {!progresoParaBurbuja && (burbuja.state === "working" || burbuja.state === "thinking") && (
            <span className="molchat-burbuja-puntos" aria-hidden="true"><i /><i /><i /></span>
          )}
        </button>
      )}
      <button
        ref={botonChat}
        type="button"
        hidden={esAcoplado}
        onClick={() => {
          if (soloArrastre.current) { soloArrastre.current = false; return; }
          if (abierto) cerrar(); else abrir();
        }}
        onPointerDown={empezarArrastre}
        onPointerMove={moverArrastre}
        onPointerUp={soltarArrastre}
        onPointerCancel={() => { arrastre.current = null; }}
        title={t("molchat_host_mover")}
        aria-label={abierto ? t("molchat_host_minimizar") : t("opt_ai_chat_open")}
        aria-expanded={abierto}
        aria-controls="molchat-host-panel"
        className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        style={{
          position: "fixed",
          bottom: bottomBoton,
          right: rightBoton,
          transition: arrastre.current?.movido ? "none" : "right 180ms ease-out",
          touchAction: "none",
          zIndex: 50,
          width: 52,
          height: 52,
          borderRadius: 16,
          background: "var(--molchat-violeta, #7c3aed)",
          color: "#fff",
          border: "none",
          display: esAcoplado ? "none" : "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          boxShadow: "0 6px 22px rgba(124,58,237,0.38)",
        }}
      >
        {abierto ? <Minus size={24} aria-hidden="true" /> : <EmblemaMolChat size={24} />}
        {!abierto && burbuja && (burbuja.state === "attention" || burbuja.state === "error") && (
          <span aria-hidden="true" className={`molchat-burbuja-marca molchat-burbuja-marca--${burbuja.state}`} />
        )}
      </button>

      {(abierto || sesion.current) && (
        <div hidden={!abierto} style={{ display: abierto ? undefined : "none", position: "fixed", inset: 0, zIndex: acoplado ? 40 : 48, pointerEvents: "none" }}>
          <div
            id="molchat-host-panel"
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="false"
            data-docked={esAcoplado ? "true" : "false"}
            aria-labelledby="molchat-host-title"
            style={{
              position: "absolute", right: 0, top: 76, bottom: 0, width: ANCHO_PANEL_MOLCHAT,
              maxWidth: "100vw", background: "var(--bg-secondary)",
              borderLeft: "1px solid var(--border)", display: "flex",
              flexDirection: "column", pointerEvents: "auto",
              boxShadow: esAcoplado ? "none" : "-8px 0 40px rgba(0,0,0,0.2)",
            }}
          >
            <h2 id="molchat-host-title" className="sr-only">{t("molchat_host_titulo")}</h2>
            {/* DEC-03: aviso de Turbo arriba del chat, descartable con X clara y revocable en 1 clic */}
            {executionMode === "turbo" && !confirmandoTurbo && !avisoTurboOculto && (
              <div
                role="status"
                data-testid="molchat-host-turbo-bar"
                style={{
                  flexShrink: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  padding: "5px 10px",
                  borderBottom: "1px solid var(--border)",
                  background: "var(--status-warning-bg, rgba(245,158,11,0.12))",
                  color: "var(--status-warning-text, #f59e0b)",
                  fontSize: 11,
                }}
              >
                <span style={{ minWidth: 0, flex: 1 }}>⚡ {t("molchat_turbo_activo")}</span>
                <button
                  type="button"
                  onClick={() => fijarModoEjecucion("review")}
                  style={{
                    flexShrink: 0,
                    padding: "2px 7px",
                    borderRadius: 6,
                    border: "1px solid currentColor",
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                    fontSize: 10.5,
                    fontWeight: 600,
                  }}
                >
                  {t("molchat_turbo_detener")}
                </button>
                <button
                  type="button"
                  onClick={() => setAvisoTurboOculto(true)}
                  aria-label={t("molchat_turbo_cerrar_aviso")}
                  title={t("molchat_turbo_cerrar_aviso")}
                  data-testid="molchat-host-turbo-dismiss"
                  style={{
                    flexShrink: 0,
                    width: 22,
                    height: 22,
                    display: "grid",
                    placeItems: "center",
                    borderRadius: 6,
                    border: "none",
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}
            <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
              {ancho >= ANCHO_MIN_ACOPLADO && (
                <button
                  type="button"
                  onClick={alternarAcoplado}
                  aria-pressed={esAcoplado}
                  aria-label={t(esAcoplado ? "molchat_host_flotar" : "molchat_host_acoplar")}
                  title={t(esAcoplado ? "molchat_host_flotar_ayuda" : "molchat_host_acoplar_ayuda")}
                  className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                  style={{ position: "absolute", top: 9, right: 48, zIndex: 1, width: 34, height: 34,
                    display: "grid", placeItems: "center", border: 0, borderRadius: 8,
                    background: "var(--bg-secondary)", color: esAcoplado ? "var(--accent-strong, #a78bfa)" : "var(--text-secondary)", cursor: "pointer" }}
                >{esAcoplado ? <SquareArrowOutUpLeft size={15} aria-hidden="true" /> : <PanelRight size={16} aria-hidden="true" />}</button>
              )}
              <button
                ref={botonMinimizar}
                type="button"
                onClick={cerrar}
                aria-label={t("molchat_host_minimizar")}
                title={t("molchat_host_minimizar_ayuda")}
                className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                style={{ position: "absolute", top: 9, right: 10, zIndex: 1, width: 34, height: 34,
                  display: "grid", placeItems: "center", border: 0, borderRadius: 8,
                  background: "var(--bg-secondary)", color: "var(--text-secondary)", cursor: "pointer" }}
              ><Minus size={18} aria-hidden="true" /></button>
              {aviso && (
                <div role="status" style={{ padding: "8px 16px", fontSize: 13 }}>
                  {aviso}{" "}
                  <button type="button" onClick={() => setAviso(null)}>×</button>
                </div>
              )}
              {fase === "cargando" && (
                <p style={{ padding: 16 }}>{t("molchat_host_cargando")}</p>
              )}
              {fase === "ausente" && (
                <p style={{ padding: 16 }}>
                  {t("molchat_host_ausente")}
                  {motivo ? ` (${motivo})` : ""}
                </p>
              )}
              {fase === "error" && (
                <div style={{ padding: 16 }}>
                  <p>{t("molchat_host_error")}{motivo ? `: ${motivo}` : ""}</p>
                  <button type="button" onClick={() => void iniciar()}>
                    {t("molchat_host_reintentar")}
                  </button>
                </div>
              )}
              {fase === "listo" && sesion.current && (
                <iframe
                  ref={marco}
                  title={t("molchat_host_titulo")}
                  src={sesion.current.url}
                  allow="microphone"
                  style={{ flex: 1, minHeight: 0, width: "100%", border: "none" }}
                />
              )}
            </div>
            {/* DEC-03: confirmación en el host (fuera del iframe) para activar Turbo */}
            {confirmandoTurbo && (
              <div
                role="region"
                aria-label={t("molchat_turbo_confirm_titulo")}
                data-testid="molchat-host-turbo-confirm"
                style={{
                  flexShrink: 0,
                  padding: "12px 14px",
                  margin: "8px 12px 10px",
                  borderRadius: 10,
                  border: "1px solid var(--status-warning-text, #f59e0b)",
                  background: "var(--bg-primary)",
                  fontSize: 12.5,
                  boxShadow: "0 -4px 16px rgba(0,0,0,0.22)",
                }}
              >
                <p style={{ fontWeight: 600, marginBottom: 6 }}>{t("molchat_turbo_confirm_titulo")}</p>
                <p style={{ marginBottom: 10, color: "var(--text-secondary)", lineHeight: 1.45 }}>
                  {t("molchat_turbo_confirm_cuerpo")}
                </p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => fijarModoEjecucion("turbo")}
                    style={{
                      padding: "6px 11px",
                      borderRadius: 6,
                      border: "none",
                      background: "var(--molchat-violeta, #7c3aed)",
                      color: "#fff",
                      cursor: "pointer",
                      fontWeight: 600,
                    }}
                  >
                    {t("molchat_turbo_confirm_aprobar")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmandoTurbo(false)}
                    style={{
                      padding: "6px 11px",
                      borderRadius: 6,
                      border: "1px solid var(--border)",
                      background: "transparent",
                      color: "var(--text-primary)",
                      cursor: "pointer",
                    }}
                  >
                    {t("molchat_turbo_confirm_cancelar")}
                  </button>
                </div>
              </div>
            )}
            {/* DEC-02: tarjeta de confirmación del host anclada al pie del chat, fuera del iframe */}
            {accionesPendientes.length > 0 && (
              <div
                role="region"
                aria-label={t("molchat_confirm_titulo")}
                data-testid="molchat-host-confirm-card"
                style={{
                  flexShrink: 0,
                  padding: "12px 14px",
                  margin: "8px 12px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--accent, #7c3aed)",
                  background: "var(--bg-primary)",
                  fontSize: 13,
                  boxShadow: "0 -4px 16px rgba(0,0,0,0.22)",
                }}
              >
                <p style={{ fontWeight: 600, marginBottom: 6 }}>{t("molchat_confirm_titulo")}</p>
                <p style={{ marginBottom: 10, maxHeight: 112, overflowY: "auto", overflowWrap: "anywhere" }}>{accionesPendientes[0].resumen}</p>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      const actualAccion = accionesPendientes[0];
                      setAccionesPendientes((prev) => prev.slice(1));
                      actualAccion?.ejecutar();
                    }}
                    style={{
                      padding: "6px 10px",
                      borderRadius: 6,
                      border: "none",
                      background: "var(--molchat-violeta, #7c3aed)",
                      color: "#fff",
                      cursor: "pointer",
                      fontWeight: 600,
                    }}
                  >
                    {t("molchat_confirm_aprobar")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const actualAccion = accionesPendientes[0];
                      setAccionesPendientes((prev) => prev.slice(1));
                      actualAccion?.rechazar();
                    }}
                    style={{
                      padding: "6px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--border)",
                      background: "transparent",
                      color: "var(--text-primary)",
                      cursor: "pointer",
                    }}
                  >
                    {t("molchat_confirm_rechazar")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {pickerReceptor && (
        <div style={{ position: "fixed", inset: 0, zIndex: 70 }}>
          <TargetSelectorModal
            isOpen={true}
            targets={catalogoTargets}
            loading={catalogoCargando}
            loadFailed={catalogoError}
            onRetry={() => void cargarCatalogoParaPicker(true)}
            selectedTargetId={pickerReceptor.currentPdbId}
            onClose={() => {
              marco.current?.contentWindow?.postMessage(
                {
                  type: "molchat-receptor-picked",
                  request_id: pickerReceptor.requestId,
                  status: "cancelled",
                },
                pickerReceptor.origin,
              );
              setPickerReceptor(null);
            }}
            onSelect={(pdbId) => {
              const chosen = catalogoTargets.find(
                (item) => item.pdb_id.toUpperCase() === pdbId.toUpperCase(),
              );
              marco.current?.contentWindow?.postMessage(
                {
                  type: "molchat-receptor-picked",
                  request_id: pickerReceptor.requestId,
                  status: "picked",
                  pdb_id: pdbId,
                  ...(chosen?.name ? { name: chosen.name } : {}),
                },
                pickerReceptor.origin,
              );
              setPickerReceptor(null);
            }}
            onTargetUploadSuccess={() => {
              void import("@/lib/catalogoDeReceptores").then((mod) => {
                mod.invalidarCatalogo();
                return cargarCatalogoParaPicker(true);
              });
            }}
          />
        </div>
      )}
    </>
  );
}

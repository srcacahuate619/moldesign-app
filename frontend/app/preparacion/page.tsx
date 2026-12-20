"use client";

import { presentError } from "../../lib/frontendError";
import { apuntarCursorDelChat } from "@/lib/cursorDelChat";

/* Hallmark · pre-emit critique: P5 H4 E4 S5 R5 V4
 * Preparación estructural: estados vacíos honestos y requisitos legibles.
 *
 * Cableado (2026-09-27): la auditoría la decide el backend
 * (`POST /evaluation/dossier/{id}/preparacion`, `services/dossier/preparacion.py`).
 * Esta página no recalcula estados, no agrega y no convierte una ausencia en
 * «cumple»: pinta lo que llega, por clave. Los casos se leen en sólo lectura
 * con el mismo repositorio que el traspaso del invitado; montar otro
 * `CaseProvider` aquí duplicaría el autoguardado del caso abierto en Evaluación.
 */

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { EvaluationSelect } from "@/components/preparacion/EvaluationSelect";
import { InsigniaDeCorridaGuardada } from "@/components/science/InsigniaDeCorridaGuardada";
import { useLanguage } from "@/context/LanguageContext";
import { useAuth } from "@/lib/auth";
import { useKeepAliveActive } from "@/context/KeepAliveContext";
import { crearRepositorioDeCasos } from "@/lib/cases/factory";
import { pedirEvaluacion } from "@/lib/peticionDeEvaluacion";
import { escucharPeticionesDePreparacion, pedirPreparacion } from "@/lib/peticionDePreparacion";
import { anotarDecision } from "@/lib/decisionesDeCaso";
import { CaseError, presentCaseErrorDetail, type CaseIndexEntry, type CaseRecord, type CaseRun } from "@/lib/cases/types";
import {
  buildCaseProjection,
  DossierError,
  dossierPackageFilename,
  requestDossierPackage,
  requestPreparacion,
  saveBlobAs,
} from "@/lib/dossier";
import {
  corridaDelCaso,
  corridasDelCaso,
  valorVisible,
  type AuditoriaPreparacion,
  type BloquePreparacionId,
  type EstadoBloque,
  type EstadoPreparacion,
  type RequisitoPreparacion,
} from "@/lib/preparacion";
import {
  ArrowRight, Boxes, Check, ChevronDown, CircleHelp, ClipboardCheck,
  Database, FileArchive, FlaskConical, Layers3, LoaderCircle, LockKeyhole, RefreshCw,
  ScanSearch, ShieldAlert, SquareDashed,
} from "lucide-react";

type GateId = BloquePreparacionId;
const iconosPorBloque = {
  receptor: Boxes,
  ligando: FlaskConical,
  pose: ScanSearch,
  entorno: Layers3,
  procedencia: Database,
} satisfies Record<GateId, typeof Boxes>;

const colorEstadoGlobal: Record<EstadoPreparacion, string> = {
  BLOQUEADO: "var(--categoria-refutacion)",
  REVISION: "var(--categoria-corrigendum)",
  TRANSFERIBLE: "var(--categoria-hallazgo)",
};

/** Un bloque REGISTRADO tiene todos sus datos; no es «transferible», así que no usa su color. */
const colorEstadoBloque: Record<EstadoBloque, string> = {
  BLOQUEADO: "var(--categoria-refutacion)",
  REVISION: "var(--categoria-corrigendum)",
  REGISTRADO: "var(--text-secondary)",
};

function mensaje(error: unknown, t: (key: string, values?: Readonly<Record<string, string | number>>) => string): string {
  if (error instanceof DossierError) return presentError(error, t);
  return error instanceof Error ? presentError(error, t) : String(error);
}

/** Sólo los errores locales de caso tienen detalle estructurado; los externos se conservan. */
function mensajeDecision(error: unknown, t: (key: string, values?: Readonly<Record<string, string | number>>) => string): string {
  const texto = mensaje(error, t);
  if (!(error instanceof CaseError)) return texto;
  const detalle = presentCaseErrorDetail(error, t);
  return detalle ? `${texto} (${detalle})` : texto;
}

export default function PreparacionPage() {
  const auth = useAuth();
  return <PreparacionDelUsuario key={auth.user?.user_id ?? "invitado"} user={auth.user} isLoading={auth.isLoading} />;
}

/** La última evaluación completada del caso, con molécula: la que se abre por defecto. */
function ultimaCompletada(record: CaseRecord): string {
  return [...corridasDelCaso(record)].reverse()
    .find((run) => run.executionState === "completed" && run.moleculeId)?.taskId || "";
}

function PreparacionDelUsuario({ user, isLoading: authLoading }: Pick<ReturnType<typeof useAuth>, "user" | "isLoading">) {
  const { t, locale } = useLanguage();
  const mensajeActual = useEffectEvent((error: unknown) => mensaje(error, t));
  const errorDeIdentidad = useEffectEvent(() => new Error(t("pe_ui_auditIdentityError")));
  const [expanded, setExpanded] = useState<GateId | null>("receptor");

  const ownerId = user?.user_id ?? null;
  const repository = useMemo(() => (ownerId ? crearRepositorioDeCasos(ownerId) : null), [ownerId]);

  const [casos, setCasos] = useState<readonly CaseIndexEntry[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [intentoLista, setIntentoLista] = useState(0);
  const decisionPorEnfocar = useRef<string | null>(null);
  const [casoId, setCasoId] = useState<string>("");
  // Se actualiza al seleccionar, antes de esperar a que React vuelva a pintar.
  const casoIdActual = useRef("");
  const [caso, setCaso] = useState<CaseRecord | null>(null);
  const [corridaId, setCorridaId] = useState("");
  const [cargandoCaso, setCargandoCaso] = useState(false);
  const [caseError, setCaseError] = useState<string | null>(null);
  const seleccion = useRef("");
  // Si la evaluación la eligió el investigador (y no la última por defecto): al volver a la pestaña se respeta.
  const seleccionExplicita = useRef(false);
  const lectura = useRef(0);
  const corridas = useMemo(() => caso ? corridasDelCaso(caso) : [], [caso]);
  const corrida = useMemo(() => caso ? corridaDelCaso(caso, corridaId || undefined) : null, [caso, corridaId]);
  const [auditoria, setAuditoria] = useState<AuditoriaPreparacion | null>(null);
  const origenDeAuditoria = useRef<{ caso: typeof caso; corrida: typeof corrida } | null>(null);
  const [auditando, setAuditando] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [intento, setIntento] = useState(0);
  const [exportando, setExportando] = useState(false);
  const [exportMsg, setExportMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  // La decisión abierta pertenece a una selección concreta de caso y corrida.
  const [decidiendo, setDecidiendo] = useState<{
    clave: string; texto: string; error: { tipo: "corta" } | { tipo: "fallo"; causa: unknown } | null;
  } | null>(null);
  const [guardandoDecision, setGuardandoDecision] = useState(false);
  const [erroresDeDecision, setErroresDeDecision] = useState<{
    casoId: string; caso: string; clave: string; huella: string; detalle: unknown;
  }[]>([]);
  const decisionSeleccion = useRef(0);
  const abandonarDecision = useCallback(() => {
    ++decisionSeleccion.current;
    setDecidiendo(null);
  }, []);
  // Sólo manda la última selección, incluso si cambia durante una descarga.
  const token = useRef(0);
  const exportController = useRef<AbortController | null>(null);

  const invalidar = useCallback(() => {
    ++token.current;
    exportController.current?.abort();
    setExportando(false);
    setExportMsg(null);
    setAuditoria(null);
    setAuditError(null);
  }, []);

  useEffect(() => () => {
    ++token.current;
    exportController.current?.abort();
  }, []);

  useEffect(() => {
    if (!repository) return;
    let vivo = true;
    repository
      .listCases()
      .then((lista) => {
        if (!vivo) return;
        setCasos(lista.filter((entrada) => !entrada.archived && !entrada.unavailable));
        setListError(null);
      })
      .catch((error: unknown) => {
        if (vivo) setListError(mensajeActual(error));
      });
    return () => {
      vivo = false;
    };
  }, [repository, intentoLista]);

  useEffect(() => {
    let vivo = true;
    const mio = ++lectura.current;
    invalidar();
    setCaso(null);
    setCaseError(null);
    setCargandoCaso(Boolean(repository && casoId));
    if (!repository || !casoId) {
      setCorridaId("");
      return;
    }
    repository.readCase(casoId).then((record) => {
      if (!vivo || mio !== lectura.current) return;
      // Al reauditar se conserva la elección. Abrir otro caso empieza en la
      // última evaluación disponible, visible en el selector.
      const elegida = seleccion.current || ultimaCompletada(record);
      seleccion.current = elegida;
      setCorridaId(elegida);
      setCaso(record);
    }).catch((error: unknown) => {
      if (vivo && mio === lectura.current) setCaseError(mensajeActual(error));
    }).finally(() => {
      if (vivo && mio === lectura.current) setCargandoCaso(false);
    });
    return () => { vivo = false; };
  }, [repository, casoId, intento, invalidar]);

  // Preparación no se desmonta al cambiar de pestaña (PersistentKeepAliveLayout): conserva el caso abierto y su
  // auditoría, que es lo caro. Al VOLVER se refresca en silencio: la lista de casos y el caso abierto. Si el caso no
  // cambió no se toca nada (ni se repite la auditoría). Si tiene una evaluación nueva y la que se veía era la última por
  // defecto, pasa a la nueva —el flujo de evaluar y venir a auditarla—; si el investigador había elegido otra, se respeta.
  const activa = useKeepAliveActive();
  const vistaAntes = useRef(activa);
  useEffect(() => {
    const volvio = activa && !vistaAntes.current;
    vistaAntes.current = activa;
    if (!volvio || !repository) return;
    let vivo = true;
    repository.listCases()
      .then((lista) => { if (vivo) setCasos(lista.filter((entrada) => !entrada.archived && !entrada.unavailable)); })
      .catch(() => { /* se queda la lista que había */ });
    const abierto = caso;
    if (abierto && casoId === abierto.id) {
      const mio = lectura.current;
      repository.readCase(casoId).then((record) => {
        if (!vivo || mio !== lectura.current || record.updatedAt === abierto.updatedAt) return;
        const sigue = corridasDelCaso(record).some((run) => run.taskId === seleccion.current);
        const elegida = seleccionExplicita.current && sigue ? seleccion.current : ultimaCompletada(record) || seleccion.current;
        seleccion.current = elegida;
        setCorridaId(elegida);
        setCaso(record);
      }).catch(() => { /* se queda el caso que había */ });
    }
    return () => { vivo = false; };
  }, [activa, repository, casoId, caso]);

  useEffect(() => {
    const mio = ++token.current;
    if (origenDeAuditoria.current?.caso !== caso || origenDeAuditoria.current?.corrida !== corrida) {
      setAuditoria(null);
    }
    origenDeAuditoria.current = { caso, corrida };
    setAuditError(null);
    setAuditando(false);
    if (!caso || corrida?.kind !== "auditable") return;
    const controller = new AbortController();
    setAuditando(true);
    (async () => {
      try {
        const projection = buildCaseProjection({ ...caso, activeRun: corrida.run }, corrida.reportable, corrida.relation);
        const resultado = await requestPreparacion(
          corrida.reportable.moleculeId, projection, controller.signal,
        );
        if (resultado.corrida?.task_id !== corrida.reportable.taskId) throw errorDeIdentidad();
        if (mio === token.current) setAuditoria(resultado);
      } catch (error) {
        if ((error as { name?: string } | null)?.name === "AbortError") return;
        if (mio === token.current) setAuditError(mensajeActual(error));
      } finally {
        if (mio === token.current) setAuditando(false);
      }
    })();
    return () => controller.abort();
  }, [caso, corrida, locale]);

  const exportar = useCallback(async () => {
    if (!caso || corrida?.kind !== "auditable" || !auditoria || auditando || exportando) return;
    const mio = token.current;
    const controller = new AbortController();
    exportController.current = controller;
    setExportando(true);
    setExportMsg(null);
    try {
      const projection = buildCaseProjection({ ...caso, activeRun: corrida.run }, corrida.reportable, corrida.relation);
      const artefacto = await requestDossierPackage(corrida.reportable.moleculeId, projection, controller.signal);
      if (mio !== token.current || controller.signal.aborted) return;
      const nombre = artefacto.filename ?? dossierPackageFilename(caso.id, corrida.reportable.taskId);
      saveBlobAs(artefacto.blob, nombre);
      setExportMsg({ ok: true, texto: `${t("pe_ui_exportSaved")}: ${nombre}` });
    } catch (error) {
      if (mio === token.current && !controller.signal.aborted) setExportMsg({ ok: false, texto: `${t("pe_ui_exportError")}: ${mensaje(error, t)}` });
    } finally {
      if (exportController.current === controller) {
        exportController.current = null;
        setExportando(false);
      }
    }
  }, [caso, corrida, auditoria, auditando, exportando, t]);

  // Moldex pide auditar una corrida guardada. Trae el `task_id`, no el caso: se busca
  // cuál lo tiene en su libro, primero por la última corrida del índice y, si no, leyendo
  // los casos. Si ninguno lo tiene, se dice; el caso es lo que la auditoría necesita.
  const [desdeMoldex, setDesdeMoldex] = useState<{
    taskId: string; estado: "buscando" | "sin-caso" | "error";
  } | null>(null);
  const busquedaMoldex = useRef(0);
  const abandonarBusquedaMoldex = () => {
    ++busquedaMoldex.current;
    setDesdeMoldex(null);
  };

  useEffect(() => {
    let viva = true;
    const dejarDeEscuchar = escucharPeticionesDePreparacion(({ taskId }) => {
      if (!repository) return false;
      const id = ++busquedaMoldex.current;
      const vigente = () => viva && id === busquedaMoldex.current;
      setDesdeMoldex({ taskId, estado: "buscando" });
      void (async () => {
        const indice = (await repository.listCases()).filter((entrada) => !entrada.unavailable);
        if (!vigente()) return;
        const directo = indice.find((entrada) => entrada.activeRun?.taskId === taskId);
        let encontrado = directo?.id ?? null;
        let falloDeLectura = false;
        for (const entrada of encontrado ? [] : indice) {
          const record = await repository.readCase(entrada.id).catch(() => {
            falloDeLectura = true;
            return null;
          });
          if (!vigente()) return;
          if (record && corridasDelCaso(record).some((run) => run.taskId === taskId)) {
            encontrado = entrada.id;
            break;
          }
        }
        if (!encontrado) {
          setDesdeMoldex({ taskId, estado: falloDeLectura ? "error" : "sin-caso" });
          return;
        }
        setDesdeMoldex(null);
        ++lectura.current;
        invalidar();
        abandonarDecision();
        seleccion.current = taskId;
        seleccionExplicita.current = true;
        setCorridaId(taskId);
        setCaso(null);
        casoIdActual.current = encontrado;
        setCasoId(encontrado);
        // Para una corrida distinta del caso abierto también hay que volver a leerlo.
        setIntento((anterior) => anterior + 1);
      })().catch(() => {
        if (vigente()) setDesdeMoldex({ taskId, estado: "error" });
      });
      return true;
    });
    return () => {
      viva = false;
      dejarDeEscuchar();
    };
  }, [repository, invalidar, abandonarDecision]);

  // El chat de MolChat pide auditar la corrida que acaba de evaluar (acción de host `audit_case_preparation`).
  // Se atiende por el MISMO camino que la petición de Moldex —abre el caso que tiene esa corrida y esta pestaña
  // la audita a la vista—, y cuando la auditoría llega se devuelve la proyección que armó esta pestaña, para que
  // el asistente pida a MolDesign el paquete. No se decide nada: la auditoría la hizo el backend, las decisiones
  // humanas del caso viajan como están (ninguna se crea aquí) y un REVISION o un BLOQUEADO se devuelve tal cual.
  const peticionChat = useRef<{
    caseName: string; taskId: string; owner: string; deadline: number; respond: (result: Record<string, unknown>) => void;
  } | null>(null);
  useEffect(() => {
    const recibir = (evento: Event) => {
      const detalle = (evento as CustomEvent<NonNullable<typeof peticionChat.current> & { handled: boolean }>).detail;
      if (!detalle || typeof detalle.respond !== "function") return;
      // Sin cuenta todavía (la pestaña acaba de montar y la sesión no ha cargado) no se contesta: el anfitrión
      // vuelve a preguntar hasta su plazo. Contestar «failed» aquí fue lo que hizo fallar el primer ensayo.
      if (!ownerId) return;
      detalle.handled = true;
      if (detalle.owner !== ownerId) { detalle.respond({ status: "failed", reason: t("molchat_motivo_otra_cuenta") }); return; }
      if (Date.now() >= detalle.deadline) { detalle.respond({ status: "failed", reason: t("molchat_motivo_plazo_vencido") }); return; }
      if (peticionChat.current) { detalle.respond({ status: "busy" }); return; }
      peticionChat.current = detalle;
      window.setTimeout(() => {
        if (peticionChat.current !== detalle) return;
        peticionChat.current = null;
        detalle.respond({ status: "unknown" });
      }, Math.max(0, detalle.deadline - Date.now()));
      pedirPreparacion({ taskId: detalle.taskId });
      // El cursor de MolChat va a la corrida que se audita (lib/cursorDelChat.ts).
      apuntarCursorDelChat(document.getElementById("prep-evaluation") ?? document.getElementById("prep-source-title"));
    };
    window.addEventListener("molchat-audit-preparation", recibir);
    return () => window.removeEventListener("molchat-audit-preparation", recibir);
  }, [ownerId, t]);

  useEffect(() => {
    const pedido = peticionChat.current;
    if (!pedido) return;
    const terminar = (result: Record<string, unknown>) => { peticionChat.current = null; pedido.respond(result); };
    if (desdeMoldex?.taskId === pedido.taskId) {
      if (desdeMoldex.estado === "sin-caso") terminar({ status: "case_not_found" });
      if (desdeMoldex.estado === "error") terminar({ status: "audit_failed", reason: t("pr_busqueda_corrida_fallida") });
      return;
    }
    if (desdeMoldex?.estado === "buscando" || cargandoCaso || !caso || seleccion.current !== pedido.taskId) return;
    const normalizar = (texto: string) => texto.normalize("NFC").trim().toLocaleLowerCase();
    if (normalizar(caso.name) !== normalizar(pedido.caseName)) { terminar({ status: "case_mismatch" }); return; }
    if (corrida && corrida.kind !== "auditable") { terminar({ status: "not_auditable", reason: corrida.kind }); return; }
    if (corrida?.kind !== "auditable" || corrida.reportable.taskId !== pedido.taskId) return;
    if (auditError) { terminar({ status: "audit_failed", reason: auditError.slice(0, 300) }); return; }
    if (!auditoria || auditando || auditoria.corrida?.task_id !== pedido.taskId) return;
    apuntarCursorDelChat(document.getElementById("prep-board-title"));
    terminar({
      status: "audited", molecule_id: corrida.reportable.moleculeId, estado: auditoria.estado,
      projection: buildCaseProjection({ ...caso, activeRun: corrida.run }, corrida.reportable, corrida.relation),
    });
  }, [auditoria, auditError, auditando, caso, corrida, desdeMoldex, cargandoCaso, t]);

  const cambiarCaso = (id: string) => {
    abandonarBusquedaMoldex();
    ++lectura.current;
    invalidar();
    abandonarDecision();
    seleccion.current = "";
    seleccionExplicita.current = false;
    setCorridaId("");
    setCaso(null);
    casoIdActual.current = id;
    setCasoId(id);
  };
  const cambiarCorrida = (id: string) => {
    abandonarBusquedaMoldex();
    invalidar();
    abandonarDecision();
    seleccion.current = id;
    seleccionExplicita.current = true;
    setCorridaId(id);
  };
  const fecha = (iso: string) => {
    const date = new Date(iso);
    return Number.isFinite(date.getTime())
      ? new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(date)
      : t("pe_ui_sourceNotRecorded");
  };
  const fechaCorrida = (run: CaseRun) => fecha(run.startedAt);
  const modoCorrida = (run: CaseRun) => !run.protocol ? t("pe_ui_evaluationModeMissing")
    : run.protocol.conformers > 1 ? t("pe_ui_evaluationEnsemble", { k: run.protocol.conformers }) : t("pe_ui_evaluationSingle");
  const motivoCorrida = (run: CaseRun) => run.executionState === "failed" ? t("pe_ui_evaluationFailed")
    : run.executionState === "cancelled" ? t("pe_ui_evaluationCancelled")
      : run.executionState !== "completed" ? t("pe_ui_evaluationRunning")
        : !run.moleculeId ? t("pe_ui_evaluationNoResult") : null;

  const registrarDecision = useCallback(async (clave: string, justificacion: string) => {
    const huella = auditoria?.huella_de_decision;
    if (!repository || !casoId || !huella) return;
    if (justificacion.trim().length < 3) {
      setDecidiendo((abierta) => (abierta ? { ...abierta, error: { tipo: "corta" } } : abierta));
      return;
    }
    const seleccionAlGuardar = decisionSeleccion.current;
    setGuardandoDecision(true);
    try {
      const actualizado = await anotarDecision(repository, casoId, {
        controlCode: `preparacion:${clave}`,
        fingerprint: huella,
        note: justificacion.trim(),
      });
      setErroresDeDecision((errores) => errores.filter((e) =>
        e.casoId !== casoId || e.clave !== clave || e.huella !== huella));
      // La escritura sigue siendo válida para su caso, pero no debe reemplazar
      // la pantalla si el investigador ya eligió otro caso o corrida.
      if (seleccionAlGuardar !== decisionSeleccion.current) {
        // Si se cambió de corrida, o se volvió al mismo caso, vuelve a leer lo
        // guardado sin sustituir la corrida que ahora eligió el investigador.
        if (casoIdActual.current === casoId) setIntento((anterior) => anterior + 1);
        return;
      }
      setDecidiendo(null);
      // El caso nuevo vuelve a auditarse: la decisión viaja en la proyección.
      setCaso(actualizado);
    } catch (error: unknown) {
      if (seleccionAlGuardar !== decisionSeleccion.current) {
        setErroresDeDecision((errores) => [
          ...errores.filter((e) => e.casoId !== casoId || e.clave !== clave || e.huella !== huella),
          { casoId, caso: caso?.name ?? casoId, clave, huella, detalle: error },
        ]);
        return;
      }
      setDecidiendo((abierta) => (abierta ? { ...abierta, error: { tipo: "fallo", causa: error } } : abierta));
    } finally {
      // No permitir otra escritura hasta que ésta termine, incluso si se cambió
      // de corrida: dos escrituras sobre el mismo caso podrían pisarse.
      setGuardandoDecision(false);
    }
  }, [repository, casoId, caso?.name, auditoria?.huella_de_decision]);

  const bloque = (id: GateId) => auditoria?.bloques.find((b) => b.id === id) ?? null;
  const nombreRequisito = (r: RequisitoPreparacion) => {
    const clave = `pe_requisito_${r.clave.replaceAll(".", "_")}`;
    const nombre = t(clave);
    return nombre === clave ? r.etiqueta : nombre;
  };
  /** Se decide sobre lo que está abierto, no sobre lo que ya tiene dato ni sobre lo ya decidido. */
  const decidible = (r: RequisitoPreparacion) => Boolean(
    auditoria?.huella_de_decision && repository && !r.decision
    && (auditoria.bloqueantes.includes(r.clave) || auditoria.en_revision.includes(r.clave)),
  );
  const colorRequisito = (r: RequisitoPreparacion) =>
    auditoria?.bloqueantes.includes(r.clave)
      ? "var(--categoria-refutacion)"
      : auditoria?.en_revision.includes(r.clave)
        ? "var(--categoria-corrigendum)"
        : r.estado === "NO_APLICA"
          ? "var(--text-dim)"
          : "var(--text-secondary)";

  /** La frase del backend, por estado; la de techo cuando no queda nada pendiente. */
  const razonGlobal = (a: AuditoriaPreparacion) =>
    a.bloqueantes.includes("receptor.huecos") ? t("pe_hueco_estado") :
    a.estado === "REVISION" && a.en_revision.length === 0 && a.bloqueantes.length === 0
      ? (a.decididos?.length ? t("pe_ui_razon_techoDecidido") : t("pe_ui_razon_techo"))
      : a.estado === "REVISION" && a.solo_rutinaria ? t("pe_ui_razon_rutinaria")
      : t(`pe_ui_razon_${a.estado}`);
  /** Lo rutinario sigue abierto: se nombra aparte, no se esconde. */
  const rutinariaAbierta = (r: RequisitoPreparacion) =>
    Boolean(r.rutinaria && auditoria?.en_revision_rutinaria?.includes(r.clave));

  const motivoNoAuditable =
    corrida?.kind === "corrida_no_encontrada" ? t("pe_ui_evaluationMissing")
      : corrida?.kind === "sin_corrida" ? t("pe_ui_sinCorrida")
      : corrida?.kind === "sin_terminar" ? t("pe_ui_sinTerminar")
        : corrida?.kind === "sin_completar" ? t("pe_ui_sinCompletar")
          : corrida?.kind === "sin_molecula" ? t("pe_ui_sinMolecula")
          : null;
  const puedeExportar = Boolean(auditoria && corrida?.kind === "auditable" && !auditando && !cargandoCaso && !exportando);

  return (
    <div className="min-h-[calc(100dvh-56px)] bg-[var(--bg)] px-4 pb-16 pt-8 text-[var(--text)] sm:px-7 lg:px-10">
      <div className="mx-auto max-w-[1450px]">
        <header className="mb-8 grid items-start gap-3 border-b border-[var(--border)] pb-6 sm:grid-cols-[minmax(0,1fr)_max-content] sm:gap-5">
          <div className="max-w-3xl min-w-0">
            <p className="mb-3 font-mono text-[11px] font-bold tracking-[0.22em] text-[var(--accent-strong)]">{t("pe_ui_eyebrow")}</p>
            <h1 className="font-display text-3xl font-bold leading-[1.08] tracking-tight [overflow-wrap:anywhere] sm:text-4xl lg:text-5xl">{t("pg_prep_titulo")}</h1>
            <p className="mt-4 max-w-2xl text-sm leading-7 text-[var(--text-secondary)]">{t("pe_ui_intro")}</p>
          </div>
          <span className="justify-self-start border border-[var(--border-light)] px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-dim)]">{t("pe_ui_draft")}</span>
        </header>

        {erroresDeDecision.map((error) => <p key={`${error.casoId}:${error.clave}:${error.huella}`} role="alert" className="mb-6 text-sm text-[var(--status-error-text)]">
          {t("pe_ui_decidirErrorOtroCaso")} {error.caso}: {mensajeDecision(error.detalle, t)}
        </p>)}

        <div className="grid items-start gap-7 lg:grid-cols-[minmax(235px,0.8fr)_minmax(360px,1.45fr)_minmax(250px,0.9fr)]">
          <section aria-labelledby="prep-source-title" className="min-w-0 border border-[var(--border)] bg-[var(--bg-card)]">
            <div className="border-b border-[var(--border)] p-5">
              <p className="font-mono text-[10px] tracking-[0.18em] text-[var(--accent-strong)]">{t("pe_ui_source")}</p>
              <h2 id="prep-source-title" className="mt-2 font-display text-xl font-bold">{t("pe_ui_sourceTitle")}</h2>
            </div>
            <div className="p-5">
              {!authLoading && !user ? (
                <p className="text-xs leading-6 text-[var(--text-muted)]">{t("pe_ui_sourceLogin")}</p>
              ) : listError ? (
                <div className="space-y-2">
                  <p role="alert" className="text-xs leading-6 text-[var(--status-error-text)]">{t("pe_ui_sourceListError")}: {listError}</p>
                  <button type="button" className="text-xs font-semibold underline focus-visible:outline-2" onClick={() => setIntentoLista((value) => value + 1)}>{t("c_reintentar")}</button>
                </div>
              ) : casos === null ? (
                <p className="flex items-center gap-2 text-xs text-[var(--text-muted)]"><LoaderCircle size={14} className="animate-spin" />{t("pe_ui_sourceLoading")}</p>
              ) : casos.length === 0 ? (
                <div className="text-xs leading-6 text-[var(--text-muted)]">
                  <p>{t("pe_ui_sourceEmpty")}</p>
                  <Link href="/evaluation" className="mt-3 inline-flex items-center gap-1.5 font-semibold text-[var(--accent-strong)] hover:underline">{t("pe_ui_sourceGo")}<ArrowRight size={13} /></Link>
                </div>
              ) : (
                <label className="block">
                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pe_ui_sourcePick")}</span>
                  <select
                    value={casoId}
                    onChange={(event) => cambiarCaso(event.target.value)}
                    className="mt-2 min-h-11 w-full cursor-pointer border border-[var(--border-light)] bg-[var(--bg-secondary)] px-3 py-2.5 text-sm text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                  >
                    <option value="">{t("pe_ui_sourcePlaceholder")}</option>
                    {casos.map((entrada) => <option key={entrada.id} value={entrada.id}>{entrada.name}</option>)}
                  </select>
                </label>
              )}

              {casoId && (
                <div className="mt-5" aria-busy={cargandoCaso}>
                  <EvaluationSelect
                    key={`${casoId}:${cargandoCaso}`}
                    id="prep-evaluation"
                    label={t("pe_ui_evaluationPick")}
                    hintId="prep-evaluation-hint"
                    value={corridaId}
                    onChange={cambiarCorrida}
                    disabled={cargandoCaso || !caso || corridas.length === 0}
                    placeholder={cargandoCaso ? t("pe_ui_evaluationLoading") : corridaId ? t("pe_ui_evaluationMissing") : t("pe_ui_evaluationPlaceholder")}
                    unavailable={t("pe_ui_evaluationNoneAvailable")}
                    reasonsLabel={t("pe_ui_evaluationUnavailableReasons")}
                    options={corridas.map((run, index) => ({
                      value: run.taskId,
                      summary: `${t("pe_ui_evaluationLabel", { n: index + 1 })} · ${fechaCorrida(run)}`,
                      mode: modoCorrida(run),
                      disabledReason: motivoCorrida(run),
                    })).reverse()}
                  />
                  {(corridas.length === 0 || corridas.some((run) => !motivoCorrida(run))) && <p id="prep-evaluation-hint" className="mt-2 text-xs leading-5 text-[var(--text-muted)]">{t("pe_ui_evaluationHint")}</p>}
                  {cargandoCaso && <p role="status" className="mt-3 flex items-center gap-2 text-xs text-[var(--text-muted)]"><LoaderCircle aria-hidden="true" size={14} className="animate-spin motion-reduce:animate-none" />{t("pe_ui_evaluationLoading")}</p>}
                </div>
              )}

              {caso && corrida?.kind === "auditable" ? (
                <div className="mt-5 border-t border-[var(--border)] pt-4 text-xs">
                <dl className="space-y-3">
                  <div><dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pe_ui_evaluationDate")}</dt><dd className="mt-1">{fechaCorrida(corrida.run)}</dd></div>
                  <div><dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pe_ui_evaluationMode")}</dt><dd className="mt-1">{modoCorrida(corrida.run)}</dd></div>
                  <div><dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pe_ui_sourceReceptor")}</dt><dd className="mt-1 break-words font-semibold">{auditoria?.corrida.target || t("pe_ui_sourceDataPending")}</dd></div>
                  <div><dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pe_ui_sourceLigand")}</dt><dd className="mt-1 break-all font-mono text-[11px] leading-5">{corrida.run.ligandSmiles ?? (corrida.relation === "corresponde" ? caso.inputs?.ligand?.inputSmiles : undefined) ?? t("pe_ui_sourceNotRecorded")}</dd></div>
                  <div><dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-dim)]">{t("pe_ui_sourceRun")}</dt><dd className="mt-1 break-all font-mono text-[11px]">{corrida.reportable.taskId}</dd></div>
                </dl>
                <p className="mt-3 leading-5" style={{ color: corrida.relation === "corresponde" ? "var(--text-muted)" : "var(--categoria-corrigendum)" }}>{t(`pe_ui_relation_${corrida.relation}`)}</p>
                </div>
              ) : !cargandoCaso && (
                <>
                  <div className="mt-5 flex h-40 flex-col items-center justify-center border border-dashed border-[var(--border-light)] bg-[var(--bg-secondary)] p-4 text-center">
                    <SquareDashed size={25} className="text-[var(--accent-strong)]" />
                    <p className="mt-3 text-xs font-semibold">{motivoNoAuditable ?? t("pe_ui_sourceMissing")}</p>
                  </div>
                  {!motivoNoAuditable && <p className="mt-5 text-xs leading-6 text-[var(--text-muted)]">{t("pe_ui_sourceDetail")}</p>}
                </>
              )}
              <div className="mt-6 flex items-center gap-2 border-t border-[var(--border)] pt-4 font-mono text-[10px] leading-5 text-[var(--text-dim)]"><LockKeyhole aria-hidden="true" size={15} className="shrink-0" />{t("pe_ultima_completada")}</div>
            </div>
          </section>

          <section aria-labelledby="prep-board-title" className="min-w-0">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div><p className="font-mono text-[10px] tracking-[0.18em] text-[var(--accent-strong)]">{t("pe_ui_board")}</p><h2 id="prep-board-title" className="mt-2 font-display text-2xl font-bold">{t("pe_ui_boardTitle")}</h2></div>
              {desdeMoldex?.estado === "buscando" && <p role="status" className="mb-3 text-xs text-[var(--text-muted)]">{t("pe_ui_desdeMoldexBuscando")}</p>}
              {desdeMoldex?.estado === "sin-caso" && <p role="status" className="mb-3 text-xs leading-5 text-[var(--categoria-corrigendum)]">{t("pe_ui_desdeMoldexSinCaso")}</p>}
              {desdeMoldex?.estado === "error" && <p role="alert" className="mb-3 text-xs leading-5 text-[var(--categoria-corrigendum)]">{t("pr_busqueda_corrida_fallida")}</p>}
              {auditoria && <InsigniaDeCorridaGuardada pdbId={auditoria.corrida?.pdb_id ?? auditoria.corrida?.target?.split(" · ")[0] ?? caso?.structuralSystem?.receptor.pdbId ?? caso?.inputs?.receptor?.pdbId} moleculeId={auditoria.corrida?.molecule_id} taskId={auditoria.corrida?.task_id} />}
              <p className="max-w-[225px] text-xs leading-5 text-[var(--text-dim)]">{t("pe_ui_boardHint")}</p>
            </div>
            <div className="mt-5 border-t border-[var(--border)]">
              {(Object.keys(iconosPorBloque) as GateId[]).map((id) => {
                const Icon = iconosPorBloque[id];
                const isOpen = expanded === id;
                const datos = bloque(id);
                return (
                  <div key={id} className="border-b border-[var(--border)]">
                    <button type="button" aria-expanded={isOpen} aria-controls={`prep-details-${id}`} onClick={() => setExpanded(current => current === id ? null : id)} className="group flex w-full cursor-pointer items-start gap-4 py-5 text-left transition-colors hover:bg-[var(--bg-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] active:bg-[var(--bg-card)]">
                      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center border border-[var(--border-light)] text-[var(--accent-strong)]"><Icon size={17} /></span>
                      <span className="min-w-0 flex-1"><span className="block text-sm font-bold">{t(`pe_bloque_${id}_name`)}</span><span className="mt-1 block text-xs leading-5 text-[var(--text-muted)]">{t(`pe_bloque_${id}_summary`)}</span></span>
                      <span className="flex shrink-0 items-center gap-2">
                        {datos ? (
                          <span className="font-mono text-[9px] font-bold tracking-[0.08em]" style={{ color: colorEstadoBloque[datos.estado] }}>
                            {t(`pe_ui_blockState_${datos.estado}`)}
                            {datos.estado === "REVISION" && datos.solo_rutinaria && <span className="text-[var(--text-dim)]"> · {t("pe_ui_blockRutinaria")}</span>}
                          </span>
                        ) : (
                          <span className="hidden font-mono text-[9px] tracking-[0.08em] text-[var(--text-dim)] sm:block">{t("pe_ui_unevaluated")}</span>
                        )}
                        <ChevronDown size={16} className={`text-[var(--text-dim)] transition-transform ${isOpen ? "rotate-180" : ""}`} />
                      </span>
                    </button>
                    <div id={`prep-details-${id}`} hidden={!isOpen} className="pb-5 pl-12 sm:pl-16">
                      {datos ? (
                        <ul className="space-y-4">
                          {datos.requisitos.map((r) => {
                            const valor = valorVisible(r);
                            const color = colorRequisito(r);
                            const rutinaria = rutinariaAbierta(r);
                            return (
                              <li key={r.clave} className="flex items-start gap-3 text-xs leading-5">
                                {/* Rutinaria: anillo en vez de punto. Sigue abierta, pero no dice nada de este caso. */}
                                <span className="mt-1.5 size-2 shrink-0 rounded-full" style={rutinaria ? { border: `1.5px solid ${color}` } : { backgroundColor: color }} />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                                    <span className="font-semibold text-[var(--text-secondary)]">{nombreRequisito(r)}{r.imprescindible && <span className="ml-2 font-mono text-[9px] uppercase tracking-[0.08em] text-[var(--text-dim)]">{t("pe_ui_essential")}</span>}</span>
                                    <span className="font-mono text-[9px] font-bold tracking-[0.08em]" style={{ color }}>
                                      {t(`pe_estado_${r.estado}`)}
                                      {rutinaria && <span className="text-[var(--text-dim)]"> · {t("pe_ui_blockRutinaria")}</span>}
                                    </span>
                                  </div>
                                  {valor && <p className="mt-1 break-words text-[var(--text)] [overflow-wrap:anywhere]">{valor}</p>}
                                  {r.razon && <p className="mt-1 text-[var(--text-muted)]">{r.razon}</p>}
                                  {rutinaria && r.rutinaria && <p className="mt-1 text-[var(--text-dim)]"><span className="font-semibold">{t("pe_ui_rutinaria")}.</span> {r.rutinaria.motivo}</p>}
                                  {r.accion_recomendada && <div className="mt-2 border-l-2 border-[var(--accent-strong)] pl-3">
                                    <p className="font-semibold">{t("pe_accion")}</p>
                                    <p>{r.accion_recomendada}</p>
                                    {/* El tautómero se corrige volviendo a evaluar. Con la acción en datos, el enlace abre ESTE caso en
                                        Evaluación con el ligando y el modo ya puestos; sin ella, sólo lleva a la pestaña. */}
                                    {r.clave === "ligando.tautomero" && (r.reevaluar?.length && caso
                                      ? <div className="mt-1 flex flex-col items-start gap-1">
                                          {r.reevaluar.map((opcion) => (
                                            // La petición se deja al pulsar y el enlace navega: Evaluación abre el caso y pone el ligando y el modo.
                                            <Link key={opcion.smiles} href="/evaluation"
                                              onClick={() => pedirEvaluacion({ casoId: caso.id, tautomero: opcion.tautomero, smiles: opcion.smiles })}
                                              className="inline-flex max-w-full items-center gap-1.5 text-left font-semibold text-[var(--accent-strong)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">
                                              <span className="min-w-0">{t("pe_ui_reevaluarCon")} <span className="break-all font-mono font-normal">{opcion.smiles}</span></span>
                                              <ArrowRight aria-hidden="true" size={13} className="shrink-0" />
                                            </Link>
                                          ))}
                                        </div>
                                      : <Link href="/evaluation" className="mt-1 inline-flex items-center gap-1.5 font-semibold text-[var(--accent-strong)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">{t("pe_ui_sourceGo")}<ArrowRight aria-hidden="true" size={13} /></Link>)}
                                  </div>}
                                  {/* Una decisión justificada resuelve lo que pedía revisión; sobre un bloqueo queda escrita
                                      y no lo levanta (lo decide el backend con `resuelve`). */}
                                  {r.decision && <div className="mt-2 border-l-2 border-[var(--text-dim)] pl-3">
                                    <p className="font-semibold">{t("pe_ui_decidida")}{r.decision.registrada && <span className="ml-2 font-normal text-[var(--text-dim)]">{fecha(r.decision.registrada)}</span>}</p>
                                    <p className="[overflow-wrap:anywhere]">{r.decision.justificacion}</p>
                                    {!r.decision.resuelve && <p className="text-[var(--text-dim)]">{t("pe_ui_decididaNoLevanta")}</p>}
                                  </div>}
                                  {decidible(r) && (decidiendo?.clave === r.clave
                                    ? <div className="mt-2 border-l-2 border-[var(--accent-strong)] pl-3" onKeyDown={(event) => {
                                        if (event.key === "Escape" && !guardandoDecision) {
                                          event.preventDefault();
                                          decisionPorEnfocar.current = r.clave;
                                          setDecidiendo(null);
                                        }
                                      }}>
                                        <label className="block">
                                          <span className="font-semibold">{t("pe_ui_decidirEtiqueta")}</span>
                                          <textarea className="mt-1 block w-full border border-[var(--border-light)] bg-[var(--bg-secondary)] p-2 text-xs text-[var(--text)]"
                                            rows={3} value={decidiendo.texto} autoFocus
                                            aria-label={`${t("pe_ui_decidirEtiqueta")}: ${nombreRequisito(r)}`}
                                            placeholder={t("pe_ui_decidirEjemplo")}
                                            onChange={(e) => setDecidiendo({ clave: r.clave, texto: e.target.value, error: null })} />
                                        </label>
                                        <p className="mt-1 text-[var(--text-dim)]">{t("pe_ui_decidirAyuda")}</p>
                                        {decidiendo.error && <p role="alert" className="mt-1 text-[var(--status-error-text)]">{decidiendo.error.tipo === "corta" ? t("pe_ui_decidirCorta") : mensajeDecision(decidiendo.error.causa, t)}</p>}
                                        <div className="mt-2 flex flex-wrap gap-3">
                                          <button type="button" disabled={guardandoDecision}
                                            className="font-semibold text-[var(--accent-strong)] hover:underline disabled:opacity-50"
                                            onClick={() => void registrarDecision(r.clave, decidiendo.texto)}>{t("pe_ui_decidirGuardar")}</button>
                                          <button type="button" disabled={guardandoDecision}
                                            className="text-[var(--text-dim)] hover:underline disabled:opacity-50"
                                            onClick={() => {
                                              decisionPorEnfocar.current = r.clave;
                                              setDecidiendo(null);
                                            }}>{t("pe_ui_decidirCancelar")}</button>
                                        </div>
                                      </div>
                                    : <button type="button"
                                        ref={(button) => {
                                          if (button && decisionPorEnfocar.current === r.clave) {
                                            decisionPorEnfocar.current = null;
                                            button.focus();
                                          }
                                        }}
                                        className="mt-2 font-semibold text-[var(--accent-strong)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
                                        onClick={() => setDecidiendo({ clave: r.clave, texto: "", error: null })}>
                                        {auditoria?.bloqueantes.includes(r.clave) ? t("pe_ui_decidirBloqueante") : t("pe_ui_decidir")}
                                      </button>)}
                                  <p className="mt-1 break-all font-mono text-[10px] text-[var(--text-dim)]">{t("pe_ui_source_")}: {r.fuente}</p>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <ul className="space-y-2">
                          {[1, 2, 3].map((n) => t(`pe_bloque_${id}_details_${n}`)).map((detail) => <li key={detail} className="flex items-start gap-3 text-xs leading-5 text-[var(--text-secondary)]"><span className="mt-1.5 size-1.5 shrink-0 rounded-full border border-[var(--accent)]" />{detail}</li>)}
                        </ul>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <aside className="space-y-5">
            <section aria-live="polite" className="border border-[var(--border)] bg-[var(--bg-card)] p-5">
              <p className="font-mono text-[10px] tracking-[0.18em] text-[var(--accent-strong)]">{t("pe_ui_status")}</p>
              {auditoria ? (
                <>
                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <ShieldAlert size={22} className="shrink-0" style={{ color: colorEstadoGlobal[auditoria.estado] }} />
                    <h2 className="font-display text-lg font-bold" style={{ color: colorEstadoGlobal[auditoria.estado] }}>{t(`pe_ui_globalState_${auditoria.estado}`)}</h2>
                    {/* Sin esto, «Revisión» salía igual con un tautómero abierto que sin nada propio del caso. */}
                    {auditoria.estado === "REVISION" && auditoria.en_revision.length > 0 && (
                      <span className="border border-[var(--border-light)] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                        {auditoria.solo_rutinaria ? t("pe_ui_revisionDe_rutinaria") : t("pe_ui_revisionDe_caso")}
                      </span>
                    )}
                  </div>
                  <p className="mt-4 text-xs leading-6 text-[var(--text-secondary)]">{razonGlobal(auditoria)}</p>
                  <p className="mt-3 font-mono text-[10px] leading-5 text-[var(--text-dim)]">
                    {t("pe_ui_counts", { b: auditoria.bloqueantes.length, r: auditoria.en_revision.length })}
                    {auditoria.en_revision_rutinaria?.length ? t(auditoria.en_revision_rutinaria.length === 1 ? "pe_ui_countsRutinarias_uno" : "pe_ui_countsRutinarias", { n: auditoria.en_revision_rutinaria.length }) : null}
                    {auditoria.decididos?.length ? t(auditoria.decididos.length === 1 ? "pe_ui_countsDecididos_uno" : "pe_ui_countsDecididos", { n: auditoria.decididos.length }) : null}
                  </p>
                  {auditError && <p role="alert" className="mt-2 text-xs text-[var(--status-error-text)]">{t("pe_ui_auditError")}: {auditError}</p>}
                  {/* Una decisión se registra sobre UNA corrida: si el caso tiene otras, se dice en vez de aplicarlas. */}
                  {auditoria.decisiones_de_otras_corridas ? (
                    <p className="mt-2 text-[11px] leading-5 text-[var(--text-muted)]">{t(auditoria.decisiones_de_otras_corridas === 1 ? "pe_ui_decididaOtras_uno" : "pe_ui_decididaOtras", { n: auditoria.decisiones_de_otras_corridas })}</p>
                  ) : null}
                  <p className="mt-3 border-t border-[var(--border)] pt-3 text-[11px] leading-5 text-[var(--text-muted)]">{t("pe_ui_alcance")}</p>
                  <button type="button" onClick={() => setIntento((n) => n + 1)} disabled={auditando} className="mt-4 inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--accent-strong)] hover:underline disabled:cursor-not-allowed disabled:opacity-60"><RefreshCw size={13} />{t("pe_ui_refresh")}</button>
                </>
              ) : auditando || cargandoCaso ? (
                <p className="mt-5 flex items-center gap-2 text-xs text-[var(--text-muted)]"><LoaderCircle size={15} className="animate-spin" />{t("pe_ui_auditing")}</p>
              ) : auditError || caseError ? (
                <>
                  <p role="alert" className="mt-5 text-xs leading-6 text-[var(--status-error-text)]">{t("pe_ui_auditError")}: {auditError ?? caseError}</p>
                  <button type="button" onClick={() => setIntento((n) => n + 1)} className="mt-3 inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--accent-strong)] hover:underline"><RefreshCw size={13} />{t("pe_ui_refresh")}</button>
                </>
              ) : (
                <>
                  <div className="mt-5 flex items-center gap-3"><ShieldAlert size={22} className="shrink-0 text-[var(--text-dim)]" /><h2 className="font-display text-lg font-bold">{t("pe_ui_pending")}</h2></div>
                  <p className="mt-4 text-xs leading-6 text-[var(--text-muted)]">{t("pe_ui_pendingText")}</p>
                </>
              )}
            </section>
            <section className="border border-[var(--border)] bg-[var(--bg-card)] p-5">
              <h2 className="font-mono text-[10px] tracking-[0.18em] text-[var(--text-dim)]">{t("pe_ui_legend")}</h2>
              <dl className="mt-5 space-y-4">
                {([
                  { name: t("pe_ui_blocked"), desc: t("pe_bloqueado_desc"), color: "var(--categoria-refutacion)" },
                  { name: t("pe_ui_review"), desc: t("pe_ui_reviewDesc"), color: "var(--categoria-corrigendum)" },
                  { name: t("pe_ui_ready"), desc: t("pe_ui_readyDesc"), color: "var(--categoria-hallazgo)" },
                ]).map((item) => <div key={item.name} className="flex gap-3"><span className="mt-1 size-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} /><div><dt className="text-xs font-bold">{item.name}</dt><dd className="mt-1 text-xs leading-5 text-[var(--text-muted)]">{item.desc}</dd></div></div>)}
              </dl>
            </section>
            <section className="border-t border-[var(--border)] pt-6">
              <div className="flex items-center gap-2 text-[var(--accent-strong)]"><FileArchive size={18} /><p className="font-mono text-[10px] tracking-[0.17em]">{t("pe_ui_transfer")}</p></div>
              <h2 className="mt-3 font-display text-xl font-bold">{t("pe_ui_transferTitle")}</h2>
              <p className="mt-3 text-xs leading-6 text-[var(--text-muted)]">{t("pe_ui_transferText")}</p>
              <button
                type="button"
                onClick={exportar}
                disabled={!puedeExportar}
                aria-describedby="prep-export-hint"
                className={`mt-6 flex w-full items-center justify-between px-4 py-4 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] ${puedeExportar ? "cursor-pointer bg-[var(--accent-strong)] text-[var(--bg)] hover:opacity-90" : "cursor-not-allowed bg-[var(--border)] text-[var(--text-muted)] opacity-70"}`}
              >
                <span className="flex items-center gap-2">{exportando ? <LoaderCircle size={17} className="animate-spin" /> : <ClipboardCheck size={17} />}{exportando ? t("pe_ui_exporting") : t("pe_ui_export")}</span><ArrowRight size={16} />
              </button>
              <p id="prep-export-hint" className="mt-3 text-xs leading-5 text-[var(--text-dim)]">{auditoria ? t("pe_ui_exportNote") : t("pe_ui_exportHint")}</p>
              {exportMsg && (
                <p role={exportMsg.ok ? "status" : "alert"} className="mt-2 flex items-start gap-1.5 text-xs leading-5" style={{ color: exportMsg.ok ? "var(--text-secondary)" : "var(--status-error-text)" }}>
                  {exportMsg.ok && <Check size={14} className="mt-0.5 shrink-0" />}{exportMsg.texto}
                </p>
              )}
            </section>
          </aside>
        </div>
        <p className="mt-10 flex items-center gap-2 border-t border-[var(--border)] pt-4 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-dim)]"><CircleHelp size={14} />{t("pe_ui_noBackend")}</p>
      </div>
    </div>
  );
}

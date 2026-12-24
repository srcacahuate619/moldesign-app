"use client";

import { presentError } from "../../../lib/frontendError";


import { useLanguage } from "@/context/LanguageContext";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useModalFocus } from "@/hooks/useModalFocus";
import { AlertTriangle, ArrowLeftRight, Check, Copy, Loader2, Target, X } from "lucide-react";
import { getEvaluationResult, getPoseFile, getProteinFile } from "../../../lib/api";
import { formatearAfinidad, formatearRmsd } from "../../../lib/formatoNumerico";
import { CARBONO_DE_LIGANDO, colorDePoseEnConjunto, CONTACTO_COMPARTIDO } from "../../../lib/visor3d";
import {
  coincidenciasDePoses,
  extractPoseFromSdf,
  compararContactos,
  lineasDeContactos,
  medirDistancia,
  posesDeLaCorrida,
  resumenDeLaComparacion,
  textoSinDistancia,
  type CoincidenciasDelLado,
  type ComparacionDeContactos,
  type ContactoComparado,
  type FuenteDeCorrida,
  type LadoDePose,
  type MedidaDeDistancia,
  type PoseDeLaLista,
} from "../../../lib/comparadorDePoses";
import { MoleculeViewer3D, type LineaDeContacto, type PoseEnConjunto } from "../../MoleculeViewer3D";

export interface PoseComparisonDialogProps {
  readonly moleculeId: string;
  /** Identidad de la corrida inspeccionada; no caer a la última proyección. */
  readonly taskId?: string | null;
  /** Etiqueta para la corrida izquierda; por defecto «Evaluación actual». */
  readonly leftLabel?: string;
  readonly leftRank: number;
  readonly rightRank: number;
  readonly onClose: () => void;
  readonly opener?: RefObject<HTMLElement | null>;
  /**
   * Otras corridas del MISMO caso o de Moldex con las que se puede comparar. Cada lado elige su
   * corrida y su pose; sin ellas el comparador sigue siendo el de dos poses de una misma corrida.
   */
  readonly runs?: readonly FuenteDeCorrida[];
  /** Corrida con la que arranca el lado derecho; por defecto, la misma que el izquierdo. */
  readonly rightSource?: FuenteDeCorrida;
  /**
   * Información de quien abre el comparador que no es 3D (en el SAR, la ficha del análogo: SMILES, cambio clave,
   * Δ afinidad, QED y Lipinski). Se pinta bajo los visores y antes de las medidas, dentro del mismo diálogo.
   */
  readonly ficha?: ReactNode;
  /** Versión dinámica de `ficha` que reacciona al cambio de corrida en cualquiera de los dos selectores (p. ej. Moldex). */
  readonly renderFicha?: (izquierda: FuenteDeCorrida, derecha: FuenteDeCorrida) => ReactNode;
}

export { extractPoseFromSdf } from "../../../lib/comparadorDePoses";

interface DatosDeLaCorrida {
  readonly sdf: string;
  readonly protein: string;
  readonly poses: readonly PoseDeLaLista[];
  readonly hotspots: string[];
  readonly hotspotsHit: string[];
}

type EstadoDelLado =
  | { kind: "loading" }
  | { kind: "ready"; datos: DatosDeLaCorrida }
  | { kind: "error"; message: string };

class CorridaSinArchivos extends Error {}
class CorridaSinIdentidad extends Error {}

function parsearListaDesconocida(valor: unknown): unknown[] {
  if (Array.isArray(valor)) return valor;
  if (typeof valor === "string" && valor.trim()) {
    try {
      const parsed = JSON.parse(valor);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function extraerHotspotsDelResultado(resultado: unknown): { hotspots: string[]; hotspotsHit: string[] } {
  if (!resultado || typeof resultado !== "object") return { hotspots: [], hotspotsHit: [] };
  const r = resultado as { target_hotspots?: unknown; hotspots_hit?: unknown };
  const hotspots = parsearListaDesconocida(r.target_hotspots)
    .map((h) => {
      if (typeof h === "string") return h;
      if (h && typeof h === "object" && typeof (h as { name?: unknown }).name === "string") {
        return (h as { name: string }).name;
      }
      return null;
    })
    .filter((name): name is string => Boolean(name));
  const hotspotsHit = parsearListaDesconocida(r.hotspots_hit).filter((name): name is string => typeof name === "string");
  return { hotspots, hotspotsHit };
}

/** El resultado sólo aporta la energía, controles y hotspots de cada corrida: si no llega, las poses salen sin ellos. */
async function leerResultado(fuente: FuenteDeCorrida): Promise<unknown | null> {
  try {
    return await getEvaluationResult(fuente.moleculeId, fuente.taskId);
  } catch {
    return null;
  }
}

async function cargarCorrida(fuente: FuenteDeCorrida): Promise<DatosDeLaCorrida> {
  if (!fuente.taskId) throw new CorridaSinIdentidad();
  const [sdf, protein, resultado] = await Promise.all([
    getPoseFile(fuente.moleculeId, fuente.taskId),
    getProteinFile(fuente.moleculeId, fuente.taskId),
    leerResultado(fuente),
  ]);
  if (!sdf || !protein) throw new CorridaSinArchivos();
  const { hotspots, hotspotsHit } = extraerHotspotsDelResultado(resultado);
  return { sdf, protein, poses: posesDeLaCorrida(sdf, resultado), hotspots, hotspotsHit };
}

/** Un lado: su corrida elegida y su pose. Cada uno carga lo suyo y una respuesta tardía no pisa a la vigente. */
function useLado(
  fuente: FuenteDeCorrida,
  cache: React.MutableRefObject<Map<string, Promise<DatosDeLaCorrida>>>,
  t: (key: string, params?: Record<string, string | number>) => string,
): EstadoDelLado {
  const [estado, setEstado] = useState<EstadoDelLado>({ kind: "loading" });
  const traducirRef = useRef(t);
  traducirRef.current = t;
  useEffect(() => {
    let disposed = false;
    setEstado({ kind: "loading" });
    const clave = `${fuente.moleculeId}|${fuente.taskId}`;
    let promesa = cache.current.get(clave);
    if (!promesa) {
      promesa = cargarCorrida(fuente);
      cache.current.set(clave, promesa);
    }
    promesa
      .then((datos) => { if (!disposed) setEstado({ kind: "ready", datos }); })
      .catch((error) => {
        cache.current.delete(clave);
        if (disposed) return;
        const traducir = traducirRef.current;
        setEstado({
          kind: "error",
          message: error instanceof CorridaSinIdentidad
            ? traducir("rx_sin_identidad_corrida")
            : error instanceof CorridaSinArchivos
              ? traducir("auto_990cc7b4b8ec")
              : error instanceof Error ? presentError(error, traducir) : traducir("pr_frontend_089"),
        });
      });
    return () => { disposed = true; };
    // `fuente` es un objeto nuevo en cada render del padre y `t` se lee por ref: sólo la identidad de la corrida recarga.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fuente.moleculeId, fuente.taskId, cache]);
  return estado;
}

/**
 * ¿Comparten receptor preparado las dos poses? Es lo único que hace honesta una superposición: las coordenadas de
 * Vina están en el marco del receptor con el que se calcularon, y dibujar dos de marcos distintos en una escena
 * produciría una imagen bonita y sin sentido. Lo decide el backend (hash del receptor de cada corrida), no el visor.
 *   misma corrida              → el mismo receptor por construcción
 *   `frame: "same"`            → los dos hashes declarados coinciden
 *   `different` / `undeclared` → no se superpone
 */
type Receptor = "mismo" | "distinto" | "desconocido";

function receptorDeLaMedida(medida: MedidaDeDistancia): Receptor {
  if (medida.tipo === "misma_corrida" || medida.marco === "same") return "mismo";
  if (medida.marco === "different") return "distinto";
  return "desconocido";
}

type EstadoDeMedida =
  | { kind: "loading"; previa?: MedidaDeDistancia }
  | { kind: "ready"; medida: MedidaDeDistancia }
  | { kind: "error" };

/**
 * La medida de distancia entre los dos lados, y de paso si comparten receptor. El receptor depende de las dos
 * CORRIDAS, no de las poses: al cambiar sólo de pose la medida se repite pero la respuesta sobre el receptor sigue
 * valiendo, así que la vista superpuesta no parpadea a lado a lado en cada clic.
 *
 * Las medidas ya consultadas se memorizan por par de poses y, mientras llega una nueva, se conserva la anterior en
 * pantalla para que la sección de medidas nunca colapse ni mueva la altura del diálogo.
 */
type AtomosDelNucleo = NonNullable<MedidaDeDistancia["atomosDelNucleo"]>;

function useMedida(izquierda: LadoDePose, derecha: LadoDePose): {
  estado: EstadoDeMedida;
  receptor: Receptor | "comprobando";
  /** Los átomos del núcleo común del par, mientras se repite la medida por un cambio de pose se conservan. */
  nucleo: AtomosDelNucleo | null;
} {
  const [estado, setEstado] = useState<EstadoDeMedida>({ kind: "loading" });
  const [receptor, setReceptor] = useState<{ clave: string; valor: Receptor; nucleo: AtomosDelNucleo | null } | null>(null);
  const cacheMedidas = useRef(new Map<string, MedidaDeDistancia>());
  const clave = `${izquierda.fuente.moleculeId}|${izquierda.fuente.taskId}>${derecha.fuente.moleculeId}|${derecha.fuente.taskId}`;
  const clavePar = `${clave}#${izquierda.rank}>${derecha.rank}`;

  useEffect(() => {
    let disposed = false;
    if (!izquierda.fuente.taskId || !derecha.fuente.taskId) {
      setEstado({ kind: "error" });
      setReceptor({ clave, valor: "desconocido", nucleo: null });
      return;
    }
    const guardada = cacheMedidas.current.get(clavePar);
    if (guardada) {
      setEstado({ kind: "ready", medida: guardada });
      setReceptor({ clave, valor: receptorDeLaMedida(guardada), nucleo: guardada.atomosDelNucleo });
      return;
    }
    setEstado((anterior) => ({
      kind: "loading",
      previa: anterior.kind === "ready" ? anterior.medida : anterior.kind === "loading" ? anterior.previa : undefined,
    }));
    medirDistancia(izquierda, derecha)
      .then((medida) => {
        cacheMedidas.current.set(clavePar, medida);
        if (disposed) return;
        setEstado({ kind: "ready", medida });
        setReceptor({ clave, valor: receptorDeLaMedida(medida), nucleo: medida.atomosDelNucleo });
      })
      .catch(() => {
        if (disposed) return;
        setEstado({ kind: "error" });
        // Sin medida no se sabe si comparten receptor: no se superpone a ciegas.
        setReceptor({ clave, valor: "desconocido", nucleo: null });
      });
    return () => { disposed = true; };
    // Lo que identifica la medida son las dos corridas y sus rangos, no los objetos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [izquierda.fuente.taskId, izquierda.fuente.moleculeId, izquierda.rank, derecha.fuente.taskId, derecha.fuente.moleculeId, derecha.rank]);

  const vigente = receptor?.clave === clave ? receptor : null;
  return { estado, receptor: vigente ? vigente.valor : "comprobando", nucleo: vigente?.nucleo ?? null };
}

/**
 * Las distancias de la pose elegida en un lado contra cada pose del otro (cuál de las del otro lado se le parece
 * más). Sólo con el mismo receptor y entre evaluaciones distintas; si el backend se abstiene o falla no se enseña
 * nada. Cambiar la pose elegida invalida lo anterior: una distancia de otra pose sería una etiqueta equivocada.
 */
function useCoincidencias(elegida: LadoDePose, otro: FuenteDeCorrida, activo: boolean): CoincidenciasDelLado | null {
  const [estado, setEstado] = useState<{ clave: string; datos: CoincidenciasDelLado | null } | null>(null);
  const clave = `${elegida.fuente.taskId}#${elegida.rank}>${otro.taskId}`;
  useEffect(() => {
    if (!activo) return;
    let disposed = false;
    coincidenciasDePoses(elegida, otro)
      .then((datos) => { if (!disposed) setEstado({ clave, datos }); })
      .catch(() => { if (!disposed) setEstado({ clave, datos: null }); });
    return () => { disposed = true; };
    // La identidad del cálculo son las dos corridas y el rango elegido, no los objetos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave, activo]);
  return activo && estado?.clave === clave ? estado.datos : null;
}

type Vista = "lado" | "superpuesta" | "todas";

type EstadoDeContactos =
  | { clave: string; kind: "loading" }
  | { clave: string; kind: "ready"; datos: ComparacionDeContactos }
  | { clave: string; kind: "error" };

const SIN_HOTSPOTS_CMP: string[] = [];

export function PoseComparisonDialog({
  moleculeId,
  taskId = null,
  leftLabel,
  leftRank,
  rightRank,
  onClose,
  opener,
  runs = [],
  rightSource,
  ficha,
  renderFicha,
}: PoseComparisonDialogProps) {
  const { t } = useLanguage();
  // DOC 71, DEFECTO E4, SEGUNDA VUELTA. El bloqueo de la pagina de detras se
  // arreglo con este hook —el mismo que usan los otros seis modales— pero el
  // sintoma seguia: una barra de desplazamiento pegada al borde derecho de la
  // pantalla, justo donde estaba la de la pagina. No era la de detras: era la
  // de este overlay.
  //
  // La diferencia con los otros seis, mirada una por una:
  //
  //     AboutModal, LegalModal, TargetSelectorModal,
  //     ProOptionsModal y otros modales de configuracion
  //         fixed inset-0 flex items-center justify-center   -> sin scroll
  //         el panel:  flex flex-col overflow-hidden  + cuerpo overflow-y-auto
  //
  //     este                                       ANTES
  //         fixed inset-0 ... overflow-y-auto   -> barra a lo alto del VIEWPORT
  //
  // Un contenedor `fixed inset-0` ocupa la ventana entera, asi que su barra se
  // dibuja en el mismo sitio que la de la pagina y se lee como una duplicada.
  // Dentro de la tarjeta —que es mas estrecha— la barra pertenece visiblemente
  // a la tarjeta y no puede confundirse con nada.
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef, { onClose, opener });

  const actual: FuenteDeCorrida = { moleculeId, taskId: taskId ?? "", etiqueta: leftLabel ?? t("pn_cmp3d_actual") };
  const [izquierda, setIzquierda] = useState<LadoDePose>({ fuente: actual, rank: leftRank });
  const [derecha, setDerecha] = useState<LadoDePose>({ fuente: rightSource ?? actual, rank: rightRank });

  // Si el que abre el comparador cambia de corrida o de poses pedidas, los dos lados vuelven a lo pedido.
  useEffect(() => {
    const base: FuenteDeCorrida = { moleculeId, taskId: taskId ?? "", etiqueta: leftLabel ?? t("pn_cmp3d_actual") };
    setIzquierda({ fuente: base, rank: leftRank });
    setDerecha({ fuente: rightSource ?? base, rank: rightRank });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moleculeId, taskId, leftLabel, leftRank, rightRank, rightSource?.taskId]);

  const cache = useRef(new Map<string, Promise<DatosDeLaCorrida>>());
  const estadoIzq = useLado(izquierda.fuente, cache, t);
  const estadoDer = useLado(derecha.fuente, cache, t);

  // Las corridas que se pueden elegir: la actual, la del lado derecho si venía de fuera y las del caso o Moldex.
  const opciones = (() => {
    const vistas = new Set<string>();
    return [actual, ...(rightSource ? [rightSource] : []), ...runs].filter((fuente) => {
      if (!fuente.taskId) return false;
      if (vistas.has(fuente.taskId)) return false;
      vistas.add(fuente.taskId);
      return true;
    });
  })();
  const elegirFuente = (lado: "izq" | "der", taskIdElegido: string) => {
    const fuente = opciones.find((opcion) => opcion.taskId === taskIdElegido);
    if (!fuente) return;
    // La pose elegida deja de valer al cambiar de corrida: se vuelve a la primera.
    (lado === "izq" ? setIzquierda : setDerecha)({ fuente, rank: 1 });
  };


  const mismaCorrida = Boolean(izquierda.fuente.taskId) && izquierda.fuente.taskId === derecha.fuente.taskId;

  const { estado: estadoMedida, receptor, nucleo } = useMedida(izquierda, derecha);
  const [vista, setVista] = useState<Vista>("lado");
  const [visibles, setVisibles] = useState({ izquierda: true, derecha: true });
  const [visiblesTodas, setVisiblesTodas] = useState<Record<number, boolean>>({});
  const [resaltadaTodas, setResaltadaTodas] = useState<number | null>(null);
  // Al cambiar la evaluación inspeccionada en la izquierda, se reinician visibilidad y resalte del conjunto completo.
  useEffect(() => {
    setVisiblesTodas({});
    setResaltadaTodas(null);
  }, [izquierda.fuente.taskId]);
  // Si se sabe que no comparten receptor, la preferencia por superponer se olvida: no vuelve sola al elegir otra cosa.
  useEffect(() => {
    if ((receptor === "distinto" || receptor === "desconocido") && vista === "superpuesta") setVista("lado");
  }, [receptor, vista]);
  // Nunca se dibuja una superposición sin haber comprobado el receptor: mientras se comprueba, lado a lado.
  const superpuesta = vista === "superpuesta" && receptor === "mismo";
  const puedeVerTodas = estadoIzq.kind === "ready" && estadoIzq.datos.poses.length > 1;
  const todasLasPoses = vista === "todas" && puedeVerTodas;
  const posesParaTodas = useMemo<readonly PoseEnConjunto[]>(() => {
    if (estadoIzq.kind !== "ready") return [];
    const lista: PoseEnConjunto[] = [];
    for (const p of estadoIzq.datos.poses) {
      const sdf = extractPoseFromSdf(estadoIzq.datos.sdf, p.rank);
      if (!sdf) continue;
      lista.push({
        rank: p.rank,
        sdf,
        color: colorDePoseEnConjunto(p.rank),
        visible: visiblesTodas[p.rank] ?? true,
      });
    }
    return lista;
  }, [estadoIzq, visiblesTodas]);
  const visiblesEnTodas = posesParaTodas.filter((p) => p.visible).length;

  // El núcleo sólo se dibuja distinto cuando se midió en el mismo receptor; el usuario puede apagarlo.
  const [resaltarNucleo, setResaltarNucleo] = useState(true);
  const nucleoVisible = resaltarNucleo && receptor === "mismo" ? nucleo : null;

  // Qué pose del otro lado se parece más a la elegida: sólo entre evaluaciones distintas y con el mismo receptor.
  const puedeCoincidir = receptor === "mismo" && Boolean(izquierda.fuente.taskId && derecha.fuente.taskId) && izquierda.fuente.taskId !== derecha.fuente.taskId;
  const coincidenciasDeLaDerecha = useCoincidencias(izquierda, derecha.fuente, puedeCoincidir);
  const coincidenciasDeLaIzquierda = useCoincidencias(derecha, izquierda.fuente, puedeCoincidir);

  const hotspotsSuperpuestos = estadoIzq.kind === "ready" ? estadoIzq.datos.hotspots : SIN_HOTSPOTS_CMP;
  const hotspotsHitSuperpuestos = useMemo(() => {
    const conjunto = new Set<string>();
    if (visibles.izquierda && estadoIzq.kind === "ready") {
      for (const h of estadoIzq.datos.hotspotsHit) conjunto.add(h);
    }
    if (visibles.derecha && estadoDer.kind === "ready") {
      for (const h of estadoDer.datos.hotspotsHit) conjunto.add(h);
    }
    return conjunto.size > 0 ? Array.from(conjunto) : SIN_HOTSPOTS_CMP;
  }, [estadoIzq, estadoDer, visibles.izquierda, visibles.derecha]);

  // Los contactos se calculan cuando se piden (tardan unos segundos) y valen para esas dos poses, no para otras.
  const claveDeContactos = `${izquierda.fuente.taskId}#${izquierda.rank}|${derecha.fuente.taskId}#${derecha.rank}`;
  const [contactos, setContactos] = useState<EstadoDeContactos | null>(null);
  const contactosVigentes = contactos?.clave === claveDeContactos ? contactos : null;
  const [dibujarContactos, setDibujarContactos] = useState(true);
  const compararLosContactos = () => {
    const clave = claveDeContactos;
    setContactos({ clave, kind: "loading" });
    compararContactos(izquierda, derecha)
      .then((datos) => setContactos((previo) => (previo?.clave === clave ? { clave, kind: "ready", datos } : previo)))
      .catch(() => setContactos((previo) => (previo?.clave === clave ? { clave, kind: "error" } : previo)));
  };
  const comparados = contactosVigentes?.kind === "ready" && contactosVigentes.datos.disponible ? contactosVigentes.datos.contactos : null;
  const lineasIzquierda = useMemo(() => (dibujarContactos && comparados ? lineasDeContactos(comparados, "izquierda", COLORES_DE_CONTACTO) : undefined), [dibujarContactos, comparados]);
  const lineasDerecha = useMemo(() => (dibujarContactos && comparados ? lineasDeContactos(comparados, "derecha", COLORES_DE_CONTACTO) : undefined), [dibujarContactos, comparados]);
  const ladoContactosSuperpuestos =
    visibles.izquierda && visibles.derecha ? "ambos"
    : visibles.izquierda ? "izquierda"
    : visibles.derecha ? "derecha"
    : null;
  const lineasDeAmbas = useMemo(
    () => (dibujarContactos && comparados && ladoContactosSuperpuestos ? lineasDeContactos(comparados, ladoContactosSuperpuestos, COLORES_DE_CONTACTO) : undefined),
    [dibujarContactos, comparados, ladoContactosSuperpuestos],
  );

  const poseIzquierda = estadoIzq.kind === "ready" ? extractPoseFromSdf(estadoIzq.datos.sdf, izquierda.rank) : null;
  const poseDerecha = estadoDer.kind === "ready" ? extractPoseFromSdf(estadoDer.datos.sdf, derecha.rank) : null;
  const avisoDeSuperposicion =
    receptor === "comprobando" ? { clase: "text-[var(--text-secondary)]", rol: "status" as const, texto: t("pn_cmp3d_sup_comprobando") }
    : receptor === "distinto" ? { clase: "text-[var(--status-warning-text)]", rol: "note" as const, texto: t("pn_cmp3d_sup_distinto") }
    : receptor === "desconocido" ? { clase: "text-[var(--status-warning-text)]", rol: "note" as const, texto: t("pn_cmp3d_sup_desconocido") }
    : null;

  return (
    <div
      className="fixed inset-0 z-[135] flex items-center justify-center overflow-hidden bg-black/80 p-4 backdrop-blur-sm"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pose-comparison-title"
        className="flex max-h-full w-full max-w-6xl flex-col overflow-hidden h-[min(92dvh,840px)] rounded-2xl border border-[var(--border)] bg-[var(--surface-panel)] shadow-2xl"
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[var(--accent-strong)]">
              <ArrowLeftRight size={17} aria-hidden="true" />
              <h2 id="pose-comparison-title" className="font-sans text-base font-bold uppercase tracking-[0.14em]">
                {t("pr_pose_comparison_3d")}
              </h2>
            </div>
            <p className="mt-1.5 text-base leading-6 text-[var(--text)] font-sans">
              {todasLasPoses
                ? t("pn_cmp3d_todas_titulo", { count: posesParaTodas.length })
                : mismaCorrida
                  ? t("pr_pose_pair", { left: izquierda.rank, right: derecha.rank })
                  : t("pn_cmp3d_subtitulo")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
            aria-label={t("pn_cerrar_comparador")}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {/* El cuerpo es lo unico que se desplaza. `min-h-0` es obligatorio: sin
            el, un hijo flex no se encoge por debajo de su contenido y la tarjeta
            desborda la ventana en vez de dejar que este div haga scroll.
            `scrollbarGutter: "stable"` evita que al aparecer/desaparecer la barra
            cambie el ancho del visor 3D y dispare redibujados. */}
        <div className="min-h-0 flex-1 overflow-y-auto" style={{ scrollbarGutter: "stable" }}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-4">
            <div
              role="group"
              aria-label={t("pn_cmp3d_modo")}
              className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] p-0.5 font-sans text-sm font-semibold"
            >
              <button
                type="button"
                aria-pressed={!superpuesta && !todasLasPoses}
                onClick={() => setVista("lado")}
                className={`min-h-9 rounded-md px-3 transition-colors focus-visible:outline focus-visible:outline-2 ${
                  !superpuesta && !todasLasPoses ? "button-primary" : "text-[var(--text-secondary)] hover:text-[var(--text)]"
                }`}
              >
                {t("pn_cmp3d_modo_lado")}
              </button>
              <button
                type="button"
                aria-pressed={superpuesta}
                disabled={receptor !== "mismo"}
                aria-describedby={avisoDeSuperposicion ? "pose-comparison-superponer" : undefined}
                onClick={() => setVista("superpuesta")}
                className={`min-h-9 rounded-md px-3 transition-colors focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 ${
                  superpuesta ? "button-primary" : "text-[var(--text-secondary)] hover:text-[var(--text)]"
                }`}
              >
                {t("pn_cmp3d_modo_sup")}
              </button>
              <button
                type="button"
                aria-pressed={todasLasPoses}
                disabled={!puedeVerTodas}
                onClick={() => setVista("todas")}
                className={`min-h-9 rounded-md px-3 transition-colors focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 ${
                  todasLasPoses ? "button-primary" : "text-[var(--text-secondary)] hover:text-[var(--text)]"
                }`}
              >
                {t("pn_cmp3d_modo_todas")}
              </button>
            </div>
            {!todasLasPoses && nucleo && receptor === "mismo" && (
              <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 font-sans text-base text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={resaltarNucleo}
                  onChange={(event) => setResaltarNucleo(event.target.checked)}
                  className="h-4 w-4 accent-[var(--accent-strong)]"
                />
                {t("pn_cmp3d_nucleo_resaltar")}
              </label>
            )}
            {!todasLasPoses && avisoDeSuperposicion && (
              <p
                id="pose-comparison-superponer"
                role={avisoDeSuperposicion.rol}
                className={`min-w-0 flex-1 font-sans text-base leading-6 ${avisoDeSuperposicion.clase}`}
              >
                {avisoDeSuperposicion.texto}
              </p>
            )}
            {!todasLasPoses && nucleoVisible && (
              <p className="basis-full font-sans text-base leading-6 text-[var(--text-secondary)]">{t("pn_cmp3d_nucleo_leyenda")}</p>
            )}
          </div>

          {todasLasPoses && estadoIzq.kind === "ready" ? (
            <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
              <article className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]">
                <MoleculeViewer3D
                  proteinData={estadoIzq.datos.protein}
                  multiPoses={posesParaTodas}
                  highlightedPoseRank={resaltadaTodas}
                  hotspots={estadoIzq.datos.hotspots}
                  hotspotsHit={estadoIzq.datos.hotspotsHit}
                  height={440}
                  hideLegend
                />
                <p role="note" className="border-t border-[var(--border)] px-4 py-3 font-sans text-base leading-6 text-[var(--text)]">
                  {visiblesEnTodas === 0 ? t("pn_cmp3d_todas_sin_visibles") : t("pn_cmp3d_todas_nota")}
                </p>
              </article>
              <section
                aria-label={t("pn_cmp3d_todas_titulo", { count: posesParaTodas.length })}
                className="flex flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]"
              >
                <header className="space-y-2 border-b border-[var(--border)] px-3 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-sans text-sm font-bold uppercase tracking-wider text-[var(--text)]">
                      {t("pn_cmp3d_todas_titulo", { count: posesParaTodas.length })}
                    </h3>
                    <span className="font-mono text-xs text-[var(--text-secondary)]">
                      {t("pn_cmp3d_todas_visibles", { visible: visiblesEnTodas, total: posesParaTodas.length })}
                    </span>
                  </div>
                  {opciones.length > 1 && (
                    <label className="block text-sm text-[var(--text-secondary)]">
                      <span className="sr-only">{t("pn_cmp3d_evaluacion")}</span>
                      <select
                        value={izquierda.fuente.taskId}
                        onChange={(event) => elegirFuente("izq", event.target.value)}
                        className="min-h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-2 text-sm text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
                      >
                        {opciones.map((opcion) => (
                          <option key={opcion.taskId} value={opcion.taskId}>{opcion.etiqueta}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => { setVisiblesTodas({}); setResaltadaTodas(null); }}
                      className="min-h-8 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
                    >
                      {t("pn_cmp3d_todas_mostrar_todas")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const soloPrimera: Record<number, boolean> = {};
                        for (const p of posesParaTodas) soloPrimera[p.rank] = p.rank === posesParaTodas[0]?.rank;
                        setVisiblesTodas(soloPrimera);
                        setResaltadaTodas(posesParaTodas[0]?.rank ?? null);
                      }}
                      className="min-h-8 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
                    >
                      {t("pn_cmp3d_todas_solo_top1")}
                    </button>
                  </div>
                </header>
                <div className="max-h-[380px] divide-y divide-[var(--border)] overflow-y-auto">
                  {estadoIzq.datos.poses.map((p) => {
                    const color = colorDePoseEnConjunto(p.rank);
                    const visible = visiblesTodas[p.rank] ?? true;
                    const resaltada = resaltadaTodas === p.rank;
                    return (
                      <div
                        key={p.rank}
                        className={`flex items-center justify-between gap-2 px-3 py-2 transition-colors ${
                          resaltada ? "bg-[var(--surface-panel)]" : ""
                        }`}
                      >
                        <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
                          <input
                            type="checkbox"
                            checked={visible}
                            onChange={(event) => {
                              const checked = event.target.checked;
                              setVisiblesTodas((prev) => ({ ...prev, [p.rank]: checked }));
                              if (!checked && resaltada) setResaltadaTodas(null);
                            }}
                            aria-label={t("pn_cmp3d_sup_mostrar", { lado: t("ev_mmgbsa_pose_numero", { rank: p.rank }) })}
                            className="h-4 w-4 accent-[var(--accent-strong)]"
                          />
                          <span
                            aria-hidden="true"
                            className="inline-block h-3 w-3 shrink-0 rounded-full border border-[var(--border)]"
                            style={{ backgroundColor: color, opacity: visible ? 1 : 0.3 }}
                          />
                        </label>
                        <button
                          type="button"
                          aria-pressed={resaltada}
                          aria-label={t(resaltada ? "pn_cmp3d_todas_quitar_resalte" : "pn_cmp3d_todas_resaltar", { rank: p.rank })}
                          onClick={() => {
                            if (!visible) setVisiblesTodas((prev) => ({ ...prev, [p.rank]: true }));
                            setResaltadaTodas((prev) => (prev === p.rank ? null : p.rank));
                          }}
                          className={`flex min-h-9 flex-1 items-center justify-between gap-2 rounded-md px-2 text-left text-sm transition-colors hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)] ${
                            visible ? "text-[var(--text)]" : "text-[var(--text-secondary)] opacity-60"
                          }`}
                        >
                          <span className="flex items-center gap-1.5 font-sans font-semibold">
                            {t("ev_mmgbsa_pose_numero", { rank: p.rank })}
                            {p.physicallyValid && <Check size={12} className="text-[var(--status-ok-text)]" aria-hidden="true" />}
                          </span>
                          <span className="font-mono text-xs text-[var(--text-secondary)]">
                            {typeof p.affinity === "number" ? formatearAfinidad(p.affinity, " kcal/mol") : t("pr_pose_coordinates_recorded")}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          ) : superpuesta ? (
            <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
              <article className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]">
                {estadoIzq.kind === "ready" && estadoDer.kind === "ready" && poseIzquierda && poseDerecha ? (
                  <MoleculeViewer3D
                    poseData={poseIzquierda}
                    overlayPoseData={poseDerecha}
                    proteinData={estadoIzq.datos.protein}
                    hotspots={hotspotsSuperpuestos}
                    hotspotsHit={hotspotsHitSuperpuestos}
                    showPrimaryLigand={visibles.izquierda}
                    showOverlayLigand={visibles.derecha}
                    primaryCoreAtoms={nucleoVisible?.izquierda}
                    overlayCoreAtoms={nucleoVisible?.derecha}
                    contactLines={lineasDeAmbas}
                    height={440}
                    hideLegend
                  />
                ) : estadoIzq.kind === "loading" || estadoDer.kind === "loading" ? (
                  <AvisoDelLado estado={{ kind: "loading" }} hayPose />
                ) : (
                  // Lo que falta lo dice la tarjeta de cada lado, a la derecha; aquí sólo queda el recuadro vacío.
                  <div className="min-h-72" aria-hidden="true" />
                )}
                <p role="note" className="border-t border-[var(--border)] px-4 py-3 font-sans text-base leading-6 text-[var(--text)]">
                  {t("pn_cmp3d_sup_nota")}
                </p>
              </article>
              <div role="group" aria-label={t("pn_cmp3d_sup_leyenda")} className="space-y-4">
                {([
                  { id: "izquierda", lado: izquierda, estado: estadoIzq, color: CARBONO_DE_LIGANDO.primero, nombre: t("pn_cmp3d_izquierda") },
                  { id: "derecha", lado: derecha, estado: estadoDer, color: CARBONO_DE_LIGANDO.superpuesto, nombre: t("pn_cmp3d_derecha") },
                ] as const).map((lado) => (
                  <section key={lado.id} className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]">
                    <ControlesDelLado
                      lado={lado.lado}
                      estado={lado.estado}
                      opciones={opciones}
                      onFuente={(id) => elegirFuente(lado.id === "izquierda" ? "izq" : "der", id)}
                      onPose={(rank) => (lado.id === "izquierda" ? setIzquierda({ ...izquierda, rank }) : setDerecha({ ...derecha, rank }))}
                      coincidencias={lado.id === "izquierda" ? coincidenciasDeLaIzquierda : coincidenciasDeLaDerecha}
                      reservarEspacioRmsd={puedeCoincidir}
                      superpuesto={{
                        nombre: lado.nombre,
                        color: lado.color,
                        visible: visibles[lado.id],
                        onVisible: (visible) => setVisibles((previos) => ({ ...previos, [lado.id]: visible })),
                      }}
                    />
                    <AvisoDelLado estado={lado.estado} hayPose={lado.estado.kind !== "ready" || Boolean(lado.id === "izquierda" ? poseIzquierda : poseDerecha)} />
                  </section>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid gap-4 p-4 lg:grid-cols-2">
              <LadoDelComparador
                lado={izquierda}
                estado={estadoIzq}
                opciones={opciones}
                onFuente={(id) => elegirFuente("izq", id)}
                onPose={(rank) => setIzquierda({ ...izquierda, rank })}
                coincidencias={coincidenciasDeLaIzquierda}
                reservarEspacioRmsd={puedeCoincidir}
                nucleo={nucleoVisible?.izquierda}
                lineas={lineasIzquierda}
              />
              <LadoDelComparador
                lado={derecha}
                estado={estadoDer}
                opciones={opciones}
                onFuente={(id) => elegirFuente("der", id)}
                onPose={(rank) => setDerecha({ ...derecha, rank })}
                coincidencias={coincidenciasDeLaDerecha}
                reservarEspacioRmsd={puedeCoincidir}
                nucleo={nucleoVisible?.derecha}
                lineas={lineasDerecha}
              />
            </div>
          )}
          {!todasLasPoses && (coincidenciasDeLaIzquierda || coincidenciasDeLaDerecha) && (
            <p role="note" className="px-5 font-sans text-base leading-6 text-[var(--text-secondary)]">{t("pn_cmp3d_coincidencias_nota")}</p>
          )}
          {!todasLasPoses && (renderFicha ? renderFicha(izquierda.fuente, derecha.fuente) : ficha)}
          {!todasLasPoses && <MedidasDeLaComparacion estado={estadoMedida} />}
          {!todasLasPoses && (
            <ContactosDeLasPoses
              puede={receptor === "mismo"}
              estado={contactosVigentes}
              onComparar={compararLosContactos}
              dibujar={dibujarContactos}
              onDibujar={setDibujarContactos}
            />
          )}
          {!todasLasPoses && (
            <CopiarResumen
              resumen={() => resumenDeLaComparacion({
                t,
                izquierda: ladoParaElResumen(izquierda, estadoIzq),
                derecha: ladoParaElResumen(derecha, estadoDer),
                medida: estadoMedida.kind === "ready" ? estadoMedida.medida : null,
                contactos: contactosVigentes?.kind === "ready" ? contactosVigentes.datos : null,
              })}
            />
          )}
        </div>
      </section>
    </div>
  );
}

interface PropsDelLado {
  lado: LadoDePose;
  estado: EstadoDelLado;
  opciones: readonly FuenteDeCorrida[];
  onFuente: (taskId: string) => void;
  onPose: (rank: number) => void;
  /** Distancia de cada pose de este lado a la pose elegida del otro, cuando se pudo medir. */
  coincidencias?: CoincidenciasDelLado | null;
  /** Reserva la tercera línea de cada ficha de pose mientras llegan las distancias, para que la cuadrícula no salte. */
  reservarEspacioRmsd?: boolean;
}

/** Un lado en la vista lado a lado: sus controles, lo que falte si falta algo, y su visor. */
function LadoDelComparador(props: PropsDelLado & { nucleo?: readonly number[]; lineas?: ReadonlyArray<LineaDeContacto> }) {
  const { lado, estado, nucleo, lineas, ...controles } = props;
  const pose = estado.kind === "ready" ? extractPoseFromSdf(estado.datos.sdf, lado.rank) : null;
  return (
    <article className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]">
      <ControlesDelLado lado={lado} estado={estado} {...controles} conBorde />
      <AvisoDelLado estado={estado} hayPose={Boolean(pose)} />
      {estado.kind === "ready" && pose && (
        <MoleculeViewer3D
          poseData={pose}
          proteinData={estado.datos.protein}
          hotspots={estado.datos.hotspots}
          hotspotsHit={estado.datos.hotspotsHit}
          primaryCoreAtoms={nucleo}
          contactLines={lineas}
          height={360}
          hideLegend
        />
      )}
    </article>
  );
}

/** Cómo se identifica un ligando cuando hay dos en la misma escena: su color, su nombre y si se dibuja. */
interface Superpuesto {
  readonly nombre: string;
  readonly color: string;
  readonly visible: boolean;
  readonly onVisible: (visible: boolean) => void;
}

/** La cabecera de un lado: pose y energía, la evaluación elegida y las poses que esa evaluación conservó. */
function ControlesDelLado({
  lado,
  estado,
  opciones,
  onFuente,
  onPose,
  coincidencias = null,
  reservarEspacioRmsd = false,
  conBorde = false,
  superpuesto,
}: PropsDelLado & { conBorde?: boolean; superpuesto?: Superpuesto }) {
  const { t } = useLanguage();
  const fila = estado.kind === "ready" ? estado.datos.poses.find((p) => p.rank === lado.rank) : undefined;

  return (
    <header className={`space-y-2 px-3 py-2 ${conBorde ? "border-b border-[var(--border)]" : ""}`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex min-w-0 items-center gap-2 font-sans text-base font-bold uppercase tracking-wider text-[var(--text)]">
          {superpuesto && (
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 shrink-0 rounded-full border border-[var(--border)]"
              style={{ backgroundColor: superpuesto.color }}
            />
          )}
          <span>
            {superpuesto ? `${superpuesto.nombre} · ` : ""}
            {t("ev_mmgbsa_pose_numero", { rank: lado.rank })}
          </span>
        </h3>
        <span className="font-mono text-sm text-[var(--text-secondary)]">
          {typeof fila?.affinity === "number" ? formatearAfinidad(fila.affinity, " kcal/mol") : t("pr_pose_coordinates_recorded")}
        </span>
      </div>
      {opciones.length > 1 && (
        <label className="block text-sm text-[var(--text-secondary)]">
          <span className="sr-only">{t("pn_cmp3d_evaluacion")}</span>
          <select
            value={lado.fuente.taskId}
            onChange={(event) => onFuente(event.target.value)}
            className="min-h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-2 text-sm text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-strong)]"
          >
            {opciones.map((opcion) => (
              <option key={opcion.taskId} value={opcion.taskId}>{opcion.etiqueta}</option>
            ))}
          </select>
        </label>
      )}
      {estado.kind === "ready" && estado.datos.poses.length > 0 && (
        <div role="group" aria-label={t("pn_cmp3d_poses")} className="flex flex-wrap gap-1.5">
          {estado.datos.poses.map((p) => {
            const cerca = coincidencias?.poses.find((c) => c.rank === p.rank)?.rmsd ?? null;
            const esLaMasCercana = coincidencias?.masCercana === p.rank && cerca !== null;
            const nombre = (typeof p.affinity === "number"
              ? t("pn_cmp3d_pose_chip", { rank: p.rank, kcal: formatearAfinidad(p.affinity) })
              : t("ev_mmgbsa_pose_numero", { rank: p.rank }))
              + (cerca !== null ? t("pn_cmp3d_chip_rmsd", { rmsd: formatearRmsd(cerca) }) : "")
              + (esLaMasCercana ? t("pn_cmp3d_chip_cercana") : "");
            return (
              <button
                key={p.rank}
                type="button"
                aria-pressed={p.rank === lado.rank}
                aria-label={nombre}
                onClick={() => onPose(p.rank)}
                className={`inline-flex ${reservarEspacioRmsd ? "min-h-[54px]" : "min-h-11"} min-w-12 flex-col items-center justify-center rounded-lg border px-2 py-0.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2  ${
                  p.rank === lado.rank
                    ? "border-[var(--accent-strong)] bg-[var(--surface-raised)] text-[var(--text)]"
                    : esLaMasCercana
                      ? "border-[var(--status-ok-text)] text-[var(--text)] hover:bg-[var(--surface-panel)]"
                      : "border-[var(--border)] text-[var(--text)] hover:bg-[var(--surface-panel)]"
                }`}
              >
                <span className="flex items-center gap-1 font-bold">
                  {p.rank}
                  {p.physicallyValid && <Check size={11} className="text-[var(--status-ok-text)]" aria-hidden="true" />}
                </span>
                {typeof p.affinity === "number" && <span className="text-[var(--text-secondary)]">{formatearAfinidad(p.affinity)}</span>}
                {cerca !== null && (
                  <span className="flex items-center gap-0.5 text-[10px] text-[var(--status-ok-text)]">
                    {esLaMasCercana && <Target size={9} aria-hidden="true" />}
                    {formatearRmsd(cerca, " Å")}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {superpuesto && (
        <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 font-sans text-sm text-[var(--text)]">
          <input
            type="checkbox"
            checked={superpuesto.visible}
            onChange={(event) => superpuesto.onVisible(event.target.checked)}
            aria-label={t("pn_cmp3d_sup_mostrar", { lado: superpuesto.nombre })}
            className="h-4 w-4 accent-[var(--accent-strong)]"
          />
          <span aria-hidden="true">{t("pn_cmp3d_sup_visible")}</span>
        </label>
      )}
    </header>
  );
}

/** Lo que se ve en lugar del visor cuando la evaluación carga, falló o no conserva la pose pedida. */
function AvisoDelLado({ estado, hayPose }: { estado: EstadoDelLado; hayPose: boolean }) {
  const { t } = useLanguage();
  if (estado.kind === "loading") {
    return (
      <div className="flex min-h-72 flex-col items-center justify-center gap-3 px-5 text-[var(--text-secondary)]" role="status">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-strong)]" aria-hidden="true" />
        <p className="text-base font-sans leading-6">{t("pn_recuperando_poses")}</p>
      </div>
    );
  }
  if (estado.kind === "error" || (estado.kind === "ready" && !hayPose)) {
    return (
      <div className="m-4 flex items-start gap-3 rounded-xl border border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] p-4 text-[var(--status-warning-text)]" role="alert">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[var(--status-warning-text)]" aria-hidden="true" />
        <p className="text-base leading-6 font-sans">{estado.kind === "error" ? estado.message : t("auto_91d8ff3aff6a")}</p>
      </div>
    );
  }
  return null;
}

/** La distancia y las energías que acompañan a lo que se ve. Todo lo mide el backend; aquí sólo se lee. */
function MedidasDeLaComparacion({ estado }: { estado: EstadoDeMedida }) {
  const { t } = useLanguage();
  if (estado.kind === "error") return null;
  const cargando = estado.kind === "loading";
  const medida = estado.kind === "ready" ? estado.medida : estado.previa ?? null;

  if (!medida) {
    return (
      <section aria-label={t("pn_cmp3d_medidas")} className="flex min-h-[126px] items-center border-t border-[var(--border)] px-5 py-4 font-sans">
        <p role="status" className="flex items-center gap-2 text-base text-[var(--text-secondary)]">
          <Loader2 size={16} className="animate-spin text-[var(--accent-strong)]" aria-hidden="true" />{t("pn_cmp_cargando")}
        </p>
      </section>
    );
  }

  const kcal = (valor: number | null) => (valor === null ? "—" : formatearAfinidad(valor));
  const pct = medida.nucleo?.fraccion != null ? Math.round(medida.nucleo.fraccion * 100) : "—";
  const motivo = textoSinDistancia(medida, t);

  return (
    <section
      aria-label={t("pn_cmp3d_medidas")}
      aria-busy={cargando || undefined}
      className={`min-h-[126px] space-y-2 border-t border-[var(--border)] px-5 py-4 font-sans transition-opacity duration-150 ${cargando ? "opacity-65" : ""}`}
    >
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <div>
          <span className="flex items-center gap-1.5 text-sm uppercase tracking-wider text-[var(--text-secondary)]">
            {t(medida.tipo === "nucleo_comun" ? "pn_ana_nucleo" : "pn_cmp3d_rmsd")}
            {cargando && <Loader2 size={13} className="animate-spin text-[var(--accent-strong)]" aria-hidden="true" />}
          </span>
          <span className="font-mono text-2xl font-black text-[var(--text)]">
            {medida.disponible ? formatearRmsd(medida.rmsd, " Å") : "—"}
          </span>
        </div>
        <div className="font-mono text-base text-[var(--text)]">
          <span className="block font-sans text-sm uppercase tracking-wider text-[var(--text-secondary)]">{t("pn_cmp3d_vina")}</span>
          {kcal(medida.vinaIzquierda)} → {kcal(medida.vinaDerecha)}
          {medida.diferenciaComparable && medida.diferenciaVina !== null && (
            <span className="ml-2 text-[var(--text-secondary)]">
              ({medida.diferenciaVina > 0 ? "+" : ""}{formatearAfinidad(medida.diferenciaVina)})
            </span>
          )}
        </div>
      </div>
      {cargando && <span role="status" className="sr-only">{t("pn_cmp_cargando")}</span>}
      {medida.tipo === "nucleo_comun" && (
        <p className="text-base leading-6 text-[var(--text)]">
          {t("pn_cmp3d_otro_ligando")}
          {medida.disponible && ` ${t("pn_ana_nucleo_tamano", { core: medida.nucleo?.atomos ?? "—", pct })}`}
        </p>
      )}
      <div className="min-h-6">
        {motivo && <p role="note" className="text-base leading-6 text-[var(--status-warning-text)]">{motivo}</p>}
      </div>
      {!medida.diferenciaComparable && (
        <p role="note" className="text-base leading-6 text-[var(--status-warning-text)]">{t("pn_ana_delta_no_comparable")}</p>
      )}
      {medida.diferencias.length > 0 && (
        <dl className="grid gap-x-6 text-base sm:grid-cols-2">
          {medida.diferencias.map((d) => (
            <div key={d.field} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1">
              <dt className="text-[var(--text-secondary)]">{t(`pn_cmp_f_${d.field}`)}</dt>
              <dd className="font-mono text-[var(--text)] [overflow-wrap:anywhere]">
                {d.field === "receptor_sha256"
                  ? `${String(d.a ?? "").slice(0, 8)}… → ${String(d.b ?? "").slice(0, 8)}…`
                  : `${d.a ?? t("pn_cmp_no_declarado")} → ${d.b ?? t("pn_cmp_no_declarado")}`}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

const COLORES_DE_CONTACTO = {
  izquierda: CARBONO_DE_LIGANDO.primero,
  derecha: CARBONO_DE_LIGANDO.superpuesto,
  compartido: CONTACTO_COMPARTIDO,
} as const;

/** El nombre de un tipo de contacto; si el análisis trae uno que la interfaz no conoce, se enseña tal cual. */
function etiquetaDeTipo(t: (key: string) => string, tipo: string): string {
  const texto = t(`cm_type_${tipo}`);
  return texto === `cm_type_${tipo}` ? tipo : texto;
}

function ladoParaElResumen(lado: LadoDePose, estado: EstadoDelLado) {
  const fila = estado.kind === "ready" ? estado.datos.poses.find((p) => p.rank === lado.rank) : undefined;
  return {
    etiqueta: lado.fuente.etiqueta,
    taskId: lado.fuente.taskId,
    rank: lado.rank,
    vina: typeof fila?.affinity === "number" ? fila.affinity : null,
  };
}

/**
 * Los contactos de las dos poses elegidas, uno frente al otro. Se piden con un botón: el análisis (ProLIF) tarda unos
 * segundos y sólo vale entre poses del mismo receptor preparado. El que se pide vale para ESAS dos poses.
 */
function ContactosDeLasPoses({
  puede,
  estado,
  onComparar,
  dibujar,
  onDibujar,
}: {
  puede: boolean;
  estado: EstadoDeContactos | null;
  onComparar: () => void;
  dibujar: boolean;
  onDibujar: (dibujar: boolean) => void;
}) {
  const { t } = useLanguage();
  const datos = estado?.kind === "ready" ? estado.datos : null;
  const grupos: ReadonlyArray<{ estado: ContactoComparado["estado"]; clave: string; color: string }> = [
    { estado: "solo_izquierda", clave: "pn_cmp3d_contactos_solo_izq", color: COLORES_DE_CONTACTO.izquierda },
    { estado: "ambas", clave: "pn_cmp3d_contactos_ambas", color: COLORES_DE_CONTACTO.compartido },
    { estado: "solo_derecha", clave: "pn_cmp3d_contactos_solo_der", color: COLORES_DE_CONTACTO.derecha },
  ];
  const metros = (valor: number) => valor.toFixed(1);

  return (
    <section aria-label={t("pn_cmp3d_contactos_titulo")} className="space-y-3 border-t border-[var(--border)] px-5 py-4 font-sans">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm uppercase tracking-wider text-[var(--text-secondary)]">{t("pn_cmp3d_contactos_titulo")}</h3>
          <p className="mt-1 text-base leading-6 text-[var(--text)]">
            {puede ? t("pn_cmp3d_contactos_ayuda") : t("pn_cmp3d_contactos_requiere")}
          </p>
        </div>
        {!datos?.disponible && (
          <button
            type="button"
            disabled={!puede || estado?.kind === "loading"}
            onClick={onComparar}
            className="button-primary inline-flex min-h-11 items-center gap-2 rounded-lg  px-4 py-2 text-sm font-semibold  transition-colors  focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2  disabled:cursor-not-allowed "
          >
            {t("pn_cmp3d_contactos_boton")}
          </button>
        )}
      </div>

      {estado?.kind === "loading" && (
        <p role="status" className="flex items-center gap-2 text-base text-[var(--text-secondary)]">
          <Loader2 size={16} className="animate-spin text-[var(--accent-strong)]" aria-hidden="true" />{t("pn_cmp3d_contactos_calculando")}
        </p>
      )}
      {estado?.kind === "error" && <p role="alert" className="text-base leading-6 text-[var(--status-warning-text)]">{t("pn_cmp3d_contactos_error")}</p>}
      {datos && !datos.disponible && (
        <p role="note" className="text-base leading-6 text-[var(--status-warning-text)]">
          {datos.motivo === "RECEPTORES_DISTINTOS" ? t("pn_cmp3d_contactos_receptores")
            : datos.motivo === "MOTORES_DISTINTOS" ? t("pn_cmp3d_contactos_motores")
            : t("pn_cmp3d_contactos_error")}
        </p>
      )}
      {datos?.disponible && (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            {grupos.map((grupo) => {
              const filas = datos.contactos.filter((c) => c.estado === grupo.estado);
              return (
                <div key={grupo.estado} className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] p-3">
                  <h4 className="flex items-center gap-2 text-base font-semibold text-[var(--text)]">
                    <span aria-hidden="true" className="inline-block h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: grupo.color }} />
                    {t(grupo.clave, { n: filas.length })}
                  </h4>
                  {filas.length === 0 ? (
                    <p className="mt-2 text-base text-[var(--text-secondary)]">{t("pn_cmp3d_contactos_ninguno")}</p>
                  ) : (
                    <ul className="mt-2 space-y-1 text-base text-[var(--text)]">
                      {filas.map((c) => (
                        <li key={c.clave} className="[overflow-wrap:anywhere]">
                          <span className="font-mono font-semibold text-[var(--text)]">{c.residuo}</span>{" "}
                          <span className="text-[var(--text-secondary)]">{etiquetaDeTipo(t, c.tipo)}</span>{" "}
                          <span className="font-mono text-[var(--text-secondary)]">
                            {c.izquierda && c.derecha
                              ? `${metros(c.izquierda.distancia)} → ${metros(c.derecha.distancia)} Å`
                              : `${metros((c.izquierda ?? c.derecha)?.distancia ?? 0)} Å`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
          <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-base text-[var(--text)]">
            <input type="checkbox" checked={dibujar} onChange={(event) => onDibujar(event.target.checked)} className="h-4 w-4 accent-[var(--accent-strong)]" />
            {t("pn_cmp3d_contactos_dibujar")}
          </label>
          <p role="note" className="text-base leading-6 text-[var(--text-secondary)]">{t("pn_cmp3d_contactos_nota", { motor: datos.motor })}</p>
        </>
      )}
    </section>
  );
}

/** Un botón que deja en el portapapeles el resumen de lo que se ve, con sus límites, para un informe o un mensaje. */
function CopiarResumen({ resumen }: { resumen: () => string }) {
  const { t } = useLanguage();
  const [estado, setEstado] = useState<"reposo" | "copiado" | "error">("reposo");
  useEffect(() => {
    if (estado === "reposo") return;
    const id = window.setTimeout(() => setEstado("reposo"), 2500);
    return () => window.clearTimeout(id);
  }, [estado]);
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] px-5 py-4 font-sans">
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(resumen());
            setEstado("copiado");
          } catch {
            setEstado("error");
          }
        }}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
      >
        <Copy size={16} aria-hidden="true" />
        {t("pn_cmp3d_copiar")}
      </button>
      <span role="status" className={`text-base ${estado === "error" ? "text-[var(--status-warning-text)]" : "text-[var(--status-ok-text)]"}`}>
        {estado === "copiado" ? t("pn_cmp3d_copiado") : estado === "error" ? t("pn_cmp3d_copiar_error") : ""}
      </span>
    </div>
  );
}

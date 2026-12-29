"use client";

import { presentError } from "../../lib/frontendError";

/**
 * Visor 2.5D, alternativo a Ketcher: la molécula dibujada se levanta de su sitio y gira.
 *
 * No sustituye al editor: se entra y se sale con el mismo botón, y Ketcher sigue montado
 * debajo con su dibujo intacto. Mientras se calcula, lo que se ve es ese dibujo; cuando la
 * geometría está, la molécula se levanta desde donde estaba, y al salir se posa ahí otra vez.
 * Sus barras entran por los lados por los que salen las de Ketcher (`globals.css`).
 *
 * Lo que enseña es UN conformador calculado (ETKDGv3 + MMFF94, semilla fija), no una pose de
 * docking, y lo dice siempre al pie. La vista «Se acoplará» enseña en cambio la especie que
 * prepararía la corrida (tautómero, protonación al pH de la corrida, sin contraiones) sobre el
 * mismo dibujo, con lo que cambió marcado y anotado.
 *
 * Parte del dibujo de Ketcher (`molfile`) cuando es la molécula del SMILES, y dice lo que los
 * detectores del producto y la geometría implican para Vina. La vista «Escrita» enseña primero
 * una semilla y después las tres: mientras tanto, la abstención es provisional y se dice.
 *
 * Reparto: este componente pide los modelos y pinta los controles; la animación es de
 * `lib/elevacionMotor.ts`, que no pasa por React y no corre cuando no hay nada que mover.
 */

import { useLanguage } from "@/context/LanguageContext";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ErrorDeElevacion,
  elevacionDelEditor,
  modeloDelEditorEnCache,
  type ModeloElevacion,
  type OpcionesDelEditor,
  type PreparacionDeLaCorrida,
  type VistaDelEditor,
} from "../../lib/elevacion";
import { rotuloEnTexto, type DibujoDeKetcher } from "../../lib/elevacionEscena";
import { MotorDeElevacion, type EstadoDelMotor, type ModoDeArrastre } from "../../lib/elevacionMotor";
import { fuenteDelModelo, marcasDelModelo, nombreDeAtomo, notasDelModelo } from "../../lib/elevacionNotas";
import BarraDeNotas from "./BarraDeNotas";
import { BarraDeElementos, BarraDeHerramientas, elementosDe } from "./BarrasLaterales";
import { useExplicacion } from "./Explicaciones";
import { BotonDeBarra, BotonDelVisor, BotonDeTexto, SOMBRA_KETCHER } from "./ketcherControles";

/** Escribir un SMILES con el visor abierto no dispara un cálculo por letra. Abrirlo no espera. */
const ESPERA_MS = 400;

type Props = {
  smiles: string;
  /** Visible ahora. Oculto no calcula ni gira: el visor sigue montado, con su estado. */
  activo: boolean;
  /** Vuelve a Ketcher: la molécula ya está posada. */
  onSwitchViewer: () => void;
  /** Empieza a salir: las barras de Ketcher pueden ir volviendo mientras la molécula se posa. */
  onSalir?: () => void;
  /** pH y tautómero de la corrida que se va a lanzar, para la vista «Se acoplará». */
  preparacion?: PreparacionDeLaCorrida;
  /** El dibujo de Ketcher al abrir el visor: el levantamiento parte de él. */
  molfile?: string | null;
  /** Dónde está ese dibujo en pantalla, px dentro de la caja del editor. */
  dibujo?: DibujoDeKetcher | null;
  /** Ketcher todavía está entregando su dibujo: se espera, en vez de calcular dos veces. */
  leyendoDibujo?: boolean;
  /** Dónde va el botón del visor: el mismo sitio que en Ketcher. */
  boton?: { top: number; right: number };
};

export default function VisorElevacionEditor({
  smiles, activo, onSwitchViewer, onSalir, preparacion, molfile, dibujo, leyendoDibujo = false, boton = { top: 46, right: 57 },
}: Props) {
  const { t, locale } = useLanguage();
  const cajaRef = useRef<HTMLDivElement>(null);
  const lienzoRef = useRef<HTMLCanvasElement>(null);
  const etiquetaRef = useRef<HTMLDivElement | null>(null);
  const sitioDeEtiqueta = useRef("");
  const papelRef = useRef<HTMLDivElement>(null);
  const motor = useRef<MotorDeElevacion | null>(null);
  // Lo ya levantado (vista, preparación y SMILES): volver a mostrar el visor no lo recalcula.
  const cargadoPara = useRef<string | null>(null);
  // SMILES en pantalla: cambiar de vista con la misma molécula conserva la mirada.
  const smilesMostrado = useRef<string | null>(null);
  const [vista, setVista] = useState<VistaDelEditor>("escrita");
  const ph = preparacion?.ph, tautomero = preparacion?.tautomero;
  const opciones = useMemo<OpcionesDelEditor>(
    () => ({
      vista,
      preparacion: ph !== undefined && tautomero !== undefined ? { ph, tautomero } : undefined,
      molfile: molfile ?? null,
    }),
    [vista, ph, tautomero, molfile],
  );
  const [modelo, setModelo] = useState<ModeloElevacion | null>(null);
  const [calculando, setCalculando] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  const [saliendo, setSaliendo] = useState(false);
  const [estado, setEstado] = useState<EstadoDelMotor>({ giro: "no", levantada: true, zoom: 100 });
  const [senalado, setSenalado] = useState<number | null>(null);
  const [modo, setModo] = useState<ModoDeArrastre>("girar");
  const [numeros, setNumeros] = useState(false);
  const [verMarcas, setVerMarcas] = useState(true);
  const [elementoFijado, setElementoFijado] = useState<string | null>(null);
  const [elementoMirado, setElementoMirado] = useState<string | null>(null);
  const [notaLeida, setNotaLeida] = useState<{ atomos: readonly number[]; color: string }>({ atomos: [], color: "" });
  const vacio = !smiles.trim();

  // Antes de pintar, y el primero: los demás efectos cuentan con él.
  useLayoutEffect(() => {
    const lienzo = lienzoRef.current;
    if (!lienzo) return;
    const m = new MotorDeElevacion(lienzo, {
      alCambiar: setEstado,
      alSenalar: (atomo, x, y) => {
        setSenalado(atomo);
        // La posición no pasa por React: cambia en cada fotograma.
        if (atomo === null) return;
        sitioDeEtiqueta.current = `translate(${Math.round(x + 16)}px, ${Math.round(y - 30)}px)`;
        if (etiquetaRef.current) etiquetaRef.current.style.transform = sitioDeEtiqueta.current;
      },
      // El papel se retira cuando la molécula ya está casi encima del dibujo: antes, se verían las dos.
      alPosar: (altura) => { if (papelRef.current) papelRef.current.style.opacity = String(Math.min(1, altura / 0.22)); },
    });
    motor.current = m;
    return () => {
      m.destruir();
      motor.current = null;
      cargadoPara.current = null;
      smilesMostrado.current = null;
    };
  }, []);

  // Al abrirse: el lienzo mide su caja y el dibujo de Ketcher se coloca en ella, antes de enseñar nada.
  const abierto = useRef(false);
  useLayoutEffect(() => {
    if (!activo) { abierto.current = false; return; }
    if (leyendoDibujo) return;
    const m = motor.current, caja = cajaRef.current, lienzo = lienzoRef.current;
    if (!m || !caja || !lienzo) return;
    m.medir();
    const de = caja.getBoundingClientRect(), a = lienzo.getBoundingClientRect();
    const dx = a.left - de.left, dy = a.top - de.top;
    m.ponerDibujo(dibujo ? { ...dibujo, atomos: dibujo.atomos.map((x) => ({ ...x, x: x.x - dx, y: x.y - dy })) } : null);
    if (smilesMostrado.current === smiles.trim()) m.levantar();
    // `smiles` no: si cambia con el visor abierto, el efecto de abajo se encarga.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activo, dibujo, leyendoDibujo]);

  // El conformador del SMILES actual. Oculto no calcula: lo pide al mostrarse. Una molécula ya levantada no se recalcula.
  const vistaPedida = useRef(vista);
  useEffect(() => {
    const limpio = smiles.trim();
    const olvidar = () => {
      cargadoPara.current = null;
      smilesMostrado.current = null;
      motor.current?.ponerModelo(null, false);
      setModelo(null);
    };
    // La molécula anterior se retira en cuanto deja de ser la del campo, también oculto: al abrir no se la ve pasar.
    if (smilesMostrado.current !== null && smilesMostrado.current !== limpio) olvidar();
    if (!limpio || !activo || leyendoDibujo) { setCalculando(false); return; }
    const reciente = !abierto.current || vistaPedida.current !== opciones.vista;
    abierto.current = true;
    vistaPedida.current = opciones.vista ?? "escrita";
    const clave = `${opciones.vista}|${opciones.preparacion?.ph ?? ""}|${opciones.preparacion?.tautomero ?? ""}|${limpio}|${opciones.molfile ?? ""}`;
    setFallo(null);
    if (cargadoPara.current === clave) { setCalculando(false); return; }
    const mostrar = (nuevo: ModeloElevacion) => {
      // Una respuesta provisional no cuenta como cargada: si el efecto se repite, se completa.
      if (!nuevo.abstencion_provisional) cargadoPara.current = clave;
      motor.current?.ponerModelo(nuevo, smilesMostrado.current === limpio);
      smilesMostrado.current = limpio;
      setModelo(nuevo);
    };
    const enCache = modeloDelEditorEnCache(limpio, opciones);
    if (enCache) {
      setCalculando(false);
      mostrar(enCache);
      return;
    }
    const control = new AbortController();
    setCalculando(true);
    // «Escrita» por etapas: una semilla enseguida y las tres después. «Se acoplará»
    // es un solo conformador y llega de una vez.
    const pedir = async () => {
      if (opciones.vista !== "acoplada") {
        const rapido = await elevacionDelEditor(limpio, control.signal, { ...opciones, rapida: true });
        if (control.signal.aborted) return;
        mostrar(rapido);
      }
      const completo = await elevacionDelEditor(limpio, control.signal, opciones);
      if (control.signal.aborted) return;
      mostrar(completo);
      setCalculando(false);
    };
    const espera = setTimeout(() => {
      pedir().catch((error) => {
        if (control.signal.aborted) return;
        setCalculando(false);
        // Falló el cálculo completo de lo que ya se ve en provisional: se queda, y sigue diciendo que lo es.
        if (opciones.vista !== "acoplada" && smilesMostrado.current === limpio) return;
        olvidar();
        setFallo(error instanceof ErrorDeElevacion ? presentError(error, t) : String(error));
      });
    }, reciente ? 0 : ESPERA_MS);
    return () => { clearTimeout(espera); control.abort(); };
  }, [smiles, activo, opciones, leyendoDibujo, t]);

  // Oculto por la pestaña (display:none) o fuera de pantalla: no se pinta.
  useEffect(() => {
    const caja = cajaRef.current;
    if (!caja || typeof IntersectionObserver === "undefined") return;
    const observador = new IntersectionObserver((entradas) => motor.current?.ponerVisible(entradas[entradas.length - 1].isIntersecting));
    observador.observe(caja);
    return () => observador.disconnect();
  }, []);

  /** Se posa sobre el dibujo y entonces se ve Ketcher: es la misma imagen, así que no hay salto. */
  const volver = useCallback(() => {
    const m = motor.current;
    const salir = () => {
      setSaliendo(false);
      onSwitchViewer();
      if (papelRef.current) papelRef.current.style.opacity = "";
    };
    onSalir?.();
    if (!m || !modelo || !m.anclado) { salir(); return; }
    setSaliendo(true);
    m.posar(salir);
  }, [modelo, onSalir, onSwitchViewer]);

  const leerNota = useCallback((atomos: readonly number[], color: string) => setNotaLeida({ atomos, color }), []);
  // Antes de tener la geometría, los elementos son los del dibujo: la barra no espera al cálculo.
  const elementos = useMemo(() => elementosDe(modelo?.atomos ?? dibujo?.atomos ?? []), [modelo, dibujo]);
  const elemento = elementoMirado ?? elementoFijado;
  useEffect(() => {
    const m = motor.current;
    if (!m) return;
    // Lo que se está señalando manda sobre lo que se dejó marcado: primero la nota, luego el elemento.
    if (notaLeida.atomos.length) m.resaltar(notaLeida.atomos, notaLeida.color);
    else m.resaltar(modelo && elemento ? elementos.find((e) => e.simbolo === elemento)?.indices ?? [] : [], "#167782");
  }, [notaLeida, elemento, elementos, modelo]);
  const marcas = useMemo(() => (modelo ? marcasDelModelo(modelo) : []), [modelo]);
  useEffect(() => { motor.current?.ponerMarcas(marcas); }, [marcas]);
  useEffect(() => { motor.current?.ponerCapas({ marcas: verMarcas, numeros }); }, [verMarcas, numeros]);
  useEffect(() => { motor.current?.ponerModo(modo); }, [modo]);

  const fuente = useMemo(() => (modelo ? fuenteDelModelo(modelo, t, locale) : null), [modelo, t, locale]);
  const notas = useMemo(() => {
    const todas = modelo ? notasDelModelo(modelo, t, locale) : [];
    // Si el cálculo completo falló, la nota provisional sigue, pero nada gira esperando.
    return calculando ? todas : todas.map((n) => (n.tono === "espera" ? { ...n, tono: "aviso" as const } : n));
  }, [modelo, calculando, t, locale]);
  const espera = (calculando && !modelo?.abstencion_provisional) || (leyendoDibujo && !modelo)
    ? (vista === "acoplada" ? t("el_cargando_acoplada") : t("el_cargando"))
    : null;
  const atomo = modelo && senalado !== null ? modelo.atomos[senalado] : undefined;
  const moviendo = estado.giro !== "no";
  // Mientras no haya nada propio que enseñar, lo que se ve es el dibujo de Ketcher.
  const cubierto = modelo !== null || fallo !== null || vacio || (!dibujo && !leyendoDibujo);

  const alternarGiro = useCallback(() => motor.current?.ponerGiro(!moviendo), [moviendo]);
  const alternarAltura = useCallback(() => (estado.levantada ? motor.current?.posar() : motor.current?.levantar()), [estado.levantada]);
  const centrar = useCallback(() => motor.current?.centrar(), []);
  const alternarNumeros = useCallback(() => setNumeros((v) => !v), []);
  const alternarMarcas = useCallback(() => setVerMarcas((v) => !v), []);
  const fijarElemento = useCallback((simbolo: string) => setElementoFijado((v) => (v === simbolo ? null : simbolo)), []);
  const explicacionDelZoom = useExplicacion({ titulo: t("el_zoom"), detalle: t("el_zoom_detalle"), atajo: t("el_tecla_ctrl_rueda") }, "abajo");

  const alTeclear = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || saliendo) return;
    if (e.key === "Escape") volver();
    else if (!modelo) return;
    else if (e.key === "p" || e.key === "P") alternarAltura();
    else if (e.key === "n" || e.key === "N") alternarNumeros();
    else if (e.key === "m" || e.key === "M") alternarMarcas();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={cajaRef}
      className={activo ? "absolute inset-0 z-10 flex flex-col" : "hidden"}
      style={{ fontFamily: "Arial, Helvetica, sans-serif" }}
      onKeyDown={alTeclear}
      data-testid="visor-elevacion"
    >
      <div
        className={`relative z-20 flex h-9 shrink-0 items-center overflow-x-auto bg-white px-[22px] text-[#333333] [scrollbar-width:none] motion-reduce:animate-none animate-visor-aparece transition-opacity duration-200 ${SOMBRA_KETCHER} ${saliendo ? "opacity-0" : ""}`}
      >
        <div role="group" aria-label={t("el_vista_grupo")} className="flex shrink-0 gap-0.5">
          <BotonDeTexto pulsado={vista === "escrita"} onClick={() => setVista("escrita")} explicacion={{ titulo: t("el_vista_escrita"), detalle: t("el_vista_escrita_detalle") }}>
            {t("el_vista_escrita")}
          </BotonDeTexto>
          <BotonDeTexto pulsado={vista === "acoplada"} onClick={() => setVista("acoplada")} explicacion={{ titulo: t("el_vista_acoplada"), detalle: t("el_vista_acoplada_detalle") }}>
            {t("el_vista_acoplada")}
          </BotonDeTexto>
        </div>
        <div role="group" aria-label={t("el_zoom")} className="ml-auto flex shrink-0 items-center pl-4">
          <BotonDeBarra icono="alejar" lado="abajo" onClick={() => motor.current?.acercar(1 / 1.2)} disabled={!modelo} explicacion={{ titulo: t("el_alejar"), detalle: t("el_alejar_detalle"), atajo: "−" }} />
          <button
            type="button"
            aria-disabled={!modelo || undefined}
            aria-label={`${t("el_zoom")}: ${estado.zoom} %`}
            onClick={() => motor.current?.acercar(100 / estado.zoom)}
            className={`h-7 w-12 shrink-0 rounded-[4px] text-center text-[14px] font-bold leading-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#167782] ${modelo ? "cursor-pointer hover:text-[#188794]" : "cursor-not-allowed opacity-40"}`}
            {...explicacionDelZoom}
          >
            {estado.zoom}%
          </button>
          <BotonDeBarra icono="acercar" lado="abajo" onClick={() => motor.current?.acercar(1.2)} disabled={!modelo} explicacion={{ titulo: t("el_acercar"), detalle: t("el_acercar_detalle"), atajo: "+" }} />
        </div>
      </div>
      <div className="relative min-h-0 flex-1 select-none">
        {/* El papel va aparte del lienzo: aparece y se retira sobre Ketcher sin repintar la molécula. */}
        <div
          ref={papelRef}
          aria-hidden="true"
          className={`absolute inset-0 bg-[#fcfcfc] ${cubierto ? "animate-visor-aparece motion-reduce:animate-none" : "opacity-0"}`}
        />
        <canvas
          ref={lienzoRef}
          tabIndex={modelo ? 0 : -1}
          role="img"
          aria-label={t("el_lienzo")}
          className={`absolute inset-0 size-full touch-none outline-none focus-visible:shadow-[inset_0_0_0_2px_#167782] ${!modelo ? "" : modo === "mover" ? "cursor-move" : "cursor-grab"}`}
        />
        {atomo && modelo && senalado !== null && (
          <div
            ref={(el) => { etiquetaRef.current = el; if (el) el.style.transform = sitioDeEtiqueta.current; }}
            aria-hidden="true"
            className={`pointer-events-none absolute left-0 top-0 whitespace-nowrap rounded-[3px] bg-white px-2 py-1 text-[12px] leading-4 text-[#333333] ${SOMBRA_KETCHER}`}
          >
            <strong className="font-bold">{nombreDeAtomo(modelo, senalado)}</strong> {rotuloEnTexto(atomo)}
            {notas.filter((n) => n.atomos.includes(senalado)).map((n) => <span key={n.id}> · {n.corta}</span>)}
          </div>
        )}
        {!modelo && (vacio || fallo) && (
          <p role={fallo ? "alert" : undefined} className="absolute inset-0 flex items-center justify-center p-8 text-center text-[13px] leading-5 text-[#585858]">
            {fallo && !vacio ? t("el_error", { detalle: fallo }) : t("el_vacio")}
          </p>
        )}
        <BarraDeHerramientas
          listo={modelo !== null} saliendo={saliendo} modo={modo} onModo={setModo}
          girando={moviendo} onGiro={alternarGiro} levantada={estado.levantada} onAltura={alternarAltura} onCentrar={centrar}
          numeros={numeros} onNumeros={alternarNumeros} marcas={verMarcas} hayMarcas={marcas.length > 0} onMarcas={alternarMarcas}
        />
        <BarraDeElementos elementos={elementos} fijado={elementoFijado} saliendo={saliendo} onMirar={setElementoMirado} onFijar={fijarElemento} />
        <BarraDeNotas fuente={fuente} notas={notas} espera={espera} saliendo={saliendo} senalado={senalado} onResaltar={leerNota} />
      </div>
      <BotonDelVisor
        activo={!saliendo} top={boton.top} right={boton.right} onClick={volver} aria-label={t("el_volver")}
        explicacion={{ titulo: t("el_volver"), detalle: t("el_volver_detalle"), atajo: "Esc" }}
      />
    </div>
  );
}

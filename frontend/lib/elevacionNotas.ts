/**
 * Lo que el visor 2.5D del editor dice de la molécula: una nota corta que cabe en la barra,
 * con su texto completo y los átomos de los que habla.
 *
 * Nada de lo que decía la lista de antes se ha quitado: la nota corta anuncia, y el texto
 * completo se lee al señalarla (y siempre, para un lector de pantalla).
 */

import { formatoDeNumero, type Detector, type ModeloElevacion } from "./elevacion";
import { COLOR_CAMBIO, COLOR_DETECTOR, type Marca } from "./elevacionEscena";

/** Por encima de esto, el ΔE del conformador elegido se señala (kcal/mol, campo de fuerza en fase gas). */
const DELTA_E_AVISO = 5;

export type TonoDeNota = "neutra" | "espera" | "aviso" | "cambio" | "detector";

export interface NotaDelVisor {
  id: string;
  corta: string;
  lineas: string[];
  tono: TonoDeNota;
  atomos: number[];
}

type Traducir = (clave: string, valores?: Record<string, string>) => string;

const conSigno = (c: number) => (c > 0 ? `+${c}` : c < 0 ? `−${-c}` : "0");

export function nombreDeAtomo(modelo: ModeloElevacion, i: number): string {
  return `${modelo.atomos[i]?.elemento ?? "?"}${i + 1}`;
}

/** Qué geometría se ve y qué no es. Va siempre a la vista: es una vista previa, no una pose. */
export function fuenteDelModelo(modelo: ModeloElevacion, t: Traducir, locale: string): NotaDelVisor {
  const especie = modelo.especie_acoplada;
  const ajuste = t("el_ajuste", { px: formatoDeNumero(modelo.desajuste_px, locale), lienzo: String(modelo.lienzo) });
  const ph = especie && especie.ph !== null ? formatoDeNumero(especie.ph, locale) : "—";
  return {
    id: "fuente",
    corta: especie ? t("el_fuente_acoplada", { ph }) : t("el_fuente_escrita"),
    lineas: [
      especie
        ? `${t("el_acoplada_titulo")} ${t("el_acoplada_nota", {
            ph,
            modo: especie.tautomero.modo === "canonico" ? t("el_tautomero_canonico") : t("el_tautomero_entrada"),
            semilla: String(especie.conformador.semilla ?? "—"),
          })}`
        : `${t("el_conformador_titulo")} ${t("el_conformador_nota", { campo: modelo.conformador?.campo_de_fuerza ?? "MMFF94" })}`,
      ...(modelo.fiel ? [ajuste] : []),
      t("el_controles"),
    ],
    tono: "neutra",
    atomos: [],
  };
}

function notaDeDetector(modelo: ModeloElevacion, d: Detector, indice: number, t: Traducir): NotaDelVisor {
  const atomos = d.atomos.map((i) => nombreDeAtomo(modelo, i)).join(", ");
  let linea: string, corta: string;
  if (d.tipo === "ojiva") {
    linea = t("el_det_ojiva", { nombre: d.nombre, atomos });
    corta = t("el_corta_ojiva");
  } else if (d.tipo === "pains") {
    linea = t("el_det_pains", { nombre: d.nombre, atomos });
    corta = "PAINS";
  } else {
    // Un motivo nuevo del backend sin texto propio se dice con el suyo.
    const clave = `el_det_${d.codigo}`;
    const texto = t(clave, { atomos });
    linea = texto === clave ? `${d.nombre} (${atomos})` : texto;
    corta = t("el_corta_especie");
  }
  return { id: `detector-${indice}`, corta, lineas: [linea], tono: "detector", atomos: d.atomos };
}

/** Lo que la preparación de la corrida cambió de la molécula escrita. Sólo en «Se acoplará». */
function notasDeLaPreparacion(modelo: ModeloElevacion, t: Traducir): NotaDelVisor[] {
  const especie = modelo.especie_acoplada;
  if (!especie) return [];
  const nombre = (i: number) => nombreDeAtomo(modelo, i);
  const orden = (o: number) => (o === 1.5 ? t("el_orden_aromatico") : String(o));
  const { atomos, enlaces } = especie.cambios;
  const total = atomos.length + enlaces.length;
  const notas: NotaDelVisor[] = [];
  if (!total) {
    notas.push({ id: "sin-cambios", corta: t("el_corta_sin_cambios"), lineas: [t("el_sin_cambios")], tono: "neutra", atomos: [] });
  } else {
    notas.push({
      id: "cambios",
      corta: total === 1 ? t("el_corta_cambio") : t("el_corta_cambios", { n: String(total) }),
      lineas: [
        ...atomos.map((c) => t("el_cambio_atomo", {
          atomo: nombre(c.atomo), carga_antes: conSigno(c.carga[0]), carga_despues: conSigno(c.carga[1]),
          h_antes: String(c.hidrogenos[0]), h_despues: String(c.hidrogenos[1]),
        })),
        ...enlaces.map((c) => t("el_cambio_enlace", { a: nombre(c.a), b: nombre(c.b), antes: orden(c.orden[0]), despues: orden(c.orden[1]) })),
      ],
      tono: "cambio",
      atomos: [...new Set([...atomos.map((c) => c.atomo), ...enlaces.flatMap((c) => [c.a, c.b])])],
    });
  }
  if (especie.estereo.sin_declarar.length) {
    notas.push({
      id: "estereo", corta: t("el_corta_estereo"), tono: "aviso", atomos: especie.estereo.sin_declarar,
      lineas: [t("el_estereo_fijada", { atomos: especie.estereo.sin_declarar.map(nombre).join(", ") })],
    });
  }
  if (especie.contraiones.length) {
    notas.push({ id: "contraiones", corta: t("el_corta_contraiones"), lineas: [t("el_contraiones_visor", { lista: especie.contraiones.join(", ") })], tono: "neutra", atomos: [] });
  }
  if (especie.aviso_de_ph) notas.push({ id: "ph", corta: t("el_corta_ph"), lineas: [especie.aviso_de_ph], tono: "aviso", atomos: [] });
  return notas;
}

/** Lo que el modelo implica, de lo que condiciona la lectura a lo que la completa. */
export function notasDelModelo(modelo: ModeloElevacion, t: Traducir, locale: string): NotaDelVisor[] {
  const notas: NotaDelVisor[] = [];
  const g = modelo.geometria;
  if (modelo.abstencion_provisional) {
    notas.push({ id: "provisional", corta: t("el_corta_provisional"), lineas: [t("el_provisional")], tono: "espera", atomos: [] });
  }
  if (!modelo.fiel) notas.push({ id: "no-fiel", corta: t("el_corta_no_fiel"), lineas: [t("el_no_fiel_editor")], tono: "aviso", atomos: [] });
  if (modelo.dibujo?.motivo) notas.push({ id: "rdkit", corta: t("el_corta_rdkit"), lineas: [t("el_dibujo_rdkit")], tono: "aviso", atomos: [] });
  notas.push(...notasDeLaPreparacion(modelo, t));
  (modelo.detectores ?? []).forEach((d, i) => notas.push(notaDeDetector(modelo, d, i, t)));
  if (g?.plana) notas.push({ id: "plana", corta: t("el_corta_plana"), lineas: [t("el_plana", { espesor: formatoDeNumero(g.espesor_A ?? 0, locale) })], tono: "neutra", atomos: [] });
  if (g?.macrociclos.length) notas.push({ id: "macrociclo", corta: t("el_corta_macrociclo"), lineas: [t("el_macrociclo", { tamanos: g.macrociclos.join(", ") })], tono: "neutra", atomos: [] });
  if (g?.anillos_rigidos_grandes.length) {
    notas.push({ id: "anillo-rigido", corta: t("el_corta_anillo_rigido"), lineas: [t("el_anillo_rigido", { tamanos: g.anillos_rigidos_grandes.join(", ") })], tono: "aviso", atomos: [] });
  }
  const deltaE = modelo.conformador?.delta_e_kcal_mol;
  if (!modelo.especie_acoplada && typeof deltaE === "number") {
    const alto = deltaE > DELTA_E_AVISO;
    const valor = formatoDeNumero(deltaE, locale);
    notas.push({
      id: "delta-e", corta: `ΔE ${valor} kcal/mol`, tono: alto ? "aviso" : "neutra", atomos: [],
      lineas: [t(alto ? "el_delta_e_alto" : "el_delta_e", { valor, campo: modelo.conformador?.campo_de_fuerza ?? "" })],
    });
  }
  return notas;
}

/** Las marcas fijas sobre la molécula: lo que cambió la preparación y lo que señalan los detectores. */
export function marcasDelModelo(modelo: ModeloElevacion): Marca[] {
  const marcas: Marca[] = [];
  const cambiados = modelo.especie_acoplada?.cambios.atomos.map((c) => c.atomo) ?? [];
  if (cambiados.length) marcas.push({ atomos: cambiados, forma: "disco", color: COLOR_CAMBIO });
  const detectados = [...new Set((modelo.detectores ?? []).flatMap((d) => d.atomos))];
  if (detectados.length) marcas.push({ atomos: detectados, forma: "anillo", color: COLOR_DETECTOR });
  return marcas;
}

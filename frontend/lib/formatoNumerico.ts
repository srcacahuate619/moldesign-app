// =====================================================================
// Formateo de magnitudes que pueden no existir
// =====================================================================
//
// EL FALLO QUE ARREGLA. La pestaña Propiedades reventaba con
//
//     Cannot read properties of null (reading 'toFixed')
//
// por una guarda que parecía correcta y no lo era:
//
//     result.molecular_weight !== undefined ? result.molecular_weight.toFixed(1) : "—"
//
// **`null !== undefined` es `true`.** El backend devuelve `null` en JSON para
// una magnitud que no pudo calcular —no `undefined`— así que el valor pasaba la
// guarda y `.toFixed()` explotaba. La pestaña entera dejaba de pintarse por una
// propiedad ausente, que es precisamente el caso normal en una evaluación
// parcial.
//
// La forma correcta con encadenamiento opcional (`result.log_p?.toFixed(2)`)
// convivía en el mismo archivo, cuatro líneas más abajo. Dos maneras de hacer lo
// mismo, una rota, y ninguna prueba que las distinguiera.
//
// Este módulo existe para que no haya dos maneras. `typeof === "number"` cubre
// `null`, `undefined` y cualquier cosa que llegue de un JSON sin tipar;
// `Number.isFinite` cubre además `NaN` e `Infinity`, que un cálculo científico
// fallido sí produce y que `toFixed` formatearía como "NaN" en pantalla.

/** El guion largo con el que la interfaz representa «no disponible». */
export const SIN_DATO = "—";

/**
 * Formatea un número con decimales fijos, o devuelve el guion.
 *
 * @param valor      Lo que llegue: número, `null`, `undefined` o basura.
 * @param decimales  Decimales fijos.
 * @param sufijo     Unidad u otro texto que sólo aparece si hay valor.
 */
export function numeroOGuion(valor: unknown, decimales: number, sufijo = ""): string {
  if (typeof valor !== "number" || !Number.isFinite(valor)) return SIN_DATO;
  return `${valor.toFixed(decimales)}${sufijo}`;
}

/**
 * Formatea una afinidad de docking (kcal/mol) con dos decimales y el guion
 * ASCII `-` que ya produce `toFixed`, nunca el menos Unicode `−`: el valor se
 * copia, se busca y se compara con el texto de la corrida.
 */
export function formatearAfinidad(valor: unknown, sufijo = ""): string {
  return numeroOGuion(valor, 2, sufijo);
}

/** Formatea un RMSD en Å con dos decimales, o el guion cuando no se midió. */
export function formatearRmsd(valor: unknown, sufijo = ""): string {
  return numeroOGuion(valor, 2, sufijo);
}

/** Formatea un ΔG MM-GBSA (kcal/mol) con dos decimales. */
export function formatearMmgbsa(valor: unknown, sufijo = ""): string {
  return numeroOGuion(valor, 2, sufijo);
}

/**
 * `true` si la magnitud existe y es utilizable.
 *
 * Para decidir si pintar una barra, un color o una comparación — cosas que con
 * `null` no significan nada y con `0` sí. Por eso no vale un `if (valor)`: un
 * cero legítimo se perdería.
 */
export function hayNumero(valor: unknown): valor is number {
  return typeof valor === "number" && Number.isFinite(valor);
}

/**
 * Clave de traducción de «pose» según la cantidad: «1 pose», «9 poses».
 *
 * El selector de «Número de modos» pintaba «1 poses» (QA1-011): el plural estaba
 * escrito una sola vez, en la clave del plural.
 */
export function clavePluralDePoses(cantidad: number): "pr_cfg_pose" | "pr_cfg_poses" {
  return cantidad === 1 ? "pr_cfg_pose" : "pr_cfg_poses";
}

/** Región elegida por el idioma de la aplicación, independiente del sistema. */
export function appLocale(locale: string): "en-US" | "es-MX" {
  return locale === "en" ? "en-US" : "es-MX";
}

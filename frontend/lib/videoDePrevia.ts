/**
 * De dónde saca el `<video>` el bucle de una vista previa.
 *
 * En Windows la aplicación se sirve en `http://tauri.localhost` y basta la ruta. En Linux se sirve en `tauri://localhost`,
 * y el reproductor de WebKitGTK (GStreamer) no abre ese esquema: rechaza el vídeo antes de leer un byte, y los 381
 * receptores se quedaban en el póster sin decir nada (medido en 2.52.6). La página sí puede leerlo, así que se le pasan
 * los bytes en un `blob:`. Necesita `blob:` en `media-src` (lo comprueba `scripts/check-prod-csp.js`).
 */

/** Cuántos bucles se conservan. Pesan ~160 KB de media; sobra para ir y volver entre tarjetas vecinas. */
export const BUCLES_EN_MEMORIA = 12;

/** Ruta → `blob:`. Un `Map` recuerda el orden de inserción: el primero es el que hace más que no se usa. */
const bucles = new Map<string, Promise<string>>();

export function elReproductorAbreLaRuta(protocolo: string): boolean {
  return protocolo !== "tauri:";
}

async function leer(ruta: string): Promise<string> {
  const respuesta = await fetch(ruta);
  if (!respuesta.ok) throw new Error(`${ruta}: ${respuesta.status}`);
  // El tipo se declara aquí: sin él, GStreamer depende de lo que el contenedor haya puesto en la cabecera.
  return URL.createObjectURL(new Blob([await respuesta.arrayBuffer()], { type: "video/webm" }));
}

/** El bucle como `blob:`. Pedirlo dos veces lo lee una; un fallo no se recuerda. */
export function bucleEnBlob(ruta: string): Promise<string> {
  const guardado = bucles.get(ruta);
  const bucle = guardado ?? leer(ruta);
  bucles.delete(ruta);
  bucles.set(ruta, bucle);
  if (!guardado) {
    bucle.catch(() => { if (bucles.get(ruta) === bucle) bucles.delete(ruta); });
    for (const [vieja, suBucle] of bucles) {
      if (bucles.size <= BUCLES_EN_MEMORIA) break;
      bucles.delete(vieja);
      // Sólo suena una a la vez y es la última pedida: la que se suelta aquí ya no está en pantalla.
      void suBucle.then((url) => URL.revokeObjectURL(url), () => undefined);
    }
  }
  return bucle;
}

/** Sólo para las pruebas. */
export function olvidarBucles(): void {
  bucles.clear();
}

/**
 * Presentación segura y legible de rutas del sistema de archivos en la interfaz.
 *
 * - `anonimizarRutaUsuario`: sustituye el segmento del usuario del sistema operativo
 *   (`/home/<usuario>`, `/Users/<usuario>`, `C:\Users\<usuario>`) por `user` sólo al
 *   renderizar en pantalla, evitando exponer el nombre de usuario real en capturas o
 *   vídeos sin alterar nunca la ruta real que consume el backend.
 * - `restaurarPrefijoUsuario`: si un campo editable muestra la ruta con `user` y la
 *   persona la edita o guarda sin cambiar de raíz, recupera el prefijo real del usuario.
 * - `acortarRutaVisible`: aplica `anonimizarRutaUsuario` y, si excede `maxChars`,
 *   recorta limpiamente el centro con `…` preservando el prefijo y los dos últimos
 *   segmentos (evitando cortes a mitad de palabra en `<select>`).
 */

const PATRON_HOME_UNIX = /^(\/(?:home|Users)\/)([^/]+)(?=\/|$)/;
const PATRON_HOME_WIN = /^([A-Za-z]:([\\/])Users\2)([^\\/]+)(?=[\\/]|$)/;

export function anonimizarRutaUsuario(ruta: string): string {
  if (!ruta) return ruta;
  if (PATRON_HOME_UNIX.test(ruta)) {
    return ruta.replace(PATRON_HOME_UNIX, "$1user");
  }
  if (PATRON_HOME_WIN.test(ruta)) {
    return ruta.replace(PATRON_HOME_WIN, "$1user");
  }
  return ruta;
}

export function extraerPrefijoUsuarioReal(
  ruta: string | null | undefined,
): { real: string; generico: string } | null {
  if (!ruta) return null;
  const unix = PATRON_HOME_UNIX.exec(ruta);
  if (unix && unix[2] !== "user") {
    return { real: `${unix[1]}${unix[2]}`, generico: `${unix[1]}user` };
  }
  const win = PATRON_HOME_WIN.exec(ruta);
  if (win && win[3].toLowerCase() !== "user") {
    return { real: `${win[1]}${win[3]}`, generico: `${win[1]}user` };
  }
  return null;
}

export function restaurarPrefijoUsuario(
  editada: string,
  candidatasReales: ReadonlyArray<string | null | undefined>,
): string {
  if (!editada) return editada;
  for (const candidata of candidatasReales) {
    const prefijo = extraerPrefijoUsuarioReal(candidata);
    if (!prefijo) continue;
    if (
      editada === prefijo.generico ||
      editada.startsWith(`${prefijo.generico}/`) ||
      editada.startsWith(`${prefijo.generico}\\`)
    ) {
      return `${prefijo.real}${editada.slice(prefijo.generico.length)}`;
    }
  }
  return editada;
}

export function acortarRutaVisible(ruta: string, maxChars = 46): string {
  const limpia = anonimizarRutaUsuario(ruta);
  if (!limpia || limpia.length <= maxChars) return limpia;

  const sep = limpia.includes("\\") && !limpia.includes("/") ? "\\" : "/";
  const absolutaUnix = sep === "/" && limpia.startsWith("/");
  const partes = limpia.split(sep).filter(Boolean);
  if (partes.length <= 3) return limpia;

  const cola = partes.slice(-2).join(sep);
  const inicio = absolutaUnix ? `/${partes.slice(0, 2).join(sep)}` : partes.slice(0, 2).join(sep);
  const compacta = `${inicio}${sep}…${sep}${cola}`;
  if (compacta.length <= maxChars) return compacta;

  const soloCola = `…${sep}${cola}`;
  if (soloCola.length <= maxChars) return soloCola;
  return `…${limpia.slice(-(maxChars - 1))}`;
}

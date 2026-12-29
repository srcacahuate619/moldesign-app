// =====================================================================
// Idioma activo — estado de módulo para el transporte al backend
// =====================================================================
//
// Antes `LanguageContext` parcheaba `window.fetch` para inyectar
// `Accept-Language` a todas las peticiones del origen del backend. Eso obligaba
// a clonar cabeceras y `init` en un interceptor global y tocaba también IPC,
// assets, WASM y terceros hasta comprobar el origen.
//
// Ahora el idioma vive aquí, en un módulo sin dependencias ni ciclos, y sólo
// `fetchBackend` lo lee al construir la petición al backend local. El valor
// por defecto es castellano; si el documento ya declara `lang` al cargar el
// módulo (por ejemplo, tras hidratar o en una prueba), se adopta.

export type LocaleActivo = "es" | "en";

function idiomaGuardadoInicial(): LocaleActivo | null {
  if (typeof window === "undefined") return null;
  try {
    const rawAuth = window.localStorage?.getItem("moldesign_auth");
    const uid = rawAuth ? JSON.parse(rawAuth)?.user?.user_id : null;
    if (typeof uid === "string" && uid.trim()) {
      const userSaved = window.localStorage.getItem(`moldesign_locale:user:${uid}`);
      if (userSaved === "en" || userSaved === "es") return userSaved;
    }
    const deviceSaved = window.localStorage?.getItem("moldesign_locale_device");
    if (deviceSaved === "en" || deviceSaved === "es") return deviceSaved;
  } catch {
    // Almacenamiento no disponible: cae al idioma del documento.
  }
  return null;
}

function idiomaDelDocumento(): LocaleActivo {
  const guardado = idiomaGuardadoInicial();
  if (guardado) return guardado;
  if (typeof document === "undefined") return "es";
  const lang = (document.documentElement?.lang ?? "").trim().toLowerCase();
  if (lang === "en" || lang.startsWith("en-")) return "en";
  return "es";
}

let activo: LocaleActivo = idiomaDelDocumento();

export function getActiveLocale(): LocaleActivo {
  return activo;
}

export function setActiveLocale(locale: LocaleActivo): void {
  activo = locale === "en" ? "en" : "es";
}

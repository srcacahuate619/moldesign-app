//! Lo que hace la ventana cuando WebView2 pierde un proceso o una navegación termina en una página de error.
//!
//! EL FALLO (VM de 1.0.2, 2026-10-12). Con la aplicación quieta alrededor de una hora, la ventana dejó de enseñar MolDesign y
//! enseñó el cartel de WebView2 que pide actualizar la página. No quedó registro de por qué: Tauri no atiende
//! `ProcessFailed` ni las navegaciones fallidas, así que WebView2 se quedaba en su página de error y la aplicación no se
//! enteraba. El frontend no navega solo (se revisó: ningún temporizador recarga ni cambia de dirección), así que el cartel
//! sólo puede venir de WebView2: un proceso suyo que muere (memoria agotada, la GPU de una VM al apagarse la pantalla…) o
//! una navegación que falla.
//!
//! QUÉ HACE. Escribe cada evento en el registro de arranque (`desktop-bootstrap.log`, junto a los demás registros de la
//! aplicación) con su tipo, su motivo y su código de salida —la próxima vez habrá con qué diagnosticar—, y se recupera:
//!
//! - si muere el proceso que dibuja la página (`RENDER_PROCESS_EXITED`), recarga la misma página, como pide la
//!   documentación de WebView2. Las corridas viven en el backend, que no se toca; lo que la página tenía sólo en memoria
//!   se pierde igual que con el botón «Actualizar»;
//! - si una navegación de la ventana termina en página de error de red, vuelve al inicio de la aplicación;
//! - un proceso que no responde, la GPU que se reinicia o el proceso del navegador que termina sólo se registran: los dos
//!   primeros los resuelve WebView2, y el tercero no se puede recuperar recargando.
//!
//! Como mucho 3 recuperaciones cada 10 minutos: si la causa sigue ahí, recargar en bucle no la arregla y taparía el fallo.

// Las constantes y helpers numéricos de WebView2 sólo se invocan en Windows (y en pruebas unitarias).
#![cfg_attr(not(windows), allow(dead_code))]

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Permiso nativo de micrófono concedido explícitamente por la persona desde
/// MolChat (menú de permiso al pulsar el micrófono o interruptor en Ajustes).
/// Arranca cerrado (`false`) y nunca se concede por omisión.
pub(crate) struct EstadoMicrofonoMolChat(Arc<AtomicBool>);

impl EstadoMicrofonoMolChat {
    pub(crate) fn new() -> Self {
        Self(Arc::new(AtomicBool::new(false)))
    }

    pub(crate) fn permitido(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    pub(crate) fn fijar(&self, enabled: bool) {
        self.0.store(enabled, Ordering::SeqCst);
    }

    pub(crate) fn clonar_bandera(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.0)
    }
}

/// Orígenes locales confiables desde los que la ventana principal de MolDesign
/// (o el iframe embebido de MolChat) puede solicitar el micrófono.
pub(crate) fn es_origen_local_confiable(uri: Option<&str>) -> bool {
    let Some(cruda) = uri else {
        return false;
    };
    let Ok(url) = tauri::Url::parse(cruda) else {
        return false;
    };
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost"))
            | ("http" | "https", Some("tauri.localhost"))
            | ("http", Some("127.0.0.1" | "localhost"))
    )
}

/// Orígenes locales confiables (sin duplicados) sobre los que sincronizar el permiso
/// de micrófono del WebView: el origen de la ventana principal y, si aplica, el del
/// sidecar local de MolChat. Rechaza cualquier origen externo o URL inválida.
pub(crate) fn origenes_locales_para_sincronizar(
    url_ventana: Option<&tauri::Url>,
    origen_adicional: Option<&str>,
) -> Vec<String> {
    let mut origenes = Vec::new();
    if let Some(url) = url_ventana {
        let origen = url.origin().ascii_serialization();
        if es_origen_local_confiable(Some(&origen)) {
            origenes.push(origen);
        }
    }
    if let Some(cruda) = origen_adicional {
        if es_origen_local_confiable(Some(cruda)) {
            if let Ok(url) = tauri::Url::parse(cruda) {
                let origen = url.origin().ascii_serialization();
                if !origenes.contains(&origen) {
                    origenes.push(origen);
                }
            }
        }
    }
    origenes
}

/// Qué responder cuando el WebView nativo (WebView2 en Windows, WebKitGTK en
/// Linux, WKWebView en macOS) pide acceso a dispositivos de medios.
///
/// - Micrófono: sólo `Allow` si la persona lo autorizó explícitamente en
///   MolChat (`microfono_permitido == true`) Y el origen es local confiable;
///   en cualquier otro caso `Deny`.
/// - Cámara y captura de pantalla: siempre `Deny` (MolDesign no los usa).
/// - Resto: `Default`.
pub(crate) fn decidir_permiso_webview(
    uri: Option<&str>,
    kind: tauri::webview::PermissionKind,
    microfono_permitido: bool,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        PermissionKind::Microphone => {
            if microfono_permitido && es_origen_local_confiable(uri) {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Deny
            }
        }
        PermissionKind::Camera | PermissionKind::DisplayCapture => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

/// Qué hacer con un evento de WebView2.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Accion {
    /// Recargar la página que estaba abierta.
    Recargar,
    /// Volver al inicio de la aplicación.
    VolverAlInicio,
    /// Sólo dejarlo escrito.
    Registrar,
    /// Nada: no es un fallo.
    Nada,
}

// Valores de `COREWEBVIEW2_PROCESS_FAILED_KIND` (WebView2 SDK; los mismos en webview2-com-sys 0.38).
const PROCESO_NAVEGADOR: i32 = 0;
const PROCESO_PAGINA: i32 = 1;
const PAGINA_SIN_RESPUESTA: i32 = 2;
const PROCESO_MARCO: i32 = 3;
const PROCESO_UTILIDAD: i32 = 4;
const PROCESO_SANDBOX: i32 = 5;
const PROCESO_GPU: i32 = 6;

// Valores de `COREWEBVIEW2_WEB_ERROR_STATUS` que importan aquí (una prueba los compara con las constantes del SDK).
const ESTADO_DESCONOCIDO: i32 = 0;
const SERVIDOR_INALCANZABLE: i32 = 6;
const TIEMPO_AGOTADO: i32 = 7;
const RESPUESTA_INVALIDA: i32 = 8;
const CONEXION_ABORTADA: i32 = 9;
const CONEXION_REINICIADA: i32 = 10;
const DESCONECTADO: i32 = 11;
const NO_SE_PUDO_CONECTAR: i32 = 12;
const NOMBRE_NO_RESUELTO: i32 = 13;
const CANCELADA: i32 = 14;
const REDIRECCION_FALLIDA: i32 = 15;
const ERROR_INESPERADO: i32 = 16;

pub(crate) fn accion_por_proceso(tipo: i32) -> Accion {
    match tipo {
        PROCESO_PAGINA => Accion::Recargar,
        _ => Accion::Registrar,
    }
}

/// Una navegación de la ventana principal que terminó. Sólo los errores de red dejan a WebView2 enseñando su página de error.
///
/// `CANCELADA` y `CONEXION_ABORTADA` no: son las que se cancelan o se convierten en descarga (un PDF, un vídeo), y volver al
/// inicio ahí borraría la pantalla en la que el investigador estaba trabajando.
pub(crate) fn accion_por_navegacion(exito: bool, estado: i32) -> Accion {
    if exito {
        return Accion::Nada;
    }
    match estado {
        NOMBRE_NO_RESUELTO
        | NO_SE_PUDO_CONECTAR
        | CONEXION_REINICIADA
        | DESCONECTADO
        | SERVIDOR_INALCANZABLE
        | TIEMPO_AGOTADO
        | RESPUESTA_INVALIDA
        | REDIRECCION_FALLIDA
        | ERROR_INESPERADO => Accion::VolverAlInicio,
        CANCELADA | CONEXION_ABORTADA | ESTADO_DESCONOCIDO => Accion::Registrar,
        // Certificados y credenciales: no los pide ninguna dirección de la aplicación; se registran y nada más.
        _ => Accion::Registrar,
    }
}

pub(crate) fn nombre_del_proceso(tipo: i32) -> &'static str {
    match tipo {
        PROCESO_NAVEGADOR => "navegador",
        PROCESO_PAGINA => "pagina",
        PAGINA_SIN_RESPUESTA => "pagina_sin_respuesta",
        PROCESO_MARCO => "marco",
        PROCESO_UTILIDAD => "utilidad",
        PROCESO_SANDBOX => "sandbox",
        PROCESO_GPU => "gpu",
        _ => "otro",
    }
}

pub(crate) fn nombre_del_motivo(motivo: i32) -> &'static str {
    // `COREWEBVIEW2_PROCESS_FAILED_REASON`.
    match motivo {
        0 => "inesperado",
        1 => "sin_respuesta",
        2 => "terminado",
        3 => "fallo",
        4 => "no_arranco",
        5 => "sin_memoria",
        6 => "perfil_borrado",
        _ => "otro",
    }
}

/// Como mucho `maximo` recuperaciones dentro de cada `ventana` de tiempo.
pub(crate) struct Limitador {
    ventana: Duration,
    maximo: usize,
    recientes: VecDeque<Instant>,
}

impl Limitador {
    pub(crate) fn new(maximo: usize, ventana: Duration) -> Self {
        Self {
            ventana,
            maximo,
            recientes: VecDeque::new(),
        }
    }

    pub(crate) fn permitir(&mut self, ahora: Instant) -> bool {
        while self
            .recientes
            .front()
            .is_some_and(|t| ahora.duration_since(*t) >= self.ventana)
        {
            self.recientes.pop_front();
        }
        if self.recientes.len() >= self.maximo {
            return false;
        }
        self.recientes.push_back(ahora);
        true
    }
}

/// El inicio de la aplicación a partir de la dirección con la que se abrió la ventana (`http://tauri.localhost/` instalada,
/// el servidor de Next en desarrollo).
pub(crate) fn inicio_de(url: &tauri::Url) -> tauri::Url {
    let mut inicio = url.clone();
    inicio.set_path("/");
    inicio.set_query(None);
    inicio.set_fragment(None);
    inicio
}

#[cfg(windows)]
fn aplicar_estado_microfono_webview2(
    webview: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    origenes: &[String],
    estado_wv: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_STATE,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile4, ICoreWebView2_13, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
    };
    use windows::core::{Interface, HSTRING};

    if origenes.is_empty() {
        return;
    }
    unsafe {
        let Ok(webview13) = webview.cast::<ICoreWebView2_13>() else {
            return;
        };
        let Ok(perfil) = webview13.Profile() else {
            return;
        };
        let Ok(perfil4) = perfil.cast::<ICoreWebView2Profile4>() else {
            return;
        };
        for origen in origenes {
            let _ = perfil4.SetPermissionState(
                COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                &HSTRING::from(origen.as_str()),
                estado_wv,
                None,
            );
        }
    }
}

#[cfg(windows)]
pub fn vigilar(ventana: &tauri::WebviewWindow) {
    use std::sync::{Arc, Mutex};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2NavigationCompletedEventArgs2, ICoreWebView2PermissionRequestedEventArgs3,
        ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PERMISSION_KIND,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_REASON,
        COREWEBVIEW2_WEB_ERROR_STATUS,
    };
    use webview2_com::{
        take_pwstr, NavigationCompletedEventHandler, PermissionRequestedEventHandler,
        ProcessFailedEventHandler,
    };
    use windows::core::{Interface, BOOL, PWSTR};

    let inicio = match ventana.url() {
        Ok(url) => inicio_de(&url),
        Err(error) => {
            log::warn!("Vigía del WebView sin dirección de inicio: {error}");
            return;
        }
    };
    let limitador = Arc::new(Mutex::new(Limitador::new(3, Duration::from_secs(600))));
    let para_proceso = ventana.clone();
    let para_navegacion = ventana.clone();
    let limitador_navegacion = limitador.clone();

    let origenes_inicio = origenes_locales_para_sincronizar(Some(&inicio), None);
    let inicio_proceso = inicio.clone();
    let resultado = ventana.with_webview(move |plataforma| unsafe {
        let Ok(webview) = plataforma.controller().CoreWebView2() else {
            crate::bootstrap_log("webview:vigia_sin_core");
            return;
        };
        let mut token = 0i64;
        let limitador_proceso = limitador.clone();
        let registro = webview.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut tipo = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut tipo)?;
                let (mut motivo, mut salida) = (COREWEBVIEW2_PROCESS_FAILED_REASON::default(), 0i32);
                let mut descripcion = String::new();
                if let Ok(args2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    let _ = args2.Reason(&mut motivo);
                    let _ = args2.ExitCode(&mut salida);
                    let mut texto = PWSTR::null();
                    if args2.ProcessDescription(&mut texto).is_ok() {
                        descripcion = take_pwstr(texto);
                    }
                }
                let mut accion = accion_por_proceso(tipo.0);
                if accion != Accion::Registrar && !limitador_proceso.lock().map(|mut l| l.permitir(Instant::now())).unwrap_or(false) {
                    accion = Accion::Registrar;
                    crate::bootstrap_log("webview:recuperacion_suprimida demasiadas en 10 min");
                }
                let linea = format!(
                    "webview:proceso_fallido tipo={} motivo={} salida=0x{:08X} descripcion={:?} accion={:?}",
                    nombre_del_proceso(tipo.0),
                    nombre_del_motivo(motivo.0),
                    salida as u32,
                    descripcion,
                    accion
                );
                crate::bootstrap_log(&linea);
                log::error!("{linea}");
                if accion == Accion::Recargar {
                    recuperar_despues(para_proceso.clone(), accion, inicio_proceso.clone());
                }
                Ok(())
            })),
            &mut token,
        );
        if let Err(error) = registro {
            crate::bootstrap_log(&format!("webview:vigia_proceso_no_registrado {error}"));
        }
        let registro = webview.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut exito = BOOL::default();
                args.IsSuccess(&mut exito)?;
                if exito.as_bool() {
                    return Ok(());
                }
                let mut estado = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                args.WebErrorStatus(&mut estado)?;
                let mut http = 0i32;
                if let Ok(args2) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                    let _ = args2.HttpStatusCode(&mut http);
                }
                let mut direccion = String::new();
                if let Some(sender) = sender {
                    let mut texto = PWSTR::null();
                    if sender.Source(&mut texto).is_ok() {
                        direccion = take_pwstr(texto);
                    }
                }
                let mut accion = accion_por_navegacion(false, estado.0);
                if accion == Accion::VolverAlInicio
                    && !limitador_navegacion.lock().map(|mut l| l.permitir(Instant::now())).unwrap_or(false)
                {
                    accion = Accion::Registrar;
                    crate::bootstrap_log("webview:recuperacion_suprimida demasiadas en 10 min");
                }
                let linea = format!(
                    "webview:navegacion_fallida estado={} http={} url={:?} accion={:?}",
                    estado.0, http, direccion, accion
                );
                crate::bootstrap_log(&linea);
                log::warn!("{linea}");
                if accion == Accion::VolverAlInicio {
                    recuperar_despues(para_navegacion.clone(), accion, inicio.clone());
                }
                Ok(())
            })),
            &mut token,
        );
        if let Err(error) = registro {
            crate::bootstrap_log(&format!("webview:vigia_navegacion_no_registrado {error}"));
        }
        // En WebView2 las decisiones de `PermissionRequested` se guardan en el perfil por
        // defecto (`SavesInProfile == TRUE`). Desactivarlo para el micrófono evita que un
        // Allow/Deny quede pegado entre sesiones o ignore el interruptor de Ajustes.
        let registro = webview.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                    if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                        let _ = args3.SetSavesInProfile(false);
                    }
                }
                Ok(())
            })),
            &mut token,
        );
        if let Err(error) = registro {
            crate::bootstrap_log(&format!("webview:vigia_permisos_no_registrado {error}"));
        }
        // Limpiar cualquier permiso de micrófono guardado en el perfil de versiones previas
        // para que el arranque respete el estado cerrado por omisión hasta que MolChat sincronice.
        aplicar_estado_microfono_webview2(
            &webview,
            &origenes_inicio,
            COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
        );
        crate::bootstrap_log("webview:vigia_activo");
    });
    if let Err(error) = resultado {
        crate::bootstrap_log(&format!("webview:vigia_no_instalado {error}"));
    }
}

/// Sincroniza el estado de permiso de micrófono con el perfil de WebView2 en Windows.
///
/// Cuando el usuario desactiva el dictado en Ajustes (`enabled == false`), se aplica
/// `DENY` de forma inmediata en los orígenes locales (ventana principal y el iframe de
/// MolChat) para revocar cualquier concesión en curso. Cuando lo activa (`enabled == true`),
/// se devuelve a `DEFAULT` para que WebView2 consulte nuestro `on_permission_request`
/// (donde `EstadoMicrofonoMolChat` autoriza y `SetSavesInProfile(false)` evita que quede fijo).
#[cfg(windows)]
pub(crate) fn sincronizar_permiso_microfono(
    ventana: &tauri::WebviewWindow,
    enabled: bool,
    origen_adicional: Option<&str>,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_STATE_DEFAULT, COREWEBVIEW2_PERMISSION_STATE_DENY,
    };

    let url_ventana = ventana.url().ok();
    let origenes = origenes_locales_para_sincronizar(url_ventana.as_ref(), origen_adicional);
    if origenes.is_empty() {
        return;
    }
    let estado_wv = if enabled {
        COREWEBVIEW2_PERMISSION_STATE_DEFAULT
    } else {
        COREWEBVIEW2_PERMISSION_STATE_DENY
    };
    let resultado = ventana.with_webview(move |plataforma| unsafe {
        let Ok(webview) = plataforma.controller().CoreWebView2() else {
            return;
        };
        aplicar_estado_microfono_webview2(&webview, &origenes, estado_wv);
    });
    if let Err(error) = resultado {
        crate::bootstrap_log(&format!("webview:microfono_sync_error {error}"));
    }
}

#[cfg(not(windows))]
pub(crate) fn sincronizar_permiso_microfono(
    _ventana: &tauri::WebviewWindow,
    _enabled: bool,
    _origen_adicional: Option<&str>,
) {
}

// Recargar o navegar desde otro hilo y un poco después: el despachador de Tauri lo encola en el bucle de la ventana,
// fuera del manejador del evento del WebView (WebView2 / WebKitGTK).
#[cfg(any(windows, target_os = "linux"))]
fn recuperar_despues(ventana: tauri::WebviewWindow, accion: Accion, inicio: tauri::Url) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        let resultado = match accion {
            Accion::Recargar => ventana.reload(),
            Accion::VolverAlInicio => ventana.navigate(inicio),
            Accion::Registrar | Accion::Nada => Ok(()),
        };
        if let Err(error) = resultado {
            crate::bootstrap_log(&format!("webview:recuperacion_fallida {error}"));
            log::error!("No se pudo recuperar la ventana: {error}");
        }
    });
}

#[cfg(target_os = "linux")]
pub(crate) fn accion_por_terminacion_webkit(
    razon: webkit2gtk::WebProcessTerminationReason,
) -> Accion {
    use webkit2gtk::WebProcessTerminationReason;
    match razon {
        WebProcessTerminationReason::Crashed | WebProcessTerminationReason::ExceededMemoryLimit => {
            Accion::Recargar
        }
        _ => Accion::Registrar,
    }
}

/// Qué hacer cuando WebKitGTK dice que una carga falló.
///
/// Se mira el CÓDIGO del error y no su texto: WebKit traduce el mensaje al
/// idioma del sistema. Una descarga llega aquí como «Frame load interrupted», y
/// comparar esas palabras en un escritorio en español no reconocía la descarga
/// y devolvía la app a la pantalla de inicio, con el trabajo a medias.
#[cfg(target_os = "linux")]
pub(crate) fn accion_por_carga_fallida_webkit(error: &webkit2gtk::Error) -> Accion {
    use webkit2gtk::{gio::IOErrorEnum, NetworkError, PluginError, PolicyError};
    // Descarga (o navegación que la app desvió), carga cancelada, y un medio
    // que pasa a manos del reproductor: la página que había sigue en pantalla.
    if error.matches(PolicyError::FrameLoadInterruptedByPolicyChange)
        || error.matches(NetworkError::Cancelled)
        || error.matches(PluginError::WillHandleLoad)
        || error.matches(IOErrorEnum::Cancelled)
    {
        Accion::Registrar
    } else {
        Accion::VolverAlInicio
    }
}

#[cfg(target_os = "linux")]
pub fn vigilar(ventana: &tauri::WebviewWindow) {
    use std::sync::{Arc, Mutex};
    use webkit2gtk::{SettingsExt, WebViewExt};

    let inicio = match ventana.url() {
        Ok(url) => inicio_de(&url),
        Err(error) => {
            log::warn!("Vigía de WebKitGTK sin dirección de inicio: {error}");
            return;
        }
    };
    let limitador = Arc::new(Mutex::new(Limitador::new(3, Duration::from_secs(600))));
    let para_proceso = ventana.clone();
    let para_navegacion = ventana.clone();
    let limitador_proceso = limitador.clone();
    let limitador_navegacion = limitador;
    let inicio_proceso = inicio.clone();

    let resultado = ventana.with_webview(move |plataforma| {
        let webview = plataforma.inner();

        // wry no activa `enable-media-stream` en WebKitGTK; sin esto `getUserMedia`
        // falla antes de llegar al manejador `on_permission_request` de Tauri.
        if let Some(ajustes) = webview.settings() {
            ajustes.set_enable_media_stream(true);
        }

        let p_ventana = para_proceso.clone();
        let p_limitador = limitador_proceso.clone();
        let p_inicio = inicio_proceso.clone();
        webview.connect_web_process_terminated(move |_, razon| {
            let mut accion = accion_por_terminacion_webkit(razon);
            if accion != Accion::Registrar
                && !p_limitador
                    .lock()
                    .map(|mut l| l.permitir(Instant::now()))
                    .unwrap_or(false)
            {
                accion = Accion::Registrar;
                crate::bootstrap_log("webview:recuperacion_suprimida demasiadas en 10 min");
            }
            let linea = format!(
                "webview:webkit_proceso_terminado razon={razon:?} accion={accion:?}"
            );
            crate::bootstrap_log(&linea);
            log::error!("{linea}");
            if accion == Accion::Recargar {
                recuperar_despues(p_ventana.clone(), accion, p_inicio.clone());
            }
        });

        let n_ventana = para_navegacion.clone();
        let n_limitador = limitador_navegacion.clone();
        let n_inicio = inicio.clone();
        webview.connect_load_failed(move |_, evento, uri, error| {
            let msg = error.message().to_string();
            let mut accion = accion_por_carga_fallida_webkit(error);
            if accion == Accion::VolverAlInicio
                && !n_limitador
                    .lock()
                    .map(|mut l| l.permitir(Instant::now()))
                    .unwrap_or(false)
            {
                accion = Accion::Registrar;
                crate::bootstrap_log("webview:recuperacion_suprimida demasiadas en 10 min");
            }
            let linea = format!(
                "webview:webkit_carga_fallida evento={evento:?} uri={uri:?} error={msg:?} accion={accion:?}"
            );
            crate::bootstrap_log(&linea);
            log::warn!("{linea}");
            if accion == Accion::VolverAlInicio {
                recuperar_despues(n_ventana.clone(), accion, n_inicio.clone());
            }
            false
        });

        crate::bootstrap_log("webview:vigia_webkit_activo");
    });
    if let Err(error) = resultado {
        crate::bootstrap_log(&format!("webview:vigia_webkit_no_instalado {error}"));
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn vigilar(_ventana: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn muere_la_pagina_y_se_recarga() {
        assert_eq!(accion_por_proceso(PROCESO_PAGINA), Accion::Recargar);
    }

    #[test]
    fn lo_que_webview2_resuelve_solo_o_no_se_arregla_recargando_solo_se_registra() {
        for tipo in [
            PROCESO_NAVEGADOR,
            PAGINA_SIN_RESPUESTA,
            PROCESO_MARCO,
            PROCESO_UTILIDAD,
            PROCESO_SANDBOX,
            PROCESO_GPU,
            99,
        ] {
            assert_eq!(accion_por_proceso(tipo), Accion::Registrar, "tipo {tipo}");
        }
    }

    #[test]
    fn una_pagina_de_error_de_red_vuelve_al_inicio() {
        for estado in [
            NOMBRE_NO_RESUELTO,
            NO_SE_PUDO_CONECTAR,
            CONEXION_REINICIADA,
            DESCONECTADO,
            SERVIDOR_INALCANZABLE,
            TIEMPO_AGOTADO,
        ] {
            assert_eq!(
                accion_por_navegacion(false, estado),
                Accion::VolverAlInicio,
                "estado {estado}"
            );
        }
    }

    #[test]
    fn una_descarga_o_una_cancelacion_no_tocan_la_pantalla() {
        // Un PDF o un MP4 que se descarga termina la navegación sin éxito: volver al inicio borraría el trabajo en pantalla.
        assert_eq!(
            accion_por_navegacion(false, CONEXION_ABORTADA),
            Accion::Registrar
        );
        assert_eq!(accion_por_navegacion(false, CANCELADA), Accion::Registrar);
        assert_eq!(
            accion_por_navegacion(false, ESTADO_DESCONOCIDO),
            Accion::Registrar
        );
        assert_eq!(
            accion_por_navegacion(true, NOMBRE_NO_RESUELTO),
            Accion::Nada
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn una_descarga_no_vuelve_al_inicio_sea_cual_sea_el_idioma_del_sistema() {
        use webkit2gtk::{gio::IOErrorEnum, Error, NetworkError, PluginError, PolicyError};
        // El mensaje es el que WebKit traduce; lo que no cambia es el código.
        for error in [
            Error::new(
                PolicyError::FrameLoadInterruptedByPolicyChange,
                "Frame load interrupted",
            ),
            Error::new(
                PolicyError::FrameLoadInterruptedByPolicyChange,
                "Se interrumpió la carga del marco",
            ),
            Error::new(NetworkError::Cancelled, "Solicitud de carga anulada"),
            Error::new(
                PluginError::WillHandleLoad,
                "El complemento gestionará la carga",
            ),
            Error::new(IOErrorEnum::Cancelled, "Se anuló la operación"),
        ] {
            assert_eq!(
                accion_por_carga_fallida_webkit(&error),
                Accion::Registrar,
                "{error}"
            );
        }
        // Una página que de verdad no carga sí se recupera, aunque su texto hable de cancelar.
        for error in [
            Error::new(NetworkError::Failed, "Connection cancelled by peer"),
            Error::new(
                IOErrorEnum::ConnectionRefused,
                "No se pudo conectar: conexión rechazada",
            ),
        ] {
            assert_eq!(
                accion_por_carga_fallida_webkit(&error),
                Accion::VolverAlInicio,
                "{error}"
            );
        }
    }

    #[test]
    fn el_limitador_corta_el_bucle_y_se_recupera_con_el_tiempo() {
        let mut limitador = Limitador::new(3, Duration::from_secs(600));
        let t0 = Instant::now();
        assert!(limitador.permitir(t0));
        assert!(limitador.permitir(t0 + Duration::from_secs(1)));
        assert!(limitador.permitir(t0 + Duration::from_secs(2)));
        assert!(!limitador.permitir(t0 + Duration::from_secs(3)));
        assert!(!limitador.permitir(t0 + Duration::from_secs(599)));
        assert!(limitador.permitir(t0 + Duration::from_secs(600)));
    }

    #[test]
    fn el_inicio_es_la_raiz_de_la_aplicacion() {
        let instalada: tauri::Url = "http://tauri.localhost/molcy?x=1#y".parse().unwrap();
        assert_eq!(inicio_de(&instalada).as_str(), "http://tauri.localhost/");
        let desarrollo: tauri::Url = "http://localhost:3000/evaluation".parse().unwrap();
        assert_eq!(inicio_de(&desarrollo).as_str(), "http://localhost:3000/");
    }

    /// Los números se escribieron a mano: tienen que ser los del SDK que enlaza wry (la primera versión de este módulo se
    /// equivocó en los de los errores de red, y una descarga habría devuelto la ventana al inicio).
    #[cfg(windows)]
    #[test]
    fn las_constantes_son_las_del_sdk_de_webview2() {
        use webview2_com::Microsoft::Web::WebView2::Win32 as sdk;
        let red = [
            (
                ESTADO_DESCONOCIDO,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
            ),
            (
                SERVIDOR_INALCANZABLE,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE,
            ),
            (TIEMPO_AGOTADO, sdk::COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT),
            (
                RESPUESTA_INVALIDA,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE,
            ),
            (
                CONEXION_ABORTADA,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
            ),
            (
                CONEXION_REINICIADA,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
            ),
            (
                DESCONECTADO,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
            ),
            (
                NO_SE_PUDO_CONECTAR,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
            ),
            (
                NOMBRE_NO_RESUELTO,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
            ),
            (
                CANCELADA,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
            ),
            (
                REDIRECCION_FALLIDA,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED,
            ),
            (
                ERROR_INESPERADO,
                sdk::COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR,
            ),
        ];
        for (nuestro, suyo) in red {
            assert_eq!(nuestro, suyo.0, "{suyo:?}");
        }
        let procesos = [
            (
                PROCESO_NAVEGADOR,
                sdk::COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            ),
            (
                PROCESO_PAGINA,
                sdk::COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            ),
            (
                PAGINA_SIN_RESPUESTA,
                sdk::COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
            ),
            (
                PROCESO_MARCO,
                sdk::COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
            ),
            (
                PROCESO_UTILIDAD,
                sdk::COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
            ),
            (
                PROCESO_SANDBOX,
                sdk::COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED,
            ),
            (
                PROCESO_GPU,
                sdk::COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
            ),
        ];
        for (nuestro, suyo) in procesos {
            assert_eq!(nuestro, suyo.0, "{suyo:?}");
        }
        assert_eq!(sdk::COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY.0, 5);
        assert_eq!(sdk::COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED.0, 3);
        assert_eq!(sdk::COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED.0, 2);
    }

    #[test]
    fn los_nombres_del_registro_cubren_los_valores_del_sdk() {
        assert_eq!(nombre_del_proceso(PROCESO_PAGINA), "pagina");
        assert_eq!(nombre_del_proceso(PROCESO_GPU), "gpu");
        assert_eq!(nombre_del_motivo(5), "sin_memoria");
        assert_eq!(nombre_del_motivo(3), "fallo");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn webkit_recarga_en_crash_o_oom_y_solo_registra_en_cierre_voluntario() {
        use webkit2gtk::WebProcessTerminationReason;
        assert_eq!(
            accion_por_terminacion_webkit(WebProcessTerminationReason::Crashed),
            Accion::Recargar
        );
        assert_eq!(
            accion_por_terminacion_webkit(WebProcessTerminationReason::ExceededMemoryLimit),
            Accion::Recargar
        );
        assert_eq!(
            accion_por_terminacion_webkit(WebProcessTerminationReason::TerminatedByApi),
            Accion::Registrar
        );
    }

    #[test]
    fn el_estado_del_microfono_arranca_cerrado_y_se_puede_revocar() {
        let estado = EstadoMicrofonoMolChat::new();
        assert!(!estado.permitido());
        let bandera = estado.clonar_bandera();
        assert!(!bandera.load(Ordering::SeqCst));
        estado.fijar(true);
        assert!(estado.permitido());
        assert!(bandera.load(Ordering::SeqCst));
        estado.fijar(false);
        assert!(!estado.permitido());
        assert!(!bandera.load(Ordering::SeqCst));
    }

    #[test]
    fn el_webview_solo_permite_microfono_si_molchat_lo_autorizo_y_nunca_camara() {
        use tauri::webview::{PermissionKind, PermissionResponse};

        // Cerrado por omisión incluso en orígenes locales confiables.
        for uri in [
            Some("tauri://localhost/"),
            Some("http://tauri.localhost/"),
            Some("http://127.0.0.1:8771/"),
            Some("http://localhost:3000/"),
        ] {
            assert_eq!(
                decidir_permiso_webview(uri, PermissionKind::Microphone, false),
                PermissionResponse::Deny,
                "con permiso desactivado debe negar {uri:?}"
            );
            assert_eq!(
                decidir_permiso_webview(uri, PermissionKind::Microphone, true),
                PermissionResponse::Allow,
                "con permiso activado debe permitir {uri:?}"
            );
            assert_eq!(
                decidir_permiso_webview(uri, PermissionKind::Camera, true),
                PermissionResponse::Deny
            );
            assert_eq!(
                decidir_permiso_webview(uri, PermissionKind::DisplayCapture, true),
                PermissionResponse::Deny
            );
        }

        // Nunca se concede a orígenes externos o ausentes, aunque esté activado.
        assert_eq!(
            decidir_permiso_webview(
                Some("https://evil.example/"),
                PermissionKind::Microphone,
                true
            ),
            PermissionResponse::Deny
        );
        assert_eq!(
            decidir_permiso_webview(None, PermissionKind::Microphone, true),
            PermissionResponse::Deny
        );
        assert_eq!(
            decidir_permiso_webview(
                Some("http://tauri.localhost/"),
                PermissionKind::Notifications,
                false
            ),
            PermissionResponse::Default
        );
    }

    #[test]
    fn origenes_locales_para_sincronizar_deduplica_y_rechaza_externos() {
        let ventana = tauri::Url::parse("http://tauri.localhost/evaluation").unwrap();
        assert_eq!(
            origenes_locales_para_sincronizar(Some(&ventana), Some("http://127.0.0.1:8771/chat")),
            vec![
                "http://tauri.localhost".to_string(),
                "http://127.0.0.1:8771".to_string(),
            ]
        );
        // Rutas distintas del mismo origen no se duplican.
        assert_eq!(
            origenes_locales_para_sincronizar(
                Some(&ventana),
                Some("http://tauri.localhost/moldex")
            ),
            vec!["http://tauri.localhost".to_string()]
        );
        // Orígenes externos o inválidos nunca entran en la lista de sincronización.
        assert_eq!(
            origenes_locales_para_sincronizar(Some(&ventana), Some("https://evil.example/")),
            vec!["http://tauri.localhost".to_string()]
        );
        assert!(origenes_locales_para_sincronizar(None, Some("no-es-una-url")).is_empty());
    }
}

// Cómo dejó el usuario un Mol*, para devolvérselo igual cuando el visor se vuelve a crear.
//
// El Mol* de Moldex es desechable (`molstarDesechable.ts`): se destruye al salir de la pestaña o cambiar de complejo y se
// crea de nuevo al volver. Decisión del propietario (2026-12-18): al reabrirse, «que se quede exactamente como lo dejó
// el usuario». Eso es:
//
//   · la cámara ENTERA (`managers.camera.getSnapshot()`: posición, objetivo, vector «arriba», radio, campo de visión,
//     niebla y planos de recorte). La sincronización con Web3D sólo pasa posición, objetivo y distancia, y pierde el giro;
//   · los ajustes del lienzo que el usuario cambia desde la rueda de Mol* (`canvas3d.props`: fondo, iluminación,
//     oclusión ambiental, contornos…);
//   · si estaba en modo selección;
//   · las capas propias de MolDesign (bolsillo e interacciones), que las guarda quien llama.

/** El visor de Mol* (`molstar.Viewer`), que no trae tipos: llega como global de un script aparte. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type VisorMolstar = any;

export type CapasDelVisorMolstar = { bolsillo: boolean; interacciones: boolean };

export type EstadoVisorMolstar = {
  /** `Camera.Snapshot` de Mol*, tal cual. `null` si no se pudo leer. */
  camara: Record<string, unknown> | null;
  /** `canvas3d.props` de Mol*, copiado. `null` si no se pudo copiar. */
  lienzo: Record<string, unknown> | null;
  seleccion: boolean;
  capas: CapasDelVisorMolstar;
};

function copiar<T>(valor: T): T | null {
  try {
    return structuredClone(valor);
  } catch {
    return null;
  }
}

/** Lee el estado del visor. `null` si el visor no responde: mejor no guardar nada que guardar una vista por defecto. */
export function capturarEstadoMolstar(visor: VisorMolstar, capas: CapasDelVisorMolstar): EstadoVisorMolstar | null {
  try {
    const plugin = visor?.plugin;
    if (!plugin) return null;
    const camara = plugin.managers?.camera?.getSnapshot?.() ?? plugin.canvas3d?.camera?.getSnapshot?.() ?? null;
    return {
      camara: camara ? copiar(camara) : null,
      lienzo: plugin.canvas3d?.props ? copiar(plugin.canvas3d.props) : null,
      seleccion: plugin.selectionMode === true,
      capas: { ...capas },
    };
  } catch {
    return null;
  }
}

/** Espera al siguiente fotograma dibujado (o 400 ms, si la ventana no dibuja). */
function trasDibujar(visor: VisorMolstar): Promise<void> {
  return new Promise<void>((seguir) => {
    let hecho = false;
    let suscripcion: { unsubscribe?: () => void } | undefined;
    const fin = () => {
      if (hecho) return;
      hecho = true;
      try { suscripcion?.unsubscribe?.(); } catch { /* el visor ya no existe */ }
      seguir();
    };
    try {
      const lienzo = visor?.plugin?.canvas3d;
      // `didDraw` repite su último valor a quien se suscribe: ese aviso es del fotograma viejo y no cuenta.
      let alSuscribir = true;
      suscripcion = lienzo?.didDraw?.subscribe?.(() => { if (!alSuscribir) fin(); });
      alSuscribir = false;
      lienzo?.requestDraw?.();
    } catch { /* sin lienzo 3D no hay nada que esperar */ }
    setTimeout(fin, 400);
  });
}

/**
 * Devuelve el visor al estado guardado. Se llama con la escena ya cargada.
 *
 * La cámara se aplica DESPUÉS de un fotograma: al añadir la primera estructura, Mol* pide recolocar la cámara y lo hace
 * en el siguiente dibujo; aplicarla antes dejaría que ese reajuste la pisara. Se aplica sin transición (0 ms).
 */
export async function restaurarEstadoMolstar(
  visor: VisorMolstar,
  estado: EstadoVisorMolstar,
  sigue: () => boolean = () => true,
): Promise<void> {
  const plugin = visor?.plugin;
  if (!plugin) return;
  if (estado.lienzo) {
    try { plugin.canvas3d?.setProps?.(estado.lienzo); } catch { /* ajustes de otra versión de Mol*: se ignoran */ }
  }
  try {
    if (plugin.selectionMode !== estado.seleccion) plugin.selectionMode = estado.seleccion;
  } catch { /* sin modo selección */ }
  if (!estado.camara) return;
  await trasDibujar(visor);
  if (!sigue()) return;
  try {
    plugin.managers?.camera?.setSnapshot?.(estado.camara, 0);
  } catch { /* la vista se queda como la dejó Mol* */ }
}

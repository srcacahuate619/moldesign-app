"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Target } from "@/lib/api";
import {
  catalogoEnMemoria,
  invalidarCatalogo,
  obtenerCatalogo,
  suscribirseAlCatalogo,
} from "@/lib/catalogoDeReceptores";

function identidadSesion(): string {
  try {
    return window.localStorage.getItem("moldesign_auth") ?? "";
  } catch {
    return "";
  }
}

/** Las superficies guardadas comparten el catálogo, sin reutilizar otra sesión. */
export function useCatalogoDeReceptores(enabled = true): readonly Target[] | null {
  const identidad = identidadSesion();
  const catalogo = enabled ? catalogoEnMemoria() : null;
  // Buscar o cambiar de vista puede volver a renderizar después del TTL. Esa
  // ausencia también debe renovar la caché, sin esperar a otro montaje.
  const necesitaCatalogo = enabled && catalogo === null;
  const [, refrescar] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let activo = true;
    (async () => {
      await obtenerCatalogo();
      if (activo) refrescar((version) => version + 1);
    })().catch(() => { /* Sin dato: el consumidor conserva demostración. */ });
    return () => { activo = false; };
  }, [enabled, identidad, necesitaCatalogo]);
  return catalogo;
}

export interface EstadoDelCatalogo {
  readonly targets: Target[];
  readonly loading: boolean;
  readonly failed: boolean;
  readonly error: unknown | null;
  readonly retry: (forzar?: boolean) => void;
  readonly trasSubida: () => void;
}

/**
 * Estado reactivo compartido del catálogo de receptores (Eje 5A).
 *
 * Evita duplicar `useState(targets/loadingTargets/catalogFailed)` entre
 * `CaseEvaluationRunner` y `ProEvaluation`, y propaga automáticamente cualquier
 * invalidación tras subir un receptor propio a todas las instancias montadas.
 */
export function useCatalogoDeReceptoresConEstado(enabled = true): EstadoDelCatalogo {
  const identidad = identidadSesion();
  const [targets, setTargets] = useState<Target[]>(() => {
    if (!enabled) return [];
    return [...(catalogoEnMemoria() ?? [])];
  });
  const [loading, setLoading] = useState<boolean>(() => enabled && catalogoEnMemoria() === null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  const activoRef = useRef(true);

  useEffect(() => {
    activoRef.current = true;
    return () => {
      activoRef.current = false;
    };
  }, []);

  const cargar = useCallback((forzar = false) => {
    if (!enabled) return;
    // Con un catálogo vigente a la vista, volver a preguntar no lo quita de la pantalla: abrir el selector lo montaba
    // entero, lo cambiaba por «Cargando…» y lo montaba otra vez al llegar la misma respuesta.
    setLoading((previo) => previo || catalogoEnMemoria() === null);
    obtenerCatalogo({ forzar })
      .then((receptores) => {
        if (!activoRef.current) return;
        setTargets([...receptores]);
        setFailed(false);
        setError(null);
      })
      .catch((causa) => {
        // Falló el repaso, no el catálogo: el que se enseña sigue dentro de su plazo.
        if (!activoRef.current || catalogoEnMemoria() !== null) return;
        setFailed(true);
        setError(causa);
      })
      .finally(() => {
        if (activoRef.current) setLoading(false);
      });
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    cargar(false);
    const desuscribir = suscribirseAlCatalogo(() => {
      if (!activoRef.current) return;
      const fresco = catalogoEnMemoria();
      if (fresco !== null) {
        setTargets([...fresco]);
        setFailed(false);
        setError(null);
        setLoading(false);
      } else {
        cargar(false);
      }
    });
    return desuscribir;
  }, [enabled, identidad, cargar]);

  const retry = useCallback((forzar = true) => {
    cargar(Boolean(forzar));
  }, [cargar]);

  const trasSubida = useCallback(() => {
    invalidarCatalogo();
  }, []);

  return { targets, loading, failed, error, retry, trasSubida };
}

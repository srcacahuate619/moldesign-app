"use client";

// Panel «Proveedores de IA»: motor activo destacado, locales arriba, acordeón
// progresivo y descubrimiento automático de modelos en caché JSON por cuenta.
//
// La lista de proveedores (URL, familia, qué sale) la pone MolChat en su llave
// verificada; las claves y la caché de modelos viven en MolDesign por cuenta.
// Esta pantalla nunca muestra una clave: sólo la pista de los cuatro últimos
// caracteres, y el campo se vacía al guardar.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, FolderOpen, Globe, Play, Power, RefreshCw, Search, ShieldCheck, Square } from "lucide-react";

import { useLanguage } from "@/context/LanguageContext";
import { getAuthHeaders } from "@/lib/api";
import { fetchBackend } from "@/lib/backendFetch";
import { anonimizarRutaUsuario } from "@/lib/rutaVisible";
import { invoke, isTauriAvailable } from "@/lib/tauri";

export interface ProveedorIA {
  id: string;
  nombre: string;
  host: string;
  remoto: boolean;
  requiere_clave: boolean;
  documentacion: string;
  que_sale: string;
  modelo: string;
  modelos_ejemplo: string[];
  modelos_disponibles?: string[];
  modelos_actualizado_en?: string | null;
  modelos_error?: string | null;
  clave: { configurada: boolean; pista: string } | null;
  autorizado: boolean | null;
  habilitado?: boolean;
  activo: boolean;
}

export interface ModeloGgufLocal {
  ruta: string;
  nombre: string;
  tamano_bytes: number;
  carpeta: string;
  origen: string;
}

export interface EstadoLocalMolChat {
  llama_server: {
    habilitado?: boolean;
    binario_disponible: boolean;
    ejecutando: boolean;
    administrado: boolean;
    puerto: number;
    modelo_cargado: string | null;
    modelo_ruta: string | null;
    error: string | null;
  };
  ollama: {
    habilitado?: boolean;
    instalado: boolean;
    ejecutando: boolean;
    host: string;
  };
  modelos_gguf: ModeloGgufLocal[];
}

function formatearTamanoBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export interface EstadoProveedores {
  disponible: boolean;
  motivo: string;
  activo: string | null;
  proveedores: ProveedorIA[];
}

type Traducir = (clave: string, valores?: Record<string, string>) => string;
type FiltroProveedores = "todos" | "locales" | "remotos";

const CABECERAS_JSON = { "Content-Type": "application/json" };
const MODELOS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function cacheModelosVencida(iso: string | null | undefined): boolean {
  if (!iso) return true;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return true;
  return Date.now() - ms > MODELOS_CACHE_TTL_MS;
}

/** Qué le decimos al usuario cuando MolDesign rechaza la operación. Nunca incluye la clave. */
async function mensajeDeRechazo(respuesta: Response, traducir: Traducir): Promise<string> {
  const cuerpo = await respuesta.json().catch(() => ({}));
  const detalle = cuerpo && typeof cuerpo === "object" ? cuerpo.detail : undefined;
  const motivo = detalle && typeof detalle === "object" ? String(detalle.motivo ?? "") : "";
  if (respuesta.status === 409 && motivo === "destino_cambiado") return traducir("ia_prov_error_destino");
  if (respuesta.status === 409 && motivo === "proveedor_apagado") return traducir("ia_prov_error_apagado");
  if (respuesta.status === 403 && motivo === "modo_offline") return traducir("ia_prov_error_offline");
  if (respuesta.status === 422) return traducir("ia_prov_error_formato");
  if (respuesta.status === 409) return traducir("ia_prov_necesita_clave");
  if (respuesta.status === 503 && typeof detalle === "string") return detalle;
  return traducir("ia_prov_error_generico");
}

function formatearFecha(iso: string | null | undefined, locale?: string): string {
  if (!iso) return "";
  try {
    const tag = locale === "en" ? "en-US" : "es-ES";
    return new Date(iso).toLocaleString(tag, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function ProveedoresIA() {
  const { t, locale } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;
  const traducir: Traducir = useCallback((clave, valores) => tRef.current(clave, valores), []);
  const [estado, setEstado] = useState<EstadoProveedores | null>(null);
  const [estadoLocal, setEstadoLocal] = useState<EstadoLocalMolChat | null>(null);
  const [localOcupado, setLocalOcupado] = useState(false);
  const [cargaError, setCargaError] = useState(false);
  const [sinSesion, setSinSesion] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<FiltroProveedores>("todos");
  const [abiertoId, setAbiertoId] = useState<string | null>(null);
  const [sincronizando, setSincronizando] = useState<string | null>(null);
  const autoSyncHecho = useRef(false);

  const cargar = useCallback(async (): Promise<EstadoProveedores | null> => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders.Authorization) {
      setSinSesion(true);
      setCargaError(false);
      return null;
    }
    try {
      const respuesta = await fetchBackend("/molchat-host/proveedores", { headers: authHeaders });
      if (respuesta.status === 401) {
        setSinSesion(true);
        setCargaError(false);
        return null;
      }
      if (!respuesta.ok) throw new Error(String(respuesta.status));
      const datos = (await respuesta.json()) as EstadoProveedores;
      setEstado(datos);
      setSinSesion(false);
      setCargaError(false);
      return datos;
    } catch {
      setCargaError(true);
      return null;
    }
  }, []);

  const sincronizarTodos = useCallback(
    async (silencioso = false) => {
      setSincronizando("todos");
      try {
        const respuesta = await fetchBackend("/molchat-host/proveedores/modelos/sincronizar", {
          method: "POST",
          headers: getAuthHeaders(),
        });
        if (respuesta.ok) {
          setEstado((await respuesta.json()) as EstadoProveedores);
          if (!silencioso) setAviso(traducir("ia_prov_sincronizado"));
        } else if (!silencioso) {
          setAviso(await mensajeDeRechazo(respuesta, traducir));
        }
      } catch {
        if (!silencioso) setAviso(traducir("ia_prov_error_generico"));
      } finally {
        setSincronizando((actual) => (actual === "todos" ? null : actual));
      }
    },
    [traducir],
  );

  const sincronizarUno = useCallback(
    async (proveedorId: string, silencioso = false) => {
      setSincronizando(proveedorId);
      try {
        const respuesta = await fetchBackend(
          `/molchat-host/proveedores/${encodeURIComponent(proveedorId)}/modelos/sincronizar`,
          { method: "POST", headers: getAuthHeaders() },
        );
        if (respuesta.ok) {
          await cargar();
          if (!silencioso) setAviso(traducir("ia_prov_sincronizado"));
        } else if (!silencioso) {
          setAviso(await mensajeDeRechazo(respuesta, traducir));
        }
      } catch {
        if (!silencioso) setAviso(traducir("ia_prov_error_generico"));
      } finally {
        setSincronizando((actual) => (actual === proveedorId ? null : actual));
      }
    },
    [cargar, traducir],
  );

  const cargarLocal = useCallback(async (escanear = false): Promise<void> => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders.Authorization) return;
    try {
      const ruta = escanear ? "/molchat-host/local/buscar" : "/molchat-host/local/estado";
      const respuesta = await fetchBackend(ruta, {
        method: escanear ? "POST" : "GET",
        headers: authHeaders,
      });
      if (!respuesta.ok) return;
      const datos = (await respuesta.json()) as Partial<EstadoLocalMolChat>;
      if (datos && datos.llama_server && datos.ollama && Array.isArray(datos.modelos_gguf)) {
        setEstadoLocal(datos as EstadoLocalMolChat);
      }
    } catch {
      /* En pruebas o instalaciones antiguas el endpoint local puede no existir */
    }
  }, []);

  const iniciarLlamaLocal = useCallback(
    async (rutaModelo: string) => {
      setLocalOcupado(true);
      setAviso(null);
      try {
        const respuesta = await fetchBackend("/molchat-host/local/llama-server/iniciar", {
          method: "POST",
          headers: { ...CABECERAS_JSON, ...getAuthHeaders() },
          body: JSON.stringify({ ruta_modelo: rutaModelo, activar: true }),
        });
        if (!respuesta.ok) {
          const cuerpo = await respuesta.json().catch(() => ({}));
          const detalle = cuerpo && typeof cuerpo === "object" ? cuerpo.detail : null;
          setAviso(typeof detalle === "string" && detalle ? detalle : traducir("ia_prov_error_generico"));
          return;
        }
        const datos = (await respuesta.json()) as EstadoLocalMolChat;
        setEstadoLocal(datos);
        await cargar();
      } catch {
        setAviso(traducir("ia_prov_error_generico"));
      } finally {
        setLocalOcupado(false);
      }
    },
    [cargar, traducir],
  );

  const detenerLlamaLocal = useCallback(async () => {
    setLocalOcupado(true);
    setAviso(null);
    try {
      const respuesta = await fetchBackend("/molchat-host/local/llama-server/detener", {
        method: "POST",
        headers: getAuthHeaders(),
      });
      if (respuesta.ok) {
        setEstadoLocal((await respuesta.json()) as EstadoLocalMolChat);
      }
      await cargar();
    } catch {
      setAviso(traducir("ia_prov_error_generico"));
    } finally {
      setLocalOcupado(false);
    }
  }, [cargar, traducir]);

  const buscarGgufLocal = useCallback(async () => {
    setLocalOcupado(true);
    try {
      await cargarLocal(true);
    } finally {
      setLocalOcupado(false);
    }
  }, [cargarLocal]);

  const toggleLocalHabilitado = useCallback(
    async (proveedorId: string, habilitado: boolean) => {
      setLocalOcupado(true);
      setAviso(null);
      try {
        const respuesta = await fetchBackend(
          `/molchat-host/local/${encodeURIComponent(proveedorId)}/habilitado`,
          {
            method: "PUT",
            headers: { ...CABECERAS_JSON, ...getAuthHeaders() },
            body: JSON.stringify({ habilitado }),
          },
        );
        if (!respuesta.ok) {
          setAviso(await mensajeDeRechazo(respuesta, traducir));
          return;
        }
        const datos = (await respuesta.json()) as Partial<EstadoLocalMolChat>;
        if (datos && datos.llama_server && datos.ollama && Array.isArray(datos.modelos_gguf)) {
          setEstadoLocal(datos as EstadoLocalMolChat);
        }
        await cargar();
      } catch {
        setAviso(traducir("ia_prov_error_generico"));
      } finally {
        setLocalOcupado(false);
      }
    },
    [cargar, traducir],
  );

  useEffect(() => {
    let vivo = true;
    void cargar().then((datos) => {
      if (!vivo || !datos?.disponible) return;
      void cargarLocal(false);
      if (autoSyncHecho.current) return;
      // Solo sincronizamos en segundo plano proveedores remotos autorizados o un proveedor local
      // que esté encendido y activo; así no se sondean puertos locales ni se muestran errores
      // innecesarios cuando la persona usa un modelo en línea.
      const necesita = datos.proveedores.some(
        (p) =>
          (p.remoto
            ? Boolean(p.clave?.configurada && p.autorizado)
            : p.habilitado !== false && p.activo) && cacheModelosVencida(p.modelos_actualizado_en),
      );
      if (necesita) {
        autoSyncHecho.current = true;
        void sincronizarTodos(true);
      }
    });
    return () => {
      vivo = false;
    };
  }, [cargar, cargarLocal, sincronizarTodos]);

  const operar = async (ruta: string, metodo: string, cuerpo?: unknown, exito?: string) => {
    setAviso(null);
    try {
      const respuesta = await fetchBackend(ruta, {
        method: metodo,
        headers: { ...CABECERAS_JSON, ...getAuthHeaders() },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      });
      if (!respuesta.ok) {
        setAviso(await mensajeDeRechazo(respuesta, traducir));
        return false;
      }
      if (exito) setAviso(exito);
      await cargar();
      if (ruta === "/molchat-host/proveedores/activo") {
        void cargarLocal(false);
      }
      return true;
    } catch {
      setAviso(traducir("ia_prov_error_generico"));
      return false;
    }
  };

  const { locales, remotos, activo } = useMemo(() => {
    const lista = estado?.proveedores ?? [];
    return {
      locales: lista.filter((p) => !p.remoto),
      remotos: lista.filter((p) => p.remoto),
      activo: lista.find((p) => p.activo) ?? null,
    };
  }, [estado]);

  if (sinSesion) {
    return (
      <p role="status" className="p-4 text-sm text-[var(--text-secondary)]">
        {traducir("ia_prov_requiere_sesion")}
      </p>
    );
  }
  if (cargaError) {
    return (
      <p role="alert" className="p-4 text-sm text-[var(--text-secondary)]">
        {traducir("ia_prov_error_carga")}
      </p>
    );
  }
  if (!estado) {
    return (
      <p className="p-4 text-sm text-[var(--text-secondary)]" aria-busy="true">
        …
      </p>
    );
  }
  if (!estado.disponible) {
    return (
      <div className="space-y-2 p-4 text-sm text-[var(--text-secondary)]">
        <p>{traducir("ia_prov_no_disponible")}</p>
        <p className="text-xs">{estado.motivo}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 p-4">
      {/* Tarjeta destacada: Motor activo ahora */}
      <section
        className={`space-y-2 rounded-xl border p-3 transition-colors ${
          activo
            ? "border-[color-mix(in_srgb,var(--accent-strong)_45%,transparent)] bg-[color-mix(in_srgb,var(--accent-fill)_12%,var(--bg-card))]"
            : "border-[var(--border)] bg-[var(--bg-card)]"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--accent-strong)]">
            {traducir("ia_prov_motor_activo")}
          </span>
          <div className="flex items-center gap-1.5">
            {activo ? (
              <span
                className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                style={{
                  background: activo.remoto ? "var(--status-warning-bg)" : "var(--status-ok-bg)",
                  color: activo.remoto ? "var(--status-warning-text)" : "var(--status-ok-text)",
                }}
              >
                {activo.remoto ? traducir("ia_prov_remoto_autorizado") : traducir("ia_prov_local_cien")}
              </span>
            ) : (
              <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                {traducir("ia_prov_determinista")}
              </span>
            )}
            <button
              type="button"
              onClick={() => void sincronizarTodos(false)}
              disabled={sincronizando !== null}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-strong)] hover:text-[var(--text)] disabled:opacity-50"
              title={traducir("ia_prov_sincronizar")}
            >
              <RefreshCw
                size={11}
                aria-hidden="true"
                className={sincronizando === "todos" ? "animate-spin" : ""}
              />
              <span>{traducir("ia_prov_sincronizar")}</span>
            </button>
          </div>
        </div>

        {activo ? (
          <>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[var(--text)]">{activo.nombre}</div>
              <div className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--text-secondary)]">
                {activo.modelo || activo.host}
                {activo.clave?.configurada ? ` · ${activo.clave.pista}` : ""}
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setAbiertoId(activo.id)}
                className="cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs font-medium text-[var(--text)] transition-colors hover:border-[var(--accent-strong)]"
              >
                {traducir("ia_prov_cambiar_modelo")}
              </button>
              <button
                type="button"
                onClick={() => void operar("/molchat-host/proveedores/activo", "PUT", { proveedor: null })}
                className="cursor-pointer rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-light)] hover:text-[var(--text)]"
              >
                {traducir("ia_prov_dejar_de_usar")}
              </button>
            </div>
          </>
        ) : (
          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            {traducir("ia_prov_sin_motor_activo")}
          </p>
        )}
      </section>

      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{traducir("ia_prov_intro")}</p>

      {aviso && (
        <p
          role="status"
          aria-live="polite"
          className="rounded-lg border border-[var(--border-light)] bg-[var(--bg-card)] px-3 py-2 text-xs text-[var(--text)]"
        >
          {aviso}
        </p>
      )}

      {/* Filtros rápidos */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={traducir("ia_prov_titulo")}>
        {(
          [
            ["todos", `${traducir("ia_prov_filtro_todos")} (${estado.proveedores.length})`],
            ["locales", `${traducir("ia_prov_filtro_locales")} (${locales.length})`],
            ["remotos", `${traducir("ia_prov_filtro_remotos")} (${remotos.length})`],
          ] as const
        ).map(([id, etiqueta]) => {
          const seleccionado = filtro === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setFiltro(id)}
              className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                seleccionado
                  ? "border-[var(--accent-strong)] bg-[color-mix(in_srgb,var(--accent-fill)_18%,transparent)] text-[var(--accent-strong)]"
                  : "border-[var(--border)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text)]"
              }`}
            >
              {etiqueta}
            </button>
          );
        })}
      </div>

      {/* Sección 1: En esta máquina (locales visibles primero) */}
      {filtro !== "remotos" && locales.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--status-ok-text)]">
            <Cpu size={12} aria-hidden="true" />
            <span>{traducir("ia_prov_seccion_locales")}</span>
          </h3>
          <ul className="space-y-2">
            {locales.map((proveedor) => (
              <FilaProveedor
                key={proveedor.id}
                proveedor={proveedor}
                abierto={abiertoId === proveedor.id}
                onToggle={() => setAbiertoId((cur) => (cur === proveedor.id ? null : proveedor.id))}
                sincronizando={sincronizando === proveedor.id || sincronizando === "todos"}
                onSincronizar={() => void sincronizarUno(proveedor.id)}
                traducir={traducir}
                locale={locale}
                operar={operar}
                estadoLocal={estadoLocal}
                localOcupado={localOcupado}
                onBuscarGguf={() => void buscarGgufLocal()}
                onIniciarGguf={(ruta) => void iniciarLlamaLocal(ruta)}
                onDetenerLlama={() => void detenerLlamaLocal()}
                onToggleLocal={(hab) => void toggleLocalHabilitado(proveedor.id, hab)}
              />
            ))}
          </ul>
        </section>
      )}

      {/* Sección 2: Proveedores remotos */}
      {filtro !== "locales" && remotos.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-dim)]">
            <Globe size={12} aria-hidden="true" />
            <span>{traducir("ia_prov_seccion_remotos")}</span>
          </h3>
          <ul className="space-y-2">
            {remotos.map((proveedor) => (
              <FilaProveedor
                key={proveedor.id}
                proveedor={proveedor}
                abierto={abiertoId === proveedor.id}
                onToggle={() => setAbiertoId((cur) => (cur === proveedor.id ? null : proveedor.id))}
                sincronizando={sincronizando === proveedor.id || sincronizando === "todos"}
                onSincronizar={() => void sincronizarUno(proveedor.id)}
                traducir={traducir}
                locale={locale}
                operar={operar}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

interface FilaProps {
  proveedor: ProveedorIA;
  abierto: boolean;
  onToggle: () => void;
  sincronizando: boolean;
  onSincronizar: () => void;
  traducir: Traducir;
  operar: (ruta: string, metodo: string, cuerpo?: unknown, exito?: string) => Promise<boolean>;
  estadoLocal?: EstadoLocalMolChat | null;
  localOcupado?: boolean;
  onBuscarGguf?: () => void;
  onIniciarGguf?: (ruta: string) => void;
  onDetenerLlama?: () => void;
  onToggleLocal?: (habilitado: boolean) => void;
  locale?: string;
}

function FilaProveedor({
  proveedor,
  abierto,
  onToggle,
  sincronizando,
  onSincronizar,
  traducir,
  locale,
  operar,
  estadoLocal,
  localOcupado = false,
  onBuscarGguf,
  onIniciarGguf,
  onDetenerLlama,
  onToggleLocal,
}: FilaProps) {
  const [clave, setClave] = useState("");
  const [busqueda, setBusqueda] = useState("");
  const [modoManual, setModoManual] = useState(false);
  const [modeloManual, setModeloManual] = useState(proveedor.modelo);
  const [rutaGgufManual, setRutaGgufManual] = useState("");
  const [mostrarRutaManual, setMostrarRutaManual] = useState(false);
  const [enCurso, setEnCurso] = useState(false);
  const desktop = isTauriAvailable();

  useEffect(() => {
    setModeloManual(proveedor.modelo);
  }, [proveedor.modelo]);

  const rutaClave = `/molchat-host/proveedores/${encodeURIComponent(proveedor.id)}/clave`;
  const rutaModelo = `/molchat-host/proveedores/${encodeURIComponent(proveedor.id)}/modelo`;
  const claveGuardada = proveedor.clave?.configurada === true;
  const esLocalControlable = !proveedor.remoto && (proveedor.id === "llama-server" || proveedor.id === "ollama");
  const localHabilitado = !esLocalControlable
    ? true
    : proveedor.id === "llama-server"
      ? (estadoLocal?.llama_server.habilitado ?? proveedor.habilitado) !== false
      : (estadoLocal?.ollama.habilitado ?? proveedor.habilitado) !== false;
  const localCorriendo =
    proveedor.id === "llama-server"
      ? Boolean(estadoLocal?.llama_server.ejecutando)
      : proveedor.id === "ollama"
        ? Boolean(estadoLocal?.ollama.ejecutando)
        : false;
  const puedeUsarse =
    (!proveedor.requiere_clave && localHabilitado) || (claveGuardada && proveedor.autorizado === true);
  const idClave = `clave-${proveedor.id}`;
  const idModelo = `modelo-${proveedor.id}`;

  const descubiertos = proveedor.modelos_disponibles ?? [];
  const usandoRespaldo = descubiertos.length === 0 && proveedor.modelos_ejemplo.length > 0;
  const listaModelos = descubiertos.length > 0 ? descubiertos : proveedor.modelos_ejemplo;
  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    if (!q) return listaModelos;
    return listaModelos.filter((m) => m.toLowerCase().includes(q));
  }, [listaModelos, busqueda]);

  const guardarClave = async (evento: React.FormEvent) => {
    evento.preventDefault();
    if (!clave.trim() || enCurso) return;
    setEnCurso(true);
    const ok = await operar(
      rutaClave,
      "PUT",
      {
        api_key: clave.trim(),
        host_visto: proveedor.host,
        modelo: modeloManual.trim() || null,
      },
      traducir("ia_prov_guardado"),
    );
    setEnCurso(false);
    // La clave no se conserva en la pantalla, la guarde o no el servidor.
    setClave("");
    if (ok) {
      // Descubre automáticamente los modelos disponibles para esta API key.
      onSincronizar();
    }
  };

  const seleccionarModelo = async (modeloElegido: string) => {
    if (enCurso) return;
    setEnCurso(true);
    if (proveedor.activo) {
      await operar(
        "/molchat-host/proveedores/activo",
        "PUT",
        { proveedor: proveedor.id, modelo: modeloElegido },
        traducir("ia_prov_modelo_guardado"),
      );
    } else if (puedeUsarse) {
      await operar(rutaModelo, "PUT", { modelo: modeloElegido }, traducir("ia_prov_modelo_guardado"));
    }
    setEnCurso(false);
  };

  const estadoPill = !localHabilitado
    ? {
        texto: traducir("ia_local_apagado"),
        estilo: { background: "var(--bg)", color: "var(--text-dim)" },
      }
    : proveedor.activo
      ? {
          texto: traducir("ia_prov_activo"),
          estilo: {
            background: "color-mix(in srgb, var(--accent-fill) 20%, transparent)",
            color: "var(--accent-strong)",
          },
        }
      : !proveedor.remoto
        ? esLocalControlable && estadoLocal
          ? localCorriendo
            ? {
                texto:
                  descubiertos.length > 0
                    ? traducir("ia_prov_modelos_badge", { n: String(descubiertos.length) })
                    : traducir("ia_local_en_marcha"),
                estilo: { background: "var(--status-ok-bg)", color: "var(--status-ok-text)" },
              }
            : {
                texto: traducir("ia_local_detenido"),
                estilo: { background: "var(--bg)", color: "var(--text-dim)" },
              }
          : {
              texto:
                descubiertos.length > 0
                  ? traducir("ia_prov_modelos_badge", { n: String(descubiertos.length) })
                  : traducir("ia_prov_local"),
              estilo: { background: "var(--status-ok-bg)", color: "var(--status-ok-text)" },
            }
        : claveGuardada && proveedor.autorizado
          ? {
              texto: traducir("ia_prov_listo_pista", { pista: proveedor.clave?.pista ?? "" }),
              estilo: { background: "var(--status-ok-bg)", color: "var(--status-ok-text)" },
            }
          : {
              texto: traducir("ia_prov_sin_clave"),
              estilo: { background: "var(--bg)", color: "var(--text-dim)" },
            };

  return (
    <li
      className={`overflow-hidden rounded-xl border bg-[var(--bg-card)] transition-colors ${
        !localHabilitado
          ? "border-[var(--border)] opacity-75"
          : proveedor.activo
            ? "border-[color-mix(in_srgb,var(--accent-strong)_50%,transparent)]"
            : abierto
              ? "border-[var(--border-light)]"
              : "border-[var(--border)]"
      }`}
    >
      {/* Fila compacta (~54px cerrada) */}
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={abierto}
          aria-label={traducir("ia_prov_configurar", { nombre: proveedor.nombre })}
          className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]"
        >
          <div className="flex items-center gap-1.5">
            <strong className="truncate text-xs font-semibold text-[var(--text)]">
              {proveedor.nombre}
            </strong>
            <span
              className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
              style={estadoPill.estilo}
            >
              {estadoPill.texto}
            </span>
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-dim)]">
            {proveedor.modelo ? `${proveedor.modelo} · ${proveedor.host}` : proveedor.host}
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {!proveedor.activo && puedeUsarse && (
            <button
              type="button"
              disabled={enCurso}
              onClick={() =>
                void operar("/molchat-host/proveedores/activo", "PUT", {
                  proveedor: proveedor.id,
                  modelo: proveedor.modelo || null,
                })
              }
              className="button-primary cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
            >
              {traducir("ia_prov_usar_corto")}
            </button>
          )}
          {esLocalControlable && onToggleLocal && (
            <button
              type="button"
              role="switch"
              aria-checked={localHabilitado}
              aria-label={
                localHabilitado
                  ? traducir("ia_local_apagar_aria", { nombre: proveedor.nombre })
                  : traducir("ia_local_encender_aria", { nombre: proveedor.nombre })
              }
              title={localHabilitado ? traducir("ia_local_apagar") : traducir("ia_local_encender")}
              disabled={localOcupado}
              onClick={() => onToggleLocal(!localHabilitado)}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] disabled:opacity-50 ${
                localHabilitado && localCorriendo
                  ? "border-[color-mix(in_srgb,var(--status-ok-text)_40%,transparent)] bg-[var(--status-ok-bg)]"
                  : localHabilitado
                    ? "border-[var(--border-light)] bg-[var(--bg-secondary)]"
                    : "border-[var(--border-light)] bg-[var(--bg)]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                  localHabilitado && localCorriendo
                    ? "translate-x-4 bg-[var(--status-ok-text)]"
                    : localHabilitado
                      ? "translate-x-4 bg-[var(--text-secondary)]"
                      : "translate-x-0.5 bg-[var(--text-dim)]"
                }`}
              />
            </button>
          )}
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={abierto}
            aria-label={traducir("ia_prov_configurar", { nombre: proveedor.nombre })}
            className="grid h-7 w-7 cursor-pointer place-items-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--text)]"
          >
            <ChevronDown
              size={15}
              aria-hidden="true"
              className={`transition-transform duration-150 ${abierto ? "rotate-180" : ""}`}
            />
          </button>
        </div>
      </div>

      {/* Panel desplegado: frontera de red, clave y selector automático de modelos */}
      {abierto && (
        <div className="space-y-3 border-t border-[var(--border)] bg-[var(--bg)] p-3">
          {esLocalControlable && !localHabilitado ? (
            <div className="space-y-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-card)] p-3">
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                {traducir("ia_local_apagado_aviso")}
              </p>
              {proveedor.id === "ollama" && estadoLocal?.ollama.instalado && (
                <p className="text-[11px] leading-snug text-[var(--text-dim)]">
                  {traducir("ia_local_ollama_apagado_externo")}
                </p>
              )}
              {onToggleLocal && (
                <button
                  type="button"
                  disabled={localOcupado}
                  onClick={() => onToggleLocal(true)}
                  className="button-primary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  <Power size={12} aria-hidden="true" />
                  <span>{traducir("ia_local_encender")}</span>
                </button>
              )}
            </div>
          ) : (
            <>
          {/* Aviso de frontera de privacidad */}
          <div
            className="flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11.5px] leading-snug"
            style={{
              background: proveedor.remoto ? "var(--status-warning-bg)" : "var(--status-ok-bg)",
              borderColor: proveedor.remoto
                ? "color-mix(in srgb, var(--status-warning-text) 28%, transparent)"
                : "color-mix(in srgb, var(--status-ok-text) 28%, transparent)",
            }}
          >
            {proveedor.remoto ? (
              <Globe
                size={13}
                aria-hidden="true"
                className="mt-0.5 shrink-0"
                style={{ color: "var(--status-warning-text)" }}
              />
            ) : (
              <ShieldCheck
                size={13}
                aria-hidden="true"
                className="mt-0.5 shrink-0"
                style={{ color: "var(--status-ok-text)" }}
              />
            )}
            <div className="min-w-0 space-y-0.5">
              <div
                className="font-semibold"
                style={{
                  color: proveedor.remoto ? "var(--status-warning-text)" : "var(--status-ok-text)",
                }}
              >
                {proveedor.remoto
                  ? traducir("ia_prov_sale_a", { host: proveedor.host })
                  : traducir("ia_prov_local")}
              </div>
              <p className="text-[var(--text)]">
                {traducir("ia_prov_que_sale")}: {proveedor.que_sale}
              </p>
            </div>
          </div>

          {/* Formulario de API Key (sólo para proveedores remotos) */}
          {proveedor.requiere_clave && (
            <form onSubmit={guardarClave} className="space-y-2" autoComplete="off">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor={idClave} className="font-medium text-[var(--text-secondary)]">
                  {traducir("ia_prov_clave_label")}
                </label>
                <span className="font-mono text-[11px] text-[var(--text-dim)]">
                  {claveGuardada
                    ? traducir("ia_prov_clave_guardada", { pista: proveedor.clave?.pista ?? "" })
                    : traducir("ia_prov_sin_clave")}
                </span>
              </div>
              <input
                id={idClave}
                type="password"
                value={clave}
                onChange={(e) => setClave(e.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-xs text-[var(--text)] focus:border-[var(--accent-strong)] focus:outline-none"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={!clave.trim() || enCurso}
                  className="button-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  {enCurso
                    ? traducir("ia_prov_guardando")
                    : traducir("ia_prov_guardar", { host: proveedor.host })}
                </button>
                {claveGuardada && (
                  <button
                    type="button"
                    disabled={enCurso}
                    onClick={() => void operar(rutaClave, "DELETE", undefined, traducir("ia_prov_retirado"))}
                    className="cursor-pointer rounded-lg border border-[var(--status-error-text)]/35 bg-[var(--status-error-bg)] px-2.5 py-1.5 text-xs text-[var(--status-error-text)] transition-opacity hover:opacity-90"
                  >
                    {traducir("ia_prov_retirar")}
                  </button>
                )}
              </div>
            </form>
          )}

          {/* Controles del motor local integrado (llama-server) y diagnóstico de Ollama */}
          {proveedor.id === "llama-server" && estadoLocal && (
            <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-card)] p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--text)]">
                  {traducir("ia_local_motor_titulo")}
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                  style={{
                    background: estadoLocal.llama_server.ejecutando ? "var(--status-ok-bg)" : "var(--bg)",
                    color: estadoLocal.llama_server.ejecutando ? "var(--status-ok-text)" : "var(--text-dim)",
                  }}
                >
                  {estadoLocal.llama_server.ejecutando
                    ? estadoLocal.llama_server.modelo_cargado
                      ? traducir("ia_local_motor_corriendo", { modelo: estadoLocal.llama_server.modelo_cargado })
                      : traducir("ia_local_motor_corriendo_sin_nombre", { puerto: String(estadoLocal.llama_server.puerto) })
                    : traducir("ia_local_motor_detenido")}
                </span>
              </div>

              {!estadoLocal.llama_server.binario_disponible && (
                <p className="rounded-md bg-[var(--status-error-bg)] px-2 py-1.5 text-[11px] text-[var(--status-error-text)]">
                  {traducir("ia_local_motor_sin_binario")}
                </p>
              )}

              {estadoLocal.llama_server.error && (
                <p className="rounded-md bg-[var(--status-error-bg)] px-2 py-1.5 text-[11px] text-[var(--status-error-text)]">
                  {estadoLocal.llama_server.error}
                </p>
              )}

              <div className="flex flex-wrap gap-1.5">
                {onBuscarGguf && (
                  <button
                    type="button"
                    disabled={localOcupado}
                    onClick={onBuscarGguf}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent-strong)] disabled:opacity-50"
                  >
                    <Search size={12} aria-hidden="true" />
                    <span>{localOcupado ? traducir("ia_local_buscando") : traducir("ia_local_buscar_gguf")}</span>
                  </button>
                )}
                {desktop && onIniciarGguf && (
                  <button
                    type="button"
                    disabled={localOcupado || !estadoLocal.llama_server.binario_disponible}
                    onClick={() => {
                      void invoke<string | null>("molchat_pick_gguf_model").then((picked) => {
                        if (picked) onIniciarGguf(picked);
                      });
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--accent-strong)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-strong)] hover:bg-[var(--bg-alt)] disabled:opacity-50"
                  >
                    <FolderOpen size={12} aria-hidden="true" />
                    <span>{traducir("ia_local_elegir_gguf")}</span>
                  </button>
                )}
                {estadoLocal.llama_server.ejecutando && estadoLocal.llama_server.administrado && onDetenerLlama && (
                  <button
                    type="button"
                    disabled={localOcupado}
                    onClick={onDetenerLlama}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] disabled:opacity-50"
                  >
                    <Square size={11} aria-hidden="true" />
                    <span>{traducir("ia_local_detener")}</span>
                  </button>
                )}
              </div>

              {estadoLocal.modelos_gguf.length > 0 ? (
                <ul className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                  {estadoLocal.modelos_gguf.map((m) => (
                    <li
                      key={m.ruta}
                      className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-[11px] text-[var(--text)]">{m.nombre}</p>
                        <p
                          className="truncate text-[10px] text-[var(--text-dim)]"
                          title={anonimizarRutaUsuario(m.carpeta)}
                        >
                          {formatearTamanoBytes(m.tamano_bytes)} · {anonimizarRutaUsuario(m.carpeta)}
                        </p>
                      </div>
                      {onIniciarGguf && (
                        <button
                          type="button"
                          disabled={localOcupado || !estadoLocal.llama_server.binario_disponible}
                          onClick={() => onIniciarGguf(m.ruta)}
                          className="button-primary inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium disabled:opacity-50"
                        >
                          <Play size={10} aria-hidden="true" />
                          <span>{localOcupado ? traducir("ia_local_iniciando") : traducir("ia_local_usar_modelo")}</span>
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
                  {traducir("ia_local_sin_gguf")}
                </p>
              )}

              {onIniciarGguf && (
                <div>
                  {!mostrarRutaManual ? (
                    <button
                      type="button"
                      onClick={() => setMostrarRutaManual(true)}
                      className="cursor-pointer text-[11px] text-[var(--text-dim)] underline-offset-2 hover:text-[var(--text-secondary)] hover:underline"
                    >
                      {traducir("ia_local_ruta_manual")}
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <input
                        value={rutaGgufManual}
                        onChange={(e) => setRutaGgufManual(e.target.value)}
                        placeholder={traducir("ia_local_ruta_placeholder")}
                        className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 font-mono text-xs text-[var(--text)]"
                      />
                      <button
                        type="button"
                        disabled={!rutaGgufManual.trim() || localOcupado || !estadoLocal.llama_server.binario_disponible}
                        onClick={() => onIniciarGguf(rutaGgufManual.trim())}
                        className="cursor-pointer rounded-md border border-[var(--accent-strong)] px-2.5 py-1 text-xs text-[var(--accent-strong)] disabled:opacity-50"
                      >
                        {traducir("ia_local_iniciar")}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {proveedor.id === "ollama" && estadoLocal && (
            <p
              className="rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]"
            >
              {estadoLocal.ollama.ejecutando
                ? traducir("ia_local_ollama_activo", { host: estadoLocal.ollama.host })
                : estadoLocal.ollama.instalado
                  ? traducir("ia_local_ollama_detenido")
                  : traducir("ia_local_ollama_no_instalado")}
            </p>
          )}

          {/* Selector automático de modelos (lista JSON cacheada) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                {traducir("ia_prov_modelos_disponibles")}
              </span>
              {puedeUsarse && (
                <button
                  type="button"
                  disabled={sincronizando}
                  onClick={onSincronizar}
                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--accent-strong)] hover:underline disabled:opacity-50"
                >
                  <RefreshCw
                    size={11}
                    aria-hidden="true"
                    className={sincronizando ? "animate-spin" : ""}
                  />
                  <span>
                    {sincronizando
                      ? traducir("ia_prov_sincronizando")
                      : traducir("ia_prov_actualizar_modelos")}
                  </span>
                </button>
              )}
            </div>

            {proveedor.modelos_error && (
              <p className="rounded-md bg-[var(--status-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-error-text)]">
                {proveedor.modelos_error}
              </p>
            )}

            {puedeUsarse && listaModelos.length > 0 ? (
              <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-card)] p-1.5">
                {listaModelos.length > 5 && (
                  <input
                    type="search"
                    value={busqueda}
                    onChange={(e) => setBusqueda(e.target.value)}
                    placeholder={traducir("ia_prov_filtrar_modelos", { n: String(listaModelos.length) })}
                    className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent-strong)] focus:outline-none"
                  />
                )}
                <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5" role="listbox" aria-label={traducir("ia_prov_modelo_label")}>
                  {filtrados.map((m) => {
                    const elegido = proveedor.modelo === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="option"
                        aria-selected={elegido}
                        disabled={enCurso}
                        onClick={() => void seleccionarModelo(m)}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left font-mono text-[11.5px] transition-colors ${
                          elegido
                            ? "border-[var(--accent-strong)] bg-[color-mix(in_srgb,var(--accent-fill)_18%,transparent)] text-[var(--accent-strong)]"
                            : "border-transparent text-[var(--text)] hover:bg-[var(--bg)]"
                        }`}
                      >
                        <span className="truncate">{m}</span>
                        {elegido && <Check size={13} aria-hidden="true" className="shrink-0" />}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between border-t border-[var(--border)] px-1 pt-1 text-[10.5px] text-[var(--text-dim)]">
                  <span>
                    {usandoRespaldo
                      ? traducir("ia_prov_modelos_respaldo")
                      : `${traducir("ia_prov_modelos_cache")}${proveedor.modelos_actualizado_en ? ` · ${formatearFecha(proveedor.modelos_actualizado_en, locale)}` : ""}`}
                  </span>
                  <span className="font-mono">
                    {traducir("ia_prov_modelos_cuenta", { n: String(listaModelos.length) })}
                  </span>
                </div>
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-[var(--border-light)] px-3 py-2.5 text-center text-[11.5px] text-[var(--text-secondary)]">
                {proveedor.requiere_clave && !puedeUsarse
                  ? traducir("ia_prov_modelos_vacio_remoto", { nombre: proveedor.nombre })
                  : traducir("ia_prov_modelos_vacio_local", { host: proveedor.host })}
              </p>
            )}

            {/* Válvula de escape discreta si el usuario necesita un ID manual */}
            {puedeUsarse && (
              <div className="pt-0.5">
                {!modoManual ? (
                  <button
                    type="button"
                    onClick={() => setModoManual(true)}
                    className="cursor-pointer text-[11px] text-[var(--text-dim)] underline-offset-2 hover:text-[var(--text-secondary)] hover:underline"
                  >
                    {traducir("ia_prov_modelo_manual")}
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={idModelo} className="sr-only">
                      {traducir("ia_prov_modelo_label")}
                    </label>
                    <input
                      id={idModelo}
                      value={modeloManual}
                      onChange={(e) => setModeloManual(e.target.value)}
                      placeholder={traducir("ia_prov_modelo_vacio")}
                      className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg-card)] px-2 py-1 font-mono text-xs text-[var(--text)]"
                    />
                    <button
                      type="button"
                      disabled={!modeloManual.trim() || enCurso}
                      onClick={() => void seleccionarModelo(modeloManual.trim())}
                      className="cursor-pointer rounded-md border border-[var(--accent-strong)] px-2.5 py-1 text-xs text-[var(--accent-strong)] disabled:opacity-50"
                    >
                      {traducir("ia_prov_modelo_confirmar")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Acción de activación */}
          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2">
            {proveedor.activo ? (
              <button
                type="button"
                onClick={() => void operar("/molchat-host/proveedores/activo", "PUT", { proveedor: null })}
                className="cursor-pointer rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text)]"
              >
                {traducir("ia_prov_dejar_de_usar")}
              </button>
            ) : (
              <button
                type="button"
                disabled={!puedeUsarse || enCurso}
                onClick={() =>
                  void operar("/molchat-host/proveedores/activo", "PUT", {
                    proveedor: proveedor.id,
                    modelo: proveedor.modelo || null,
                  })
                }
                className="button-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              >
                {traducir("ia_prov_usar")}
              </button>
            )}
            {esLocalControlable && onToggleLocal && (
              <button
                type="button"
                disabled={localOcupado}
                onClick={() => onToggleLocal(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--border-light)] hover:text-[var(--text)] disabled:opacity-50"
              >
                <Power size={12} aria-hidden="true" />
                <span>{traducir("ia_local_apagar")}</span>
              </button>
            )}
            {!puedeUsarse && (
              <span className="text-[11px] text-[var(--text-dim)]">
                {traducir("ia_prov_necesita_clave")}
              </span>
            )}
          </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}

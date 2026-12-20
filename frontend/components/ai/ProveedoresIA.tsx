"use client";

// Panel «Proveedores de IA»: motor activo destacado, locales arriba, acordeón
// progresivo y descubrimiento automático de modelos en caché JSON por cuenta.
//
// La lista de proveedores (URL, familia, qué sale) la pone MolChat en su llave
// verificada; las claves y la caché de modelos viven en MolDesign por cuenta.
// Esta pantalla nunca muestra una clave: sólo la pista de los cuatro últimos
// caracteres, y el campo se vacía al guardar.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, Globe, RefreshCw, ShieldCheck } from "lucide-react";

import { useLanguage } from "@/context/LanguageContext";
import { getAuthHeaders } from "@/lib/api";
import { fetchBackend } from "@/lib/backendFetch";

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
  activo: boolean;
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
  if (respuesta.status === 403 && motivo === "modo_offline") return traducir("ia_prov_error_offline");
  if (respuesta.status === 422) return traducir("ia_prov_error_formato");
  if (respuesta.status === 409) return traducir("ia_prov_necesita_clave");
  if (respuesta.status === 503 && typeof detalle === "string") return detalle;
  return traducir("ia_prov_error_generico");
}

function formatearFecha(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString(undefined, {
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
  const { t } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;
  const traducir: Traducir = useCallback((clave, valores) => tRef.current(clave, valores), []);
  const [estado, setEstado] = useState<EstadoProveedores | null>(null);
  const [cargaError, setCargaError] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<FiltroProveedores>("todos");
  const [abiertoId, setAbiertoId] = useState<string | null>(null);
  const [sincronizando, setSincronizando] = useState<string | null>(null);
  const autoSyncHecho = useRef(false);

  const cargar = useCallback(async (): Promise<EstadoProveedores | null> => {
    try {
      const respuesta = await fetchBackend("/molchat-host/proveedores", { headers: getAuthHeaders() });
      if (!respuesta.ok) throw new Error(String(respuesta.status));
      const datos = (await respuesta.json()) as EstadoProveedores;
      setEstado(datos);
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

  useEffect(() => {
    let vivo = true;
    void cargar().then((datos) => {
      if (!vivo || !datos?.disponible || autoSyncHecho.current) return;
      // Si hay algún proveedor autorizado o local sin caché o con caché vencida (>6 h), sincronizamos en segundo plano.
      const necesita = datos.proveedores.some(
        (p) => (!p.remoto || (p.clave?.configurada && p.autorizado)) && cacheModelosVencida(p.modelos_actualizado_en),
      );
      if (necesita) {
        autoSyncHecho.current = true;
        void sincronizarTodos(true);
      }
    });
    return () => {
      vivo = false;
    };
  }, [cargar, sincronizarTodos]);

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
                operar={operar}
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
}

function FilaProveedor({
  proveedor,
  abierto,
  onToggle,
  sincronizando,
  onSincronizar,
  traducir,
  operar,
}: FilaProps) {
  const [clave, setClave] = useState("");
  const [busqueda, setBusqueda] = useState("");
  const [modoManual, setModoManual] = useState(false);
  const [modeloManual, setModeloManual] = useState(proveedor.modelo);
  const [enCurso, setEnCurso] = useState(false);

  useEffect(() => {
    setModeloManual(proveedor.modelo);
  }, [proveedor.modelo]);

  const rutaClave = `/molchat-host/proveedores/${encodeURIComponent(proveedor.id)}/clave`;
  const rutaModelo = `/molchat-host/proveedores/${encodeURIComponent(proveedor.id)}/modelo`;
  const claveGuardada = proveedor.clave?.configurada === true;
  const puedeUsarse = !proveedor.requiere_clave || (claveGuardada && proveedor.autorizado === true);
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

  const estadoPill = proveedor.activo
    ? {
        texto: traducir("ia_prov_activo"),
        estilo: {
          background: "color-mix(in srgb, var(--accent-fill) 20%, transparent)",
          color: "var(--accent-strong)",
        },
      }
    : !proveedor.remoto
      ? {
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
        proveedor.activo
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

        <div className="flex shrink-0 items-center gap-1">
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
                      : `${traducir("ia_prov_modelos_cache")}${proveedor.modelos_actualizado_en ? ` · ${formatearFecha(proveedor.modelos_actualizado_en)}` : ""}`}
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
            {!puedeUsarse && (
              <span className="text-[11px] text-[var(--text-dim)]">
                {traducir("ia_prov_necesita_clave")}
              </span>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

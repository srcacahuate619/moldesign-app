"use client";

import { presentError } from "../lib/frontendError";


import { useLanguage } from "@/context/LanguageContext";
/**
 * El ofrecimiento de traspaso, que era la pieza que faltaba.
 *
 * `POST /auth/traspaso` existe y funciona desde el sprint anterior, pero nada
 * en la interfaz lo llamaba: quien probaba la aplicación como invitado y luego
 * se registraba veía su cuenta nueva vacía y su trabajo desaparecido. No lo
 * estaba —seguía siendo del invitado, aislado y correcto— pero desde la pantalla
 * era indistinguible de haberlo perdido.
 *
 * Tres reglas de esta superficie:
 *
 * 1. **No mueve nada solo.** Aparece, dice exactamente qué movería, y espera.
 *    Un traspaso automático al registrarse mezclaría el trabajo de quien sólo
 *    estaba probando la máquina de otro.
 * 2. **Cuenta lo que hay, no lo que suena bien.** Los casos sin resultado se
 *    cuentan aparte: «3 casos, 1 con resultado» y no «3 evaluaciones».
 * 3. **Se puede decir que no.** Descartar olvida el ofrecimiento sin tocar el
 *    trabajo del invitado, que sigue donde estaba.
 */

import { ArrowRightLeft, CheckCircle2, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useModalFocus } from "@/hooks/useModalFocus";
import { useAuth } from "../lib/auth";
import { traspasarDelInvitado } from "../lib/api";
import { crearRepositorioDeCasos } from "../lib/cases/factory";
import {
  GUEST_TRANSFERRED_EVENT,
  ejecutarTraspaso,
  inventarioDelInvitado,
  invitadoPendienteDeTraspaso,
  olvidarInvitado,
  type IdentidadInvitada,
  type InventarioInvitado,
  type ResultadoTraspaso,
} from "../lib/traspaso";

type Fase = "oculto" | "ofreciendo" | "moviendo" | "hecho" | "error";

export function TraspasoInvitado() {
  const { t } = useLanguage();
  const { user } = useAuth();
  const [invitado, setInvitado] = useState<IdentidadInvitada | null>(null);
  const [inventario, setInventario] = useState<InventarioInvitado | null>(null);
  const [fase, setFase] = useState<Fase>("oculto");
  const [resultado, setResultado] = useState<ResultadoTraspaso | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let vivo = true;
    const pendiente = invitadoPendienteDeTraspaso(user?.user_id ?? null);
    if (!pendiente) {
      setFase("oculto");
      return;
    }
    // El inventario se lee del cliente porque la cuenta nueva NO puede listar el
    // trabajo del invitado: el aislamiento entre cuentas lo impide, y así debe
    // ser. Quien sabe qué hay en este equipo es este equipo.
    (async () => {
      try {
        const repo = crearRepositorioDeCasos(pendiente.user_id);
        const inv = await inventarioDelInvitado(repo);
        if (!vivo) return;
        if (inv.casos.length === 0) {
          // Nada que ofrecer: no se molesta al investigador con un aviso vacío.
          olvidarInvitado();
          setFase("oculto");
          return;
        }
        setInvitado(pendiente);
        setInventario(inv);
        setFase("ofreciendo");
      } catch {
        // Si no se puede leer el inventario, no se inventa uno. El trabajo sigue
        // siendo del invitado y el ofrecimiento se reintenta en otra sesión.
        if (vivo) setFase("oculto");
      }
    })();
    return () => {
      vivo = false;
    };
  }, [user?.user_id]);

  const aceptar = useCallback(async () => {
    if (!invitado || !inventario || !user?.user_id) return;
    setFase("moviendo");
    setError(null);
    try {
      const repoInvitado = crearRepositorioDeCasos(invitado.user_id);
      const repoDestino = crearRepositorioDeCasos(user.user_id);
      const res = await ejecutarTraspaso({
        destinoUserId: user.user_id,
        repoInvitado,
        repoDestino,
        moleculeIds: inventario.moleculeIds,
        llamarBackend: (payload) =>
          traspasarDelInvitado(payload.molecule_ids, payload.cohort_ids),
      });
      setResultado(res);
      setFase("hecho");
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(GUEST_TRANSFERRED_EVENT, {
            detail: { destinoUserId: user.user_id, resultado: res },
          }),
        );
      }
    } catch (e) {
      // El backend es transaccional: si falló, no se movió nada, y los casos
      // siguen siendo del invitado. Reintentar es seguro.
      setError(e instanceof Error ? presentError(e, t) : String(e));
      setFase("error");
    }
  }, [invitado, inventario, user?.user_id, t]);

  const descartar = useCallback(() => {
    olvidarInvitado();
    setFase("oculto");
  }, []);

  const cerrarModal = useCallback(() => {
    if (fase === "moviendo") return;
    setFase("oculto");
  }, [fase]);

  const visible = fase !== "oculto" && inventario !== null;

  useModalFocus(panelRef, {
    open: visible,
    onClose: cerrarModal,
    canClose: fase !== "moviendo",
  });

  if (!visible || !inventario || typeof document === "undefined") return null;

  const conResultado = inventario.casos.length - inventario.casosSinResultado;

  // Se monta como modal flotante sobre `document.body` para nunca desplazar el
  // cuerpo principal (`<main>`) ni alterar el cálculo de alto de las pestañas.
  return createPortal(
    <div
      data-testid="traspaso-invitado-overlay"
      role="presentation"
      className="fixed inset-0 z-[210] flex items-center justify-center p-4"
    >
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-sm"
        aria-hidden="true"
        onClick={cerrarModal}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("pn_traspaso_titulo")}
        tabIndex={-1}
        className="relative z-10 w-full max-w-lg rounded-2xl border border-[var(--border-light)] bg-[var(--surface-panel)] p-6 shadow-2xl shadow-black/60 outline-none"
      >
        {fase === "hecho" && resultado ? (
          <div className="text-sm text-[var(--text)]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
                  <CheckCircle2 size={16} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-base font-semibold text-[var(--text)]">
                    {t("ca_work_transferred")}
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                    {resultado.moleculasTraspasadas} {t("auto_384a1af1c5dc")}
                    {resultado.moleculasTraspasadas === 1 ? "" : "s"} {t("ca_and")} {resultado.casosMovidos} {t(resultado.casosMovidos === 1 ? "ca_case_singular" : "ca_case_plural")}.
                    {resultado.casosNoMovidos.length > 0 && (
                      <>
                        {" "}
                        <span className="text-[var(--status-warning-text)]">
                          {resultado.casosNoMovidos.length} {t(resultado.casosNoMovidos.length === 1 ? "ca_case_singular" : "ca_case_plural")} {t("auto_b2869e46ca45")}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label={t("close")}
                onClick={cerrarModal}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
              <Link
                href="/moldex"
                onClick={cerrarModal}
                className="rounded-lg border border-[var(--border)] px-3.5 py-2 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-raised)]"
              >
                {t("pg_traspaso_ver_moldex")}
              </Link>
              <Link
                href="/evaluation"
                onClick={cerrarModal}
                className="button-primary rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors"
              >
                {t("pg_traspaso_ir_evaluacion")}
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[var(--accent-strong)]/30 bg-[var(--accent-strong)]/10 text-[var(--accent-strong)]">
                  <ArrowRightLeft size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-[var(--text)]">
                    {t("pn_traspaso_tienes")}
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                    {t(inventario.casos.length === 1 ? (conResultado > 0 ? "ca_guest_one_saved" : "ca_guest_one_none")
                      : conResultado > 0 ? "ca_guest_many_saved" : "ca_guest_many_none", { cases: inventario.casos.length, saved: conResultado })}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label={t("close")}
                disabled={fase === "moviendo"}
                onClick={cerrarModal}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            {inventario.casos.length > 0 && (
              <ul className="mt-3.5 max-h-40 space-y-1 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]/70 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                {inventario.casos.slice(0, 5).map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-strong)]" aria-hidden="true" />
                    <span className="truncate text-[var(--text)]">{c.name}</span>
                  </li>
                ))}
                {inventario.casos.length > 5 && (
                  <li className="pt-0.5 text-[var(--text-secondary)]">
                    {t("ca_guest_more", { n: inventario.casos.length - 5 })}
                  </li>
                )}
              </ul>
            )}
            <p className="mt-3 text-xs text-[var(--text-secondary)]">
              {t("pn_traspaso_sin_batch")}
            </p>
            {fase === "error" && error && (
              <p
                role="alert"
                className="mt-3 rounded-xl border border-[var(--status-error-text)] bg-[var(--status-error-bg)] px-3.5 py-2.5 text-xs text-[var(--status-error-text)]"
              >
                {t("pn_traspaso_error")} {error}{t("pn_traspaso_reintentar")}
              </p>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={descartar}
                disabled={fase === "moviendo"}
                className="rounded-lg border border-[var(--border)] px-3.5 py-2 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-raised)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t("pn_traspaso_ahora_no")}
              </button>
              <button
                type="button"
                onClick={aceptar}
                disabled={fase === "moviendo"}
                className="button-primary rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60"
              >
                {fase === "moviendo" ? t("auto_fa66f6444d99") : t("ca_move_work_account")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/* Hallmark · pre-emit critique: P5 H5 E4 S5 R5 V4 */
/* Hallmark · component: modal · genre: modern-minimal · theme: MolDesign existing
 * states: default · hover · focus · active · disabled · loading · error · success
 * contrast: pass
 */
"use client";

import { presentError } from "../lib/frontendError";

import React, { useEffect, useId, useRef, useState } from "react";
import { useLanguage } from "../context/LanguageContext";
import { useModalFocus } from "@/hooks/useModalFocus";
import { urlDelExplorador } from "../lib/moldex";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink as IconoEnlaceExterno,
  KeyRound,
  FlaskConical,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, Transaction, TransactionInstruction } from "@solana/web3.js";

import {
  authorizeNetworkDestination,
  checkBlockchainHealth,
  type BlockchainHealth,
  linkCertification,
  prepareCertification,
} from "../lib/api";
import { isDesktopRuntime } from "../lib/tauri";
import { ThinkingOrb } from "./ui/ThinkingOrb";

import { ExternalLink } from "@/components/ui/ExternalLink";
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const SOLANA_WALLETS_URL = "https://solana.com/wallets";

export interface CertificationSuccess {
  signature: string;
  signer: "experimental" | "wallet";
}

interface CertificationModalProps {
  moleculeId: string;
  /**
   * Corrida que se certifica. El sello atestigua el score de UNA evaluación: sin
   * esto el backend sellaría el de la última, aunque la ficha abierta sea otra.
   */
  taskId?: string | null;
  onClose: () => void;
  onSuccess: (result: CertificationSuccess) => void;
}

type FlowStep =
  | "select"
  | "poc-confirm"
  | "poc-funding"
  | "poc-signing"
  | "wallet"
  | "web3-prepare"
  | "web3-signing"
  | "verifying"
  | "create-wallet"
  | "done"
  | "error";

const PROCESSING_STEPS = new Set<FlowStep>([
  "poc-funding",
  "poc-signing",
  "web3-prepare",
  "web3-signing",
  "verifying",
]);

function ChoiceIcon({ children }: { children: React.ReactNode }) {
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text-secondary)]">
      {children}
    </span>
  );
}

export function CertificationModal({ moleculeId, taskId, onClose, onSuccess }: CertificationModalProps) {
  const { t } = useLanguage();
  const { publicKey, sendTransaction } = useWallet();
  const { connection } = useConnection();
  const billeteraNoDisponible = isDesktopRuntime();
  const titleId = useId();
  const primaryChoiceRef = useRef<HTMLButtonElement>(null);

  const [step, setStep] = useState<FlowStep>("select");
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<CertificationSuccess | null>(null);
  const [health, setHealth] = useState<BlockchainHealth | null>(null);
  const [autorizando, setAutorizando] = useState(false);

  const isProcessing = PROCESSING_STEPS.has(step);
  const necesitaPermiso = health?.reason_code === "consent_required";

  // La salida hacia devnet es un permiso de la cuenta, por destino: se pide aquí, explícito,
  // y nunca se concede por el simple hecho de abrir la ventana.
  const handleAutorizar = async () => {
    const destino = health?.destino;
    if (!destino) return;
    setAutorizando(true);
    setError(null);
    try {
      await authorizeNetworkDestination(destino.servicio, destino.host);
      setHealth(await checkBlockchainHealth());
    } catch (err) {
      setError(err instanceof Error ? presentError(err, t) : t("ce_devnet_no_disponible"));
    } finally {
      setAutorizando(false);
    }
  };

  useEffect(() => {
    let active = true;
    void checkBlockchainHealth().then((result) => {
      if (active) setHealth(result);
    });
    return () => {
      active = false;
    };
  }, []);

  const panelRef = useRef<HTMLElement>(null);
  useModalFocus(panelRef, { onClose, initialFocus: primaryChoiceRef, canClose: !isProcessing });

  const complete = (result: CertificationSuccess) => {
    setReceipt(result);
    setStep("done");
    onSuccess(result);
  };

  const handleDevnetPoc = async () => {
    if (!health?.available) {
      setError(health?.reason || t("ce_devnet_no_disponible"));
      return;
    }
    setStep("poc-funding");
    setError(null);
    try {
      // Identity is intentionally ephemeral: it exists only for this devnet
      // proof. No secret is persisted or sent to the backend.
      const ephemeralSigner = Keypair.generate();
      const prepared = await prepareCertification(moleculeId, ephemeralSigner.publicKey.toBase58(), taskId);

      if (prepared.already_certified && prepared.signature) {
        complete({ signature: prepared.signature, signer: "experimental" });
        return;
      }
      if (!prepared.memo) throw new Error(t("ce_memo_fallido"));

      // 0,001 SOL sobra (la comisión de un memo son 5000 lamports) y el faucet público rechaza menos
      // las peticiones pequeñas.
      let fundingSignature: string;
      try {
        fundingSignature = await connection.requestAirdrop(
          ephemeralSigner.publicKey,
          0.001 * LAMPORTS_PER_SOL,
        );
      } catch (airdropError) {
        // El faucet público de devnet limita por IP y por día: es una indisponibilidad externa,
        // no un fallo de la aplicación ni del expediente.
        throw new Error(
          /429|airdrop|faucet|Internal error/i.test(String(airdropError))
            ? t("ce_faucet_agotado")
            : String(airdropError instanceof Error ? airdropError.message : airdropError),
        );
      }
      await connection.confirmTransaction(fundingSignature, "confirmed");

      setStep("poc-signing");
      const transaction = new Transaction().add(
        new TransactionInstruction({
          keys: [],
          programId: MEMO_PROGRAM_ID,
          data: Buffer.from(prepared.memo, "utf-8"),
        }),
      );
      const signature = await sendAndConfirmTransaction(
        connection,
        transaction,
        [ephemeralSigner],
        { commitment: "confirmed" },
      );

      setStep("verifying");
      await linkCertification(moleculeId, signature, taskId);
      complete({ signature, signer: "experimental" });
    } catch (err) {
      setError(
        err instanceof Error
          ? presentError(err, t)
          : t("ce_prueba_fallida"),
      );
      setStep("error");
    }
  };

  const handleWeb3 = async () => {
    if (!publicKey) {
      setError(t("ce_conecta_wallet"));
      return;
    }

    setStep("web3-prepare");
    setError(null);
    try {
      const prepared = await prepareCertification(moleculeId, publicKey.toBase58(), taskId);

      if (prepared.already_certified && prepared.signature) {
        setStep("verifying");
        await linkCertification(moleculeId, prepared.signature, taskId);
        complete({ signature: prepared.signature, signer: "wallet" });
        return;
      }

      if (!prepared.memo) throw new Error(t("ce_memo_fallido"));

      setStep("web3-signing");
      const transaction = new Transaction().add(
        new TransactionInstruction({
          keys: [],
          programId: MEMO_PROGRAM_ID,
          data: Buffer.from(prepared.memo, "utf-8"),
        }),
      );
      const signature = await sendTransaction(transaction, connection);

      setStep("verifying");
      await connection.confirmTransaction(signature, "confirmed");
      await linkCertification(moleculeId, signature, taskId);
      complete({ signature, signer: "wallet" });
    } catch (err) {
      setError(err instanceof Error ? presentError(err, t) : t("ce_error_firma"));
      setStep("error");
    }
  };

  const flowLabel = () => {
    switch (step) {
      case "poc-funding":
        return t("ce_paso_faucet");
      case "poc-signing":
        return t("ce_paso_memo");
      case "web3-prepare":
        return t("ce_paso_comprobante");
      case "web3-signing":
        return t("ce_paso_aprobacion");
      case "verifying":
        return t("ce_paso_confirmando");
      default:
        return "Procesando";
    }
  };

  const goBack = () => {
    setError(null);
    setStep("select");
  };

  return (
    <div
      className="fixed inset-0 z-[150] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isProcessing) onClose();
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] shadow-2xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-[var(--border-light)] bg-[var(--surface-raised)] text-[var(--accent-strong)]">
              <ShieldCheck size={20} />
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-bold text-[var(--text)] sm:text-lg">
                {t("ce_record_evidence_solana")}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                {t("ce_poc_resumen")}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
                <span className="text-[var(--text-secondary)]">{health?.network || t("ce_checking_network")}</span>
                <span aria-hidden="true" className="text-[var(--text-secondary)]">·</span>
                <span className={health?.available ? "text-[var(--status-ok-text)]" : health ? "text-[var(--status-error-text)]" : "text-[var(--text-secondary)]"}>
                  {health?.available ? t("ce_devnet_accesible") : health ? t("ce_devnet_etiqueta") : t("ce_verificando")}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            aria-label={t("c_cerrar")}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] active:bg-[var(--surface-raised)] disabled:cursor-not-allowed disabled:opacity-30"
          >
            <X size={18} />
          </button>
        </header>

        <div className="overflow-y-auto p-5 sm:p-6">
          {step === "select" && (
            <div className="space-y-3">
              <div className="mb-5 rounded-lg border border-[var(--border-light)] bg-[var(--surface-raised)] p-3 text-xs leading-relaxed text-[var(--accent-strong)]">
                {t("ce_poc_experimental")}
              </div>

              {necesitaPermiso && health?.destino && (
                <div role="group" aria-label={t("ce_permiso_titulo")} className="mb-2 space-y-3 rounded-lg border border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] p-4 text-xs leading-relaxed text-[var(--status-warning-text)]">
                  <p className="font-bold text-[var(--status-warning-text)]">{t("ce_permiso_titulo")}</p>
                  <p>{t("ce_permiso_detalle")}</p>
                  <p className="font-mono text-[11px] text-[var(--status-warning-text)]">{health.destino.host}</p>
                  <button
                    type="button"
                    onClick={() => void handleAutorizar()}
                    disabled={autorizando}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] px-4 text-xs font-bold uppercase tracking-wider text-[var(--status-warning-text)] transition-colors hover:bg-[var(--status-warning-bg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ShieldCheck size={16} /> {autorizando ? t("ce_verificando") : t("ce_permiso_autorizar")}
                  </button>
                </div>
              )}
              {error && step === "select" && (
                <div role="alert" className="flex gap-2 rounded-lg border border-[var(--status-error-text)] bg-[var(--status-error-bg)] p-3 text-xs leading-relaxed text-[var(--status-error-text)]">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  {error}
                </div>
              )}

              <button
                ref={primaryChoiceRef}
                type="button"
                onClick={() => setStep("poc-confirm")}
                className="group flex w-full items-start gap-4 rounded-lg border border-[var(--border-light)] bg-[var(--surface-raised)] p-4 text-left transition-colors hover:border-[var(--accent-strong)] hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] active:bg-[var(--surface-raised)]"
              >
                <ChoiceIcon><FlaskConical size={19} /></ChoiceIcon>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 font-bold text-[var(--text)]">
                    {t("ce_run_devnet_test")}
                    <span className="rounded border border-[var(--border-light)] bg-[var(--surface-raised)] px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[var(--accent-strong)]">
                      {t("ce_experimental_badge")}
                    </span>
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-[var(--text-secondary)]">
                    {t("ce_efimera_detalle")}
                  </span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => setStep("wallet")}
                disabled={billeteraNoDisponible}
                title={billeteraNoDisponible ? t("ce_wallets_solo_web") : undefined}
                className="group flex w-full items-start gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-4 text-left transition-colors hover:border-[var(--border)] hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] active:bg-[var(--surface-raised)]"
              >
                <ChoiceIcon><Wallet size={19} /></ChoiceIcon>
                <span className="min-w-0 flex-1">
                  <span className="font-bold text-[var(--text)]">{t("ce_tengo_wallet")}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-[var(--text-secondary)]">
                    {t("ce_wallet_detalle")}
                  </span>
                </span>
              </button>
              {billeteraNoDisponible && (
                <p className="px-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--status-warning-text)]">{t("ce_solo_navegador")}</p>
              )}

              <button
                type="button"
                onClick={() => setStep("create-wallet")}
                className="group flex w-full items-start gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-4 text-left transition-colors hover:border-[var(--border)] hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] active:bg-[var(--surface-raised)]"
              >
                <ChoiceIcon><KeyRound size={19} /></ChoiceIcon>
                <span className="min-w-0 flex-1">
                  <span className="font-bold text-[var(--text)]">{t("ce_quiero_wallet")}</span>
                  <span className="mt-1 block text-xs leading-relaxed text-[var(--text-secondary)]">
                    {t("ce_directorio_detalle")}
                  </span>
                </span>
              </button>
            </div>
          )}

          {step === "poc-confirm" && (
            <div className="space-y-5">
              <button type="button" onClick={goBack} className="flex min-h-11 items-center gap-2 text-xs font-bold text-[var(--text-secondary)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">
                <ArrowLeft size={15} /> {t("ce_cambiar_metodo")}
              </button>
              <div>
                <h3 className="text-base font-bold text-[var(--text)]">{t("ce_prueba_tecnica")}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                  {t("ce_red_pruebas")}
                </p>
              </div>
              <dl className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-4">
                <div className="flex items-center justify-between gap-4 py-3 text-xs"><dt className="text-[var(--text-secondary)]">{t("ce_funds")}</dt><dd className="font-bold text-[var(--text)]">{t("ce_faucet_sin_valor")}</dd></div>
                <div className="flex items-center justify-between gap-4 py-3 text-xs"><dt className="text-[var(--text-secondary)]">{t("ce_signature")}</dt><dd className="font-bold text-[var(--text)]">{t("ce_identidad_efimera")}</dd></div>
                <div className="flex items-center justify-between gap-4 py-3 text-xs"><dt className="text-[var(--text-secondary)]">{t("ce_network")}</dt><dd className="font-mono text-[var(--text)]">{health?.network || "—"}</dd></div>
                <div className="flex items-center justify-between gap-4 py-3 text-xs"><dt className="text-[var(--text-secondary)]">{t("ce_datos_cientificos")}</dt><dd className="font-bold text-[var(--text)]">{t("ce_stay_local")}</dd></div>
              </dl>
              {health && !health.available && (
                <div role="alert" className="flex gap-2 rounded-lg border border-[var(--status-error-text)] bg-[var(--status-error-bg)] p-3 text-xs leading-relaxed text-[var(--status-error-text)]">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  {health.reason || t("ce_devnet_no_disponible_corto")}
                </div>
              )}
              <button
                type="button"
                onClick={() => void handleDevnetPoc()}
                disabled={!health?.available}
                className="button-primary flex min-h-11 w-full items-center justify-center gap-2 rounded-lg  px-4 text-xs font-bold uppercase tracking-wider  transition-colors  focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2   disabled:cursor-not-allowed "
              >
                <FlaskConical size={16} /> {t("ce_run_poc")}
              </button>
            </div>
          )}

          {step === "wallet" && (
            <div className="space-y-5">
              <button type="button" onClick={goBack} className="flex min-h-11 items-center gap-2 text-xs font-bold text-[var(--text-secondary)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">
                <ArrowLeft size={15} /> {t("ce_cambiar_metodo")}
              </button>
              <div>
                <h3 className="text-base font-bold text-[var(--text)]">{t("ce_firmar")}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                  {t("ce_wallet_aprobara")}
                </p>
              </div>
              {billeteraNoDisponible ? (
                <div className="rounded-lg border border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] p-4">
                  <p className="text-xs font-bold text-[var(--status-warning-text)]">{t("ce_no_en_escritorio")}</p>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--status-warning-text)]">
                    {t("ce_webview_sin_extensiones")}
                  </p>
                  <ExternalLink href={SOLANA_WALLETS_URL} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--status-warning-text)] px-3 text-xs font-bold text-[var(--status-warning-text)] hover:bg-[var(--status-warning-bg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">
                    {t("ce_browse_wallets")} <IconoEnlaceExterno size={14} />
                  </ExternalLink>
                </div>
              ) : (
                <div className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-4">
                  <WalletMultiButton className="!min-h-11 !w-full !rounded-lg !bg-[var(--accent-fill)] !text-[var(--text-on-accent)] !text-xs !font-bold hover:!bg-[var(--accent-fill-hover)]" />
                  {publicKey && (
                    <button type="button" onClick={() => void handleWeb3()} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--border-light)] bg-[var(--surface-raised)] px-4 text-xs font-bold uppercase tracking-wider text-[var(--accent-strong)] hover:bg-[var(--surface-panel)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] active:bg-[var(--surface-raised)]">
                      <CheckCircle2 size={16} /> {t("ce_sign_and_publish")}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {step === "create-wallet" && (
            <div className="space-y-5">
              <button type="button" onClick={goBack} className="flex min-h-11 items-center gap-2 text-xs font-bold text-[var(--text-secondary)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">
                <ArrowLeft size={15} /> {t("ce_cambiar_metodo")}
              </button>
              <div>
                <h3 className="text-base font-bold text-[var(--text)]">{t("ce_crear_wallet")}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                  {t("ce_no_custodia")}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-4 text-xs leading-relaxed text-[var(--text-secondary)]">
                <p className="font-bold text-[var(--text)]">{t("ce_antes_de_continuar")}</p>
                <ul className="mt-3 space-y-2">
                  <li>{t("ce_aviso_dominio")}</li>
                  <li>{t("ce_aviso_frase")}</li>
                  <li>{t("ce_aviso_extensiones")}</li>
                </ul>
              </div>
              <ExternalLink href={SOLANA_WALLETS_URL} className="button-primary flex min-h-11 w-full items-center justify-center gap-2 rounded-lg  px-4 text-xs font-bold uppercase tracking-wider   focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2  ">
                {t("ce_explorar_wallets")} <IconoEnlaceExterno size={15} />
              </ExternalLink>
            </div>
          )}

          {isProcessing && (
            <div aria-live="polite" className="flex min-h-64 flex-col items-center justify-center gap-4 py-8 text-center">
              <ThinkingOrb state="processing" size="md" label={flowLabel()} />
              <p className="max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">{t("ce_no_cierres")}</p>
            </div>
          )}

          {step === "done" && receipt && (
            <div aria-live="polite" className="flex min-h-64 flex-col items-center justify-center gap-4 py-6 text-center">
              <ThinkingOrb state="complete" size="md" label={t("ce_receipt_recorded")} />
              <p className="max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                {t("ce_flujo_termino")}
              </p>
              <div className="w-full rounded-lg border border-[var(--status-ok-text)] bg-[var(--status-ok-bg)] p-4 text-left">
                <div className="flex items-center gap-2 text-xs font-bold text-[var(--status-ok-text)]"><CheckCircle2 size={15} /> {t("ce_comprobante_creado")}</div>
                <p className="mt-2 break-all font-mono text-[10px] leading-relaxed text-[var(--status-ok-text)]">{receipt.signature}</p>
              </div>
              <ExternalLink href={urlDelExplorador(receipt.signature, health?.network)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border)] px-4 text-xs font-bold text-[var(--text-secondary)] hover:border-[var(--accent-strong)] hover:text-[var(--accent-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">
                {t("ev_ver_en_solana_explorer")} <IconoEnlaceExterno size={14} />
              </ExternalLink>
              <button type="button" onClick={onClose} className="button-primary min-h-11 rounded-lg  px-6 text-xs font-bold uppercase tracking-wider   focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2  ">
                {t("c_cerrar")}
              </button>
            </div>
          )}

          {step === "error" && (
            <div className="flex min-h-64 flex-col items-center justify-center gap-4 py-6 text-center">
              <ThinkingOrb state="error" size="md" label={t("ce_no_registrado")} />
              <div role="alert" className="w-full rounded-lg border border-[var(--status-error-text)] bg-[var(--status-error-bg)] p-4 text-left text-xs leading-relaxed text-[var(--status-error-text)]">
                {error || t("ce_operacion_fallida")}
              </div>
              <button type="button" onClick={goBack} className="min-h-11 rounded-lg border border-[var(--border)] px-5 text-xs font-bold text-[var(--text-secondary)] hover:border-[var(--border)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)] active:bg-[var(--surface-raised)]">
                {t("ce_elegir_otro")}
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

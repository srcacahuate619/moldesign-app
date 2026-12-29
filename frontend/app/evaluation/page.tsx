"use client";


import { useLanguage } from "@/context/LanguageContext";
// =====================================================================
// /evaluation — anfitrión del espacio de trabajo de CASOS
// =====================================================================
//
// QUE CAMBIO Y QUE NO. Esta pagina contenia todo el estado de una evaluacion
// suelta —SMILES, target, taskId, polling— y lo pasaba a `ProEvaluation`. Ese
// cuerpo se movio TAL CUAL a `components/evaluation/CaseEvaluationRunner.tsx`.
// No se reescribio `ProEvaluation`, no cambio ningun endpoint y el pipeline no
// se toco. Lo unico nuevo aqui es que la evaluacion ahora vive DENTRO de un
// caso: la unidad del producto dejo de ser una evaluacion suelta (docs/53 §5).
//
// POR QUE EL PROVEEDOR VIVE AQUI Y NO MAS ARRIBA. `PersistentKeepAliveLayout`
// monta esta pagina una sola vez y nunca la desmonta: solo alterna
// `display`. Poniendo `CaseProvider` aqui dentro, el caso activo y el estado de
// la corrida sobreviven a navegar a /moldex, /history o /comunidad y volver,
// sin tocar el layout ni ampliar el alcance del keep-alive.

import Link from "next/link";
import { CaseProvider } from "../../context/CaseContext";
import { CaseWorkspace } from "../../components/cases/CaseWorkspace";
import { useAuth } from "../../lib/auth";
import { useState } from "react";

export default function EvaluationPage() {
  const { t } = useLanguage();
  const { isLoading, user, continueAsGuest } = useAuth();
  const [startingLocal, setStartingLocal] = useState(false);

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
        {t("pn_cargando_sesion")}
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="font-mono text-lg font-bold text-[var(--text)]">
          {t("pg_eval_sin_sesion_titulo")}
        </h1>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
          {t("pg_eval_sin_sesion_desc")}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            disabled={startingLocal}
            onClick={() => {
              setStartingLocal(true);
              void continueAsGuest().finally(() => setStartingLocal(false));
            }}
            className="button-primary rounded-lg px-4 py-2 text-xs font-semibold font-mono uppercase tracking-wider disabled:opacity-50"
          >
            {t("pg_eval_continuar_local")}
          </button>
          <Link
            href="/login?returnTo=%2Fevaluation"
            className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-semibold font-mono uppercase tracking-wider text-[var(--text)] transition-colors hover:bg-[var(--surface-raised)]"
          >
            {t("c_iniciar_sesion")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <CaseProvider key={user.user_id} ownerUserId={user.user_id}>
      {/* SIN altura aquí: el único propietario es `CaseWorkspace`, que resta la
          navegación global. Dos wrappers fijando altura discrepaban y el
          workspace se salía por debajo del viewport. */}
      <CaseWorkspace />
    </CaseProvider>
  );
}

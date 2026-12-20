"use client";

import { memo } from "react";
import { AlertTriangle } from "lucide-react";
import { Translated, useLanguage } from "@/context/LanguageContext";
import {
  compararIndices,
  compararMoleculas,
  filaComparativa,
  type MoldexMolecule,
} from "../lib/moldex";

/**
 * Nombre visible y código de una ficha de Moldex en el comparador.
 * Conserva siempre los nombres propios puestos por el investigador (incluso si
 * empiezan con «Ligando») y desambigua con el prefijo de `task_id` cuando se
 * comparan dos evaluaciones de la misma molécula.
 */
export function etiquetaDeFichaParaComparador(
  mol: MoldexMolecule,
  desambiguarCorrida: boolean,
): { codigo: string; mostrado: string } {
  const corrida = mol.provenance?.task_id ? ` #${mol.provenance.task_id.slice(0, 6)}` : "";
  const codigo = `MDX-${mol.target?.pdb_id || "UKN"}-${mol.smiles_hash?.substring(0, 4)?.toUpperCase() || "XXXX"}${corrida}`;
  const esPorDefecto = !mol.name;
  const base = esPorDefecto ? codigo : mol.name;
  return {
    codigo,
    mostrado: !esPorDefecto && desambiguarCorrida ? `${base}${corrida}` : base,
  };
}

export interface MoldexComparisonSummaryProps {
  readonly molA: MoldexMolecule;
  readonly molB: MoldexMolecule;
}

/**
 * Tabla fisicoquímica y veredicto de comparabilidad de Moldex (SCI-A-012 / SCI-A-013),
 * incrustada dentro del diálogo unificado `PoseComparisonDialog`.
 */
export const MoldexComparisonSummary = memo(function MoldexComparisonSummary({
  molA,
  molB,
}: MoldexComparisonSummaryProps) {
  const { t } = useLanguage();

  const mismaMolecula = molA.id === molB.id;
  const nombreA = etiquetaDeFichaParaComparador(molA, mismaMolecula);
  const nombreB = etiquetaDeFichaParaComparador(molB, mismaMolecula);

  // MOLDEX-SCI-004: antes de restar nada, comprobar compatibilidad de receptor y protocolo.
  const veredicto = compararMoleculas(molA, molB, t);
  const afinidad = filaComparativa(t("mx_compare_affinity"), molA?.metrics?.affinity, molB?.metrics?.affinity);
  const origenAcreditadoA = molA?.metrics?.affinity_origin === "vina";
  const origenAcreditadoB = molB?.metrics?.affinity_origin === "vina";
  if (afinidad.valorA != null && !origenAcreditadoA) afinidad.textoA += ` · ${t("mx_afinidad_origen_incierto")}`;
  if (afinidad.valorB != null && !origenAcreditadoB) afinidad.textoB += ` · ${t("mx_afinidad_origen_incierto")}`;
  if (!veredicto.comparable || !origenAcreditadoA || !origenAcreditadoB) {
    afinidad.delta = null;
    afinidad.textoDelta = "—";
  }

  const veredictoIndice = compararIndices(molA, molB, t);
  const indice = filaComparativa(`${t("mx_indice_compuesto")} (0-100)`, molA?.metrics?.score, molB?.metrics?.score);
  if (!veredictoIndice.comparable) {
    indice.delta = null;
    indice.textoDelta = "—";
  }

  // MOLDEX-SCI-003: el faltante se conserva como faltante, nunca como 0.
  const filas = [
    afinidad,
    filaComparativa("LOG P", molA?.metrics?.log_p, molB?.metrics?.log_p),
    filaComparativa(t("mx_compare_weight"), molA?.metrics?.mw, molB?.metrics?.mw),
    filaComparativa("TPSA (Å²)", molA?.metrics?.tpsa, molB?.metrics?.tpsa),
    indice,
  ];

  return (
    <section
      aria-label={t("z_moldex_resumen_comparacion")}
      className="space-y-4 border-t border-[var(--border)] px-5 py-4"
    >
      {/* SCI-A-012: la abstención afecta al índice y afinidades, no a los descriptores. */}
      {!veredicto.comparable && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--status-warning-text)] bg-[var(--status-warning-bg)] p-4 text-xs leading-relaxed text-[var(--status-warning-text)]"
        >
          <p className="mb-2 flex items-center gap-2 font-black uppercase tracking-widest text-[var(--status-warning-text)]">
            <AlertTriangle size={14} aria-hidden="true" /> <Translated id="z_no_comparables" />
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {veredicto.motivos.map((motivo, i) => (
              <li key={i}>{motivo}</li>
            ))}
          </ul>
          <p className="mt-2 text-[var(--status-warning-text)]">
            <Translated id="z_no_comparables_detalle" />
          </p>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">
            <Translated id="auto_9835328903b8" /> {nombreA.codigo} {t("ca_and")} {nombreB.codigo}
          </caption>
          <thead className="bg-[var(--surface-panel)] text-[10px] font-bold uppercase tracking-widest text-[var(--text-secondary)]">
            <tr>
              <th scope="col" className="px-4 py-3">{t("pr_compare_property")}</th>
              <th scope="col" className="px-4 py-3 text-center">
                <span className="block text-xs font-bold normal-case tracking-normal text-[var(--text)]">{nombreA.mostrado}</span>
                <span className="block font-mono text-[10px] font-normal text-[var(--text-secondary)]">
                  {molA.target?.pdb_id || t("pr_compare_target")}
                  {nombreA.mostrado !== nombreA.codigo ? ` · ${nombreA.codigo}` : ""}
                </span>
              </th>
              <th scope="col" className="px-4 py-3 text-center">{t("pr_compare_difference")}</th>
              <th scope="col" className="px-4 py-3 text-center">
                <span className="block text-xs font-bold normal-case tracking-normal text-[var(--text)]">{nombreB.mostrado}</span>
                <span className="block font-mono text-[10px] font-normal text-[var(--text-secondary)]">
                  {molB.target?.pdb_id || t("pr_compare_target")}
                  {nombreB.mostrado !== nombreB.codigo ? ` · ${nombreB.codigo}` : ""}
                </span>
              </th>
            </tr>
          </thead>
          <tbody className="font-mono text-xs text-[var(--text)]">
            {filas.map((fila) => (
              <tr key={fila.etiqueta} className="border-t border-[var(--border)] transition-colors hover:bg-[var(--surface-panel)]">
                <th scope="row" className="px-4 py-3 text-left font-sans font-bold text-[var(--text-secondary)]">{fila.etiqueta}</th>
                <td className="px-4 py-3 text-center">{fila.textoA}</td>
                <td className="px-4 py-3 text-center font-bold">
                  <span
                    className={fila.delta === null ? "text-[var(--text-secondary)]" : "text-[var(--text)]"}
                    title={fila.delta === null && (fila !== indice || veredictoIndice.comparable) ? t("auto_7c3ae9bd54e6") : undefined}
                  >
                    {fila.textoDelta}
                  </span>
                  {fila === indice && veredictoIndice.calibracionAusente && (
                    <p className="mt-1 font-sans font-normal text-[var(--text-secondary)]">
                      {t("z_indice_calibracion_ausente")}
                    </p>
                  )}
                </td>
                <td className="px-4 py-3 text-center">{fila.textoB}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
});

import { pro } from "../context/traducciones/pro";
import { frontendMessage, type FrontendText, type Translate } from "./frontendError";
export type AntiTargetTextField = "risk" | "targetFunction" | "bioDetails" | "mitigationSar";
const KEYS: Readonly<Record<string, Partial<Record<AntiTargetTextField, string>>>> = {
  "5VA1": {
    "risk": "pr_anti_5VA1_risk",
    "targetFunction": "pr_anti_5VA1_targetFunction",
    "bioDetails": "pr_anti_5VA1_bioDetails",
    "mitigationSar": "pr_anti_5VA1_mitigationSar"
  },
  "4NY4": {
    "risk": "pr_anti_4NY4_risk",
    "targetFunction": "pr_anti_4NY4_targetFunction",
    "bioDetails": "pr_anti_4NY4_bioDetails",
    "mitigationSar": "pr_anti_4NY4_mitigationSar"
  },
  "7SRQ": {
    "risk": "pr_anti_7SRQ_risk",
    "targetFunction": "pr_anti_7SRQ_targetFunction",
    "bioDetails": "pr_anti_7SRQ_bioDetails",
    "mitigationSar": "pr_anti_7SRQ_mitigationSar"
  }
};
const textosOficiales: Readonly<Record<string, string>> = pro.es;
// Variantes literales enviadas por el backend (incluye la redacción previa de hERG con anglicismo).
const ALIAS_OFICIALES: Readonly<Record<string, readonly string[]>> = {
  pr_anti_riesgo_oficial_5VA1: [
    "Arritmia cardiaca (QT prolongation). Retiro de Terfenadina, Cisaprida, Grepafloxacino.",
  ],
};

export function antiTargetFieldMessage(
  pdbId: string,
  field: AntiTargetTextField,
  fallback: string,
  origin: "frontend" | "backend" = "frontend",
): FrontendText {
  if (origin === "backend") {
    // El mismo PDB puede tener una descripción propia o heredada de otra receta.
    const key = `pr_anti_riesgo_oficial_${pdbId}`;
    const coincide =
      textosOficiales[key] === fallback ||
      (ALIAS_OFICIALES[key]?.includes(fallback) ?? false);
    return field === "risk" && coincide ? frontendMessage(key) : fallback;
  }
  const key = KEYS[pdbId]?.[field];
  return key ? frontendMessage(key) : fallback;
}
export function antiTargetFieldText(
  pdbId: string,
  field: AntiTargetTextField,
  fallback: string,
  t: Translate,
  origin?: "frontend" | "backend",
): string {
  const message = antiTargetFieldMessage(pdbId, field, fallback, origin);
  return typeof message === "string" ? message : message.render(t);
}

export type AntiTargetPreset = "default" | "all" | "none";

/** Resuelve una acción estable a IDs; nunca depende de la etiqueta traducida del botón. */
export function seleccionarAntiDianasPorAccion(
  action: AntiTargetPreset,
  defaultTargetIds: readonly string[],
  availableTargetIds: readonly string[],
): string[] {
  switch (action) {
    case "none": return [];
    case "default": return [...defaultTargetIds];
    case "all": return [...availableTargetIds];
  }
}

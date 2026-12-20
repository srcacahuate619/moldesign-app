// Casos que fallaron en Playwright sobre 2616ff92. Las cifras y comandos
// de cada fila se documentan en INVENTARIO-T04.md.
export type IncidenciaObservada = { motivo: string; hallazgos: string[] };

// Desde el lote 7 no queda ninguna combinación marcada: todo lo que falle es una regresión.
export const incidenciasRutas: Record<string, IncidenciaObservada> = {
};

export const incidenciasDialogos: Record<string, IncidenciaObservada> = {
};

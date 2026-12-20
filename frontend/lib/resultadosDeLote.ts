import { getEvaluationResult } from "./api";
import type { EvaluationResult } from "./types";

// En la cápsula, con ocho snapshots reales de 8T69, 4 peticiones activas
// completaron en una mediana de 97 ms (1: 131 ms; 2: 110 ms; 6: 100 ms).
const MAXIMO_EN_VUELO = 4;

type Lectura = { result: EvaluationResult; error?: never } | { result?: never; error: unknown };
type Oyente = (lectura: Lectura) => void;
type Tarea = {
  moleculeId: string;
  taskId: string;
  oyentes: Set<Oyente>;
  control?: AbortController;
  lectura?: Lectura;
};

export type ConsultarResultadoDeLote = (moleculeId: string, taskId: string, oyente: Oyente) => () => void;

/** Una cola por informe de evidencia. Las filas duplicadas leen el mismo snapshot. */
export function crearConsultaDeResultadosDeLote(): ConsultarResultadoDeLote {
  const tareas = new Map<string, Tarea>();
  const enEspera = new Set<Tarea>();
  let activas = 0;

  function entregar(tarea: Tarea, lectura: Lectura) {
    tarea.lectura = lectura;
    for (const oyente of tarea.oyentes) oyente(lectura);
    tarea.oyentes.clear();
  }

  function avanzar() {
    while (activas < MAXIMO_EN_VUELO) {
      const tarea = enEspera.values().next().value;
      if (!tarea) return;
      enEspera.delete(tarea);
      const control = new AbortController();
      tarea.control = control;
      activas += 1;
      void getEvaluationResult(tarea.moleculeId, tarea.taskId, control.signal)
        .then(result => entregar(tarea, { result }), error => entregar(tarea, { error }))
        .finally(() => {
          activas -= 1;
          avanzar();
        });
    }
  }

  return (moleculeId, taskId, oyente) => {
    const clave = JSON.stringify([moleculeId, taskId]);
    let tarea = tareas.get(clave);
    if (tarea?.lectura) {
      oyente(tarea.lectura);
      return () => {};
    }
    if (!tarea) {
      tarea = { moleculeId, taskId, oyentes: new Set() };
      tareas.set(clave, tarea);
      enEspera.add(tarea);
    }
    const suscrita = tarea;
    suscrita.oyentes.add(oyente);
    avanzar();
    return () => {
      suscrita.oyentes.delete(oyente);
      if (suscrita.lectura || suscrita.oyentes.size > 0) return;
      tareas.delete(clave);
      enEspera.delete(suscrita);
      suscrita.control?.abort();
    };
  };
}

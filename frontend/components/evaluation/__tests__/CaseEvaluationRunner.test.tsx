// =====================================================================
// Tests del runner — reanudar una corrida que sobrevivió al cierre
// =====================================================================
//
// EL ESCENARIO. El usuario lanza una evaluación y cierra la ventana. La tarea
// sigue viva en el backend. Al volver, este componente se monta con el
// `activeRun` que estaba en el manifiesto y tiene que: preguntar de inmediato,
// y seguir preguntando si la tarea no ha terminado. Sin eso, la corrida quedaba
// huérfana y el usuario no volvía a verla nunca.
//
// Y LA DISTINCIÓN QUE FALTABA: un fallo de conexión NO es un `FAILURE` del
// backend. Antes, cinco reintentos fallidos escribían `FAILURE`, que es una
// afirmación sobre el backend que nadie había comprobado.
//
// `ProEvaluation` se mockea: aquí se prueba el ciclo de vida de la corrida, no
// la interfaz de evaluación, y montarla de verdad arrastra Ketcher y Molstar.

import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { ActiveRun, CasePipelineConfig, CaseRun, PreflightSummary } from "../../../lib/cases/types";
import * as preflightLib from "../../../lib/preflight";

const getJobStatus = vi.fn();
const getEvaluationResult = vi.fn();
const getTargets = vi.fn<() => Promise<unknown[]>>(async () => []);
const submitEvaluation = vi.fn();
const validateSmiles = vi.fn();
const mensajeDelError = vi.fn((error: unknown) => String(error));
const MockApiError = vi.hoisted(() =>
  class MockApiError extends Error {
    readonly status: number;
    constructor(status: number, message = `HTTP ${status}`) {
      super(message);
      this.status = status;
    }
  },
);
const authState = vi.hoisted(() => ({
  isLoading: false,
  token: "token-prueba",
  user: { user_id: "usuario-prueba" },
  logout: vi.fn(),
}));

vi.mock("../../../lib/auth", () => ({
  useAuth: () => authState,
}));

vi.mock("../../../lib/api", () => ({
  ApiError: MockApiError,
  getJobStatus: (id: string) => getJobStatus(id),
  getEvaluationResult: (id: string, taskId?: string) => getEvaluationResult(id, taskId),
  getTargets: () => getTargets(),
  submitEvaluation: (...args: unknown[]) => submitEvaluation(...args),
  mensajeDelError: (error: unknown) => mensajeDelError(error),
  validateSmiles: (...args: unknown[]) => validateSmiles(...args),
  cancelEvaluation: vi.fn(),
  certifyMolecule: vi.fn(),
  downloadCertificate: vi.fn(),
  getComplexFile: vi.fn(),
  saveMolecule: vi.fn(),
}));

vi.mock("../../../lib/sounds", () => ({ playSound: vi.fn() }));

vi.mock("../../interfaces/pro/ProEvaluation", () => ({
  default: ({
    status,
    target,
    structuralSystem,
    resultRecovery,
    onRetryResultRecovery,
    handleSubmit,
    smiles,
    activeConformers,
    smilesDesdeChat,
    evaluacionDesdeChat,
    runProtocolSync,
    error,
    handleValidate,
  }: {
    status?: { status?: string; result?: { molecule_id?: string } | null } | null;
    target?: string;
    structuralSystem?: { sourceRunTaskId?: string };
    resultRecovery?: { state: string; message?: string; requiresLogin?: boolean } | null;
    onRetryResultRecovery?: () => void;
    smiles?: string;
    activeConformers?: number;
    smilesDesdeChat?: { smiles: string; onApplied: () => void };
    evaluacionDesdeChat?: { onInvoke: () => void; onResult: (result: { status: string; task_id?: string }) => void };
    error?: string | null;
    handleValidate?: () => Promise<void>;
    runProtocolSync?: {
      nonce: number;
      exhaustiveness?: number;
      numPoses?: number;
      protonationPh?: number;
      tautomerMode?: "canonico" | "entrada";
      peptideEngine?: "esmfold" | null;
      enableSelectivity?: boolean;
    };
    handleSubmit?: (
      gridCenter?: [number, number, number],
      gridSize?: [number, number, number],
      customHotspots?: string[],
      peptideDockingEngine?: "esmfold" | "esmfold-pro" | "esmfold-experimental" | "colabfold",
      pipelineConfig?: unknown,
    ) => void;
  }) => (
    <div
      data-testid="pro"
      data-smiles={smiles}
      data-conformers={String(activeConformers ?? 1)}
      data-target={target}
      data-structural-system={structuralSystem?.sourceRunTaskId}
      data-recovery={resultRecovery?.state ?? "none"}
      data-sync-protocol={runProtocolSync ? JSON.stringify(runProtocolSync) : ""}
    >
      {smilesDesdeChat && <button onClick={smilesDesdeChat.onApplied}>Confirmar SMILES visible</button>}
      {evaluacionDesdeChat && <button onClick={() => { evaluacionDesdeChat.onInvoke(); void handleSubmit?.(); }}>Ejecutar desde MolChat</button>}
      estado:{status?.status ?? "sin-estado"};resultado:{status?.result?.molecule_id ?? "sin-resultado"}
      <span data-testid="error">{error ?? ""}</span>
      <button onClick={() => void handleValidate?.()}>Validar SMILES</button>
      {resultRecovery?.message && <span>{resultRecovery.message}</span>}
      {resultRecovery?.state === "blocked" && (
        <button onClick={onRetryResultRecovery}>
          {resultRecovery.requiresLogin ? "Iniciar sesión" : "Reintentar recuperación"}
        </button>
      )}
      <button
        onClick={() =>
          handleSubmit?.(
            [99, 99, 99],
            [99, 99, 99],
            ["Z:ALA1"],
            undefined,
            { enabled_stages: ["validation"], stage_params: {}, docking_engine: "vina" },
          )
        }
      >
        Ejecutar prueba
      </button>
    </div>
  ),
}));

import CaseEvaluationRunner, { POLLING_STALL_TIMEOUT_MS } from "../CaseEvaluationRunner";
import { invalidarCatalogo } from "../../../lib/catalogoDeReceptores";

it("selecciona el receptor del catálogo usando la misma actualización del caso", async () => {
  getTargets.mockImplementationOnce(async () => [{ pdb_id: "7E2Y", name: "receptor", disponible: true, grid_center_x: 1, grid_center_y: 2, grid_center_z: 3 }] as never[]);
  const onInputsChange = vi.fn(), onVisible = vi.fn(), onError = vi.fn();
  render(<CaseEvaluationRunner caseId="caso-1" onInputsChange={onInputsChange}
    receptorDesdeChat={{ requestId: "r1", pdbId: "7E2Y", deadline: Date.now() + 5000, onVisible, onError }} />);
  await waitFor(() => expect(onVisible).toHaveBeenCalledWith(false));
  expect(screen.getByTestId("pro")).toHaveAttribute("data-target", "7E2Y");
  expect(onInputsChange).toHaveBeenCalledWith(expect.objectContaining({ receptor: expect.objectContaining({ pdbId: "7E2Y" }), grid: expect.objectContaining({ center: [1, 2, 3] }) }));
  expect(onError).not.toHaveBeenCalled();
  expect(submitEvaluation).not.toHaveBeenCalled();
});

it.each([
  [[], "receptor_not_found"],
  [[{ pdb_id: "7E2Y", name: "receptor", disponible: false }], "unavailable"],
  [[{ pdb_id: "7E2Y", name: "uno" }, { pdb_id: "7E2Y", name: "dos" }], "receptor_ambiguous"],
])("rechaza un catálogo sin selección válida: %s", async (items, status) => {
  getTargets.mockImplementationOnce(async () => items as never[]);
  const onInputsChange = vi.fn(), onVisible = vi.fn(), onError = vi.fn();
  render(<CaseEvaluationRunner caseId="caso-1" onInputsChange={onInputsChange}
    receptorDesdeChat={{ requestId: "r2", pdbId: "7E2Y", deadline: Date.now() + 5000, onVisible, onError }} />);
  await waitFor(() => expect(onError).toHaveBeenCalledWith(status));
  expect(onVisible).not.toHaveBeenCalled();
  expect(onInputsChange).not.toHaveBeenCalled();
});

it("impide cambiar el receptor de un sistema estructural fijado", async () => {
  getTargets.mockImplementationOnce(async () => [{ pdb_id: "7E2Y", name: "receptor", disponible: true }] as never[]);
  const onInputsChange = vi.fn(), onVisible = vi.fn(), onError = vi.fn();
  render(<CaseEvaluationRunner caseId="caso-1" onInputsChange={onInputsChange}
    structuralSystem={{ lockedAt: "2026-08-26T12:00:00.000Z", sourceRunTaskId: "ancla", inputFingerprint: "sha256:ancla", receptor: { pdbId: "1ABC", origin: "curado" }, grid: { center: [0, 0, 0], size: [20, 20, 20] }, customHotspots: [], dockingEngine: "vina", exhaustiveness: 8, numPoses: 9, conformers: 1 }}
    receptorDesdeChat={{ requestId: "r3", pdbId: "7E2Y", deadline: Date.now() + 5000, onVisible, onError }} />);
  await waitFor(() => expect(onError).toHaveBeenCalledWith("locked"));
  expect(onInputsChange).not.toHaveBeenCalled();
  expect(onVisible).not.toHaveBeenCalled();
});

it("aplica el SMILES recibido al campo y a los inputs del caso sin ejecutar una evaluación", async () => {
  const onInputsChange = vi.fn();
  const onApplied = vi.fn();
  render(<CaseEvaluationRunner caseId="caso-1" onInputsChange={onInputsChange}
    smilesDesdeChat={{ requestId: "r1", smiles: "CCO", deadline: Date.now() + 5000, onApplied }} />);
  await waitFor(() => expect(screen.getByTestId("pro")).toHaveAttribute("data-smiles", "CCO"));
  expect(onInputsChange).toHaveBeenCalledWith({ ligand: { inputSmiles: "CCO" } });
  expect(onApplied).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmar SMILES visible" }));
  expect(onApplied).toHaveBeenCalledTimes(1);
  expect(submitEvaluation).not.toHaveBeenCalled();
});

beforeEach(() => {
  // El catálogo se cachea entre montajes: cada prueba parte sin nada.
  invalidarCatalogo();
  authState.isLoading = false;
  authState.token = "token-prueba";
  authState.user = { user_id: "usuario-prueba" };
  authState.logout.mockClear();
  submitEvaluation.mockReset();
});

const RUN: ActiveRun = {
  taskId: "task-viva",
  executionState: "running",
  startedAt: "2026-08-23T12:00:00.000Z",
};

function statusOf(state: string, extra: Record<string, unknown> = {}) {
  return {
    task_id: "task-viva",
    status: state,
    progress: 50,
    result: null,
    error: null,
    started_at: RUN.startedAt,
    finished_at: null,
    ...extra,
  };
}

describe("reanudación al montar", () => {
  beforeEach(() => {
    getJobStatus.mockReset();
    getEvaluationResult.mockReset();
    getTargets.mockClear();
  });

  it("con una tarea VIVA, pregunta de inmediato y sigue con la corrida abierta", async () => {
    getJobStatus.mockResolvedValue(statusOf("STARTED"));
    const onActiveRunChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={RUN}
        onActiveRunChange={onActiveRunChange}
      />,
    );

    // Consulta inmediata: no espera al primer tick del polling.
    await waitFor(() => expect(getJobStatus).toHaveBeenCalledWith("task-viva"));
    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("STARTED"));

    // La corrida se mantiene abierta con su `taskId`.
    await waitFor(() =>
      expect(onActiveRunChange).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: "task-viva", executionState: "running" }),
      ),
    );
  });

  it("con una tarea ya TERMINADA, conserva el taskId y deja de bloquear", async () => {
    getJobStatus.mockResolvedValue(statusOf("SUCCESS", { result: { molecule_id: "mol-1" } }));
    const onActiveRunChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={RUN}
        onActiveRunChange={onActiveRunChange}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("SUCCESS"));
    await waitFor(() =>
      expect(onActiveRunChange).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: "task-viva", executionState: "completed" }),
      ),
    );
    expect(onActiveRunChange).not.toHaveBeenCalledWith(null);
    expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-1");
  });

  it("recupera una corrida terminal persistida con una sola lectura puntual", async () => {
    getJobStatus.mockResolvedValue(statusOf("SUCCESS", { result: { molecule_id: "mol-recuperada" } }));

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{ ...RUN, executionState: "completed" }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("mol-recuperada"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(getJobStatus).toHaveBeenCalledTimes(1);
  });

  it("espera a que la sesión desktop esté resuelta antes de recuperar", async () => {
    authState.isLoading = true;
    getJobStatus.mockResolvedValue(
      statusOf("SUCCESS", { result: { molecule_id: "mol-con-sesion" } }),
    );

    const props = {
      caseId: "caso-1",
      activeRun: { ...RUN, executionState: "completed" as const },
    };
    const { rerender } = render(<CaseEvaluationRunner {...props} />);

    expect(getJobStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId("pro")).not.toHaveTextContent("La evaluación terminó sin resultados");

    authState.isLoading = false;
    rerender(<CaseEvaluationRunner {...props} />);

    await waitFor(() => expect(getJobStatus).toHaveBeenCalledWith("task-viva"));
    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("mol-con-sesion"));
  });

  it("reabre el resultado durable sin depender del cache de tareas", async () => {
    getJobStatus.mockRejectedValue(new Error("job cache expired"));
    getEvaluationResult.mockResolvedValue({ molecule_id: "mol-durable" });
    const onActiveRunChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{
          ...RUN,
          executionState: "completed",
          moleculeId: "mol-durable",
        }}
        onActiveRunChange={onActiveRunChange}
      />,
    );

    await waitFor(() =>
      expect(getEvaluationResult).toHaveBeenCalledWith("mol-durable", "task-viva"),
    );
    expect(getJobStatus).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-durable"),
    );
    await waitFor(() =>
      expect(onActiveRunChange).toHaveBeenCalledWith(
        expect.objectContaining({ moleculeId: "mol-durable", executionState: "completed" }),
      ),
    );
  });

  it("un 403 de recuperación pide la cuenta correcta sin marcar la corrida como fallida", async () => {
    getJobStatus.mockRejectedValue(new MockApiError(403));
    getEvaluationResult.mockRejectedValue(new MockApiError(403));
    const onActiveRunChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{
          ...RUN,
          executionState: "completed",
          moleculeId: "mol-privada",
        }}
        onActiveRunChange={onActiveRunChange}
      />,
    );

    expect(await screen.findByText(/pertenece a otra sesión/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /iniciar sesión/i })).toBeInTheDocument();
    expect(
      onActiveRunChange.mock.calls.some(([run]) => run?.executionState === "failed"),
    ).toBe(false);
  });

  it("reintenta automáticamente al cambiar a la cuenta propietaria", async () => {
    getJobStatus
      .mockRejectedValueOnce(new MockApiError(403))
      .mockResolvedValueOnce(
        statusOf("SUCCESS", { result: { molecule_id: "mol-recuperada-cuenta" } }),
      );
    getEvaluationResult.mockRejectedValueOnce(new MockApiError(403));

    const props = {
      caseId: "caso-1",
      activeRun: {
        ...RUN,
        executionState: "completed" as const,
        moleculeId: "mol-recuperada-cuenta",
      },
    };
    const { rerender } = render(<CaseEvaluationRunner {...props} />);
    expect(await screen.findByText(/pertenece a otra sesión/i)).toBeInTheDocument();

    authState.user = { user_id: "usuario-propietario" };
    authState.token = "token-propietario";
    rerender(<CaseEvaluationRunner {...props} />);

    await waitFor(() => expect(getJobStatus).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("mol-recuperada-cuenta"),
    );
  });

  it("si la conexión falla, declara INTERRUMPIDO y NO inventa un fallo del backend", async () => {
    getJobStatus.mockRejectedValue(new Error("ECONNREFUSED"));
    const onActiveRunChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={RUN}
        onActiveRunChange={onActiveRunChange}
      />,
    );

    await waitFor(() => expect(getJobStatus).toHaveBeenCalled());
    // Aviso visible, con su reintento.
    expect(await screen.findByText(/No se sabe cómo terminó/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reintentar seguimiento/i })).toBeInTheDocument();

    await waitFor(() =>
      expect(onActiveRunChange).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: "task-viva", executionState: "interrupted" }),
      ),
    );
    // Y NUNCA se cierra con un `failed` que nadie ha comprobado.
    const cerrada = onActiveRunChange.mock.calls.some(([run]) => run === null);
    expect(cerrada).toBe(false);
    expect(screen.getByTestId("pro")).not.toHaveTextContent("FAILURE");
  });

  it("«Reintentar seguimiento» vuelve a preguntar y recupera la corrida", async () => {
    getJobStatus.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    render(<CaseEvaluationRunner caseId="caso-1" activeRun={RUN} />);

    const retry = await screen.findByRole("button", { name: /reintentar seguimiento/i });
    getJobStatus.mockResolvedValue(statusOf("SUCCESS"));
    retry.click();

    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("SUCCESS"));
    expect(screen.queryByText(/No se sabe cómo terminó/i)).not.toBeInTheDocument();
  });

  it("sin corrida persistida no pregunta nada al montar", async () => {
    render(<CaseEvaluationRunner caseId="caso-1" />);
    await waitFor(() => expect(getTargets).toHaveBeenCalled());
    expect(getJobStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId("pro")).toHaveTextContent("sin-estado");
  });

  it("un caso fijado vuelve a abrir el mismo receptor, no el catálogo por defecto", async () => {
    render(
      <CaseEvaluationRunner
        caseId="caso-sistema"
        inputs={{ receptor: { pdbId: "1ABC", origin: "curado" } }}
        structuralSystem={{
          lockedAt: "2026-08-26T12:00:00.000Z",
          sourceRunTaskId: "task-ancla",
          inputFingerprint: "sha256:ancla",
          receptor: { pdbId: "6HSK", chain: "A", origin: "curado" },
          grid: { center: [-15, 2, -14], size: [22, 22, 22] },
          customHotspots: [],
          dockingEngine: "vina",
          exhaustiveness: 8,
          numPoses: 9,
          conformers: 1,
        }}
      />,
    );

    await waitFor(() => expect(getTargets).toHaveBeenCalled());
    expect(screen.getByTestId("pro")).toHaveAttribute("data-target", "6HSK");
    expect(screen.getByTestId("pro")).toHaveAttribute("data-structural-system", "task-ancla");
  });

  it("una corrida INTERRUMPIDA en el manifiesto se reintenta al montar", async () => {
    getJobStatus.mockRejectedValue(new Error("sigue caído"));
    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{ ...RUN, executionState: "interrupted", lastError: "Se perdió la conexión." }}
      />,
    );
    // Interrumpido NO es terminal, así que al montar se vuelve a preguntar: es
    // la diferencia entre "no sabemos" y "se acabó".
    await waitFor(() => expect(getJobStatus).toHaveBeenCalledWith("task-viva"));
    // Y como sigue sin haber conexión, el aviso vuelve.
    expect(await screen.findByText(/No se sabe cómo terminó/i)).toBeInTheDocument();
  });
});

// =====================================================================
// Referencia al resultado publicable
// =====================================================================
//
// El workspace revela «Informe» sólo si este componente le pasa un
// `molecule_id` REAL. Es la pieza que evita las dos alternativas malas: copiar
// el payload científico dentro de `case.json` —una segunda verdad que
// envejece— o enseñar un informe que después no se puede abrir.

describe("referencia al resultado publicable", () => {
  beforeEach(() => {
    getJobStatus.mockReset();
    getEvaluationResult.mockReset();
    getTargets.mockClear();
  });

  it("publica el `molecule_id` cuando la corrida termina con resultado", async () => {
    getJobStatus.mockResolvedValue(
      statusOf("SUCCESS", { result: { molecule_id: "mol-publicable" } }),
    );
    const onReportableChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{ ...RUN, executionState: "completed" }}
        onReportableChange={onReportableChange}
      />,
    );

    await waitFor(() =>
      expect(onReportableChange).toHaveBeenCalledWith({
        taskId: "task-viva",
        moleculeId: "mol-publicable",
        certified: false,
      }),
    );
  });

  it("un SUCCESS sin resultado NO publica nada", async () => {
    // Pérdida silenciosa: el pipeline dijo que terminó pero no llegó el
    // resultado. Publicarlo revelaría un «Informe» que no se puede abrir.
    getJobStatus.mockResolvedValue(statusOf("SUCCESS", { result: null }));
    const onReportableChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{ ...RUN, executionState: "completed" }}
        onReportableChange={onReportableChange}
      />,
    );

    await waitFor(() => expect(getJobStatus).toHaveBeenCalled());
    expect(onReportableChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ moleculeId: expect.any(String) }),
    );
  });

  it("declara la recuperación cuando el caso guardaba una corrida completada", async () => {
    getJobStatus.mockResolvedValue(
      statusOf("SUCCESS", { result: { molecule_id: "mol-recuperada" } }),
    );
    const onReportRecoveryChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{ ...RUN, executionState: "completed" }}
        onReportRecoveryChange={onReportRecoveryChange}
      />,
    );

    await waitFor(() => expect(onReportRecoveryChange).toHaveBeenCalledWith("recovered"));
    expect(onReportRecoveryChange).toHaveBeenCalledWith("recovering");
  });

  it("un remontaje (StrictMode, keep-alive) no deja la recuperación colgada", async () => {
    // QA-023: la limpieza de desmontaje llamaba a `stopPolling`, que invalidaba
    // la lectura en vuelo; al remontar, la guarda de identidad impedía
    // reintentar y «Recuperando resultados guardados» no terminaba nunca.
    getJobStatus.mockResolvedValue(
      statusOf("SUCCESS", { result: { molecule_id: "mol-recuperada" } }),
    );
    const onReportRecoveryChange = vi.fn();

    render(
      <StrictMode>
        <CaseEvaluationRunner
          caseId="caso-1"
          activeRun={{ ...RUN, executionState: "completed" }}
          onReportRecoveryChange={onReportRecoveryChange}
        />
      </StrictMode>,
    );

    await waitFor(() => expect(onReportRecoveryChange).toHaveBeenCalledWith("recovered"));
  });

  it("si la tarea completada ya no se puede consultar, lo dice en vez de callarlo", async () => {
    getJobStatus.mockRejectedValue(new Error("404 task not found"));
    const onReportRecoveryChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{ ...RUN, executionState: "completed" }}
        onReportRecoveryChange={onReportRecoveryChange}
      />,
    );

    await waitFor(() => expect(onReportRecoveryChange).toHaveBeenCalledWith("unrecoverable"));
  });

  it("una corrida VIVA no anuncia recuperación de informe", async () => {
    // No se esperaba evidencia todavía: anunciar una recuperación fallida
    // sería inventar un problema que nadie tiene.
    getJobStatus.mockResolvedValue(statusOf("STARTED"));
    const onReportRecoveryChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={RUN}
        onReportRecoveryChange={onReportRecoveryChange}
      />,
    );

    await waitFor(() => expect(getJobStatus).toHaveBeenCalled());
    expect(onReportRecoveryChange).not.toHaveBeenCalled();
  });
});

describe("matriz de recuperación durable", () => {
  beforeEach(() => {
    getJobStatus.mockReset();
    getEvaluationResult.mockReset();
    getTargets.mockClear();
  });

  const completedRun: ActiveRun = {
    ...RUN,
    executionState: "completed",
    moleculeId: "mol-durable",
  };

  it("un 401 explica que la sesión caducó y conserva la corrida completada", async () => {
    getJobStatus.mockRejectedValue(new MockApiError(401));
    getEvaluationResult.mockRejectedValue(new MockApiError(401));
    const onActiveRunChange = vi.fn();

    render(<CaseEvaluationRunner caseId="caso-1" activeRun={completedRun} onActiveRunChange={onActiveRunChange} />);

    expect(await screen.findByText(/sesión caducó/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /iniciar sesión/i })).toBeInTheDocument();
    expect(onActiveRunChange.mock.calls.some(([run]) => run?.executionState === "failed")).toBe(false);
  });

  it("lee primero SQLite cuando el caso conserva un moleculeId durable", async () => {
    getEvaluationResult.mockResolvedValue({ molecule_id: "mol-durable", total_score: 81 });

    render(<CaseEvaluationRunner caseId="caso-1" activeRun={completedRun} />);

    await waitFor(() =>
      expect(getEvaluationResult).toHaveBeenCalledWith("mol-durable", "task-viva"),
    );
    expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-durable");
    expect(getJobStatus).not.toHaveBeenCalled();
  });

  it("si SQLite falla temporalmente, usa el estado de la tarea como respaldo", async () => {
    getEvaluationResult.mockRejectedValue(new Error("SQLite ocupado"));
    getJobStatus.mockResolvedValue(
      statusOf("SUCCESS", { result: { molecule_id: "mol-status" } }),
    );

    render(<CaseEvaluationRunner caseId="caso-1" activeRun={completedRun} />);

    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-status"));
    expect(getEvaluationResult).toHaveBeenCalledWith("mol-durable", "task-viva");
    expect(getJobStatus).toHaveBeenCalledWith("task-viva");
  });

  it("registrar la corrida recién completada no superpone el aviso de recuperación", async () => {
    getJobStatus.mockResolvedValue(
      statusOf("SUCCESS", { result: { molecule_id: "mol-actual" } }),
    );
    const { rerender } = render(
      <CaseEvaluationRunner caseId="caso-1" activeRun={RUN} />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-actual"),
    );

    rerender(
      <CaseEvaluationRunner
        caseId="caso-1"
        activeRun={{
          ...RUN,
          executionState: "completed",
          moleculeId: "mol-actual",
        }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("pro")).toHaveAttribute("data-recovery", "none"));
    expect(getJobStatus).toHaveBeenCalledTimes(1);
  });

  it("un arranque tardío del motor se recupera automáticamente sin intervención", async () => {
    getJobStatus.mockRejectedValueOnce(new TypeError("fetch failed"));
    getEvaluationResult
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce({ molecule_id: "mol-reintentada" });

    render(<CaseEvaluationRunner caseId="caso-1" activeRun={completedRun} />);

    expect(await screen.findByText(/reintentando automáticamente/i)).toBeInTheDocument();
    await waitFor(() => expect(getEvaluationResult).toHaveBeenCalledTimes(2), { timeout: 2_000 });
    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("mol-reintentada"));
    expect(getJobStatus).toHaveBeenCalledTimes(1);
  });

  it("un error no transitorio conserva el reintento manual sin relanzar la evaluación", async () => {
    getJobStatus.mockRejectedValueOnce(new MockApiError(422));
    getEvaluationResult
      .mockRejectedValueOnce(new MockApiError(422))
      .mockResolvedValueOnce({ molecule_id: "mol-reintentada-manual" });

    render(<CaseEvaluationRunner caseId="caso-1" activeRun={completedRun} />);

    const retry = await screen.findByRole("button", { name: /reintentar recuperación/i });
    retry.click();
    await waitFor(() => expect(getEvaluationResult).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("pro")).toHaveTextContent("mol-reintentada-manual"));
  });
});

// =====================================================================
// Contrato entre la comprobación previa y el submit
// =====================================================================

describe("contrato preflight-submit", () => {
  it.each([true, false])("confirma la tarea de MolChat solo tras registrar el resultado: %s", async (registered) => {
    const preflight: PreflightSummary = {
      fingerprint: `sha256:${"a".repeat(64)}`, inputDocument: "{}", generatedAt: "2026-09-01T12:00:00.000Z",
      schemaVersion: 1, executionRoute: "docking_vina", blockers: [], warnings: [], notEvaluated: [],
      receptorLabel: "1RKP", ligandLabel: "CCO", gridLabel: "caja",
      executionConfig: { gridCenter: [0, 0, 0], gridSize: [30, 30, 30], customHotspots: [],
        dockingEngine: "vina", exhaustiveness: 8, numPoses: 9, seed: 42, conformers: 1,
        pipelineConfig: { enabled_stages: ["validation", "docking"], docking_engine: "vina" } },
    };
    submitEvaluation.mockResolvedValue({ task_id: "task-123" });
    const onResult = vi.fn(), register = vi.fn().mockResolvedValue(registered);
    render(<CaseEvaluationRunner caseId="caso-1" inputs={{ receptor: { pdbId: "1RKP", origin: "curado" }, ligand: { inputSmiles: "CCO" } }}
      preflight={preflight} onRunRegistered={register}
      evaluacionDesdeChat={{ requestId: "run-1", deadline: Date.now() + 5000, onResult }} />);
    expect(onResult).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ejecutar desde MolChat" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith({ status: registered ? "started" : "started_unregistered", task_id: "task-123" }));
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task-123" }), expect.anything());
    expect(submitEvaluation).toHaveBeenCalledTimes(1);
  });

  it("no presenta un fallo de envío como tarea iniciada", async () => {
    const preflight: PreflightSummary = {
      fingerprint: `sha256:${"a".repeat(64)}`, inputDocument: "{}", generatedAt: "2026-09-01T12:00:00.000Z",
      schemaVersion: 1, executionRoute: "docking_vina", blockers: [], warnings: [], notEvaluated: [],
      receptorLabel: "1RKP", ligandLabel: "CCO", gridLabel: "caja",
      executionConfig: { gridCenter: [0, 0, 0], gridSize: [30, 30, 30], customHotspots: [],
        dockingEngine: "vina", exhaustiveness: 8, numPoses: 9, seed: 42, conformers: 1,
        pipelineConfig: { enabled_stages: ["validation", "docking"], docking_engine: "vina" } },
    };
    submitEvaluation.mockRejectedValue(new Error("desconectado"));
    const onResult = vi.fn();
    render(<CaseEvaluationRunner caseId="caso-1" inputs={{ receptor: { pdbId: "1RKP", origin: "curado" }, ligand: { inputSmiles: "CCO" } }}
      preflight={preflight} evaluacionDesdeChat={{ requestId: "run-2", deadline: Date.now() + 5000, onResult }} />);
    fireEvent.click(screen.getByRole("button", { name: "Ejecutar desde MolChat" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith({ status: "unknown" }));
  });
  it("reutiliza byte por byte la pipeline_config firmada y no agrega defaults", async () => {
    const signedPipelineConfig = {
      enabled_stages: ["validation", "properties", "conformer", "docking"],
      stage_params: {
        docking: { exhaustiveness: 8, num_poses: 9 },
        conformer: { conformers: 1 },
      },
      docking_engine: "vina",
      pro_workers: 4,
    } satisfies CasePipelineConfig;
    const preflight = {
      fingerprint: `sha256:${"a".repeat(64)}`,
      inputDocument: "{}",
      generatedAt: "2026-09-01T12:00:00.000Z",
      schemaVersion: 1,
      executionRoute: "docking_vina",
      blockers: [],
      warnings: [],
      notEvaluated: [],
      receptorLabel: "1RKP · cadena A",
      ligandLabel: "CCO",
      gridLabel: "(0, 0, 0) · (30, 30, 30) Å",
      executionConfig: {
        gridCenter: [0, 0, 0],
        gridSize: [30, 30, 30],
        customHotspots: ["A:PHE75"],
        dockingEngine: "vina",
        exhaustiveness: 8,
        numPoses: 9,
        seed: 42,
        conformers: 1,
        pipelineConfig: signedPipelineConfig,
      },
    } satisfies PreflightSummary;
    submitEvaluation.mockResolvedValue({ task_id: "task-sin-409" });
    const onActiveRunChange = vi.fn();

    render(
      <CaseEvaluationRunner
        caseId="caso-contrato"
        inputs={{
          receptor: { pdbId: "1RKP", chain: "A", origin: "curado" },
          ligand: { inputSmiles: "CCO" },
          grid: { center: [0, 0, 0], size: [30, 30, 30] },
          customHotspots: ["A:PHE75"],
          dockingEngine: "vina",
          exhaustiveness: 8,
          numPoses: 9,
          conformers: 1,
          pipelineConfig: signedPipelineConfig,
        }}
        preflight={preflight}
        onActiveRunChange={onActiveRunChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Ejecutar prueba" }));

    await waitFor(() => expect(submitEvaluation).toHaveBeenCalledTimes(1));
    const submittedPipelineConfig = submitEvaluation.mock.calls[0][7];
    expect(submittedPipelineConfig).toEqual(signedPipelineConfig);
    expect(submittedPipelineConfig).not.toHaveProperty("stage_params.docking.seed");
    expect(submitEvaluation.mock.calls[0][8]).toBe(preflight.fingerprint);
    await waitFor(() =>
      expect(onActiveRunChange).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "task-sin-409",
          inputFingerprint: preflight.fingerprint,
        }),
      ),
    );
  });
});

describe("inspección de una evaluación anterior en Evaluación (Opción B)", () => {
  const RUN_OLD: CaseRun = {
    taskId: "task-vieja-001",
    moleculeId: "mol-vieja",
    executionState: "completed",
    startedAt: "2026-10-01T10:00:00.000Z",
    ligandSmiles: "CC(=O)Oc1ccccc1C(=O)O",
    affinityKcal: -6.87,
  };
  const RUN_LATEST: CaseRun = {
    taskId: "task-reciente-002",
    moleculeId: "mol-reciente",
    executionState: "completed",
    startedAt: "2026-10-02T10:00:00.000Z",
    ligandSmiles: "CN1C=NC2=C1C(=O)N(C(=O)N2C)C",
    affinityKcal: -6.23,
  };

  it("carga la corrida histórica por su taskId, sincroniza su SMILES en Ketcher/inputs y no pisa activeRun", async () => {
    getEvaluationResult.mockImplementation(async (molId: string, tid?: string) => ({
      molecule_id: molId,
      task_id: tid,
      smiles: molId === "mol-vieja" ? RUN_OLD.ligandSmiles : RUN_LATEST.ligandSmiles,
      affinity_kcal: molId === "mol-vieja" ? -6.87 : -6.23,
    }));
    const onActiveRunChange = vi.fn();
    const onInputsChange = vi.fn();

    const { rerender } = render(
      <CaseEvaluationRunner
        caseId="caso-hist"
        activeRun={RUN_LATEST}
        inputs={{
          receptor: { pdbId: "8T69", origin: "curado" },
          ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
        }}
        onActiveRunChange={onActiveRunChange}
        onInputsChange={onInputsChange}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-reciente"),
    );
    onActiveRunChange.mockClear();
    onInputsChange.mockClear();

    // El usuario elige la corrida anterior desde el historial.
    rerender(
      <CaseEvaluationRunner
        caseId="caso-hist"
        activeRun={RUN_LATEST}
        selectedRun={RUN_OLD}
        inputs={{
          receptor: { pdbId: "8T69", origin: "curado" },
          ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
        }}
        onActiveRunChange={onActiveRunChange}
        onInputsChange={onInputsChange}
      />,
    );

    await waitFor(() =>
      expect(getEvaluationResult).toHaveBeenCalledWith("mol-vieja", "task-vieja-001"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-vieja"),
    );
    // Opción B: el editor 2D / SMILES adopta el ligando de la corrida histórica
    // SIN mutar `case.json` (no llama `onInputsChange` ni borra el `preflight` vigente).
    expect(screen.getByTestId("pro")).toHaveAttribute("data-smiles", RUN_OLD.ligandSmiles);
    expect(onInputsChange).not.toHaveBeenCalled();
    // Nunca se sobreescribe activeRun / runs[] mientras se inspecciona una corrida anterior.
    expect(onActiveRunChange).not.toHaveBeenCalled();

    // Al volver a la corrida más reciente se restauran resultado y SMILES sin tocar `inputs`.
    rerender(
      <CaseEvaluationRunner
        caseId="caso-hist"
        activeRun={RUN_LATEST}
        selectedRun={undefined}
        inputs={{
          receptor: { pdbId: "8T69", origin: "curado" },
          ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
        }}
        onActiveRunChange={onActiveRunChange}
        onInputsChange={onInputsChange}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-reciente"),
    );
    expect(screen.getByTestId("pro")).toHaveAttribute("data-smiles", RUN_LATEST.ligandSmiles);
    expect(onInputsChange).not.toHaveBeenCalled();
  });

  it("sincroniza el SMILES desde el resultado recuperado si la fila histórica (v6) no tenía ligandSmiles", async () => {
    const legacyOld: CaseRun = {
      taskId: "task-v6",
      moleculeId: "mol-v6",
      executionState: "completed",
      startedAt: "2026-09-01T10:00:00.000Z",
    };
    getEvaluationResult.mockImplementation(async (molId: string, tid?: string) => ({
      molecule_id: molId,
      task_id: tid,
      ligand_state: {
        smiles_entrada: molId === "mol-v6" ? "c1ccccc1O" : RUN_LATEST.ligandSmiles,
      },
    }));
    const onInputsChange = vi.fn();

    const { rerender } = render(
      <CaseEvaluationRunner
        caseId="caso-v6"
        activeRun={RUN_LATEST}
        inputs={{
          receptor: { pdbId: "8T69", origin: "curado" },
          ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
        }}
        onInputsChange={onInputsChange}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-reciente"),
    );

    rerender(
      <CaseEvaluationRunner
        caseId="caso-v6"
        activeRun={RUN_LATEST}
        selectedRun={legacyOld}
        inputs={{
          receptor: { pdbId: "8T69", origin: "curado" },
          ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
        }}
        onInputsChange={onInputsChange}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveAttribute("data-smiles", "c1ccccc1O"),
    );
    expect(onInputsChange).not.toHaveBeenCalled();
  });

  it("al lanzar una nueva evaluación mientras se mira una anterior recalcula preflight, bifurca y sale del modo histórico", async () => {
    getEvaluationResult.mockResolvedValue({
      molecule_id: "mol-vieja",
      task_id: RUN_OLD.taskId,
      smiles: RUN_OLD.ligandSmiles,
    });
    const freshPreflightSpy = vi.spyOn(preflightLib, "requestPreflight").mockResolvedValue({
      schema_version: 1,
      generated_at: "2026-10-03T12:00:00.000Z",
      input_fingerprint: `sha256:${"c".repeat(64)}`,
      input_document: "{}",
      execution_route: "docking_vina",
      technical_blockers: [],
      warnings: [],
      not_evaluated: [],
      receptor: { pdb_id: "8T69", chain: "A", origin: "curado" },
      ligand: { input_smiles: RUN_OLD.ligandSmiles!, canonical_smiles: RUN_OLD.ligandSmiles! },
      effective_config: {
        grid_center: [1, 2, 3],
        grid_size: [22, 22, 22],
        hotspots: [],
        docking_engine: "vina",
        exhaustiveness: 8,
        num_poses: 9,
        seed: 42,
        conformers: 1,
        pipeline_config: { enabled_stages: ["validation", "docking"], docking_engine: "vina" },
      },
    } as never);
    submitEvaluation.mockResolvedValue({ task_id: "task-bifurcada-003" });
    const onRunRegistered = vi.fn(async () => true);
    const onClearSelectedRun = vi.fn();
    const onInputsChange = vi.fn();
    const staleLatestPreflight: PreflightSummary = {
      fingerprint: `sha256:${"b".repeat(64)}`,
      inputDocument: "{}",
      generatedAt: "2026-10-02T12:00:00.000Z",
      schemaVersion: 1,
      executionRoute: "docking_vina",
      blockers: [],
      warnings: [],
      notEvaluated: [],
      receptorLabel: "8T69 · cadena A",
      ligandLabel: RUN_LATEST.ligandSmiles!,
      gridLabel: "caja",
      executionConfig: {
        gridCenter: [1, 2, 3],
        gridSize: [22, 22, 22],
        customHotspots: [],
        dockingEngine: "vina",
        exhaustiveness: 8,
        numPoses: 9,
        seed: 42,
        conformers: 1,
        pipelineConfig: { enabled_stages: ["validation", "docking"], docking_engine: "vina" },
      },
    };

    try {
      render(
        <CaseEvaluationRunner
          caseId="caso-branch"
          activeRun={RUN_LATEST}
          selectedRun={RUN_OLD}
          onClearSelectedRun={onClearSelectedRun}
          onRunRegistered={onRunRegistered}
          onInputsChange={onInputsChange}
          inputs={{
            receptor: { pdbId: "8T69", chain: "A", origin: "curado" },
            ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
          }}
          preflight={staleLatestPreflight}
        />,
      );
      await waitFor(() =>
        expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-vieja"),
      );

      fireEvent.click(screen.getByRole("button", { name: "Ejecutar prueba" }));

      await waitFor(() => expect(freshPreflightSpy).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(onRunRegistered).toHaveBeenCalledWith(
          expect.objectContaining({
            taskId: "task-bifurcada-003",
            inputFingerprint: `sha256:${"c".repeat(64)}`,
          }),
          expect.anything(),
        ),
      );
      expect(onClearSelectedRun).toHaveBeenCalled();
    } finally {
      freshPreflightSpy.mockRestore();
    }
  });

  it("sincroniza los parámetros registrados de la corrida histórica en UI sin invalidar preflight de case.json", async () => {
    const runConOtrosParametros: CaseRun = {
      ...RUN_OLD,
      protocol: { dockingEngine: "vina", exhaustiveness: 32, numPoses: 20, conformers: 15 },
    };
    getEvaluationResult.mockImplementation(async (molId: string, tid?: string) => ({
      molecule_id: molId,
      task_id: tid,
      selectivity_ran: molId === "mol-vieja",
      docking_protocol:
        molId === "mol-vieja"
          ? { engine: "vina", exhaustiveness: 32, num_poses: 20, conformers_requested: 15 }
          : { engine: "vina", exhaustiveness: 8, num_poses: 9, conformers_requested: 1 },
      ligand_state:
        molId === "mol-vieja"
          ? {
              smiles_entrada: RUN_OLD.ligandSmiles,
              protonacion: { ph_solicitado: 5.5, ph: 5.5 },
              tautomeria: { modo: "canonico" },
            }
          : {
              smiles_entrada: RUN_LATEST.ligandSmiles,
              protonacion: { ph_solicitado: 7.4, ph: 7.4 },
              tautomeria: { modo: "entrada" },
            },
    }));
    const onInputsChange = vi.fn();

    const { rerender } = render(
      <CaseEvaluationRunner
        caseId="caso-params"
        activeRun={RUN_LATEST}
        inputs={{
          receptor: { pdbId: "8T69", origin: "curado" },
          ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
          exhaustiveness: 8,
          numPoses: 9,
          conformers: 1,
        }}
        onInputsChange={onInputsChange}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-reciente"),
    );
    onInputsChange.mockClear();

    rerender(
      <CaseEvaluationRunner
        caseId="caso-params"
        activeRun={RUN_LATEST}
        selectedRun={runConOtrosParametros}
        inputs={{
          receptor: { pdbId: "8T69", origin: "curado" },
          ligand: { inputSmiles: RUN_LATEST.ligandSmiles! },
          exhaustiveness: 8,
          numPoses: 9,
          conformers: 1,
        }}
        onInputsChange={onInputsChange}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("pro")).toHaveTextContent("resultado:mol-vieja"),
    );
    expect(onInputsChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("pro")).toHaveAttribute("data-conformers", "15");
    const synced = JSON.parse(screen.getByTestId("pro").getAttribute("data-sync-protocol") || "{}");
    expect(synced).toMatchObject({
      exhaustiveness: 32,
      numPoses: 20,
      protonationPh: 5.5,
      tautomerMode: "canonico",
      enableSelectivity: true,
    });
  });
});

it("recupera el SMILES dañado desde la corrida: lo guarda, repite la comprobación previa y no evalúa", async () => {
  const molfile = "\n  -INDIGO-\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n";
  const huella = `sha256:${"d".repeat(64)}`;
  getJobStatus.mockResolvedValue(statusOf("SUCCESS"));
  const espia = vi.spyOn(preflightLib, "requestPreflight").mockResolvedValue({
    schema_version: 1, generated_at: "2026-12-30T08:00:00Z", input_fingerprint: huella, input_document: "{}",
    execution_route: "docking_vina", technical_blockers: [], warnings: [], not_evaluated: [],
    receptor: { pdb_id: "7E2Y", chain: "R", origin: "curado" }, ligand: { input_smiles: "CCO", canonical_smiles: "CCO" },
    effective_config: { grid_center: [1, 2, 3], grid_size: [22, 22, 22], hotspots: [], docking_engine: "vina",
      exhaustiveness: 8, num_poses: 9, seed: 42, conformers: 1 },
  } as never);
  const corrida: CaseRun = { taskId: "t-1", executionState: "completed", startedAt: "2026-12-25T11:20:45Z",
    ligandSmiles: "CCO", inputFingerprint: huella };
  const onInputsChange = vi.fn(), onPreflightChange = vi.fn();
  try {
    render(<CaseEvaluationRunner caseId="caso-roto" activeRun={corrida} caseRuns={[corrida]} onInputsChange={onInputsChange}
      onPreflightChange={onPreflightChange}
      inputs={{ receptor: { pdbId: "7E2Y", origin: "curado" }, ligand: { inputSmiles: molfile, name: "etanol" } }} />);
    expect(onInputsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Recuperar SMILES" }));
    expect(onInputsChange).toHaveBeenNthCalledWith(1, { ligand: { inputSmiles: "CCO", name: "etanol" } });
    expect(screen.getByTestId("pro")).toHaveAttribute("data-smiles", "CCO");
    await waitFor(() => expect(onPreflightChange).toHaveBeenCalledWith(
      expect.objectContaining({ fingerprint: huella }), expect.anything()));
    expect(espia).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ smiles: "CCO", targetPdbId: "7E2Y" }), expect.anything());
    expect(submitEvaluation).not.toHaveBeenCalled();
  } finally {
    espia.mockRestore();
  }
});

describe("errores sin texto y tope de estancamiento del sondeo", () => {
  const PREFLIGHT: PreflightSummary = {
    fingerprint: `sha256:${"a".repeat(64)}`, inputDocument: "{}", generatedAt: "2026-09-01T12:00:00.000Z",
    schemaVersion: 1, executionRoute: "docking_vina", blockers: [], warnings: [], notEvaluated: [],
    receptorLabel: "1RKP", ligandLabel: "CCO", gridLabel: "caja",
    executionConfig: { gridCenter: [0, 0, 0], gridSize: [30, 30, 30], customHotspots: [],
      dockingEngine: "vina", exhaustiveness: 8, numPoses: 9, seed: 42, conformers: 1,
      pipelineConfig: { enabled_stages: ["validation", "docking"], docking_engine: "vina" } },
  };

  it("si mensajeDelError devuelve vacío, el submit usa el respaldo traducido", async () => {
    submitEvaluation.mockRejectedValueOnce(new Error("vacío"));
    mensajeDelError.mockReturnValueOnce("");
    render(
      <CaseEvaluationRunner
        caseId="caso-error-submit"
        inputs={{ receptor: { pdbId: "1RKP", origin: "curado" }, ligand: { inputSmiles: "CCO" } }}
        preflight={PREFLIGHT}
        evaluacionDesdeChat={{ requestId: "run-error", deadline: Date.now() + 5000, onResult: vi.fn() }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ejecutar desde MolChat" }));
    await waitFor(() => expect(screen.getByTestId("error")).toHaveTextContent("No se pudo enviar la evaluación."));
  });

  it("si mensajeDelError devuelve vacío, validar SMILES usa el respaldo traducido", async () => {
    validateSmiles.mockRejectedValueOnce(new Error("vacío"));
    mensajeDelError.mockReturnValueOnce("");
    render(<CaseEvaluationRunner caseId="caso-error-validate" />);
    fireEvent.click(await screen.findByRole("button", { name: "Validar SMILES" }));
    await waitFor(() => expect(screen.getByTestId("error")).toHaveTextContent("No se pudo validar el SMILES."));
  });

  it("detiene el sondeo tras diez minutos sin cambios y permite reconsultar", async () => {
    getJobStatus.mockReset();
    getEvaluationResult.mockReset();
    getTargets.mockReset();
    getTargets.mockResolvedValue([]);
    getJobStatus.mockResolvedValue(statusOf("STARTED", { progress: 10, current_stage: "docking" }));
    vi.useFakeTimers();
    try {
      render(<CaseEvaluationRunner caseId="caso-estancado" activeRun={RUN} />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getJobStatus).toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(POLLING_STALL_TIMEOUT_MS + 3000);
      });
      expect(screen.getByText(/No se sabe cómo terminó/i)).toBeInTheDocument();
      const llamadas = getJobStatus.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(getJobStatus.mock.calls.length).toBe(llamadas);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("invalida y refresca la caché del catálogo si receptorDesdeChat pide un receptor recién importado", async () => {
  getTargets
    .mockResolvedValueOnce([
      { pdb_id: "8T69", name: "VMAT2", disponible: true, seccion_catalogo: "verificado" },
    ])
    .mockResolvedValueOnce([
      { pdb_id: "8T69", name: "VMAT2", disponible: true, seccion_catalogo: "verificado" },
      { pdb_id: "USR_FBC2B4", name: "HMGCR (3CCZ)", disponible: true, seccion_catalogo: "propio" },
    ]);
  const onVisible = vi.fn();
  const onError = vi.fn();
  render(
    <CaseEvaluationRunner
      caseId="caso-importado"
      receptorDesdeChat={{
        requestId: "req-usr-import",
        pdbId: "USR_FBC2B4",
        deadline: Date.now() + 10_000,
        onVisible,
        onError,
      }}
    />,
  );
  await waitFor(() => expect(onVisible).toHaveBeenCalledWith(false));
  expect(onError).not.toHaveBeenCalled();
  expect(getTargets).toHaveBeenCalledTimes(2);
});

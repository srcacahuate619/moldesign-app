// =====================================================================
// Tests del Case Workspace — evaluation-first, detalles y revelado del informe
// =====================================================================
//
// Estos tests cubren los criterios de aceptación que no se pueden comprobar
// leyendo el código: que crear un caso lleva a la EVALUACIÓN y no a un
// cuestionario, que la botonera de siete secciones ya no existe, que «Informe»
// sólo aparece cuando hay un resultado recuperable, que dos casos NO comparten
// estado visible y que una corrida activa impide cambiar de caso.
//
// `CaseEvaluationRunner` se mockea. No es pereza: montarlo de verdad arrastra
// Ketcher, Molstar y el polling, y este archivo prueba el WORKSPACE, no la
// evaluación. El mock conserva lo único que importa aquí — que recibe un
// `caseId`, que se remonta al cambiar de caso, y que puede declarar trabajo
// vivo, un resultado publicable o una recuperación fallida.

import { useEffect } from "react";
import { openNativeJobDestination } from "../../../lib/nativeJobNotifications";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { CaseProvider } from "../../../context/CaseContext";
import { CaseWorkspace } from "../CaseWorkspace";
import { createBrowserCaseRepository } from "../../../lib/cases/browserCaseRepository";
import { CASE_KEY_PREFIX, CASES_INDEX_KEY } from "../../../lib/cases/browserCaseRepository";
import { CaseError, type ReportableResult, type ReportRecoveryState } from "../../../lib/cases/types";
import { casos } from "../../../context/traducciones/casos";
import { describePendingDetails } from "../caseContextLabels";
import { olvidarPeticionesDeEvaluacion, pedirEvaluacion } from "../../../lib/peticionDeEvaluacion";
import { registerEditorReader } from "../../../lib/editorSnapshot";

const translateEnglish = (key: string, values: Record<string, string | number> = {}) => {
  let text = casos.en[key] ?? key;
  for (const [name, value] of Object.entries(values)) {
    text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
};

describe("localización del recuento de detalles pendientes", () => {
  it("traduce cero, singular y plural sin cambiar el fallback español", () => {
    const allAnswered = {
      question: "q",
      decision: "d",
      systemRationale: "s",
      controls: "c",
      assumptions: "a",
      uncertainties: "u",
      notes: "n",
    };

    expect(describePendingDetails(allAnswered)).toBe("Sin detalles pendientes");
    expect(describePendingDetails(allAnswered, translateEnglish)).toBe("No pending details");
    expect(describePendingDetails({ ...allAnswered, question: "" }, translateEnglish)).toBe("1 pending detail");
    expect(describePendingDetails({}, translateEnglish)).toBe("7 pending details");
  });
});

// ── Mock del runner ──────────────────────────────────────────────────
// Guarda cada montaje para poder afirmar que hubo remonte (aislamiento).
const mounts: string[] = [];
let declareLiveWork: ((patch: { evaluation?: boolean; analysis?: boolean; taskId?: string | null }) => void) | null = null;
let declareReportable: ((result: ReportableResult | null) => void) | null = null;
let declareRecovery: ((state: ReportRecoveryState) => void) | null = null;

vi.mock("../../evaluation/CaseEvaluationRunner", () => ({
  default: function MockCaseEvaluationRunner({
    caseId,
    selectedRun,
    onOpenRunHistory,
    onLiveWorkChange,
    onReportableChange,
    onReportRecoveryChange,
    peticion,
    smilesDesdeChat,
    receptorDesdeChat,
    onInputsChange,
    evaluacionDesdeChat,
  }: {
    caseId: string;
    selectedRun?: { taskId: string };
    onOpenRunHistory?: (opener: HTMLButtonElement) => void;
    peticion?: { smiles: string; tautomero: string };
    smilesDesdeChat?: { smiles: string; onApplied: () => void };
    receptorDesdeChat?: { pdbId: string; onVisible: (already: boolean) => void };
    onInputsChange?: (patch: { receptor: { pdbId: string; origin: "curado" } }) => void;
    evaluacionDesdeChat?: { onResult: (result: { status: string; task_id?: string }) => void };
    onLiveWorkChange?: (patch: { evaluation?: boolean; analysis?: boolean; taskId?: string | null }) => void;
    onReportableChange?: (result: ReportableResult | null) => void;
    onReportRecoveryChange?: (state: ReportRecoveryState) => void;
  }) {
    // Se cuenta el MONTAJE, no el render: el criterio es que el runner pesado
    // no se vuelva a montar al ir y volver del informe.
    useEffect(() => {
      mounts.push(caseId);
    }, [caseId]);
    declareLiveWork = onLiveWorkChange ?? null;
    declareReportable = onReportableChange ?? null;
    declareRecovery = onReportRecoveryChange ?? null;
    return <div data-testid="runner" data-selected-run={selectedRun?.taskId ?? ""} data-peticion={peticion ? `${peticion.tautomero} ${peticion.smiles}` : ""}>runner:{caseId}
      {onOpenRunHistory && <button type="button" data-testid="mock-open-history" onClick={(e) => onOpenRunHistory(e.currentTarget)}>Historial mock</button>}
      {smilesDesdeChat && <button onClick={smilesDesdeChat.onApplied}>Confirmar campo {smilesDesdeChat.smiles}</button>}
      {receptorDesdeChat && <button onClick={() => { onInputsChange?.({ receptor: { pdbId: receptorDesdeChat.pdbId, origin: "curado" } }); receptorDesdeChat.onVisible(false); }}>Confirmar receptor</button>}
      {evaluacionDesdeChat && <button onClick={() => evaluacionDesdeChat.onResult({ status: "started", task_id: "task-123" })}>Confirmar evaluación</button>}
    </div>;
  },
}));

// El visor del dossier pide el documento al backend con la proyección del
// caso. Aquí sólo interesa que la vista de informe lo MONTE con el caso y el
// `molecule_id` correctos; el visor tiene sus propios fallos declarados y se
// prueban en `CaseDossierViewer.test.tsx`, no por segunda vez desde aquí.
vi.mock("../CaseDossierViewer", () => ({
  CaseDossierViewer: ({
    caseRecord,
    reportable,
  }: {
    caseRecord: { id: string };
    reportable: { moleculeId: string };
  }) => (
    <div data-testid="case-dossier" data-case={caseRecord.id}>
      dossier:{reportable.moleculeId}
    </div>
  ),
}));

function renderWorkspace() {
    const repository = createBrowserCaseRepository("test-owner");
  const result = render(
    <CaseProvider repository={repository} ownerUserId="test-owner">
      <CaseWorkspace />
    </CaseProvider>,
  );
  return { ...result, repository };
}

/**
 * Crea un caso a traves de la UI, como lo haria una persona.
 *
 * Usa `fireEvent`, que es la convencion del repo (`LauncherScreen.test.tsx`,
 * `LoginForm.test.tsx`). No se anade `@testing-library/user-event` solo para
 * esto: seria una dependencia nueva por comodidad de un archivo.
 */
async function createCaseViaUi(name: string) {
  // Sin casos, el único botón es «Crear un caso» de la pantalla central; con casos, también «Nuevo caso».
  fireEvent.click(screen.getAllByRole("button", { name: /nuevo caso|crear un caso/i })[0]);
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/nombre/i), { target: { value: name } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Crear un caso" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}

/** Abre el Dossier del caso tras una corrida reportable y devuelve su panel lateral de contexto. */
async function openDossierReview() {
  act(() => declareReportable?.(REPORTABLE));
  fireEvent.click(await screen.findByRole("button", { name: "Dossier del caso" }));
  await screen.findByTestId("case-dossier");
  return screen.getByRole("complementary", { name: "Disposición científica y contexto" });
}

const REPORTABLE: ReportableResult = {
  taskId: "task-abcdef123456",
  moleculeId: "mol-0001",
  certified: false,
};

describe("Case Workspace", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mounts.length = 0;
    declareLiveWork = null;
    declareReportable = null;
    declareRecovery = null;
    olvidarPeticionesDeEvaluacion();
  });

  it("lee solo el editor del caso indicado y valida la revisión", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("destino");
    const id = (await repository.listCases())[0].id;
    const snapshot = vi.fn().mockResolvedValue({ status: "ok", molfile: "dibujo", revision: "1:2" });
    const unregister = registerEditorReader(id, { snapshot, check: (revision) => revision === "1:2" });
    const result = vi.fn();
    const detail = { caseName: "destino", operation: "snapshot", revision: "-", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond: result };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-read-editor", { detail })); });
    await waitFor(() => expect(result).toHaveBeenCalledWith({ status: "ok", molfile: "dibujo", revision: "1:2" }));
    const check = { ...detail, operation: "check", revision: "1:3", handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-read-editor", { detail: check })); });
    await waitFor(() => expect(check.respond).toHaveBeenCalledWith({ status: "changed" }));
    expect(snapshot).toHaveBeenCalledTimes(1);
    unregister();
  });

  it("abre el caso solicitado y espera la confirmación del campo antes de responder", async () => {
    renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("destino");
    const respond = vi.fn();
    const detail = { caseName: "destino", smiles: "CCO", requestId: "r1", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-load-smiles", { detail })); });
    expect(detail.handled).toBe(true);
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar campo CCO" }));
    await waitFor(() => expect(respond).toHaveBeenCalledWith("applied"));
  });

  it("envía la evaluación al caso indicado y espera el resultado del runner", async () => {
    renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("destino");
    const detail = { caseName: "destino", requestId: "r1", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-evaluate-case", { detail })); });
    expect(detail.respond).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar evaluación" }));
    expect(detail.respond).toHaveBeenCalledWith({ status: "started", task_id: "task-123" });
  });

  it("no evalúa casos inexistentes ni ajenos", async () => {
    renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    const detail = { caseName: "ausente", requestId: "r2", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-evaluate-case", { detail })); });
    await waitFor(() => expect(detail.respond).toHaveBeenCalledWith({ status: "case_not_found" }));
    const other = { ...detail, owner: "otro", handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-evaluate-case", { detail: other })); });
    expect(other.respond).toHaveBeenCalledWith({ status: "failed" });
  });

  it("asigna el receptor al caso indicado y confirma después de guardar", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("destino");
    const id = (await repository.listCases())[0].id;
    const respond = vi.fn();
    const detail = { caseName: "destino", pdbId: "7E2Y", requestId: "r1", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-assign-receptor", { detail })); });
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar receptor" }));
    await waitFor(() => expect(respond).toHaveBeenCalledWith("applied"));
    expect((await repository.readCase(id)).inputs?.receptor?.pdbId).toBe("7E2Y");
  });

  it("rechaza la asignación a casos inexistentes y cuentas ajenas", async () => {
    renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    const detail = { caseName: "ausente", pdbId: "7E2Y", requestId: "r2", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-assign-receptor", { detail })); });
    await waitFor(() => expect(detail.respond).toHaveBeenCalledWith("case_not_found"));
    const other = { ...detail, owner: "otro", handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-assign-receptor", { detail: other })); });
    expect(other.respond).toHaveBeenCalledWith("failed");
  });

  it("no confirma éxito si falla el guardado del receptor", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("destino");
    vi.spyOn(repository, "updateCase").mockRejectedValue(new Error("disco no disponible"));
    const detail = { caseName: "destino", pdbId: "7E2Y", requestId: "r3", owner: "test-owner", deadline: Date.now() + 10000, handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-assign-receptor", { detail })); });
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar receptor" }));
    await waitFor(() => expect(detail.respond).toHaveBeenCalledWith("save_failed"), { timeout: 8000 });
    expect(detail.respond).not.toHaveBeenCalledWith("applied");
  });

  it("contesta si el caso puede recibir otra molécula sin cambiar nada", async () => {
    renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("destino");
    const pregunta = (caseName: string, owner = "test-owner") => {
      const detail = { caseName, owner, handled: false, respond: vi.fn() };
      window.dispatchEvent(new CustomEvent("molchat-case-status", { detail }));
      return detail;
    };
    let libre!: ReturnType<typeof pregunta>;
    await act(async () => { libre = pregunta("destino"); });
    await waitFor(() => expect(libre.respond).toHaveBeenCalledWith({ status: "idle" }));
    // Mientras el chat está cargando una molécula, el caso no puede recibir otra.
    const carga = { caseName: "destino", smiles: "CCO", requestId: "r9", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-load-smiles", { detail: carga })); });
    let ocupado!: ReturnType<typeof pregunta>;
    await act(async () => { ocupado = pregunta("destino"); });
    await waitFor(() => expect(ocupado.respond).toHaveBeenCalledWith({ status: "busy" }));
    let ausente!: ReturnType<typeof pregunta>;
    await act(async () => { ausente = pregunta("ausente"); });
    await waitFor(() => expect(ausente.respond).toHaveBeenCalledWith({ status: "not_found" }));
    let ajeno!: ReturnType<typeof pregunta>;
    await act(async () => { ajeno = pregunta("destino", "otro"); });
    expect(ajeno.respond).toHaveBeenCalledWith({ status: "failed" });
    expect(carga.respond).not.toHaveBeenCalled(); // preguntar no tocó la carga en curso
  });

  it("no aplica SMILES a un caso inexistente o de otra cuenta", async () => {
    renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    const respond = vi.fn();
    const detail = { caseName: "inexistente", smiles: "CCO", requestId: "r2", owner: "test-owner", deadline: Date.now() + 5000, handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-load-smiles", { detail })); });
    await waitFor(() => expect(respond).toHaveBeenCalledWith("not_found"));
    const other = { ...detail, owner: "otro", requestId: "r3", handled: false, respond: vi.fn() };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-load-smiles", { detail: other })); });
    expect(other.respond).toHaveBeenCalledWith("failed");
    expect(screen.queryByRole("button", { name: /Confirmar campo/ })).not.toBeInTheDocument();
  });

  it("crea un caso solicitado por MolChat y lo refleja en el repositorio", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    const respond = vi.fn();
    const detail = { name: "holamundo", owner: "test-owner", handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-create-case", { detail })); });
    await waitFor(() => expect(respond).toHaveBeenCalledWith("created"));
    expect(detail.handled).toBe(true);
    expect((await repository.listCases()).some((c) => c.name === "holamundo")).toBe(true);
    expect(await screen.findByRole("heading", { name: "holamundo" })).toBeInTheDocument();
  });

  it("rechaza nombres ya existentes sin duplicar ni cambiar el caso", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("Caso existente");
    const before = await repository.listCases();
    const respond = vi.fn();
    const detail = { name: "caso EXISTENTE", owner: "test-owner", handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-create-case", { detail })); });
    await waitFor(() => expect(respond).toHaveBeenCalledWith("exists"));
    expect((await repository.listCases()).map((c) => c.id)).toEqual(before.map((c) => c.id));
  });

  it("rechaza una solicitud de otra cuenta sin crear ningún caso", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    const respond = vi.fn();
    const detail = { name: "otro", owner: "otra-cuenta", handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-create-case", { detail })); });
    expect(respond).toHaveBeenCalledWith("failed");
    expect(await repository.listCases()).toHaveLength(0);
  });

  it("informa la colisión detectada por el repositorio", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    vi.spyOn(repository, "createCase").mockRejectedValueOnce(new CaseError("ALREADY_EXISTS", "existe"));
    const respond = vi.fn();
    const detail = { name: "colisión", owner: "test-owner", handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-create-case", { detail })); });
    await waitFor(() => expect(respond).toHaveBeenCalledWith("exists"));
    expect(await repository.listCases()).toHaveLength(0);
  });

  it("declara resultado incierto si falla la escritura y evita afirmar éxito", async () => {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    vi.spyOn(repository, "createCase").mockRejectedValueOnce(new Error("escritura interrumpida"));
    const respond = vi.fn();
    const detail = { name: "interrumpido", owner: "test-owner", handled: false, respond };
    await act(async () => { window.dispatchEvent(new CustomEvent("molchat-create-case", { detail })); });
    await waitFor(() => expect(respond).toHaveBeenCalledWith("unknown"));
    expect(respond).not.toHaveBeenCalledWith("created");
  });

  describe("estado vacío", () => {
    it("muestra el onboarding sobrio con las dos acciones", async () => {
      renderWorkspace();
      expect(await screen.findByText("Crea un caso de estudio")).toBeInTheDocument();
      expect(
        screen.getByText(/Reúne una proteína, una hipótesis de sitio/i),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Crear un caso" })).toBeEnabled();
      expect(screen.getByRole("button", { name: /abrir carpeta existente/i })).toBeDisabled();
    });

    it("explica por qué «Abrir carpeta» está deshabilitado en web", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      const button = screen.getByRole("button", { name: /abrir carpeta existente/i });
      const describedBy = button.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy as string)?.textContent).toMatch(
        /aplicación de escritorio/i,
      );
    });

    it("no muestra ninguna ruta falsa: dice dónde guarda de verdad", async () => {
      renderWorkspace();
      expect(await screen.findByText("Guardado en este navegador")).toBeInTheDocument();
      // Nada que parezca una ruta de disco.
      expect(screen.queryByText(/^[A-Z]:\\/)).not.toBeInTheDocument();
      expect(screen.queryByText(/^\/home\//)).not.toBeInTheDocument();
    });

    it("la evaluación NO aparece sin un caso activo", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      expect(screen.queryByTestId("runner")).not.toBeInTheDocument();
    });
  });

  describe("crear y abrir", () => {
    it("crear un caso abre la EVALUACIÓN, no un cuestionario", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");

      await createCaseViaUi("Serie de prueba");

      expect(await screen.findByRole("heading", { name: "Serie de prueba" })).toBeInTheDocument();
      // El destino es la evaluación real, montada de inmediato.
      expect(await screen.findByTestId("runner")).toBeInTheDocument();
      // Y NO el panel de contexto: las preguntas dejaron de ser el peaje de
      // entrada. Siguen existiendo, pero detrás de «Detalles del caso».
      expect(screen.queryByRole("heading", { name: "Contexto" })).not.toBeInTheDocument();
      // Estado inicial visible en la cabecera.
      expect(screen.getByText("Borrador")).toBeInTheDocument();
      // Y aparece en la barra lateral.
      const nav = screen.getByRole("navigation", { name: "Casos" });
      expect(within(nav).getByText("Serie de prueba")).toBeInTheDocument();
    });

    it("el destino guardado es `evaluation`", async () => {
      const { repository } = renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Persistente");

      const [entry] = await repository.listCases();
      const record = await repository.readCase(entry.id);
      expect(record.activeView).toBe("evaluation");
    });

    it("persiste tras recargar (repositorio nuevo sobre el mismo almacenamiento)", async () => {
      const first = renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Sobrevive");
      first.unmount();

      renderWorkspace();
      const nav = await screen.findByRole("navigation", { name: "Casos" });
      expect(await within(nav).findByText("Sobrevive")).toBeInTheDocument();
    });

    it("el diálogo no deja crear sin nombre", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      fireEvent.click(screen.getByRole("button", { name: "Crear un caso" }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("button", { name: "Crear un caso" })).toBeDisabled();
    });
  });

  describe("compatibilidad con casos guardados por el build anterior", () => {
    /**
     * Escribe a mano un manifiesto v1 en el almacenamiento del navegador, con
     * una `activeSection` de las que ya no existen.
     */
    function seedLegacyCase(id: string, activeSection: string) {
      const now = "2026-08-01T10:00:00.000Z";
      window.localStorage.setItem(
        `${CASE_KEY_PREFIX}test-owner:${id}`,
        JSON.stringify({
          schemaVersion: 1,
          ownerUserId: "test-owner",
          id,
          name: "Caso heredado",
          createdAt: now,
          updatedAt: now,
          lastOpenedAt: now,
          status: "draft",
          storage: { mode: "browser", label: "Guardado en este navegador" },
          activeSection,
          context: { studyKind: "explore-hypothesis" },
          archived: false,
        }),
      );
      window.localStorage.setItem(
        `${CASES_INDEX_KEY}:test-owner`,
        JSON.stringify([
          {
            id,
            name: "Caso heredado",
            status: "draft",
            updatedAt: now,
            lastOpenedAt: now,
            archived: false,
            storageMode: "browser",
          },
        ]),
      );
    }

    it.each(["context", "system", "site", "ligands", "evidence", "report"])(
      "un caso v1 en «%s» abre en Evaluación en vez de desaparecer",
      async (section) => {
        seedLegacyCase(`legacy-${section}`, section);
        renderWorkspace();

        const nav = await screen.findByRole("navigation", { name: "Casos" });
        // La fila EXISTE: un valor histórico no puede hacer desaparecer el caso.
        const row = await within(nav).findByText("Caso heredado");
        fireEvent.click(row);

        expect(await screen.findByRole("heading", { name: "Caso heredado" })).toBeInTheDocument();
        // Y aterriza en la evaluación, no en una pantalla vacía.
        expect(await screen.findByTestId("runner")).toBeInTheDocument();
      },
    );
  });

  describe("preguntas del caso", () => {
    it("no aparecen en Evaluación y viven exclusivamente en el dossier", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Sin preguntas en evaluacion");
      await screen.findByTestId("runner");

      // Antes de tener corrida: Evaluación no muestra el bloque de preguntas del caso.
      expect(screen.queryByText("Preguntas del caso")).not.toBeInTheDocument();

      // Con corrida completada, tampoco aparecen en Evaluación.
      await waitFor(() => expect(declareReportable).not.toBeNull());
      act(() => declareReportable?.(REPORTABLE));
      await screen.findByRole("button", { name: "Dossier del caso" });
      expect(screen.queryByText("Preguntas del caso")).not.toBeInTheDocument();

      // Al entrar al Dossier del caso, viven en su panel lateral.
      fireEvent.click(screen.getByRole("button", { name: "Dossier del caso" }));
      const review = await screen.findByRole("complementary", { name: "Disposición científica y contexto" });
      expect(within(review).getByText("Preguntas del caso")).toBeInTheDocument();
      expect(within(review).getByText(/7 detalles pendientes/)).toBeInTheDocument();
    });

    it("se editan dentro del dossier y guardan sin bloquear", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Con contexto");
      await waitFor(() => expect(declareReportable).not.toBeNull());

      const review = await openDossierReview();
      const field = within(review).getByLabelText("¿Qué intenta responder este caso?");
      fireEvent.change(field, { target: { value: "Si la serie discrimina" } });

      // Autosave discreto: primero "Guardando…", luego "Guardado."
      await waitFor(() =>
        expect(within(review).getByRole("status")).toHaveTextContent(/Guardando|Guardado/),
      );
      await waitFor(
        () => expect(within(review).getByRole("status")).toHaveTextContent("Guardado."),
        { timeout: 4000 },
      );

      // La evaluación SIGUE montada detrás: responder no interrumpe el trabajo.
      expect(screen.getByTestId("runner")).toBeInTheDocument();
    });

    it("clasifica las preguntas por severidad y no inventa bloqueantes", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Severidades");
      await waitFor(() => expect(declareReportable).not.toBeNull());

      const review = await openDossierReview();
      expect(within(review).getAllByText("Advertencia científica").length).toBeGreaterThan(0);
      expect(within(review).getAllByText("Contexto opcional").length).toBeGreaterThan(0);
      // En este sprint NO se declara ningún bloqueante técnico.
      expect(screen.queryByText("Bloqueante técnico")).not.toBeInTheDocument();
    });
  });

  describe("modos", () => {
    it("no existe la botonera de siete secciones", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Sin botonera");
      await screen.findByTestId("runner");

      for (const name of ["Contexto", "Sistema", "Sitio", "Ligandos", "Evaluar", "Evidencia"]) {
        expect(screen.queryByRole("tab", { name })).not.toBeInTheDocument();
      }
      // Y tampoco quedan controles inertes prometiendo lo que no hay.
      expect(screen.queryByText(/aún no implementado/i)).not.toBeInTheDocument();
    });

    it("antes de evaluar sólo existe Evaluación: «Informe» no aparece", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Sin informe");
      await screen.findByTestId("runner");

      expect(screen.queryByRole("button", { name: "Dossier del caso" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /abrir informe/i })).not.toBeInTheDocument();
      // Un único destino no necesita conmutador.
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    });

    it("una evaluación completada revela «Informe» y lo ofrece sin navegar sola", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Con evidencia");
      await waitFor(() => expect(declareReportable).not.toBeNull());

      act(() => declareReportable?.(REPORTABLE));

      // Aparece el segundo modo, como único acceso al informe…
      expect(await screen.findByRole("button", { name: "Dossier del caso" })).toBeInTheDocument();
      const reportButton = screen.getByRole("button", { name: "Dossier del caso" });
      expect(screen.queryByRole("button", { name: /abrir informe/i })).not.toBeInTheDocument();
      expect(screen.queryByText("La corrida terminó y su evidencia se puede recuperar.")).not.toBeInTheDocument();
      // …pero NADIE ha movido al usuario de pantalla.
      expect(screen.getByTestId("runner")).toBeVisible();
      expect(screen.queryByTestId("case-dossier")).not.toBeInTheDocument();

      fireEvent.click(reportButton);

      expect(await screen.findByTestId("case-dossier")).toHaveTextContent("dossier:mol-0001");
      expect(screen.getByRole("button", { name: /volver a evaluación/i })).toBeInTheDocument();
    });

    it("restaura una preferencia de Informe sólo después de recuperar evidencia real", async () => {
      const now = "2026-08-01T10:00:00.000Z";
      const id = "case-report-restored";
      window.localStorage.setItem(
        `${CASE_KEY_PREFIX}test-owner:${id}`,
        JSON.stringify({
          schemaVersion: 2,
          ownerUserId: "test-owner",
          id,
          name: "Informe persistido",
          createdAt: now,
          updatedAt: now,
          lastOpenedAt: now,
          status: "review",
          storage: { mode: "browser", label: "Guardado en este navegador" },
          activeView: "report",
          context: { studyKind: "explore-hypothesis" },
          archived: false,
          runs: [
            {
              taskId: REPORTABLE.taskId,
              executionState: "completed",
              startedAt: now,
            },
          ],
        }),
      );

      const { repository } = renderWorkspace();
      const nav = await screen.findByRole("navigation", { name: "Casos" });
      fireEvent.click(await within(nav).findByText("Informe persistido"));
      await waitFor(() => expect(declareRecovery).not.toBeNull());

      // El primer render todavía no tiene molecule_id. Eso no autoriza a
      // sobrescribir la preferencia guardada mientras el runner la recupera.
      await waitFor(async () => {
        expect((await repository.readCase(id)).activeView).toBe("report");
      });

      act(() => declareRecovery?.("recovering"));
      act(() => declareReportable?.(REPORTABLE));
      act(() => declareRecovery?.("recovered"));

      expect(await screen.findByTestId("case-dossier")).toHaveTextContent(
        `dossier:${REPORTABLE.moleculeId}`,
      );
      expect(screen.getByRole("button", { name: /volver a evaluación/i })).toBeInTheDocument();
    });

    it("el cambio de vista es un único botón nativo, sin pestañas a medias", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Teclado");
      await waitFor(() => expect(declareReportable).not.toBeNull());
      act(() => declareReportable?.(REPORTABLE));

      const toggle = await screen.findByRole("button", { name: "Dossier del caso" });
      // Un <button> se alcanza y se activa con el teclado sin código propio;
      // un rol `tab` sin su `tablist` y sus flechas mentiría al lector de pantalla.
      expect(toggle.tagName).toBe("BUTTON");
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });

    it("el informe entrega el caso ENTERO al visor y edita su contexto en un solo sitio", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Con propósito");
      await waitFor(() => expect(declareReportable).not.toBeNull());

      // En Evaluación no hay copia duplicada de las preguntas del caso.
      expect(screen.queryByLabelText("¿Qué intenta responder este caso?")).not.toBeInTheDocument();

      const review = await openDossierReview();

      // El visor recibe el caso abierto: es lo que necesita para proyectarlo.
      const viewer = screen.getByTestId("case-dossier");
      expect(viewer.getAttribute("data-case")).toBeTruthy();
      expect(viewer).toHaveTextContent(`dossier:${REPORTABLE.moleculeId}`);

      // El contexto acompaña al dossier en su barra lateral, como el mismo dato
      // editable: una sola copia en pantalla, no una segunda redacción.
      const fields = within(review).getAllByLabelText("¿Qué intenta responder este caso?");
      expect(fields).toHaveLength(1);
      fireEvent.change(fields[0], {
        target: { value: "Si el andamio tolera el sustituyente" },
      });
      expect(fields[0]).toHaveValue("Si el andamio tolera el sustituyente");
      expect(screen.getAllByLabelText("¿Qué intenta responder este caso?")).toHaveLength(1);
    });

    it("«Volver a Evaluación» devuelve al trabajo sin desmontar el runner", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Ida y vuelta");
      await waitFor(() => expect(declareReportable).not.toBeNull());
      act(() => declareReportable?.(REPORTABLE));
      fireEvent.click(await screen.findByRole("button", { name: "Dossier del caso" }));
      await screen.findByTestId("case-dossier");

      const mountsBefore = mounts.length;
      fireEvent.click(screen.getByRole("button", { name: /volver a evaluación/i }));

      await waitFor(() => expect(screen.getByRole("button", { name: "Dossier del caso" })).toBeInTheDocument());
      expect(screen.queryByTestId("case-dossier")).not.toBeInTheDocument();
      // El runner pesado no se ha vuelto a montar: estaba oculto, no desmontado.
      expect(mounts.length).toBe(mountsBefore);
    });

    it("si el resultado guardado desaparece, el informe se retira sin dejar un destino vacío", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Sesión cambiada");
      await waitFor(() => expect(declareReportable).not.toBeNull());
      act(() => declareReportable?.(REPORTABLE));
      fireEvent.click(await screen.findByRole("button", { name: "Dossier del caso" }));
      await screen.findByTestId("case-dossier");

      // El runner limpia el resultado (cambio de sesión, corrida nueva…).
      act(() => declareReportable?.(null));

      await waitFor(() => expect(screen.queryByTestId("case-dossier")).not.toBeInTheDocument());
      expect(screen.queryByRole("button", { name: "Dossier del caso" })).not.toBeInTheDocument();
      expect(screen.getByTestId("runner")).toBeInTheDocument();
    });

    it("declara honestamente que no pudo recuperar el resultado de una corrida completada", async () => {
      const { repository, unmount } = renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Irrecuperable");
      const [entry] = await repository.listCases();

      // El caso guarda una corrida COMPLETADA: se esperaba evidencia.
      await act(async () => {
        await repository.updateCase({
          ...(await repository.readCase(entry.id)),
          runs: [
            {
              taskId: "task-perdida-0001",
              executionState: "completed",
              startedAt: "2026-08-01T10:00:00.000Z",
            },
          ],
        });
      });
      // Se reabre, como haría un reinicio.
      // El workspace anterior debe dejar de publicar sus callbacks; esperar
      // uno no nulo sin desmontarlo podía usar el de la sesión anterior.
      unmount();
      declareRecovery = null;
      const reopened = renderWorkspace();
      const nav = await within(reopened.container.ownerDocument.body).findAllByRole("navigation", {
        name: "Casos",
      });
      fireEvent.click((await within(nav[nav.length - 1]).findAllByText("Irrecuperable"))[0]);
      await waitFor(() => expect(declareRecovery).not.toBeNull());

      act(() => declareRecovery?.("unrecoverable"));

      // No hay «Informe» vacío: se dice en Evaluación, con el identificador.
      expect(
        await screen.findByText(/su resultado no se ha podido recuperar/i),
      ).toBeInTheDocument();
      expect(screen.getAllByText(/task-perdida-0001/).length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: "Dossier del caso" })).not.toBeInTheDocument();
    });
  });

  describe("aislamiento entre casos", () => {
    it("remonta el runner con el id del caso nuevo", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");

      await createCaseViaUi("Caso uno");
      await waitFor(() => expect(screen.getByTestId("runner")).toBeInTheDocument());
      const firstId = mounts[mounts.length - 1];

      await createCaseViaUi("Caso dos");
      await waitFor(() => {
        expect(mounts[mounts.length - 1]).not.toBe(firstId);
      });

      // Dos identidades distintas ⇒ dos instancias distintas del runner. No hay
      // instancia compartida donde SMILES o resultado pudieran filtrarse.
      const distinct = new Set(mounts);
      expect(distinct.size).toBeGreaterThanOrEqual(2);
      expect(screen.getByTestId("runner")).toHaveTextContent(mounts[mounts.length - 1]);
    });

    it("el informe de un caso no se enseña en otro", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Con dossier");
      await waitFor(() => expect(declareReportable).not.toBeNull());
      act(() => declareReportable?.(REPORTABLE));
      expect(await screen.findByRole("button", { name: "Dossier del caso" })).toBeInTheDocument();

      await createCaseViaUi("Recién creado");
      await waitFor(() =>
        expect(screen.getByRole("heading", { name: "Recién creado" })).toBeInTheDocument(),
      );
      // El caso nuevo no hereda la evidencia del anterior.
      expect(screen.queryByRole("button", { name: "Dossier del caso" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("case-dossier")).not.toBeInTheDocument();
    });
  });

  describe("petición de Preparación", () => {
    it("abre el caso pedido y entrega la petición sólo a su runner", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Auditado");
      await waitFor(() => expect(screen.getByTestId("runner")).toBeInTheDocument());
      const auditado = mounts[mounts.length - 1];
      await createCaseViaUi("Otro");
      await waitFor(() => expect(mounts[mounts.length - 1]).not.toBe(auditado));
      expect(screen.getByTestId("runner")).toHaveAttribute("data-peticion", "");

      act(() => pedirEvaluacion({ casoId: auditado, tautomero: "entrada", smiles: "O=c1cccc[nH]1" }));

      await waitFor(() => expect(screen.getByTestId("runner")).toHaveTextContent(`runner:${auditado}`));
      expect(screen.getByTestId("runner")).toHaveAttribute("data-peticion", "entrada O=c1cccc[nH]1");
      expect(screen.getByRole("heading", { name: "Auditado" })).toBeInTheDocument();
    });

    it("con trabajo vivo en otro caso la petición se descarta, no espera", async () => {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Auditado");
      await waitFor(() => expect(screen.getByTestId("runner")).toBeInTheDocument());
      const auditado = mounts[mounts.length - 1];
      await createCaseViaUi("Ocupado");
      await waitFor(() => expect(declareLiveWork).not.toBeNull());
      act(() => declareLiveWork?.({ evaluation: true, taskId: "t-1" }));

      await act(async () => {
        pedirEvaluacion({ casoId: auditado, tautomero: "entrada", smiles: "O=c1cccc[nH]1" });
      });
      expect(screen.getByRole("heading", { name: "Ocupado" })).toBeInTheDocument();

      // Terminado el trabajo, abrir el caso a mano no aplica una petición vieja.
      act(() => declareLiveWork?.({ evaluation: false, taskId: null }));
      const nav = screen.getByRole("navigation", { name: "Casos" });
      const boton = within(nav).getByText("Auditado").closest("button")!;
      await waitFor(() => expect(boton).toBeEnabled());
      fireEvent.click(boton);
      await waitFor(() => expect(screen.getByTestId("runner")).toHaveTextContent(`runner:${auditado}`));
      expect(screen.getByTestId("runner")).toHaveAttribute("data-peticion", "");
    });
  });

  describe("trabajo vivo", () => {
    async function dosCasosAbiertos() {
      renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Primero");
      await createCaseViaUi("Segundo");
      await waitFor(() => expect(declareLiveWork).not.toBeNull());
    }

    it("impide cambiar de caso DURANTE el envío, antes de que exista taskId", async () => {
      await dosCasosAbiertos();

      // `submitting` se enciende ANTES de la petición: en esa ventana todavía
      // no hay `taskId`, y era justo cuando el guard no protegía nada.
      act(() => declareLiveWork?.({ evaluation: true, taskId: null }));

      const nav = screen.getByRole("navigation", { name: "Casos" });
      const otro = within(nav).getByText("Primero").closest("button");
      await waitFor(() => expect(otro).toBeDisabled());
      expect(screen.getByRole("heading", { name: "Segundo" })).toBeInTheDocument();

      act(() => declareLiveWork?.({ evaluation: false, taskId: null }));
      await waitFor(() => expect(otro).toBeEnabled());
    });

    it("impide cambiar de caso durante MM/GBSA, que no pasa por taskId", async () => {
      await dosCasosAbiertos();

      // MM-GBSA es un cálculo largo sin `taskId`: sin declararlo, el workspace
      // lo daría por inexistente y dejaría cambiar de caso a mitad.
      act(() => declareLiveWork?.({ analysis: true }));

      const nav = screen.getByRole("navigation", { name: "Casos" });
      const otro = within(nav).getByText("Primero").closest("button");
      await waitFor(() => expect(otro).toBeDisabled());

      act(() => declareLiveWork?.({ analysis: false }));
      await waitFor(() => expect(otro).toBeEnabled());
    });

    it("deshabilita también «Nuevo caso» mientras hay trabajo vivo", async () => {
      await dosCasosAbiertos();
      const nav = screen.getByRole("navigation", { name: "Casos" });
      const nuevo = within(nav).getByRole("button", { name: /nuevo caso/i });
      expect(nuevo).toBeEnabled();

      act(() => declareLiveWork?.({ evaluation: true }));
      // Crear reemplazaría el caso activo igual que seleccionar: el guard tiene
      // que cubrir las dos rutas, no sólo la lista.
      await waitFor(() => expect(nuevo).toBeDisabled());
    });
  });

  describe("archivar", () => {
    it("archiva y restaura sin borrar", async () => {
      const { repository } = renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Archivable");

      const nav = screen.getByRole("navigation", { name: "Casos" });
      // Archivar vive en el «⋮» de la fila desde 2026-12-02.
      fireEvent.click(within(nav).getByRole("button", { name: "Opciones de «Archivable»" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Archivar (reversible)" }));

      await waitFor(async () => {
        const list = await repository.listCases();
        expect(list[0].archived).toBe(true);
      });
      expect(await within(nav).findByText("Archivados")).toBeInTheDocument();

      fireEvent.click(within(nav).getByRole("button", { name: "Opciones de «Archivable»" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Restaurar" }));
      await waitFor(async () => {
        const list = await repository.listCases();
        expect(list[0].archived).toBe(false);
      });
    });
  });

  describe("panel de casos: un solo «crear», fijados y renombrar (2026-12-02)", () => {
    const montar = (repository: ReturnType<typeof createBrowserCaseRepository>) => render(
      <CaseProvider repository={repository} ownerUserId="test-owner">
        <CaseWorkspace />
      </CaseProvider>,
    );

    it("con casos pero ninguno abierto sólo está «Crear un caso» del centro; al abrir uno vuelve «Nuevo caso»", async () => {
      const repository = createBrowserCaseRepository("test-owner");
      await repository.createCase({ name: "Guardado", studyKind: "explore-hypothesis" });
      montar(repository);
      const nav = screen.getByRole("navigation", { name: "Casos" });
      await within(nav).findByText("Guardado");
      expect(screen.getByText("Crea un caso de estudio")).toBeInTheDocument();
      expect(within(nav).queryByRole("button", { name: /nuevo caso/i })).toBeNull();

      fireEvent.click(within(nav).getByText("Guardado"));
      expect(await within(nav).findByRole("button", { name: /nuevo caso/i })).toBeInTheDocument();
      expect(screen.queryByText("Crea un caso de estudio")).toBeNull();
    });

    it("fijar sube el caso a «Fijados», sigue fijado al volver a abrir y no toca case.json", async () => {
      const { repository, unmount } = renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Primero");
      await createCaseViaUi("Segundo");
      let nav = screen.getByRole("navigation", { name: "Casos" });
      expect(within(nav).queryByRole("list", { name: "Fijados" })).toBeNull();
      fireEvent.click(within(nav).getByRole("button", { name: "Fijar «Primero» arriba" }));
      expect(within(await within(nav).findByRole("list", { name: "Fijados" })).getByText("Primero")).toBeInTheDocument();

      unmount();
      montar(repository);
      nav = screen.getByRole("navigation", { name: "Casos" });
      expect(within(await within(nav).findByRole("list", { name: "Fijados" })).getByText("Primero")).toBeInTheDocument();
      const primero = (await repository.listCases()).find((entry) => entry.name === "Primero")!;
      expect(await repository.readCase(primero.id)).not.toHaveProperty("pinned");
    });

    it("renombrar desde el «⋮» cambia el nombre del caso abierto en disco y en la lista", async () => {
      const { repository } = renderWorkspace();
      await screen.findByText("Crea un caso de estudio");
      await createCaseViaUi("Borrador");
      const nav = screen.getByRole("navigation", { name: "Casos" });
      fireEvent.click(within(nav).getByRole("button", { name: "Opciones de «Borrador»" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Renombrar" }));
      const campo = within(nav).getByRole("textbox", { name: "Nuevo nombre de «Borrador»" });
      fireEvent.change(campo, { target: { value: "Serie VMAT2" } });
      fireEvent.keyDown(campo, { key: "Enter" });

      expect(await within(nav).findByText("Serie VMAT2")).toBeInTheDocument();
      const [entrada] = await repository.listCases();
      await waitFor(async () => expect((await repository.readCase(entrada.id)).name).toBe("Serie VMAT2"));
    });
  });
});

// =====================================================================
// Un informe anterior no es evidencia de la hipótesis nueva
// =====================================================================
//
// EL ERROR MÁS CARO QUE PUEDE COMETER ESTE PRODUCTO: enseñar el dossier de una
// corrida como si respondiera a los inputs que hay ahora en pantalla. El
// informe no se retira —eso perdería trazabilidad— pero se etiqueta.

describe("atribución del informe", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mounts.length = 0;
    declareReportable = null;
  });

  async function caseWithRun(fingerprint: string | undefined, preflightFingerprint: string | null) {
    const { repository } = renderWorkspace();
    await screen.findByText("Crea un caso de estudio");
    await createCaseViaUi("Con corrida");
    const [entry] = await repository.listCases();

    await act(async () => {
      const record = await repository.readCase(entry.id);
      await repository.updateCase({
        ...record,
        runs: [
          {
            taskId: "task-anterior",
            executionState: "completed",
            startedAt: "2026-08-24T09:00:00.000Z",
            ...(fingerprint ? { inputFingerprint: fingerprint } : {}),
          },
        ],
        ...(preflightFingerprint
          ? {
              preflight: {
                fingerprint: preflightFingerprint,
                inputDocument: "{}",
                generatedAt: "2026-08-24T10:00:00.000Z",
                schemaVersion: 1,
                executionRoute: "docking_vina",
                blockers: [],
                warnings: [],
                notEvaluated: [],
                receptorLabel: "7E2Y · cadena A",
                ligandLabel: "CCO",
                gridLabel: "(1.00, 2.00, 3.00)",
              },
            }
          : {}),
      });
    });

    // Se reabre para que el workspace lea el manifiesto actualizado.
    const reopened = renderWorkspace();
    const navs = await within(reopened.container.ownerDocument.body).findAllByRole("navigation", {
      name: "Casos",
    });
    // `findAllByText` y no `getAllByText`: la lista de casos se carga del
    // repositorio de forma asíncrona, así que una consulta SÍNCRONA justo
    // después de montar caía a veces sobre «Cargando casos…». Era una carrera
    // latente de la prueba —fallaba una de cada dos ejecuciones— y no del
    // producto.
    const fila = await within(navs[navs.length - 1]).findAllByText("Con corrida");
    fireEvent.click(fila[0]);
    await waitFor(() => expect(declareReportable).not.toBeNull());
    act(() => declareReportable?.(REPORTABLE));
    return reopened;
  }

  it("mantiene la disposición fuera de Evaluación y dentro del informe desplazable", async () => {
    await caseWithRun("sha256:misma", "sha256:misma");

    expect(screen.queryByRole("heading", { name: "Disposición científica" })).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Dossier del caso" }));

    expect(await screen.findByRole("heading", { name: "Disposición científica" })).toBeInTheDocument();
    expect(screen.getByTestId("case-dossier")).toBeInTheDocument();
  });
  it("con la misma huella, el informe se presenta sin salvedades", async () => {
    await caseWithRun("sha256:misma", "sha256:misma");

    expect(screen.queryByText("La corrida terminó y su evidencia se puede recuperar.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /abrir informe/i })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Dossier del caso" }));
    await screen.findByTestId("case-dossier");

    expect(screen.queryByText(/No se ha confirmado la correspondencia de este informe/i)).not.toBeInTheDocument();
  });

  it("si las huellas difieren, no afirma que los inputs cambiaron", async () => {
    await caseWithRun("sha256:vieja", "sha256:nueva");

    // La advertencia permanece visible antes de abrir nada.
    expect(await screen.findByText(/No se puede confirmar que esta corrida corresponda/i)).toBeInTheDocument();
    expect(screen.queryByText(/los inputs han cambiado/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dossier del caso" }));
    expect(await screen.findByText(/No se ha confirmado la correspondencia de este informe/i)).toBeInTheDocument();
    expect(screen.getByText(/La comprobación no coincide o falta/i)).toBeInTheDocument();
    // Y NO se retira: la trazabilidad se conserva.
    expect(screen.getByTestId("case-dossier")).toBeInTheDocument();
  });

  it("una corrida sin huella no se atribuye a los inputs actuales", async () => {
    await caseWithRun(undefined, "sha256:nueva");

    fireEvent.click(await screen.findByRole("button", { name: "Dossier del caso" }));
    expect(
      await screen.findByText(/No se puede afirmar a qué inputs corresponde/i),
    ).toBeInTheDocument();
  });
});


describe("Activación nativa del caso y la corrida exactos", () => {
  beforeEach(() => { window.localStorage.clear(); mounts.length = 0; });
  async function fixture() {
    const repository = createBrowserCaseRepository("test-owner");
    const a = await repository.createCase({ name: "Destino A", studyKind: "review-pose" });
    const old = { taskId: "old-a", moleculeId: "mol-a", executionState: "completed" as const,
      startedAt: "2026-10-23T10:00:00Z", ligandSmiles: "CCO" };
    const newer = { ...old, taskId: "new-a", moleculeId: "mol-new" };
    await repository.updateCase({ ...a, runs: [old, newer], activeRun: newer });
    render(<CaseProvider repository={repository} ownerUserId="test-owner"><CaseWorkspace /></CaseProvider>);
    await screen.findByText("Destino A");
    return { repository, a };
  }
  it("confirma sólo al seleccionar la fila correcta y no cambia el orden persistido", async () => {
    const { repository, a } = await fixture();
    let opening!: Promise<boolean>;
    act(() => { opening = openNativeJobDestination({ ownerId: "test-owner", source: "evaluation", caseId: a.id, taskId: "old-a" },
      { getOwnerId: () => "test-owner", navigate: vi.fn() }); });
    await waitFor(() => expect(document.querySelector('[data-case-run-task="old-a"]')).toHaveFocus());
    expect(await opening).toBe(true);
    expect((await repository.readCase(a.id)).runs.map(run => run.taskId)).toEqual(["old-a", "new-a"]);
  });
  it("rechaza otro propietario y task no perteneciente sin montar otro caso", async () => {
    const { a } = await fixture();
    const options = { getOwnerId: () => "test-owner", navigate: vi.fn() };
    expect(await openNativeJobDestination({ ownerId: "other", source: "evaluation", caseId: a.id, taskId: "old-a" }, options)).toBe(false);
    expect(await openNativeJobDestination({ ownerId: "test-owner", source: "evaluation", caseId: a.id, taskId: "foreign-task" }, options)).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByTestId("runner")).not.toBeInTheDocument();
  });

  it("permite abrir una evaluación anterior completa en Evaluación sin alterar runs[] y volver a la más reciente", async () => {
    const { repository, a } = await fixture();
    fireEvent.click(screen.getByText("Destino A"));
    const runner = await screen.findByTestId("runner");
    expect(runner).toHaveAttribute("data-selected-run", "");

    fireEvent.click(screen.getByTestId("mock-open-history"));
    const dialog = await screen.findByRole("dialog");
    const oldRow = dialog.querySelector('[data-case-run-task="old-a"]') as HTMLElement;
    fireEvent.click(within(oldRow).getByRole("button", { name: /abrir en evaluación/i }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("runner")).toHaveAttribute("data-selected-run", "old-a");
    // Se reutiliza la cabecera preexistente (sin barra extra): etiqueta junto al ID y botón junto a la fecha.
    expect(document.querySelector('[data-historical-run-badge="old-a"]')).toBeInTheDocument();
    expect(document.querySelector('[data-case-header-date="historical"]')).toHaveTextContent(/Evaluada:/i);
    // El libro persistido conserva el orden original intacto.
    expect((await repository.readCase(a.id)).runs.map((run) => run.taskId)).toEqual(["old-a", "new-a"]);

    // Volver a la más reciente limpia la inspección histórica y restaura la cabecera.
    fireEvent.click(screen.getByRole("button", { name: /volver a la más reciente/i }));
    expect(screen.getByTestId("runner")).toHaveAttribute("data-selected-run", "");
    expect(document.querySelector('[data-historical-run-badge]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-case-header-date="case"]')).toBeInTheDocument();
  });
});

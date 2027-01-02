// Hueco del sidecar: estados, apretón de sesión y deep links.
//
// El iframe incrusta la UI verificada del sidecar; la sesión viaja por
// postMessage (orígenes loopback) y los deep links vuelven con esquema
// cerrado. Nada de fuera de loopback mueve nada.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import MolChatHostMount, {
  cohorteDelChat,
  colocar,
  estadoDelChat,
  esMensajeHost,
  esOrigenLoopback,
  rutaActivaParaProgreso,
  rutaPara,
} from "../MolChatHostMount";
import { progresoDelChat } from "../PilotoAutomatico";
import { apuntarCursorDelChat } from "@/lib/cursorDelChat";

const push = vi.fn();
const traeBackend = vi.fn();
let locale: "es" | "en" = "es";
let theme: "dark" | "light" = "dark";
let currentPath = "/evaluation";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => currentPath,
}));
vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({ t: (k: string) => k, locale }),
}));
vi.mock("@/context/ThemeContext", () => ({ useTheme: () => ({ theme }) }));
vi.mock("@/lib/backendFetch", () => ({
  fetchBackend: (...args: unknown[]) => traeBackend(...args),
}));
vi.mock("@/lib/api", () => ({ getAuthHeaders: () => ({}), getTargets: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/catalogoDeReceptores", () => ({
  obtenerCatalogo: vi.fn().mockResolvedValue([
    { pdb_id: "8T69", name: "VMAT2", disponible: true },
  ]),
  invalidarCatalogo: vi.fn(),
}));
vi.mock("@/components/interfaces/pro/TargetSelectorModal", () => ({
  default: ({
    isOpen,
    onSelect,
    onClose,
  }: {
    isOpen: boolean;
    onSelect: (pdb: string) => void;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div data-testid="mock-target-selector-modal">
        <button type="button" onClick={() => onSelect("8T69")}>
          Elegir 8T69
        </button>
        <button type="button" onClick={onClose}>
          Cerrar catálogo
        </button>
      </div>
    ) : null,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { user_id: "test-owner" } }) }));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const SESION = {
  url: "http://127.0.0.1:52368",
  token: "mh1.sesion.firma",
  expira_en_s: 3600,
};

beforeEach(() => {
  locale = "es";
  theme = "dark";
  currentPath = "/evaluation";
  window.localStorage.removeItem("molchat:exec-mode:v1:test-owner");
  push.mockClear();
  traeBackend.mockReset();
  traeBackend.mockImplementation((ruta: string) => {
    if (ruta === "/molchat-host/status")
      return Promise.resolve(json({ disponible: true, motivo: "ok" }));
    if (ruta === "/molchat-host/session") return Promise.resolve(json(SESION));
    return Promise.resolve(json({}, 404));
  });
});

async function abrir(modo?: "review" | "assisted" | "turbo"): Promise<void> {
  if (modo) {
    window.localStorage.setItem("molchat:exec-mode:v1:test-owner", modo);
  }
  render(<MolChatHostMount />);
  fireEvent.click(screen.getByRole("button", { name: "opt_ai_chat_open" }));
  await waitFor(() =>
    expect(screen.queryByTitle("molchat_host_titulo")).not.toBeNull(),
  );
}

function mensaje(origin: string, data: unknown, source?: MessageEventSource): void {
  const iframe = screen.queryByTitle("molchat_host_titulo") as HTMLIFrameElement | null;
  fireEvent(
    window,
    new window.MessageEvent("message", { origin, data, source: source ?? iframe?.contentWindow }),
  );
}

describe("purezas del puente", () => {
  it("orígenes loopback y nada más", () => {
    expect(esOrigenLoopback("http://127.0.0.1:52368")).toBe(true);
    expect(esOrigenLoopback("http://localhost:8771")).toBe(true);
    expect(esOrigenLoopback("https://127.0.0.1.evil.com")).toBe(false);
    expect(esOrigenLoopback("https://example.com")).toBe(false);
    expect(esOrigenLoopback("basura")).toBe(false);
  });

  it("esquema cerrado de deep links", () => {
    expect(esMensajeHost({ kind: "open_molcy", job_id: "j-1" })).toBe(true);
    expect(esMensajeHost({ kind: "open_molcy" })).toBe(false);
    expect(esMensajeHost({ kind: "open_molcy", job_id: "" })).toBe(false);
    expect(esMensajeHost({ kind: "borrar_todo", job_id: "j-1" })).toBe(false);
    expect(
      esMensajeHost({ kind: "open_molcy", job_id: "j-1", extra: 1 }),
    ).toBe(false);
  });

  it("rutas reales o aviso", () => {
    expect(rutaPara({ kind: "open_molcy", job_id: "j-1" })).toBe("/molcy");
    expect(
      rutaPara({ kind: "open_evaluation", molecule_id: "m-1" }),
    ).toBe("/history");
    expect(rutaPara({ kind: "open_report", molecule_id: "m-1" })).toBe(
      "/history",
    );
    expect(rutaPara({ kind: "open_case", case_id: "c-1" })).toBe("/moldex");
    expect(
      rutaPara({ kind: "request_platform_approval", proposal_id: "p-1" }),
    ).toBeNull();
  });
});

describe("ciclo del panel", () => {
  it("acepta una sola solicitud de evaluación desde el iframe y transmite el resultado del host", async () => {
    await abrir("review");
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => { const detail = (event as CustomEvent).detail; detail.handled = true; detail.respond({ status: "started", task_id: "task-123" }); });
    window.addEventListener("molchat-evaluate-case", listener);
    const req = { type: "molchat-host-message", kind: "evaluate_case", request_id: "e".repeat(32), case_name: "prueba" };
    mensaje("https://evil.example.com", req);
    expect(listener).not.toHaveBeenCalled();
    mensaje(SESION.url, req);
    mensaje(SESION.url, req);
    // A1/A2: no se ejecuta hasta confirmar explícitamente en la tarjeta del host.
    expect(listener).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "molchat_confirm_aprobar" }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(postea).toHaveBeenCalledWith({ type: "molchat-evaluation-result", request_id: "e".repeat(32), status: "started", task_id: "task-123" }, SESION.url);
    window.removeEventListener("molchat-evaluate-case", listener);
  });

  it("rechaza una evaluación solicitada por el iframe si el usuario pulsa Rechazar (A1/A2)", async () => {
    await abrir("review");
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn();
    window.addEventListener("molchat-evaluate-case", listener);
    const req = { type: "molchat-host-message", kind: "evaluate_case", request_id: "1".repeat(32), case_name: "caso-inyectado" };
    mensaje(SESION.url, req);
    expect(listener).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "molchat_confirm_rechazar" }));
    expect(listener).not.toHaveBeenCalled();
    expect(postea).toHaveBeenCalledWith(
      { type: "molchat-evaluation-result", request_id: "1".repeat(32), status: "failed", reason: "rejected_by_user" },
      SESION.url,
    );
    window.removeEventListener("molchat-evaluate-case", listener);
  });
  it("pide la auditoría de Preparación una sola vez, enseña la pestaña y devuelve sólo molécula, estado y proyección", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const projection = { projection_version: 1, case_id: "c-1", name: "prueba" };
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      // lo que no es del contrato no viaja: el host ya no deja pasar campos sueltos
      detail.respond({ status: "audited", molecule_id: "m-1", estado: "REVISION", projection, secreto: "no debe salir" });
    });
    window.addEventListener("molchat-audit-preparation", listener);
    const req = { type: "molchat-host-message", kind: "audit_case_preparation", request_id: "f".repeat(32), case_name: "prueba", task_id: "task-9" };
    mensaje("https://evil.example.com", req);
    expect(listener).not.toHaveBeenCalled();
    mensaje(SESION.url, req);
    mensaje(SESION.url, req);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toMatchObject({ detail: { caseName: "prueba", taskId: "task-9" } });
    expect(push).toHaveBeenCalledWith("/preparacion");
    expect(postea).toHaveBeenCalledWith({ type: "molchat-preparation-result", request_id: "f".repeat(32), status: "audited",
      molecule_id: "m-1", estado: "REVISION", projection }, SESION.url);
    window.removeEventListener("molchat-audit-preparation", listener);
  });
  it("no deja pasar un estado que no está en el contrato de la auditoría", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => { const detail = (event as CustomEvent).detail; detail.handled = true; detail.respond({ status: "todo_perfecto" }); });
    window.addEventListener("molchat-audit-preparation", listener);
    mensaje(SESION.url, { type: "molchat-host-message", kind: "audit_case_preparation", request_id: "9".repeat(32), case_name: "prueba", task_id: "t-1" });
    expect(postea).toHaveBeenCalledWith({ type: "molchat-preparation-result", request_id: "9".repeat(32), status: "unknown" }, SESION.url);
    window.removeEventListener("molchat-audit-preparation", listener);
  });
  it("convierte los avisos de descarga de MolChat en entradas del panel, y sólo los del contrato", async () => {
    await abrir();
    const avisos: Array<Record<string, unknown>> = [];
    const oir = (event: Event) => avisos.push((event as CustomEvent).detail);
    window.addEventListener("moldesign:activity", oir);
    const base = { type: "molchat-host-message", kind: "notify_download", request_id: "e".repeat(32), name: "entrega.zip" };
    mensaje(SESION.url, { ...base, phase: "started" });
    mensaje(SESION.url, { ...base, phase: "done" });
    mensaje(SESION.url, { ...base, phase: "borrar_todo" });
    mensaje(SESION.url, { ...base, phase: "done", name: "<img src=x>" });
    window.removeEventListener("moldesign:activity", oir);
    expect(avisos.map((a) => [a.id, a.status, a.titleKey])).toEqual([
      [`molchat-descarga:${"e".repeat(32)}`, "in_progress", "nt_molchat_descargando"],
      [`molchat-descarga:${"e".repeat(32)}`, "success", "nt_molchat_descargado"],
    ]);
    expect(avisos[1].params).toEqual({ name: "entrega.zip" });
  });
  it("pide el vídeo a la pestaña de Molcy a la vista y sólo deja pasar el estado y el trabajo", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      detail.respond({ status: "started", job_id: "d2b13faf-3185-4aa1-95a2-228163cd8a74", reason: "no viaja" });
    });
    window.addEventListener("molchat-molcy-render", listener);
    const presentation = JSON.stringify({ schema: "moldesign.presentacion/1", titulo: null, color_receptor: "#8B5CF6", color_residuos: "#22C55E",
      colores_lineas: { polar: null, apolar: null }, receptor: "automatico", muestra_anterior: true, etiquetas: true, contactos: true, ensamble_variante: "lenta" });
    const req = { type: "molchat-host-message", kind: "molcy_render", request_id: "a".repeat(32), task_id: "task-9", scene: "busqueda", format: "horizontal", presentation };
    // un ajuste que la pestaña no tiene, o un color que no es un color, invalida la petición entera
    mensaje(SESION.url, { ...req, request_id: "c".repeat(32), presentation: presentation.replace('"#22C55E"', '"verde"') });
    mensaje(SESION.url, { ...req, request_id: "d".repeat(32), presentation: presentation.replace('"etiquetas":true', '"etiquetas":true,"brillo":9') });
    mensaje(SESION.url, { ...req, request_id: "b".repeat(32), scene: "inventada" });
    expect(listener).not.toHaveBeenCalled();
    mensaje(SESION.url, req);
    mensaje(SESION.url, req);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toMatchObject({ detail: { taskId: "task-9", scene: "busqueda", format: "horizontal", variante: "lenta",
      presentacion: { color_receptor: "#8B5CF6", color_residuos: "#22C55E", etiquetas: true } } });
    expect(push).toHaveBeenCalledWith("/molcy");
    expect(postea).toHaveBeenCalledWith({ type: "molchat-molcy-result", request_id: "a".repeat(32), status: "started",
      job_id: "d2b13faf-3185-4aa1-95a2-228163cd8a74" }, SESION.url);
    window.removeEventListener("molchat-molcy-render", listener);
  });
  it("pregunta el estado del caso sin navegar y sólo deja pasar estado, corrida y task_id", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      detail.respond({ status: "busy", run_state: "running", task_id: "task-7", secreto: "no debe salir" });
    });
    window.addEventListener("molchat-case-status", listener);
    push.mockClear();
    const req = { type: "molchat-host-message", kind: "case_status", request_id: "c".repeat(32), case_name: "prueba" };
    mensaje(SESION.url, req);
    mensaje(SESION.url, req);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    expect(postea).toHaveBeenCalledWith({ type: "molchat-case-status-result", request_id: "c".repeat(32), status: "busy",
      run_state: "running", task_id: "task-7" }, SESION.url);
    window.removeEventListener("molchat-case-status", listener);
    // Sin espacio de casos que conteste, la respuesta es «unknown», nunca «idle».
    mensaje(SESION.url, { ...req, request_id: "d".repeat(32) });
    expect(postea).toHaveBeenCalledWith({ type: "molchat-case-status-result", request_id: "d".repeat(32), status: "unknown" }, SESION.url);
  });
  it("acepta la asignación una sola vez y solo desde el iframe autorizado", async () => {
    await abrir("review");
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => { const detail = (event as CustomEvent).detail; detail.handled = true; detail.respond("locked"); });
    window.addEventListener("molchat-assign-receptor", listener);
    const req = { type: "molchat-host-message", kind: "assign_case_receptor", request_id: "d".repeat(32), case_name: "prueba", pdb_id: "7E2Y" };
    mensaje("https://evil.example.com", req);
    expect(listener).not.toHaveBeenCalled();
    mensaje(SESION.url, req);
    mensaje(SESION.url, req);
    expect(listener).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "molchat_confirm_aprobar" }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(postea).toHaveBeenCalledWith({ type: "molchat-receptor-result", request_id: "d".repeat(32), status: "locked" }, SESION.url);
    window.removeEventListener("molchat-assign-receptor", listener);
  });
  it("acepta lectura del editor solo del iframe vinculado", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const receptor = vi.fn((event: Event) => { const detail = (event as CustomEvent).detail; detail.handled = true; detail.respond({ status: "ok", molfile: "dibujo", revision: "1:2" }); });
    window.addEventListener("molchat-read-editor", receptor);
    const req = { type: "molchat-host-message", kind: "read_editor", request_id: "c".repeat(32), case_name: "prueba", operation: "snapshot", revision: "-" };
    mensaje("https://evil.example.com", req);
    expect(receptor).not.toHaveBeenCalled();
    mensaje(SESION.url, req);
    expect(receptor).toHaveBeenCalledTimes(1);
    expect(postea).toHaveBeenCalledWith({ type: "molchat-editor-result", request_id: "c".repeat(32), status: "ok", molfile: "dibujo", revision: "1:2" }, SESION.url);
    window.removeEventListener("molchat-read-editor", receptor);
  });
  it("entrega el SMILES sólo desde el iframe autorizado y responde con la confirmación del receptor", async () => {
    await abrir("review");
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const receptor = vi.fn((event: Event) => { const detail = (event as CustomEvent).detail; detail.handled = true; detail.respond("applied"); });
    window.addEventListener("molchat-load-smiles", receptor);
    const req = { type: "molchat-host-message", kind: "load_case_smiles", request_id: "b".repeat(32), case_name: "prueba", smiles: "CCO" };
    mensaje("https://evil.example.com", req);
    expect(receptor).not.toHaveBeenCalled();
    mensaje(SESION.url, req);
    mensaje(SESION.url, req);
    expect(receptor).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "molchat_confirm_aprobar" }));
    expect(receptor).toHaveBeenCalledTimes(1);
    expect(postea).toHaveBeenCalledWith({ type: "molchat-smiles-result", request_id: "b".repeat(32), status: "applied" }, SESION.url);
    window.removeEventListener("molchat-load-smiles", receptor);
  });
  it("transmite una sola solicitud de caso y confirma solo el resultado del receptor", async () => {
    await abrir("review");
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const receptor = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      detail.respond("created");
    });
    window.addEventListener("molchat-create-case", receptor);
    const solicitud = { type: "molchat-host-message", kind: "create_case", request_id: "a".repeat(32), name: "holamundo" };
    mensaje("https://evil.example.com", solicitud);
    expect(receptor).not.toHaveBeenCalled();
    mensaje(SESION.url, solicitud);
    mensaje(SESION.url, solicitud);
    expect(receptor).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "molchat_confirm_aprobar" }));
    expect(receptor).toHaveBeenCalledTimes(1);
    expect(postea).toHaveBeenCalledWith({ type: "molchat-case-result", request_id: "a".repeat(32), status: "created" }, SESION.url);
    window.removeEventListener("molchat-create-case", receptor);
  });
  it("tiene un botón de cierre visible dentro del panel", async () => {
    await abrir();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "molchat_host_minimizar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("mantiene el mismo iframe al cerrar y reabrir y permite pedir el micrófono", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo");
    expect(iframe.getAttribute("allow")).toBe("microphone");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "molchat_host_minimizar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "opt_ai_chat_open" }));
    expect(screen.getByTitle("molchat_host_titulo")).toBe(iframe);
    expect(traeBackend).toHaveBeenCalledTimes(2);
  });

  it("envía el tema vigente al sidecar", async () => {
    theme = "light";
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    mensaje(SESION.url, { type: "molchat-ui-ready" });
    await waitFor(() => expect(postea).toHaveBeenCalledWith(
      { type: "molchat-host-session", token: SESION.token, locale: "es", theme: "light", execution_mode: "assisted" }, SESION.url,
    ));
  });
  it("abre perezoso: estado, sesión, iframe", async () => {
    render(<MolChatHostMount />);
    expect(traeBackend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "opt_ai_chat_open" }));
    await waitFor(() =>
      expect(screen.queryByTitle("molchat_host_titulo")).not.toBeNull(),
    );
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    expect(iframe.getAttribute("src")).toBe(SESION.url);
    expect(traeBackend).toHaveBeenCalledTimes(2);
  });

  it("ausente y error se declaran con reintento", async () => {
    traeBackend.mockImplementationOnce(() =>
      Promise.resolve(json({ disponible: false, motivo: "sin sidecar" })),
    );
    render(<MolChatHostMount />);
    fireEvent.click(screen.getByRole("button", { name: "opt_ai_chat_open" }));
    await waitFor(() =>
      expect(screen.queryByText(/molchat_host_ausente/)).not.toBeNull(),
    );
    expect(screen.queryByTitle("molchat_host_titulo")).toBeNull();
  });

  it("apretón: al listo del iframe responde la sesión", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    mensaje("http://127.0.0.1:52368", { type: "molchat-ui-ready" });
    await waitFor(() => expect(postea).toHaveBeenCalledTimes(1));
    expect(postea).toHaveBeenCalledWith(
      { type: "molchat-host-session", token: SESION.token, locale: "es", theme: "dark", execution_mode: "assisted" },
      SESION.url,
    );
    mensaje("https://evil.example.com", { type: "molchat-ui-ready" });
    expect(postea).toHaveBeenCalledTimes(1);
  });

  it("envía el idioma de MolDesign junto a la sesión", async () => {
    locale = "en";
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    mensaje(SESION.url, { type: "molchat-ui-ready" });
    await waitFor(() => expect(postea).toHaveBeenCalledWith(
      { type: "molchat-host-session", token: SESION.token, locale: "en", theme: "dark", execution_mode: "assisted" }, SESION.url,
    ));
  });

  it("ignora otros puertos locales y otras ventanas", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    mensaje("http://127.0.0.1:52369", { type: "molchat-ui-ready" });
    mensaje(SESION.url, { type: "molchat-ui-ready" }, window);
    mensaje(SESION.url, { type: "molchat-host-message", kind: "open_molcy", job_id: "j-1" }, window);
    expect(postea).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("deep links navegan y la aprobación avisa", async () => {
    await abrir();
    mensaje("http://127.0.0.1:52368", {
      type: "molchat-host-message",
      kind: "open_molcy",
      job_id: "j-1",
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/molcy"));
    mensaje("http://127.0.0.1:52368", {
      type: "molchat-host-message",
      kind: "request_platform_approval",
      proposal_id: "p-1",
    });
    await waitFor(() =>
      expect(screen.queryByText("molchat_host_aprobacion")).not.toBeNull(),
    );
    mensaje("https://evil.example.com", {
      type: "molchat-host-message",
      kind: "open_molcy",
      job_id: "j-9",
    });
    mensaje("http://127.0.0.1:52368", {
      type: "molchat-host-message",
      kind: "borrar_todo",
    });
    expect(push).toHaveBeenCalledTimes(1);
  });
});

describe("panel minimizado", () => {
  it("el estado del chat tiene una forma cerrada", () => {
    expect(estadoDelChat({ type: "molchat-ui-status", state: "working", text: "Evaluando 2 de 3" })).toEqual({ state: "working", text: "Evaluando 2 de 3" });
    expect(estadoDelChat({ type: "molchat-ui-status", state: "idle", text: "" })).toBeNull();
    expect(estadoDelChat({ type: "molchat-ui-status", state: "borrar", text: "x" })).toBeNull();
    expect(estadoDelChat({ type: "molchat-ui-status", state: "working", text: "a\nb" })).toBeNull();
    expect(estadoDelChat({ type: "molchat-ui-status", state: "working", text: "x".repeat(141) })).toBeNull();
    expect(estadoDelChat({ type: "molchat-ui-status", state: "working", text: "x", extra: 1 })).toBeNull();
  });

  it("el botón movible no se sale de la ventana", () => {
    expect(colocar({ right: -50, bottom: 5000 }, 1280, 800)).toEqual({ right: 8, bottom: 800 - 52 - 8 });
    expect(colocar({ right: 300, bottom: 200 }, 1280, 800)).toEqual({ right: 300, bottom: 200 });
  });

  it("minimizado, la burbuja dice en qué está el chat y un clic lo vuelve a abrir", async () => {
    await abrir();
    mensaje(SESION.url, { type: "molchat-ui-status", state: "working", text: "Evaluando 2 de 3 · última Vina −7.2" });
    // Con el panel abierto no hay burbuja.
    expect(screen.queryByText("Evaluando 2 de 3 · última Vina −7.2")).toBeNull();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "molchat_host_minimizar" }));
    const burbuja = screen.getByRole("button", { name: "opt_ai_chat_open: Evaluando 2 de 3 · última Vina −7.2" });
    // Un estado mal formado o «idle» la apaga.
    mensaje(SESION.url, { type: "molchat-ui-status", state: "idle", text: "" });
    expect(screen.queryByText("Evaluando 2 de 3 · última Vina −7.2")).toBeNull();
    mensaje(SESION.url, { type: "molchat-ui-status", state: "attention", text: "Un plan espera tu aprobación" });
    fireEvent.click(screen.getByRole("button", { name: "opt_ai_chat_open: Un plan espera tu aprobación" }));
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(burbuja.isConnected).toBe(false);
  });

  it("un resultado ya visto con el panel abierto no vuelve a salir al minimizar", async () => {
    await abrir();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "molchat_host_minimizar" }));
    mensaje(SESION.url, { type: "molchat-ui-status", state: "done", text: "Listo: Mol 2 · Vina −9.6" });
    fireEvent.click(screen.getByRole("button", { name: "opt_ai_chat_open: Listo: Mol 2 · Vina −9.6" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "molchat_host_minimizar" }));
    expect(screen.queryByText("Listo: Mol 2 · Vina −9.6")).toBeNull();
  });

  it("un estado de otro origen no enciende la burbuja", async () => {
    await abrir();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "molchat_host_minimizar" }));
    mensaje("https://evil.example.com", { type: "molchat-ui-status", state: "attention", text: "Pulsa aquí" });
    expect(screen.queryByText("Pulsa aquí")).toBeNull();
  });
});

describe("piloto automático", () => {
  const plan = (phase: string, extra: Record<string, unknown> = {}) => ({
    title: "Caso «VMAT2» · receptor 8T69", phase, now: "Evaluando 2 de 3 · última Vina −6.2",
    steps: [{ label: "Caso", state: "done" }, { label: "Moléculas", state: "running" }, { label: "Entrega", state: "pending" }],
    molecules: [{ name: "cafeína", state: "done", vina: -6.2, meets: false }, { name: "cetanserina", state: "running", vina: null, meets: false }],
    ...extra,
  });

  it("el progreso del plan tiene una forma cerrada", () => {
    expect(progresoDelChat({ type: "molchat-ui-progress", progress: plan("running") })?.molecules).toHaveLength(2);
    expect(progresoDelChat({ type: "molchat-ui-progress", progress: null })).toBeNull();
    for (const malo of [plan("pensando"), plan("running", { extra: 1 }), plan("running", { now: "a\nb" }),
      plan("running", { molecules: [{ name: "x", state: "done", vina: "−6", meets: false }] }),
      plan("running", { molecules: new Array(13).fill({ name: "x", state: "done", vina: null, meets: false }) }),
      plan("running", { steps: [{ label: "<b>x</b>".repeat(20), state: "done" }] })]) {
      expect(progresoDelChat({ type: "molchat-ui-progress", progress: malo })).toBeNull();
    }
    expect(progresoDelChat({ type: "molchat-ui-progress", progress: plan("running"), extra: 1 })).toBeNull();
  });

  it("mientras el plan maneja la aplicación se ven el cartel y el cursor de MolChat, y la burbuja enseña el plan", async () => {
    await abrir();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "molchat_host_minimizar" }));
    mensaje(SESION.url, { type: "molchat-ui-status", state: "working", text: "Evaluando 2 de 3 · última Vina −6.2" });
    mensaje(SESION.url, { type: "molchat-ui-progress", progress: plan("running") });
    expect(screen.getByTestId("molchat-piloto").textContent).toContain("molchat_piloto");
    const burbuja = screen.getByRole("button", { name: "opt_ai_chat_open: Evaluando 2 de 3 · última Vina −6.2" });
    expect(within(burbuja).getByText("cafeína")).not.toBeNull();
    expect(within(burbuja).getByText("-6.20")).not.toBeNull();
    expect(within(burbuja).getByText("1/2")).not.toBeNull();
    // El cursor sale de la esquina de MolChat y va al control sobre el que actúa la pestaña.
    const cursor = document.querySelector(".molchat-piloto-cursor") as HTMLElement;
    expect(cursor).not.toBeNull();
    const boton = document.createElement("button");
    boton.getBoundingClientRect = () => ({ left: 100, top: 200, width: 80, height: 40, right: 180, bottom: 240, x: 100, y: 200, toJSON: () => ({}) });
    document.body.appendChild(boton);
    vi.useFakeTimers();
    try {
      apuntarCursorDelChat(boton, true);
      vi.advanceTimersByTime(900);
    } finally { vi.useRealTimers(); }
    await waitFor(() => expect(cursor.style.transform).toBe("translate(140px, 220px)"));
    // Terminado, el marco y el cartel se van; la burbuja dice que terminó.
    mensaje(SESION.url, { type: "molchat-ui-progress", progress: plan("done") });
    expect(screen.queryByTestId("molchat-piloto")).toBeNull();
    expect(document.querySelector(".molchat-piloto-marco")).toBeNull();
  });

  it("un progreso de otro origen no enciende el piloto", async () => {
    await abrir();
    mensaje("https://evil.example.com", { type: "molchat-ui-progress", progress: plan("running") });
    expect(screen.queryByTestId("molchat-piloto")).toBeNull();
  });
});

describe("selectores deterministas de Planes", () => {
  it("lista los casos existentes de la cuenta actual y rechaza orígenes externos", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      detail.respond([
        { id: "c-1", name: "VMAT2 serie" },
        { id: "", name: "inválido" },
      ]);
    });
    window.addEventListener("molchat-list-cases", listener);
    const req = { type: "molchat-host-message", kind: "list_cases", request_id: "1".repeat(32) };
    mensaje("https://evil.example.com", req);
    expect(listener).not.toHaveBeenCalled();
    mensaje(SESION.url, req);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(postea).toHaveBeenCalledWith(
      { type: "molchat-cases-result", request_id: "1".repeat(32), cases: [{ id: "c-1", name: "VMAT2 serie" }] },
      SESION.url,
    );
    window.removeEventListener("molchat-list-cases", listener);
  });

  it("abre el modal real del catálogo de receptores y devuelve el receptor elegido", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const req = {
      type: "molchat-host-message",
      kind: "pick_receptor",
      request_id: "2".repeat(32),
      current_pdb_id: "-",
    };
    mensaje("https://evil.example.com", req);
    expect(screen.queryByTestId("mock-target-selector-modal")).toBeNull();
    mensaje(SESION.url, req);
    const modal = await screen.findByTestId("mock-target-selector-modal");
    await waitFor(() => expect(modal).toBeTruthy());
    fireEvent.click(within(modal).getByRole("button", { name: "Elegir 8T69" }));
    await waitFor(() =>
      expect(postea).toHaveBeenCalledWith(
        {
          type: "molchat-receptor-picked",
          request_id: "2".repeat(32),
          status: "picked",
          pdb_id: "8T69",
          name: "VMAT2",
        },
        SESION.url,
      ),
    );
    expect(screen.queryByTestId("mock-target-selector-modal")).toBeNull();
  });
});

describe("modo acoplado (split-pane) y expiración de confirmaciones", () => {
  it("acopla en escritorio >=1280px, expone --molchat-dock-width y alterna a flotante", async () => {
    const prevWidth = window.innerWidth;
    window.localStorage.removeItem("molchat-panel-acoplado");
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      await abrir("review");
      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("data-docked")).toBe("true");
      expect(dialog.getAttribute("aria-modal")).toBe("false");
      expect(document.documentElement.style.getPropertyValue("--molchat-dock-width")).toBe("420px");
      fireEvent.click(screen.getByRole("button", { name: "molchat_host_flotar" }));
      await waitFor(() => expect(dialog.getAttribute("data-docked")).toBe("false"));
      expect(document.documentElement.style.getPropertyValue("--molchat-dock-width")).toBe("0px");
      expect(window.localStorage.getItem("molchat-panel-acoplado")).toBe("0");
      fireEvent.click(screen.getByRole("button", { name: "molchat_host_acoplar" }));
      await waitFor(() => expect(dialog.getAttribute("data-docked")).toBe("true"));
      expect(document.documentElement.style.getPropertyValue("--molchat-dock-width")).toBe("420px");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: prevWidth });
      window.localStorage.removeItem("molchat-panel-acoplado");
    }
  });

  it("retira una tarjeta de confirmación expirada cuando MolChat envía cancel_pending_action", async () => {
    await abrir("review");
    const reqId = "c".repeat(32);
    mensaje(SESION.url, { type: "molchat-host-message", kind: "evaluate_case", request_id: reqId, case_name: "caso-expirado" });
    expect(screen.getByRole("button", { name: "molchat_confirm_aprobar" })).toBeTruthy();
    // Un origen externo no puede cancelar la tarjeta.
    mensaje("https://evil.example.com", { type: "molchat-host-message", kind: "cancel_pending_action", request_id: reqId });
    expect(screen.getByRole("button", { name: "molchat_confirm_aprobar" })).toBeTruthy();
    // El iframe sí puede retirarla al expirar el timeout.
    mensaje(SESION.url, { type: "molchat-host-message", kind: "cancel_pending_action", request_id: reqId });
    await waitFor(() => expect(screen.queryByRole("button", { name: "molchat_confirm_aprobar" })).toBeNull());
    // Un request_id ya cancelado/expirado tampoco se ejecuta si llega tarde.
    const lateId = "e".repeat(32);
    const createSpy = vi.fn();
    window.addEventListener("molchat-create-case", createSpy);
    try {
      mensaje(SESION.url, { type: "molchat-host-message", kind: "cancel_pending_action", request_id: lateId });
      mensaje(SESION.url, { type: "molchat-host-message", kind: "create_case", request_id: lateId, name: "tardio" });
      expect(createSpy).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "molchat_confirm_aprobar" })).toBeNull();
    } finally {
      window.removeEventListener("molchat-create-case", createSpy);
    }
  });

  it("DEC-02 y H2-04: confirmación al pie (después del iframe) y modo flotante no-modal cerrable con Escape", async () => {
    const prevWidth = window.innerWidth;
    window.localStorage.setItem("molchat-panel-acoplado", "0");
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      await abrir("review");
      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("data-docked")).toBe("false");
      expect(dialog.getAttribute("aria-modal")).toBe("false");
      const iframe = screen.getByTitle("molchat_host_titulo");
      mensaje(SESION.url, { type: "molchat-host-message", kind: "evaluate_case", request_id: "d".repeat(32), case_name: "caso-pie" });
      const card = screen.getByTestId("molchat-host-confirm-card");
      // DEC-02: la tarjeta del host va DESPUÉS del iframe en el DOM (al pie del panel).
      expect(Boolean(iframe.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
      // H2-04: Escape cierra el panel flotante aunque no sea modal.
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: prevWidth });
      window.localStorage.removeItem("molchat-panel-acoplado");
    }
  });

  it("arranca en modo Asistido por defecto (acciones del caso automáticas sin activar barra Turbo)", async () => {
    await abrir();
    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      detail.respond({ status: "started", task_id: "task-assisted-1" });
    });
    window.addEventListener("molchat-evaluate-case", listener);
    try {
      expect(screen.queryByTestId("molchat-host-turbo-bar")).toBeNull();
      mensaje(SESION.url, { type: "molchat-host-message", kind: "evaluate_case", request_id: "a".repeat(32), case_name: "caso-asistido" });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("molchat-host-confirm-card")).toBeNull();
      expect(postea).toHaveBeenCalledWith(
        { type: "molchat-evaluation-result", request_id: "a".repeat(32), status: "started", task_id: "task-assisted-1" },
        SESION.url,
      );
      // Cambiar de Asistido a Pedir revisión desde el selector es inmediato y reactiva la confirmación del host.
      mensaje(SESION.url, { type: "molchat-host-message", kind: "set_execution_mode", mode: "review" });
      await waitFor(() => expect(postea).toHaveBeenCalledWith(
        expect.objectContaining({ type: "molchat-host-session", execution_mode: "review" }),
        SESION.url,
      ));
      mensaje(SESION.url, { type: "molchat-host-message", kind: "evaluate_case", request_id: "b".repeat(32), case_name: "caso-rev" });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("molchat-host-confirm-card")).toBeTruthy();
    } finally {
      window.removeEventListener("molchat-evaluate-case", listener);
    }
  });

  it("DEC-03: modo Turbo requiere confirmación en el host, auto-ejecuta acciones no destructivas y se revoca en 1 clic", async () => {
    window.localStorage.removeItem("molchat:exec-mode:v1:test-owner");
    try {
      await abrir();
      const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
      const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
      const listener = vi.fn((event: Event) => {
        const detail = (event as CustomEvent).detail;
        detail.handled = true;
        detail.respond({ status: "started", task_id: "task-turbo-1" });
      });
      window.addEventListener("molchat-evaluate-case", listener);
      try {
        // El iframe pide cambiar a Turbo: NO se activa solo; el host muestra confirmación propia.
        mensaje(SESION.url, { type: "molchat-host-message", kind: "set_execution_mode", mode: "turbo" });
        const turboConfirm = screen.getByTestId("molchat-host-turbo-confirm");
        expect(turboConfirm).toBeTruthy();
        expect(screen.queryByTestId("molchat-host-turbo-bar")).toBeNull();

        // El usuario confirma fuera del iframe en la tarjeta del host.
        fireEvent.click(within(turboConfirm).getByRole("button", { name: "molchat_turbo_confirm_aprobar" }));
        await waitFor(() => expect(screen.getByTestId("molchat-host-turbo-bar")).toBeTruthy());
        expect(postea).toHaveBeenCalledWith(
          expect.objectContaining({ type: "molchat-host-session", execution_mode: "turbo" }),
          SESION.url,
        );

        // En Turbo, evaluate_case se ejecuta automáticamente sin frenar en tarjeta manual.
        mensaje(SESION.url, { type: "molchat-host-message", kind: "evaluate_case", request_id: "e".repeat(32), case_name: "caso-turbo" });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId("molchat-host-confirm-card")).toBeNull();

        // Revocación instantánea en 1 clic vuelve a Pedir revisión.
        fireEvent.click(within(screen.getByTestId("molchat-host-turbo-bar")).getByRole("button", { name: "molchat_turbo_detener" }));
        await waitFor(() => expect(screen.queryByTestId("molchat-host-turbo-bar")).toBeNull());
        mensaje(SESION.url, { type: "molchat-host-message", kind: "evaluate_case", request_id: "f".repeat(32), case_name: "caso-review" });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId("molchat-host-confirm-card")).toBeTruthy();
      } finally {
        window.removeEventListener("molchat-evaluate-case", listener);
      }
    } finally {
      window.localStorage.removeItem("molchat:exec-mode:v1:test-owner");
    }
  });

  it("sincroniza el permiso de micrófono con el comando nativo de Tauri y responde al iframe", async () => {
    const invokeMock = vi.fn().mockResolvedValue(true);
    const prevTauri = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke: invokeMock } };
    try {
      await abrir();
      invokeMock.mockClear();
      const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
      const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

      const reqAllow = "1".repeat(32);
      mensaje(SESION.url, {
        type: "molchat-host-message",
        kind: "set_voice_permission",
        request_id: reqAllow,
        state: "allowed",
      });
      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith("molchat_set_microphone_permission", {
          enabled: true,
          origin: SESION.url,
        }),
      );
      await waitFor(() =>
        expect(postea).toHaveBeenCalledWith(
          { type: "molchat-voice-permission-result", request_id: reqAllow, enabled: true },
          SESION.url,
        ),
      );

      const reqDeny = "2".repeat(32);
      mensaje(SESION.url, {
        type: "molchat-host-message",
        kind: "set_voice_permission",
        request_id: reqDeny,
        state: "denied",
      });
      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith("molchat_set_microphone_permission", {
          enabled: false,
          origin: SESION.url,
        }),
      );
      await waitFor(() =>
        expect(postea).toHaveBeenCalledWith(
          { type: "molchat-voice-permission-result", request_id: reqDeny, enabled: false },
          SESION.url,
        ),
      );

      // Mensajes de otro origen o con estado inválido se ignoran.
      const callsBefore = invokeMock.mock.calls.length;
      mensaje("https://evil.example.com", {
        type: "molchat-host-message",
        kind: "set_voice_permission",
        request_id: "3".repeat(32),
        state: "allowed",
      });
      mensaje(SESION.url, {
        type: "molchat-host-message",
        kind: "set_voice_permission",
        request_id: "4".repeat(32),
        state: "maybe",
      });
      expect(invokeMock).toHaveBeenCalledTimes(callsBefore);

      // Al desconectar, también revoca el permiso nativo.
      mensaje(SESION.url, { type: "molchat-ui-disconnected" });
      await waitFor(() =>
        expect(invokeMock).toHaveBeenLastCalledWith("molchat_set_microphone_permission", {
          enabled: false,
          origin: SESION.url,
        }),
      );
    } finally {
      if (prevTauri === undefined) {
        delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
      } else {
        (window as unknown as { __TAURI__?: unknown }).__TAURI__ = prevTauri;
      }
    }
  });

  it("coloca el aviso de Turbo arriba del chat y permite cerrarlo con X sin desactivar Turbo", async () => {
    await abrir("turbo");
    const iframe = screen.getByTitle("molchat_host_titulo");
    const turboBar = screen.getByTestId("molchat-host-turbo-bar");
    // El aviso va ANTES del iframe en el DOM (arriba del chat, no debajo del compositor).
    expect(Boolean(turboBar.compareDocumentPosition(iframe) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    fireEvent.click(screen.getByTestId("molchat-host-turbo-dismiss"));
    expect(screen.queryByTestId("molchat-host-turbo-bar")).toBeNull();
    // Turbo sigue activo (evaluate_case se auto-ejecuta).
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      detail.respond({ status: "started", task_id: "t-dismiss-1" });
    });
    window.addEventListener("molchat-evaluate-case", listener);
    try {
      mensaje(SESION.url, { type: "molchat-host-message", kind: "evaluate_case", request_id: "9".repeat(32), case_name: "caso-t" });
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("molchat-evaluate-case", listener);
    }
  });

  it("oculta el botón flotante en modo acoplado, lo desplaza junto al panel flotante y lo regresa a la esquina al cerrar", async () => {
    const prevWidth = window.innerWidth;
    window.localStorage.removeItem("molchat-panel-acoplado");
    window.localStorage.removeItem("molchat-burbuja-posicion");
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      await abrir("assisted");
      // En modo acoplado (split-pane), el FAB se oculta para no tapar la barra de acciones de <main>.
      const fabHidden = document.querySelector('button[aria-controls="molchat-host-panel"]') as HTMLButtonElement;
      expect(fabHidden).not.toBeNull();
      expect(fabHidden.hidden).toBe(true);

      // Al pasar a modo flotante, el FAB reaparece desplazado a la izquierda del panel (420 + 16 = 436 px).
      fireEvent.click(screen.getByRole("button", { name: "molchat_host_flotar" }));
      await waitFor(() => expect(fabHidden.hidden).toBe(false));
      expect(fabHidden.style.right).toBe("436px");

      // Al cerrar el panel flotante, el FAB regresa a la esquina derecha (16 px).
      fireEvent.click(fabHidden);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(fabHidden.hidden).toBe(false);
      expect(fabHidden.style.right).toBe("16px");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: prevWidth });
      window.localStorage.removeItem("molchat-panel-acoplado");
    }
  });

  it("despacha run_batch_cohort hacia /evaluation/batch y acota el piloto automático a su pestaña activa", async () => {
    expect(cohorteDelChat("basura")).toBeNull();
    expect(cohorteDelChat(JSON.stringify({ target_pdb_id: "8T69", name: "Serie", molecules: [{ name: "A", smiles: "CCO" }] }))?.target_pdb_id).toBe("8T69");
    expect(rutaPara({ kind: "open_batch", batch_id: "run-1" })).toBe("/evaluation/batch");

    const { rerender } = render(<MolChatHostMount />);
    fireEvent.click(screen.getByRole("button", { name: "opt_ai_chat_open" }));
    await waitFor(() => expect(screen.queryByTitle("molchat_host_titulo")).not.toBeNull());

    const iframe = screen.getByTitle("molchat_host_titulo") as HTMLIFrameElement;
    const postea = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail;
      detail.handled = true;
      detail.respond({ status: "started", run_id: "run_cohort_99", cohort_id: "coh_99" });
    });
    window.addEventListener("molchat-run-cohort", listener);
    try {
      const payload = JSON.stringify({
        target_pdb_id: "8T69",
        name: "Batch VMAT2",
        molecules: [{ name: "A", smiles: "CCO" }, { name: "B", smiles: "CCN" }],
      });
      const reqId = "7".repeat(32);
      mensaje(SESION.url, { type: "molchat-host-message", kind: "run_batch_cohort", request_id: reqId, payload });
      expect(push).toHaveBeenCalledWith("/evaluation/batch");
      expect(listener).toHaveBeenCalledTimes(1);
      expect(postea).toHaveBeenCalledWith(
        { type: "molchat-batch-result", request_id: reqId, status: "started", run_id: "run_cohort_99", cohort_id: "coh_99" },
        SESION.url,
      );

      // En /evaluation (otra pestaña), el marco de Batch NO tapa la pantalla.
      expect(screen.queryByTestId("molchat-piloto")).toBeNull();

      // Al navegar a /evaluation/batch, el marco y el cartel aparecen inmediatamente.
      currentPath = "/evaluation/batch";
      rerender(<MolChatHostMount />);
      expect(screen.getByTestId("molchat-piloto")).toBeTruthy();

      // Si el usuario sale a /moldex, el marco se oculta; al volver a /evaluation/batch, reaparece.
      currentPath = "/moldex";
      rerender(<MolChatHostMount />);
      expect(screen.queryByTestId("molchat-piloto")).toBeNull();

      currentPath = "/evaluation/batch";
      rerender(<MolChatHostMount />);
      expect(screen.getByTestId("molchat-piloto")).toBeTruthy();

      // Cuando la corrida pasa a segundo plano (phase: "rendering"), el marco sigue sin cursor.
      window.dispatchEvent(new CustomEvent("molchat-batch-progress", {
        detail: {
          title: "Batch · 8T69",
          phase: "rendering",
          now: "Cribado en curso en Batch (1/2)",
          steps: [{ label: "Ejecutar", state: "running" }],
          molecules: [{ name: "A", state: "done", vina: null, meets: false }],
        },
      }));
      await waitFor(() => expect(screen.getByTestId("molchat-piloto").textContent).toContain("Cribado en curso en Batch (1/2)"));
      expect(document.querySelector(".molchat-piloto-cursor")).toBeNull();

      // Comprobación unitaria del enrutado de Evaluación.
      expect(rutaActivaParaProgreso({ title: "T", phase: "running", now: "N", steps: [], molecules: [] }, "/evaluation")).toBe(true);
      expect(rutaActivaParaProgreso({ title: "T", phase: "running", now: "N", steps: [], molecules: [] }, "/evaluation/batch")).toBe(false);
      expect(rutaActivaParaProgreso({ title: "T", phase: "running", now: "N", steps: [], molecules: [] }, "/moldex")).toBe(false);
    } finally {
      window.removeEventListener("molchat-run-cohort", listener);
    }
  });
});



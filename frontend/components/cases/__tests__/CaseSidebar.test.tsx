import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sortCaseEntries } from "../../../lib/cases/repository";
import type { CaseIndexEntry } from "../../../lib/cases/types";
import { casos } from "../../../context/traducciones/casos";
import { CaseSidebar, formatEvaluationActivity } from "../CaseSidebar";

const translateEnglish = (key: string, values: Record<string, string | number> = {}) => {
  let text = casos.en[key] ?? key;
  for (const [name, value] of Object.entries(values)) {
    text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function caseEntry(
  id: string,
  createdAt: string,
  overrides: Partial<CaseIndexEntry> = {},
): CaseIndexEntry {
  return {
    id,
    name: id,
    status: "review",
    createdAt,
    updatedAt: createdAt,
    lastOpenedAt: createdAt,
    archived: false,
    storageMode: "browser",
    ...overrides,
  };
}

function props(cases: readonly CaseIndexEntry[]) {
  return {
    cases,
    activeCaseId: null,
    loading: false,
    onSelect: vi.fn(),
    onCreate: vi.fn(),
    onArchive: vi.fn(),
    onRecover: vi.fn(),
    canReveal: false,
    workLocked: false,
  };
}

describe("CaseSidebar", () => {
  it("localiza el estado y la fecha relativa de una evaluación", () => {
    const evaluated = caseEntry("saved-case", "2026-08-01T10:00:00.000Z", {
      activeRun: {
        taskId: "run-1",
        executionState: "completed",
        startedAt: "2026-08-26T10:00:00.000Z",
      },
    });
    const now = Date.parse("2026-08-26T12:00:00.000Z");

    expect(formatEvaluationActivity(evaluated, now, translateEnglish, "en-US")).toBe("evaluated 2 hr ago");
    expect(formatEvaluationActivity(caseEntry("empty", "2026-08-01T10:00:00.000Z"), now, translateEnglish, "en-US"))
      .toBe("no evaluations");
    const cancelled = caseEntry("cancelled-case", "2026-08-01T10:00:00.000Z", {
      activeRun: { taskId: "run-c", executionState: "cancelled", startedAt: "2026-08-26T10:00:00.000Z" },
    });
    const failed = caseEntry("failed-case", "2026-08-01T10:00:00.000Z", {
      activeRun: { taskId: "run-f", executionState: "failed", startedAt: "2026-08-26T10:00:00.000Z" },
    });
    expect(formatEvaluationActivity(cancelled, now, translateEnglish, "en-US")).toBe("canceled 2 hr ago");
    expect(formatEvaluationActivity(failed, now, translateEnglish, "en-US")).toBe("failed 2 hr ago");
  });

  it("muestra tiempo desde la última evaluación, no desde la última apertura", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-26T12:00:00.000Z"));
    const evaluated = caseEntry("Caso evaluado", "2026-08-01T10:00:00.000Z", {
      lastOpenedAt: "2026-08-26T11:59:59.000Z",
      activeRun: {
        taskId: "run-1",
        executionState: "completed",
        startedAt: "2026-08-26T10:00:00.000Z",
      },
    });

    render(<CaseSidebar {...props([evaluated])} />);

    expect(screen.getByText(/en revisión · evaluada hace 2 h/i)).toBeInTheDocument();
    expect(screen.queryByText(/hace instantes/i)).not.toBeInTheDocument();
  });

  it("seleccionar sólo cambia el caso activo y no promueve su fila", () => {
    const older = caseEntry("Caso antiguo", "2026-08-01T10:00:00.000Z");
    const newer = caseEntry("Caso nuevo", "2026-08-20T10:00:00.000Z");
    const onSelect = vi.fn();
    const initial = sortCaseEntries([older, newer]);
    const { rerender } = render(
      <CaseSidebar {...props(initial)} onSelect={onSelect} />,
    );

    const oldCaseButton = screen.getByText("Caso antiguo").closest("button");
    expect(oldCaseButton).not.toBeNull();
    fireEvent.click(oldCaseButton as HTMLButtonElement);
    expect(onSelect).toHaveBeenCalledWith("Caso antiguo");

    const reopened = { ...older, lastOpenedAt: "2026-08-26T12:00:00.000Z" };
    rerender(
      <CaseSidebar
        {...props(sortCaseEntries([reopened, newer]))}
        activeCaseId="Caso antiguo"
        onSelect={onSelect}
      />,
    );

    const caseButtons = within(screen.getByRole("navigation", { name: "Casos" }))
      .getAllByRole("button")
      .filter((button) => button.textContent?.includes("Caso "));
    expect(caseButtons.map((button) => button.textContent)).toEqual([
      expect.stringContaining("Caso nuevo"),
      expect.stringContaining("Caso antiguo"),
    ]);
    expect(screen.getByText("Caso antiguo").closest("button")).toHaveAttribute("aria-current", "page");
  });

  it("declara cuando un caso todavía no tiene evaluaciones", () => {
    render(<CaseSidebar {...props([caseEntry("Caso vacío", "2026-08-20T10:00:00.000Z")])} />);
    expect(screen.getByText(/en revisión · sin evaluaciones/i)).toBeInTheDocument();
  });

  it("mientras el centro enseña «Crear un caso», la cabecera no repite «Nuevo caso»", () => {
    const uno = [caseEntry("Primero", "2026-08-20T10:00:00.000Z")];
    const oculto = render(<CaseSidebar {...props(uno)} showCreate={false} />);
    expect(screen.queryByRole("button", { name: /nuevo caso/i })).toBeNull();
    oculto.unmount();
    render(<CaseSidebar {...props(uno)} showCreate />);
    expect(screen.getByRole("button", { name: /nuevo caso/i })).toBeInTheDocument();
  });

  it("los fijados salen arriba, en su subsección, con la chincheta a la vista", () => {
    const onTogglePin = vi.fn();
    const filas = sortCaseEntries([
      caseEntry("A", "2026-08-03T10:00:00.000Z"),
      caseEntry("B", "2026-08-02T10:00:00.000Z"),
      caseEntry("C", "2026-08-01T10:00:00.000Z"),
    ]);
    render(<CaseSidebar {...props(filas)} pinnedIds={["C"]} onTogglePin={onTogglePin} />);
    const fijados = screen.getByRole("list", { name: "Fijados" });
    expect(within(fijados).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("C")]);
    const activos = screen.getByRole("list", { name: "Casos activos" });
    expect(within(activos).getAllByRole("listitem")).toHaveLength(2);
    expect(within(fijados).getByRole("button", { name: "Quitar «C» de fijados" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(activos).getByRole("button", { name: "Fijar «A» arriba" }));
    expect(onTogglePin).toHaveBeenCalledWith("A");
  });

  it("control: sin fijados no hay subsección «Fijados»", () => {
    render(<CaseSidebar {...props([caseEntry("A", "2026-08-03T10:00:00.000Z")])} onTogglePin={vi.fn()} />);
    expect(screen.queryByRole("list", { name: "Fijados" })).toBeNull();
  });

  it("el «⋮» reúne fijar, renombrar, archivar y eliminar, y se maneja con teclado", () => {
    const onArchive = vi.fn();
    const onDelete = vi.fn();
    render(<CaseSidebar {...props([caseEntry("Serie", "2026-08-03T10:00:00.000Z", { storageMode: "folder", path: "C:/casos/Serie" })])}
      onArchive={onArchive} onDelete={onDelete} onTogglePin={vi.fn()} onRename={vi.fn()} onReveal={vi.fn()} canReveal />);
    const trigger = screen.getByRole("button", { name: "Opciones de «Serie»" });
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "Opciones de «Serie»" });
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Fijar arriba", "Renombrar", "Mostrar en el Explorador", "Archivar (reversible)", "Eliminar (a la Papelera)",
    ]);
    expect(document.activeElement).toBe(within(menu).getAllByRole("menuitem")[0]);
    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement).toHaveTextContent("Eliminar (a la Papelera)");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Eliminar (a la Papelera)" }));
    expect(screen.queryByRole("menu")).toBeNull();
    // No se borra nada hasta confirmar en el diálogo accesible.
    expect(onDelete).not.toHaveBeenCalled();
    const dialogo = screen.getByRole("alertdialog", { name: "¿Enviar el caso a la Papelera?" });
    expect(dialogo).toHaveTextContent("Serie");
    expect(within(dialogo).getByRole("button", { name: "Cancelar" })).toHaveFocus();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Enviar a la Papelera" }));
    expect(onDelete).toHaveBeenCalledWith("Serie");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("cancelar la eliminación deja el caso intacto y cierra el diálogo", () => {
    const onDelete = vi.fn();
    render(<CaseSidebar {...props([caseEntry("Serie", "2026-08-03T10:00:00.000Z", {
      storageMode: "folder", path: "C:/casos/Serie", runCount: 3,
    })])} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole("button", { name: "Opciones de «Serie»" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Eliminar (a la Papelera)" }));
    const dialogo = screen.getByRole("alertdialog");
    expect(dialogo).toHaveTextContent("3 corridas");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("el diálogo declara el número de corridas cuando el caso lo conoce", () => {
    render(<CaseSidebar {...props([caseEntry("Serie", "2026-08-03T10:00:00.000Z", {
      storageMode: "folder", path: "C:/casos/Serie", runCount: 1,
    })])} onDelete={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Opciones de «Serie»" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Eliminar (a la Papelera)" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("1 corrida");
  });

  it("con trabajo en curso, eliminar está desactivado y dice por qué", () => {
    render(<CaseSidebar {...props([caseEntry("Serie", "2026-08-03T10:00:00.000Z", { storageMode: "folder" })])}
      onDelete={vi.fn()} workLocked workLockedReason="Hay una evaluación en curso." />);
    fireEvent.click(screen.getByRole("button", { name: "Opciones de «Serie»" }));
    const eliminar = screen.getByRole("menuitem", { name: "Eliminar (a la Papelera)" });
    expect(eliminar).toBeDisabled();
    expect(eliminar).toHaveAttribute("title", "Hay una evaluación en curso.");
  });

  it("renombrar en la fila: Enter guarda una sola vez y Escape deja el nombre", () => {
    const onRename = vi.fn().mockResolvedValue(true);
    render(<CaseSidebar {...props([caseEntry("Serie", "2026-08-03T10:00:00.000Z")])} onRename={onRename} />);
    const abrirRenombrar = () => {
      fireEvent.click(screen.getByRole("button", { name: "Opciones de «Serie»" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Renombrar" }));
      return screen.getByRole("textbox", { name: "Nuevo nombre de «Serie»" });
    };
    let campo = abrirRenombrar();
    expect(campo).toHaveValue("Serie");
    fireEvent.change(campo, { target: { value: "  Serie VMAT2  " } });
    fireEvent.keyDown(campo, { key: "Enter" });
    fireEvent.blur(campo);
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("Serie", "Serie VMAT2");

    campo = abrirRenombrar();
    fireEvent.change(campo, { target: { value: "Otro" } });
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox", { name: "Nuevo nombre de «Serie»" })).toBeNull();
  });

  it("sin ningún caso no ofrece «Nuevo caso»: el único botón es el de la pantalla central", () => {
    const vacia = render(<CaseSidebar {...props([])} />);
    expect(screen.queryByRole("button", { name: /nuevo caso/i })).toBeNull();
    vacia.unmount();
    // Control positivo: con un caso, el botón vuelve.
    const onCreate = vi.fn();
    render(<CaseSidebar {...props([caseEntry("Primero", "2026-08-20T10:00:00.000Z")])} onCreate={onCreate} />);
    fireEvent.click(screen.getByRole("button", { name: /nuevo caso/i }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});

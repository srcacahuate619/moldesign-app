import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmDialog } from "../ConfirmDialog";

afterEach(() => vi.restoreAllMocks());

function props(overrides: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
  return {
    open: true,
    title: "¿Eliminar?",
    description: "Esta acción enviará el caso a la Papelera.",
    confirmLabel: "Eliminar",
    cancelLabel: "Cancelar",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

describe("ConfirmDialog", () => {
  it("es un alertdialog accesible con etiqueta, descripción y foco inicial en cancelar", () => {
    render(<ConfirmDialog {...props()} danger />);

    const dialogo = screen.getByRole("alertdialog", { name: "¿Eliminar?" });
    expect(dialogo).toHaveAttribute("aria-modal", "true");
    const titleId = dialogo.getAttribute("aria-labelledby");
    const descId = dialogo.getAttribute("aria-describedby");
    expect(titleId).toBeTruthy();
    expect(descId).toBeTruthy();
    expect(document.getElementById(titleId!)).toHaveTextContent("¿Eliminar?");
    expect(document.getElementById(descId!)).toHaveTextContent("Esta acción enviará el caso a la Papelera.");
    expect(screen.getByRole("button", { name: "Cancelar" })).toHaveFocus();
  });

  it("llama a onConfirm y a onCancel sin cerrar por su cuenta", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDialog {...props({ onConfirm, onCancel })} />);

    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Escape cancela y no confirma; con busy no se puede cerrar", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const { rerender } = render(<ConfirmDialog {...props({ onCancel, onConfirm })} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    const onCancelBusy = vi.fn();
    rerender(<ConfirmDialog {...props({ onCancel: onCancelBusy, busy: true })} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancelBusy).not.toHaveBeenCalled();
  });

  it("inicialFocus confirm enfoca el botón de confirmar sólo si se pide", () => {
    render(<ConfirmDialog {...props({ initialFocus: "confirm" })} />);
    expect(screen.getByRole("button", { name: "Eliminar" })).toHaveFocus();
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it } from "vitest";
import { useModalFocus } from "../useModalFocus";

function Modal({ name, onClose, children, busy = false }: {
  name: string; onClose: () => void; children?: React.ReactNode; busy?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, { onClose, canClose: !busy });
  return <div ref={panel} role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
    <button onClick={onClose}>{name} cerrar</button>
    {children}
    <button disabled>Deshabilitado</button>
    <button hidden>Oculto</button>
    <button>{name} último</button>
  </div>;
}

function Example({ busy = false }: { busy?: boolean }) {
  const [parent, setParent] = useState(false);
  const [child, setChild] = useState(false);
  const [query, setQuery] = useState("");
  return <>
    <button onClick={() => setParent(true)}>Abrir</button>
    {parent && <Modal name="Padre" onClose={() => setParent(false)} busy={busy}>
      <button onClick={() => setChild(true)}>Abrir hijo</button>
      <input aria-label="Buscar" value={query} data-consumes-escape={query ? "" : undefined}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.preventDefault();
            setQuery("");
          }
        }} />
    </Modal>}
    {child && <Modal name="Hijo" onClose={() => setChild(false)} />}
  </>;
}

function press(element: HTMLElement, key: string, shiftKey = false) {
  element.focus();
  fireEvent.keyDown(element, { key, shiftKey });
}

describe("useModalFocus", () => {
  it("contiene Tab y Mayús+Tab y restaura el disparador", () => {
    render(<Example />);
    const opener = screen.getByText("Abrir");
    opener.focus();
    fireEvent.click(opener);
    const first = screen.getByText("Padre cerrar");
    const last = screen.getByText("Padre último");
    expect(document.activeElement).toBe(first);
    press(last, "Tab");
    expect(document.activeElement).toBe(first);
    press(first, "Tab", true);
    expect(document.activeElement).toBe(last);
    press(last, "Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe("");
  });

  it("cede Escape al control que lo consume y cierra con el siguiente Escape", () => {
    render(<Example />);
    const opener = screen.getByText("Abrir");
    opener.focus();
    fireEvent.click(opener);
    const search = screen.getByRole<HTMLInputElement>("textbox", { name: "Buscar" });
    fireEvent.change(search, { target: { value: "consulta" } });
    press(search, "Escape");
    expect(search.value).toBe("");
    expect(screen.getByRole("dialog", { name: "Padre" })).toBeTruthy();
    expect(document.activeElement).toBe(search);
    press(search, "Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("reserva Escape para el hijo y conserva el bloqueo hasta cerrar el padre", () => {
    render(<Example busy />);
    const opener = screen.getByText("Abrir");
    opener.focus();
    fireEvent.click(opener);
    const child = screen.getByText("Abrir hijo");
    child.focus();
    fireEvent.click(child);
    expect(document.body.style.overflow).toBe("hidden");
    press(screen.getByText("Hijo cerrar"), "Escape");
    expect(screen.queryByRole("dialog", { name: "Hijo" })).toBeNull();
    expect(document.activeElement).toBe(child);
    expect(document.body.style.overflow).toBe("hidden");
    press(child, "Escape");
    expect(screen.getByRole("dialog", { name: "Padre" })).toBeTruthy();
    fireEvent.click(screen.getByText("Padre cerrar"));
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe("");
  });
});

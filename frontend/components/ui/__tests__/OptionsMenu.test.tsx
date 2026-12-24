import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const routerPush = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: routerPush }) }));
import { OptionsMenu } from "../OptionsMenu";

vi.mock("../../../lib/auth", () => ({
  useAuth: () => ({ user: { user_id: "test-user" } }),
}));

vi.mock("../../../context/ThemeContext", () => ({
  useTheme: () => ({ theme: "dark", toggleTheme: vi.fn() }),
}));

vi.mock("../../../context/LanguageContext", () => ({
  LANGUAGES: [
    { code: "es", flag: "🇲🇽", name: "Español" },
    { code: "en", flag: "🇺🇸", name: "English" },
  ],
  useLanguage: () => ({
    locale: "es",
    setLocale: vi.fn(),
    currentLanguage: { code: "es", flag: "🇲🇽", name: "Español" },
    // SOL-15: el componente ya pinta por t(); el mock tiene que traer las
    // claves que usa, o devuelve la clave cruda y el botón se vuelve
    // imposible de encontrar.
    t: (key: string, values?: Record<string, string | number>) => {
      let texto = ({
        support: "Soporte",
        ev_opciones: "Opciones",
        pn_soporte_error: "Si una evaluación falla, adjunta el identificador.",
        op_menu_support: "Soporte y ayuda",
        op_menu_back_options: "Volver a opciones",
        op_faq: "Preguntas frecuentes",
        op_menu_data_backup: "Datos y respaldo",
        pn_exportar_json: "Exportar JSON",
        pn_exportar_csv: "Exportar CSV",
        op_frontend_159: "No se pudieron exportar los datos locales.",
        op_frontend_160: "¿Borrar las fichas, los receptores y el historial del almacenamiento local heredado? Los casos de estudio se conservan.",
        op_menu_clear_legacy: "Limpiar datos locales heredados",
        op_menu_clear_legacy_titulo: "¿Borrar los datos locales heredados?",
        op_menu_clear_legacy_confirmar: "Borrar datos heredados",
        op_menu_heredados_borrados: "Se borraron los datos locales heredados.",
        c_cancelar: "Cancelar",
      } as Record<string, string>)[key] ?? key;
      for (const [nombre, valor] of Object.entries(values ?? {})) {
        texto = texto.replaceAll(`{${nombre}}`, String(valor));
      }
      return texto;
    },
  }),
}));

vi.mock("../LegalModal", () => ({ LegalModal: () => null }));
vi.mock("../AboutModal", () => ({ AboutModal: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("OptionsMenu", () => {
  it("mantiene Soporte como la última vista del mismo drawer", async () => {
    render(<OptionsMenu isOpen onClose={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "Opciones" })).toBeInTheDocument();
    expect(screen.queryByText("Preguntas frecuentes")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Soporte y ayuda" }));

    expect(await screen.findByRole("heading", { name: "Soporte" })).toBeInTheDocument();
    expect(screen.getByText("Preguntas frecuentes")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Volver a opciones" }));
    expect(await screen.findByRole("heading", { name: "Opciones" })).toBeInTheDocument();
  });

  it("cierra con Escape y devuelve el foco al disparador", async () => {
    const onClose = vi.fn();
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    const triggerRef = { current: trigger } as React.RefObject<HTMLButtonElement>;
    const { rerender } = render(<OptionsMenu isOpen onClose={onClose} triggerRef={triggerRef} />);

    await screen.findByRole("heading", { name: "Opciones" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<OptionsMenu isOpen={false} onClose={onClose} triggerRef={triggerRef} />);
    await waitFor(() => expect(trigger).toHaveFocus());
    trigger.remove();
  });

  it("no usa window.confirm ni window.alert: confirmación accesible y error inline", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockImplementation(() => {
      throw new Error("no debe usarse window.confirm");
    });
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {
      throw new Error("no debe usarse window.alert");
    });
    const legacyKey = "moldesign_moldex:user:test-user";
    const targetsKey = "moldesign_custom_targets:user:test-user";
    const historyKey = "moldesign_evaluation_history:user:test-user";
    // JSON corrupto para disparar el aviso inline de exportación.
    window.localStorage.setItem(legacyKey, "{roto");
    window.localStorage.setItem(targetsKey, "[]");
    window.localStorage.setItem(historyKey, "[]");

    render(<OptionsMenu isOpen onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Exportar JSON" }));
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudieron exportar los datos locales.");
    expect(alertSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Limpiar datos locales heredados" }));
    const dialogo = screen.getByRole("alertdialog", { name: "¿Borrar los datos locales heredados?" });
    expect(dialogo).toHaveAttribute("aria-modal", "true");
    expect(within(dialogo).getByRole("button", { name: "Cancelar" })).toHaveFocus();
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(window.localStorage.getItem(legacyKey)).toBe("{roto");

    fireEvent.click(screen.getByRole("button", { name: "Limpiar datos locales heredados" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Borrar datos heredados" }));
    expect(window.localStorage.getItem(legacyKey)).toBeNull();
    expect(window.localStorage.getItem(targetsKey)).toBeNull();
    expect(window.localStorage.getItem(historyKey)).toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

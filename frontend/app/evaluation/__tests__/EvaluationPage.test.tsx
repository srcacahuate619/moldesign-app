import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const continueAsGuest = vi.hoisted(() => vi.fn(async () => true));
const authState = vi.hoisted(() => ({
  isLoading: false,
  user: null as { user_id: string } | null,
  continueAsGuest,
}));
const replace = vi.hoisted(() => vi.fn());

vi.mock("../../../lib/auth", () => ({ useAuth: () => authState }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("../../../components/cases/CaseWorkspace", () => ({
  CaseWorkspace: () => <div>workspace</div>,
}));
vi.mock("../../../context/CaseContext", () => ({
  CaseProvider: ({ ownerUserId, children }: { ownerUserId: string; children: React.ReactNode }) => {
    const [mountedFor] = useState(ownerUserId);
    return <div data-testid="case-provider" data-owner={ownerUserId} data-mounted-for={mountedFor}>{children}</div>;
  },
}));

import EvaluationPage from "../page";

describe("EvaluationPage — frontera de sesión", () => {
  beforeEach(() => {
    authState.isLoading = false;
    authState.user = null;
    replace.mockClear();
    continueAsGuest.mockClear();
  });

  it("no monta casos mientras la sesión todavía se está restaurando", () => {
    authState.isLoading = true;
    render(<EvaluationPage />);

    expect(screen.getByText(/cargando sesión/i)).toBeInTheDocument();
    expect(screen.queryByTestId("case-provider")).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("sin sesión activa no redirige a la fuerza ni abre el repositorio, y ofrece sesión local o login opcional", () => {
    render(<EvaluationPage />);

    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByTestId("case-provider")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /iniciar sesión/i })).toHaveAttribute(
      "href",
      "/login?returnTo=%2Fevaluation",
    );
    fireEvent.click(screen.getByRole("button", { name: /continuar en sesión local/i }));
    expect(continueAsGuest).toHaveBeenCalledTimes(1);
  });

  it("inyecta el user_id autenticado como propietario del workspace", () => {
    authState.user = { user_id: "alice" };
    render(<EvaluationPage />);

    expect(screen.getByTestId("case-provider")).toHaveAttribute("data-owner", "alice");
    expect(screen.getByText("workspace")).toBeInTheDocument();
  });

  it("al cambiar de cuenta remonta el proveedor y no conserva el workspace anterior", () => {
    authState.user = { user_id: "alice" };
    const { rerender } = render(<EvaluationPage />);
    expect(screen.getByTestId("case-provider")).toHaveAttribute("data-mounted-for", "alice");

    authState.user = { user_id: "bob" };
    rerender(<EvaluationPage />);

    const provider = screen.getByTestId("case-provider");
    expect(provider).toHaveAttribute("data-owner", "bob");
    expect(provider).toHaveAttribute("data-mounted-for", "bob");
  });
});

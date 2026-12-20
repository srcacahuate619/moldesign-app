import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider } from "../../../../context/LanguageContext";
import { AuthProvider } from "../../../../lib/auth";
import type { Target } from "../../../../lib/api";
import { catalogo } from "../../../../context/traducciones/catalogo";

// La subida real necesita backend; aquí sólo importa qué hace el catálogo cuando termina bien.
vi.mock("../CustomReceptorModal", () => ({
  CustomReceptorModal: ({ onSuccess }: { onSuccess: () => void }) => <button type="button" onClick={onSuccess}>simular subida correcta</button>,
}));

import TargetSelectorModal from "../TargetSelectorModal";

beforeEach(() => { vi.spyOn(window.navigator, "language", "get").mockReturnValue("es-ES"); });
afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });

const receptor = { id: "id-1AAA", pdb_id: "1AAA", name: "Receptor 1AAA", organism: "Homo sapiens", chain: "A",
  structural_family: "protease", therapeutic_family: null, calibration_status: "listo", hotspot_count: 15,
  is_prepared: true, resolution: 2, disponible: true, motivo_no_disponible: null } as unknown as Target;

function montar(extra: Partial<React.ComponentProps<typeof TargetSelectorModal>> = {}) {
  return render(<AuthProvider><LanguageProvider>
    <TargetSelectorModal isOpen onClose={() => {}} targets={[receptor]} onSelect={() => {}} selectedTargetId={null} {...extra} />
  </LanguageProvider></AuthProvider>);
}

describe("EC-09 el catálogo distingue cargando, error y vacío", () => {
  it("mientras carga dice que carga, sin enseñar fichas", () => {
    montar({ targets: [], loading: true });
    expect(screen.getByRole("status")).toHaveTextContent("Cargando");
    expect(screen.queryByText(catalogo.es.cat_no_se_pudo_cargar)).toBeNull();
  });

  it("si falla lo dice y permite reintentar", () => {
    const onRetry = vi.fn();
    montar({ targets: [], loadFailed: true, onRetry });
    expect(screen.getByRole("alert")).toHaveTextContent(catalogo.es.cat_no_se_pudo_cargar);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("tras subir un receptor abre «Tus receptores» con la búsqueda limpia", () => {
    const onTargetUploadSuccess = vi.fn();
    montar({ onTargetUploadSuccess });
    const buscar = screen.getByPlaceholderText(/buscar/i);
    fireEvent.change(buscar, { target: { value: "algo que no existe" } });
    fireEvent.click(screen.getByRole("button", { name: /subir receptor/i }));
    fireEvent.click(screen.getByRole("button", { name: "simular subida correcta" }));
    expect(screen.getByRole("tab", { name: /Tus receptores/ })).toHaveAttribute("aria-selected", "true");
    expect(buscar).toHaveValue("");
    expect(onTargetUploadSuccess).toHaveBeenCalledTimes(1);
  });
});

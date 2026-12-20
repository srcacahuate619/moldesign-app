import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ComponentType } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/molcy" }));
// Mientras la página no ha cargado, `next/dynamic` enseña su `loading`: aquí se queda en ese estado.
vi.mock("next/dynamic", () => ({
  default: (_cargar: unknown, opciones: { loading: ComponentType }) => opciones.loading,
}));

import { PersistentKeepAliveLayout } from "../PersistentKeepAliveLayout";

describe("SH-01 el cargador de las pestañas que no se desmontan", () => {
  it("ocupa el espacio bajo la barra, no la ventana entera", () => {
    render(<PersistentKeepAliveLayout><p>ruta</p></PersistentKeepAliveLayout>);
    const cargador = screen.getByTestId("keep-alive-loader");
    expect(cargador).not.toHaveClass("h-screen");
    // La barra mide h-14 (3,5 rem); si cambia, el cargador tiene que restar lo mismo.
    const barra = readFileSync(resolve(process.cwd(), "components/Navigation.tsx"), "utf8");
    expect(barra).toContain("relative mx-auto flex h-14 ");
    expect(cargador).toHaveClass("h-[calc(100dvh-3.5rem)]");
  });
});

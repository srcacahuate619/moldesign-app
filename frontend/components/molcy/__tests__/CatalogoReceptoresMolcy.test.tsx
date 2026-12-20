import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { catalogo } from "@/context/traducciones/catalogo";
import { molcy } from "@/context/traducciones/molcy";
import { CatalogoReceptoresMolcy } from "../CatalogoReceptoresMolcy";
import type { Target } from "@/lib/api";
import { verificacionDePrueba } from "@/lib/__tests__/fixtures/verificacionReceptor";
import { intentoPublicado } from "@/lib/__tests__/fixtures/intentoPublicado";

const mocks = vi.hoisted(() => ({ locale: "es" as "es" | "en", catalogo: vi.fn<() => readonly Target[] | null>(() => null) }));

vi.mock("@/context/LanguageContext", () => ({ useLanguage: () => ({ t: (key: string, params: Record<string, string | number> = {}) => Object.entries(params).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), catalogo[mocks.locale][key] ?? molcy[mocks.locale][key] ?? key) }) }));
vi.mock("@/hooks/useCatalogoDeReceptores", () => ({ useCatalogoDeReceptores: mocks.catalogo }));
beforeEach(() => { mocks.locale = "es"; mocks.catalogo.mockReturnValue(null); });

describe("selector de receptores de Molcy", () => {
  it("CY-08 la ficha del receptor elegido se distingue de las demás, no sólo su botón", () => {
    render(<CatalogoReceptoresMolcy sources={[
      { id: "1AAA", nombre: "Elegido", disponible: true, motivo: null },
      { id: "2BBB", nombre: "Otro", disponible: true, motivo: null },
    ]} selected="1AAA" onSelect={() => {}} onUpload={() => {}} />);
    const ficha = (nombre: string) => screen.getByRole("button", { name: nombre }).parentElement!;
    expect(screen.getByRole("button", { name: "Elegido · 1AAA" })).toHaveAttribute("aria-pressed", "true");
    expect(ficha("Elegido · 1AAA")).toHaveClass("border-[var(--accent-strong)]");
    expect(ficha("Otro · 2BBB")).not.toHaveClass("border-[var(--accent-strong)]");
    expect(ficha("Otro · 2BBB")).toHaveClass("border-[var(--border)]");
  });
  it.each(["es", "en"] as const)("muestra la tarjeta de demostración al buscar en %s, sin «Intentos publicados» en Verificados", (locale) => {
    mocks.locale = locale;
    mocks.catalogo.mockReturnValue([{ pdb_id: "8HFI", name: "Transportador", intentos_verificacion: [intentoPublicado] } as Target]);
    const onSelect = vi.fn();
    render(<CatalogoReceptoresMolcy sources={[{ id: "8HFI", nombre: "Transportador", disponible: true, motivo: null }]} selected="" onSelect={onSelect} onUpload={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "8HFI" } });
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(locale === "es" ? ["Demostración", "Verificados", "Mis Receptores"] : ["Demo", "Verified", "My receptors"]);
    const demo = within(screen.getByRole("region", { name: locale === "es" ? "Demostración" : "Demo" }));
    expect(demo.getByText(catalogo[locale].cat_intento_compacto)).toBeVisible();
    expect(demo.queryByText(locale === "es" ? "Verificado" : "Verified", { exact: true })).toBeNull();
    fireEvent.click(demo.getByRole("button", { name: "Transportador · 8HFI" }));
    expect(onSelect).toHaveBeenCalledWith("8HFI");
    // Decisión del propietario (2026-12-01): en Molcy se elige qué filmar; los intentos viven en Evaluación y Ciencia.
    fireEvent.click(screen.getByRole("tab", { name: locale === "es" ? "Verificados" : "Verified" }));
    expect(screen.queryByRole("region", { name: locale === "es" ? "Intentos publicados" : "Published attempts" })).toBeNull();
    expect(screen.queryByText(/ρ = 0.13.*n = 57/)).toBeNull();
    expect(screen.queryByText(catalogo[locale].cat_intentos_plegados.replace("{n}", "1"))).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ausente" } });
    expect(screen.queryByRole("button", { name: "Transportador · 8HFI" })).toBeNull();
  });
  it("agrupa las fuentes antiguas, conserva su disponibilidad y abre la subida existente", () => {
    const onSelect = vi.fn(), onUpload = vi.fn();
    render(<CatalogoReceptoresMolcy sources={[
      { id: "1AAA", nombre: "Incluido", disponible: true, motivo: null },
      { id: "LOCAL", nombre: "Propio", propio: true, disponible: true, motivo: null },
      { id: "2BBB", nombre: "Ausente", disponible: false, motivo: "Sin estructura local" },
    ]} selected="" onSelect={onSelect} onUpload={onUpload} />);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Demostración"]);
    expect(screen.getByRole("tab", { name: "Demostración" })).toHaveAttribute("aria-selected", "true");
    const demo = within(screen.getByRole("region", { name: "Demostración" }));
    fireEvent.click(demo.getByRole("button", { name: "Incluido · 1AAA" }));
    expect(onSelect).toHaveBeenCalledWith("1AAA");
    expect(demo.getByRole("button", { name: "Ausente · 2BBB" })).toBeDisabled();
    expect(demo.getAllByText("Demostración")).toHaveLength(1);
    expect(demo.getByText("Demostración").tagName).toBe("H3");
    fireEvent.click(screen.getByRole("tab", { name: "Verificados" }));
    expect(screen.getByText(/Todavía no hay receptores verificados/)).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Mis Receptores" }));
    fireEvent.click(screen.getByRole("button", { name: "Subir receptor" }));
    expect(onUpload).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "LOCAL" } });
    expect(screen.getByRole("button", { name: "Propio · LOCAL" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Incluido · 1AAA" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Demostración" }));
    expect(screen.getByRole("status")).toHaveTextContent("Hay coincidencias en: Mis Receptores.");
    expect(screen.getByRole("searchbox")).toHaveValue("LOCAL");
  });
  it("el sello del selector de Molcy se conserva al buscar: etiqueta con ρ y enlace a su experimento", () => {
    mocks.catalogo.mockReturnValue([{ pdb_id: "8HFI", seccion_catalogo: "verificado", verificacion: verificacionDePrueba } as Target]);
    render(<CatalogoReceptoresMolcy sources={[{ id: "8HFI", nombre: "Transportador", disponible: true, motivo: null }]} selected="" onSelect={() => {}} onUpload={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "8HFI" } });
    fireEvent.click(screen.getByRole("tab", { name: "Verificados" }));
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Verificados"]);
    const section = within(screen.getByRole("region", { name: "Verificados" }));
    // Decisión del propietario (2026-11-16/17): etiqueta con ρ; las cifras viven en el experimento sellado.
    expect(section.queryByText(/Medido con exhaustividad/)).toBeNull();
    fireEvent.click(section.getByRole("button", { name: "Verificado · ρ = 0.41" }));
    const detalle = within(screen.getByRole("dialog", { name: "Verificado" }));
    expect(detalle.getByRole("link", { name: "CAL-PRUEBA-01" })).toHaveAttribute("href", "/ciencia?exp=CAL-PRUEBA-01");
  });
  it("permite cambiar de sección con el teclado y enfoca la pestaña activa", () => {
    render(<CatalogoReceptoresMolcy sources={[]} selected="" onSelect={() => {}} onUpload={() => {}} />);
    const demo = screen.getByRole("tab", { name: "Demostración" });
    const verified = screen.getByRole("tab", { name: "Verificados" });
    const own = screen.getByRole("tab", { name: "Mis Receptores" });
    fireEvent.keyDown(demo, { key: "ArrowRight" });
    expect(verified).toHaveFocus();
    expect(verified).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(verified, { key: "End" });
    expect(own).toHaveFocus();
    fireEvent.keyDown(own, { key: "ArrowRight" });
    expect(demo).toHaveFocus();
    fireEvent.keyDown(demo, { key: "ArrowLeft" });
    expect(own).toHaveFocus();
    fireEvent.keyDown(own, { key: "Home" });
    expect(demo).toHaveFocus();
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });
});

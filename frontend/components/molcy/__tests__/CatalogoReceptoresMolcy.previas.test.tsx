import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogo } from "@/context/traducciones/catalogo";
import { molcy } from "@/context/traducciones/molcy";
import type { Target } from "@/lib/api";
import { CatalogoReceptoresMolcy } from "../CatalogoReceptoresMolcy";

const mocks = vi.hoisted(() => ({ locale: "es" as "es" | "en", catalogo: vi.fn<() => readonly Target[] | null>(() => null) }));

vi.mock("@/context/LanguageContext", () => ({ useLanguage: () => ({ locale: mocks.locale, t: (key: string) => catalogo[mocks.locale][key] ?? molcy[mocks.locale][key] ?? key }) }));
vi.mock("@/hooks/useCatalogoDeReceptores", () => ({ useCatalogoDeReceptores: mocks.catalogo }));
beforeEach(() => {
  mocks.locale = "es";
  mocks.catalogo.mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("galería de receptores de Molcy", () => {
  it("cada receptor del catálogo es una tesela con su vista previa, y el botón conserva su nombre", () => {
    const onSelect = vi.fn();
    render(<CatalogoReceptoresMolcy sources={[
      { id: "1AJ6", nombre: "Girasa", disponible: true, motivo: null },
      { id: "9ZZZ", nombre: "Sin vista previa", disponible: true, motivo: null },
    ]} selected="1AJ6" onSelect={onSelect} onUpload={() => {}} />);
    const demo = within(screen.getByRole("region", { name: "Demostración" }));
    const elegido = demo.getByRole("button", { name: "Girasa · 1AJ6" });
    expect(elegido).toHaveAttribute("aria-pressed", "true");
    expect(elegido.querySelector("[data-previa='1AJ6'] img")).toHaveAttribute("src", "/receptores/previas/1AJ6.webp");
    // La ficha que rodea al botón activa la vista previa y marca la elección.
    expect(elegido.parentElement).toHaveAttribute("data-previa-tarjeta");
    expect(elegido.parentElement).toHaveClass("border-[var(--accent-strong)]");
    const otro = demo.getByRole("button", { name: "Sin vista previa · 9ZZZ" });
    expect(otro.querySelector("[data-previa]")).toBeNull();
    expect(otro.parentElement).toHaveClass("border-[var(--border)]");
    fireEvent.click(otro);
    expect(onSelect).toHaveBeenCalledWith("9ZZZ");
  });

  it("gira al pasar el cursor por la tesela y se para al salir", () => {
    render(<CatalogoReceptoresMolcy sources={[{ id: "1AJ6", nombre: "Girasa", disponible: true, motivo: null }]} selected="" onSelect={() => {}} onUpload={() => {}} />);
    const ficha = screen.getByRole("button", { name: "Girasa · 1AJ6" }).parentElement!;
    expect(ficha.querySelector("video")).toBeNull();
    fireEvent.pointerEnter(ficha);
    expect(ficha.querySelector("video")).toHaveAttribute("src", "/receptores/previas/1AJ6.webm");
    expect(ficha.querySelector("[data-rotulo-previa]")).toHaveTextContent("Ligando del cristal");
    fireEvent.pointerLeave(ficha);
    expect(ficha.querySelector("video")).toBeNull();
  });

  it("un receptor propio no toma la vista previa del catálogo aunque comparta el PDB", () => {
    render(<CatalogoReceptoresMolcy sources={[{ id: "1AJ6", nombre: "Mi 1AJ6", propio: true, disponible: true, motivo: null }]} selected="" onSelect={() => {}} onUpload={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Mis Receptores" }));
    expect(screen.getByRole("button", { name: "Mi 1AJ6 · 1AJ6" }).querySelector("[data-previa]")).toBeNull();
  });

  it("un receptor no disponible enseña su vista previa apagada y su motivo", () => {
    render(<CatalogoReceptoresMolcy sources={[{ id: "1AJ6", nombre: "Girasa", disponible: false, motivo: "Sin estructura local" }]} selected="" onSelect={() => {}} onUpload={() => {}} />);
    const boton = screen.getByRole("button", { name: "Girasa · 1AJ6" });
    expect(boton).toBeDisabled();
    expect(boton.querySelector("[data-previa]")).toHaveClass("grayscale");
    fireEvent.pointerEnter(boton.parentElement!);
    expect(boton.parentElement!.querySelector("video")).toBeNull();
    expect(screen.getByText("Sin estructura local")).toBeVisible();
  });
});

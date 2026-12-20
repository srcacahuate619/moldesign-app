import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogo } from "@/context/traducciones/catalogo";
import { previaDeReceptor, previaDelCatalogo, type PreviaDeReceptor } from "@/lib/previasDeReceptores";
import { VistaPreviaReceptor } from "../VistaPreviaReceptor";

const estado = vi.hoisted(() => ({ locale: "es" as "es" | "en", menosMovimiento: false }));
vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({ locale: estado.locale, t: (clave: string) => catalogo[estado.locale][clave] ?? clave }),
}));
vi.mock("@/lib/elevacion", () => ({ prefiereMenosMovimiento: () => estado.menosMovimiento }));

let play: ReturnType<typeof vi.spyOn>;
let pause: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  estado.locale = "es";
  estado.menosMovimiento = false;
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Dos receptores reales del catálogo: uno con el ligando del cristal y otro sin ligando. */
const conLigando = (): PreviaDeReceptor => {
  const previa = previaDeReceptor("1aj6");
  if (!previa) throw new Error("1AJ6 debería tener vista previa");
  return previa;
};

function Tarjeta({ previa, apagada = false, nombre = "Receptor" }: { previa: PreviaDeReceptor | null; apagada?: boolean; nombre?: string }) {
  return <div data-previa-tarjeta data-testid={`tarjeta-${nombre}`}>
    <VistaPreviaReceptor previa={previa} variante="portada" apagada={apagada} />
    <button type="button">{nombre}</button>
  </div>;
}

const video = (raiz: ParentNode = document) => raiz.querySelector("video");

describe("vista previa de un receptor del catálogo", () => {
  it("sabe qué receptores tienen vista previa y cuáles no", () => {
    expect(previaDeReceptor("1aj6")).toEqual({
      pdbId: "1AJ6",
      sujeto: "ligando_cocristal",
      poster: "/receptores/previas/1AJ6.webp",
      video: "/receptores/previas/1AJ6.webm",
    });
    expect(previaDeReceptor("USR_123")).toBeNull();
    expect(previaDeReceptor("")).toBeNull();
    expect(previaDeReceptor("constructor")).toBeNull();
    // Un receptor subido, de la comunidad o una variante no es la estructura renderizada, aunque comparta el PDB.
    expect(previaDelCatalogo({ pdb_id: "1AJ6" })?.pdbId).toBe("1AJ6");
    expect(previaDelCatalogo({ pdb_id: "1AJ6", is_private: true })).toBeNull();
    expect(previaDelCatalogo({ pdb_id: "1AJ6", is_community: true })).toBeNull();
    expect(previaDelCatalogo({ pdb_id: "1AJ6", preparation_parent_id: "1AJ6" })).toBeNull();
  });

  it("enseña el póster cuando hay vista previa y nada cuando no", () => {
    const { container, rerender } = render(<Tarjeta previa={conLigando()} />);
    const poster = container.querySelector("img")!;
    expect(poster).toHaveAttribute("src", "/receptores/previas/1AJ6.webp");
    expect(poster).toHaveAttribute("loading", "lazy");
    expect(poster).toHaveAttribute("decoding", "async");
    expect(poster).toHaveAttribute("alt", "");
    expect(container.querySelector("[data-previa]")).toHaveAttribute("aria-hidden", "true");
    rerender(<Tarjeta previa={null} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[data-previa]")).toBeNull();
  });

  it("si el póster no carga, desaparece sin dejar una imagen rota", () => {
    const { container } = render(<Tarjeta previa={conLigando()} />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("[data-previa]")).toBeNull();
  });

  it("no pide el vídeo antes del cursor; lo reproduce al entrar y lo para y lo quita al salir", () => {
    render(<Tarjeta previa={conLigando()} />);
    const tarjeta = screen.getByTestId("tarjeta-Receptor");
    expect(video()).toBeNull();
    fireEvent.pointerEnter(tarjeta);
    expect(video()).toHaveAttribute("src", "/receptores/previas/1AJ6.webm");
    expect(video()!.muted).toBe(true);
    expect(video()).toHaveAttribute("loop");
    expect(play).toHaveBeenCalledTimes(1);
    // El rótulo dice lo que enseña: el ligando del depósito, no una pose acoplada.
    expect(tarjeta.querySelector("[data-rotulo-previa]")).toHaveTextContent("Ligando del cristal");
    fireEvent.pointerLeave(tarjeta);
    expect(pause).toHaveBeenCalled();
    expect(video()).toBeNull();
    expect(tarjeta.querySelector("img")).toBeVisible();
  });

  it("un receptor sin ligando lo dice así, en los dos idiomas", () => {
    const previa: PreviaDeReceptor = { ...conLigando(), sujeto: "receptor_solo" };
    for (const locale of ["es", "en"] as const) {
      estado.locale = locale;
      render(<Tarjeta previa={previa} nombre={locale} />);
      const tarjeta = screen.getByTestId(`tarjeta-${locale}`);
      fireEvent.pointerEnter(tarjeta);
      expect(tarjeta.querySelector("[data-rotulo-previa]")).toHaveTextContent(catalogo[locale].cat_previa_receptor_solo);
      expect(tarjeta.querySelector("[data-previa]")).toHaveAttribute("title", catalogo[locale].cat_previa_titulo_receptor);
      cleanup();
    }
  });

  it("arranca al llegar con el teclado y se para al salir de la tarjeta", () => {
    render(<><Tarjeta previa={conLigando()} /><button type="button">fuera</button></>);
    const dentro = screen.getByRole("button", { name: "Receptor" });
    // jsdom no sabe si un foco viene del teclado: se le dice a ese botón.
    vi.spyOn(dentro, "matches").mockImplementation((selector: string) => selector === ":focus-visible");
    act(() => dentro.focus());
    expect(video()).not.toBeNull();
    act(() => screen.getByRole("button", { name: "fuera" }).focus());
    expect(video()).toBeNull();
  });

  it("un foco que no es de teclado (un clic o un toque) no la anima", () => {
    render(<Tarjeta previa={conLigando()} />);
    const boton = screen.getByRole("button", { name: "Receptor" });
    vi.spyOn(boton, "matches").mockImplementation((selector: string) => selector !== ":focus-visible");
    act(() => boton.focus());
    expect(video()).toBeNull();
  });

  it("en una pantalla táctil se queda en el póster", () => {
    render(<Tarjeta previa={conLigando()} />);
    fireEvent.pointerEnter(screen.getByTestId("tarjeta-Receptor"), { pointerType: "touch" });
    expect(video()).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it("con movimiento reducido nunca se anima ni anuncia el 3D", () => {
    estado.menosMovimiento = true;
    render(<Tarjeta previa={conLigando()} />);
    const tarjeta = screen.getByTestId("tarjeta-Receptor");
    fireEvent.pointerEnter(tarjeta);
    expect(video()).toBeNull();
    expect(tarjeta.querySelector("[data-rotulo-previa]")).toBeNull();
    expect(tarjeta.querySelector("img")).not.toBeNull();
  });

  it("un receptor que no se puede elegir queda en gris y quieto", () => {
    render(<Tarjeta previa={conLigando()} apagada />);
    const tarjeta = screen.getByTestId("tarjeta-Receptor");
    fireEvent.pointerEnter(tarjeta);
    expect(video()).toBeNull();
    expect(tarjeta.querySelector("[data-previa]")).toHaveClass("grayscale");
  });

  it("sólo suena una a la vez: la que arranca para a la anterior", () => {
    render(<><Tarjeta previa={conLigando()} nombre="A" /><Tarjeta previa={conLigando()} nombre="B" /></>);
    const a = screen.getByTestId("tarjeta-A");
    const b = screen.getByTestId("tarjeta-B");
    fireEvent.pointerEnter(a);
    expect(video(a)).not.toBeNull();
    fireEvent.pointerEnter(b);
    expect(video(b)).not.toBeNull();
    expect(video(a)).toBeNull();
    expect(document.querySelectorAll("video")).toHaveLength(1);
  });

  it("si el vídeo falla, se queda en el póster", () => {
    render(<Tarjeta previa={conLigando()} />);
    const tarjeta = screen.getByTestId("tarjeta-Receptor");
    fireEvent.pointerEnter(tarjeta);
    fireEvent.error(video()!);
    expect(video()).toBeNull();
    fireEvent.pointerLeave(tarjeta);
    fireEvent.pointerEnter(tarjeta);
    expect(video()).toBeNull();
    expect(tarjeta.querySelector("img")).not.toBeNull();
  });

  it("se hace visible cuando el vídeo ya corre, no antes", () => {
    render(<Tarjeta previa={conLigando()} />);
    const tarjeta = screen.getByTestId("tarjeta-Receptor");
    fireEvent.pointerEnter(tarjeta);
    expect(video()).toHaveClass("opacity-0");
    expect(tarjeta.querySelector("[data-previa]")).toHaveAttribute("data-animando", "false");
    fireEvent.playing(video()!);
    expect(video()).toHaveClass("opacity-100");
    expect(tarjeta.querySelector("[data-previa]")).toHaveAttribute("data-animando", "true");
  });

  it("se para si la ventana se oculta", () => {
    render(<Tarjeta previa={conLigando()} />);
    fireEvent.pointerEnter(screen.getByTestId("tarjeta-Receptor"));
    expect(video()).not.toBeNull();
    const visibilidad = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(video()).toBeNull();
    visibilidad.mockRestore();
  });
});

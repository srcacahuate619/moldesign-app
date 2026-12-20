import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { molcy } from "@/context/traducciones/molcy";
import type { MolcyJob } from "@/lib/molcy";
import { JobHistory, ventanaDePaginas } from "../JobHistory";

const api = vi.hoisted(() => ({ trabajosMolcy: vi.fn(), eliminarMolcy: vi.fn(), revelarMolcy: vi.fn(), videoMolcy: vi.fn() }));
vi.mock("@/lib/molcy", () => api);
// `t` estable, como la de la aplicación: una nueva en cada render relanzaba el refresco del historial sin parar y
// devolvía la lista del mock encima de lo que la prueba acababa de quitar.
vi.mock("@/context/LanguageContext", () => {
  const idioma = {
    locale: "es",
    t: (key: string, params: Record<string, string | number> = {}) =>
      Object.entries(params).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), molcy.es[key] ?? key),
  };
  return { useLanguage: () => idioma };
});

const trabajos = (n: number): MolcyJob[] => Array.from({ length: n }, (_, i) => ({
  id: `job-${n - i}`, estado: "completo", tipo: "video", creado_s: 1_700_000_000 + (n - i),
  fuente: { origen: "receptor", id: "8T69", pdb_id: "8T69" },
}) as unknown as MolcyJob);

const montar = async (n: number) => {
  api.trabajosMolcy.mockResolvedValue({ trabajos: trabajos(n) });
  render(<JobHistory userId="u" current={null} onSelect={() => {}} onRemoved={() => {}} />);
  await screen.findByText(`Vídeo ${n} · ${molcy.es.cy_completo}`);
};
const tarjetas = () => within(screen.getByRole("list")).getAllByRole("listitem");
const paginas = () => screen.queryByRole("navigation", { name: molcy.es.cy_history_pages });

beforeEach(() => vi.clearAllMocks());

describe("archivo de Molcy por páginas", () => {
  it("enseña 9 por página y cambia de página con los números, sin «Mostrar más»", async () => {
    await montar(23);
    expect(tarjetas()).toHaveLength(9);
    expect(screen.queryByText(/Mostrar \d+ más/)).toBeNull();
    const nav = within(paginas()!);
    expect(nav.getAllByRole("button").map(b => b.textContent)).toEqual(["1", "2", "3"]);
    expect(nav.getByRole("button", { name: "Página 1" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(nav.getByRole("button", { name: "Página 3" }));
    expect(tarjetas()).toHaveLength(5);
    // La numeración sigue siendo la del archivo entero, no la de la página.
    expect(screen.getByText(`Vídeo 5 · ${molcy.es.cy_completo}`)).toBeInTheDocument();
    expect(screen.getByText(`Vídeo 1 · ${molcy.es.cy_completo}`)).toBeInTheDocument();
  });

  it("con más páginas de las que caben, pone flechas en los extremos", async () => {
    await montar(9 * 10);
    const nav = within(paginas()!);
    expect(nav.getByRole("button", { name: molcy.es.cy_history_prev })).toBeDisabled();
    expect(nav.getAllByRole("button", { name: /^Página \d+$/ }).map(b => b.textContent)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    fireEvent.click(nav.getByRole("button", { name: "Página 7" }));
    expect(nav.getAllByRole("button", { name: /^Página \d+$/ }).map(b => b.textContent)).toEqual(["4", "5", "6", "7", "8", "9", "10"]);
    fireEvent.click(nav.getByRole("button", { name: molcy.es.cy_history_next }));
    fireEvent.click(nav.getByRole("button", { name: molcy.es.cy_history_next }));
    fireEvent.click(nav.getByRole("button", { name: molcy.es.cy_history_next }));
    expect(nav.getByRole("button", { name: "Página 10" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("button", { name: molcy.es.cy_history_next })).toBeDisabled();
  });

  it("al cambiar de página, los números se quedan en el mismo punto de la pantalla", async () => {
    await montar(23);
    const nav = paginas()!;
    // Página 3 (5 tarjetas) → página 1 (9): la rejilla crece y empujaría los números 200 px hacia abajo.
    let top = 500;
    const rect = vi.spyOn(nav, "getBoundingClientRect").mockImplementation(() => ({ top } as DOMRect));
    const scrollBy = vi.fn();
    window.scrollBy = scrollBy as unknown as typeof window.scrollBy;
    fireEvent.click(within(nav).getByRole("button", { name: "Página 3" }));
    expect(scrollBy).not.toHaveBeenCalled(); // misma posición: nada que corregir
    rect.mockImplementationOnce(() => ({ top: 500 } as DOMRect));
    top = 700;
    fireEvent.click(within(nav).getByRole("button", { name: "Página 1" }));
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 200 }));
  });

  it("control: con 9 o menos no hay paginación", async () => {
    await montar(9);
    expect(tarjetas()).toHaveLength(9);
    expect(paginas()).toBeNull();
  });

  it("la ventana de números sigue a la página activa sin salirse del total", () => {
    expect(ventanaDePaginas(0, 3)).toEqual({ numbers: [0, 1, 2], arrows: false });
    expect(ventanaDePaginas(0, 12).numbers).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(ventanaDePaginas(6, 12).numbers).toEqual([3, 4, 5, 6, 7, 8, 9]);
    expect(ventanaDePaginas(11, 12).numbers).toEqual([5, 6, 7, 8, 9, 10, 11]);
  });
});

describe("trabajos cuyo caso o carpeta ya no están", () => {
  const perdido = (causa: string) => ({
    id: "perdido", estado: "no_disponible", causa, creado_s: 1_700_000_100,
    motivo: "El caso de este vídeo no está disponible. Abre su carpeta desde Casos.",
  }) as unknown as MolcyJob;
  const montarCon = async (lista: MolcyJob[], titulo: string) => {
    api.trabajosMolcy.mockResolvedValue({ trabajos: lista });
    const onRemoved = vi.fn();
    render(<JobHistory userId="u" current={null} onSelect={() => {}} onRemoved={onRemoved} />);
    return { onRemoved, tarjeta: within((await screen.findByText(titulo)).closest("li")!) };
  };

  it("no dicen que el render falló, explican el arreglo en el «?» y sólo se quitan del archivo", async () => {
    api.eliminarMolcy.mockResolvedValue({ eliminado: true });
    const { onRemoved, tarjeta } = await montarCon([perdido("caso"), ...trabajos(1)], "Trabajo 2 · No disponible");
    expect(screen.queryByText(new RegExp(molcy.es.cy_fallido))).toBeNull();
    expect(tarjeta.getByText(molcy.es.cy_unavailable_caso)).toBeInTheDocument();
    // Ni Explorador ni estudio: sus archivos no se alcanzan. Tampoco «Eliminar video y archivos».
    expect(tarjeta.queryByRole("button", { name: molcy.es.cy_history_reveal_folder })).toBeNull();
    expect(tarjeta.queryByRole("button", { name: molcy.es.cy_delete_job })).toBeNull();

    fireEvent.click(tarjeta.getByRole("button", { name: molcy.es.cy_history_unavailable_help_label }));
    const ayuda = within(screen.getByRole("dialog", { name: molcy.es.cy_history_unavailable_help_title }));
    expect(ayuda.getByText(molcy.es.cy_unavailable_caso_problem)).toBeInTheDocument();
    expect(ayuda.getByText(molcy.es.cy_unavailable_caso_fix)).toBeInTheDocument();

    fireEvent.click(tarjeta.getByRole("button", { name: molcy.es.cy_history_remove_entry }));
    const confirmacion = within(tarjeta.getByText(molcy.es.cy_history_remove_confirm).parentElement!);
    fireEvent.click(confirmacion.getByRole("button", { name: molcy.es.cy_history_remove_entry }));
    await waitFor(() => expect(screen.queryByText("Trabajo 2 · No disponible")).toBeNull());
    expect(api.eliminarMolcy).toHaveBeenCalledWith("perdido");
    expect(onRemoved).toHaveBeenCalledWith("perdido");
  });

  it("control: un vídeo terminado sigue con sus botones de siempre", async () => {
    const { tarjeta } = await montarCon([perdido("caso"), ...trabajos(1)], `Vídeo 1 · ${molcy.es.cy_completo}`);
    expect(tarjeta.getByRole("button", { name: molcy.es.cy_history_reveal_video })).toBeInTheDocument();
    expect(tarjeta.getByRole("button", { name: molcy.es.cy_delete_job })).toBeInTheDocument();
    expect(tarjeta.queryByRole("button", { name: molcy.es.cy_history_remove_entry })).toBeNull();
  });

  it("una carpeta que esta instalación no reconoce dice dónde sigue el vídeo", async () => {
    const { tarjeta } = await montarCon([perdido("salida_desconocida")], "Trabajo 1 · No disponible");
    expect(tarjeta.getByText(molcy.es.cy_unavailable_salida_desconocida)).toBeInTheDocument();
    fireEvent.click(tarjeta.getByRole("button", { name: molcy.es.cy_history_unavailable_help_label }));
    expect(screen.getByText(molcy.es.cy_unavailable_salida_desconocida_fix)).toBeInTheDocument();
  });

  it("con una causa que no conoce enseña el motivo del backend y no inventa un arreglo", async () => {
    const { tarjeta } = await montarCon([perdido("otra")], "Trabajo 1 · No disponible");
    expect(tarjeta.getByText(/Abre su carpeta desde Casos/)).toBeInTheDocument();
    expect(tarjeta.queryByRole("button", { name: molcy.es.cy_history_unavailable_help_label })).toBeNull();
  });
});

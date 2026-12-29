import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RendererSettings } from "../RendererSettings";

const api = vi.hoisted(() => ({
  configurarMolcy: vi.fn(), instalacionMolcy: vi.fn(), instalarBlenderMolcy: vi.fn(),
  FALTA_PARA_EL_PAQUETE: new Set(["falta_blender", "blender_antiguo", "falta_addon"]) as ReadonlySet<string>,
}));
vi.mock("@/lib/molcy", () => api);
vi.mock("@/context/LanguageContext", () => {
  const t = (key: string) => key;
  return { useLanguage: () => ({ locale: "es", t }) };
});

const estado = { estado: "inactivo", version: "5.2.2", descarga_bytes: 404453484, reserva_bytes: 1, ruta: "C:/datos/molcy/blender/blender.exe",
  instalado: false, configuracion: {} };
const incluido = { disponible: false, motivo: null, motor: "C:/Program Files/MolDesign/tools/molcy", motor_origen: "incluido" as const, motor_incluido: true };
const sinMotor = { disponible: false, motivo: null, motor_origen: "ninguno" as const, motor_incluido: false };

function abrirModal() {
  fireEvent.click(screen.getByTestId("molcy-renderer-settings-trigger"));
  return screen.getByTestId("molcy-renderer-settings-dialog");
}

beforeEach(() => {
  vi.clearAllMocks();
  api.instalacionMolcy.mockResolvedValue(estado);
  api.configurarMolcy.mockResolvedValue(estado);
});
afterEach(cleanup);

/**
 * Descargar e instalar vive en el estudio, debajo del guion visual (propietario, 2026-10-12): aquí sólo se elige qué Blender
 * usa Molcy. La tarjeta vive compacta en `03 / SALIDA` y abre un modal centrado al pulsar «Configurar».
 */
describe("Configuración de Molcy: elegir Blender, no descargarlo", () => {
  it("si falta Blender, no ofrece descargar, no abre un modal sorpresa y señala el estudio al abrir", async () => {
    render(<RendererSettings renderer={{ ...incluido, motivo_codigo: "falta_blender" }} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("molcy-renderer-settings-card")).toHaveAttribute("data-needs-review", "false");
    const dialog = abrirModal();
    expect(within(dialog).queryByRole("button", { name: "cy_install_blender" })).toBeNull();
    expect(within(dialog).getByText("cy_setup_hint")).toBeTruthy();
    expect(api.instalarBlenderMolcy).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_setup_close_btn" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("si lo que falla es de configuración, destaca la tarjeta como «Requiere revisión» sin secuestrar el foco", async () => {
    render(<RendererSettings renderer={{ ...incluido, motivo_codigo: "addon_no_carga" }} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    const card = screen.getByTestId("molcy-renderer-settings-card");
    expect(card).toHaveAttribute("data-needs-review", "true");
    expect(within(card).getByText("cy_setup_needs_review")).toBeInTheDocument();
  });

  it("si falta Molecular Nodes en el Blender elegido, el modal indica dónde instalarlo y se cierra al guardar con éxito", async () => {
    const onChanged = vi.fn(async () => {});
    render(<RendererSettings renderer={{ ...incluido, motivo_codigo: "falta_addon" }} onChanged={onChanged} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    expect(within(dialog).getByTestId("molcy-setup-missing-addon-hint")).toHaveTextContent("cy_setup_missing_addon_hint");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "cy_save_setup" })).not.toBeDisabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_save_setup" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("si falla el guardado, mantiene el modal abierto mostrando el error", async () => {
    api.configurarMolcy.mockRejectedValueOnce(new Error("Ruta inválida"));
    render(<RendererSettings renderer={incluido} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "cy_save_setup" })).not.toBeDisabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_save_setup" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Ruta inválida");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

/**
 * El motor Molcy viaja dentro del instalador y es el que pone el cierre de MolDesign al final de todo video (decisión del
 * propietario, 2026-10-04): la pantalla no ofrece elegir otro motor. Un campo así sería la puerta para quitar el cierre.
 */
describe("Configuración de Molcy: el motor que viaja con MolDesign y nadie cambia", () => {
  it("con motor incluido lo dice y no hay ningún campo de carpeta del motor", async () => {
    render(<RendererSettings renderer={incluido} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    expect(within(dialog).getByTestId("motor-incluido").textContent).toBe("cy_engine_included");
    expect(within(dialog).queryByTestId("motor-propio")).toBeNull();
    expect(within(dialog).queryByLabelText("cy_engine_path")).toBeNull();
    expect(within(dialog).queryByText("cy_engine_missing")).toBeNull();
  });

  it("sin motor incluido avisa que hay que reinstalar y tampoco ofrece elegir uno", async () => {
    render(<RendererSettings renderer={sinMotor} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    expect(within(dialog).getByRole("alert").textContent).toBe("cy_engine_missing");
    expect(within(dialog).queryByTestId("motor-incluido")).toBeNull();
    expect(within(dialog).queryByLabelText("cy_engine_path")).toBeNull();
  });

  it("guardar manda siempre motor null, aunque la configuración guardada traiga un motor ajeno", async () => {
    api.instalacionMolcy.mockResolvedValue({ ...estado, configuracion: { modo: "administrado", motor: "E:/otro" } });
    render(<RendererSettings renderer={incluido} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    // «Guardar» espera a que la opción esté decidida (instalación y renderizador a la vista).
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "cy_save_setup" })).not.toBeDisabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_save_setup" }));
    await waitFor(() => expect(api.configurarMolcy).toHaveBeenCalledWith({ modo: "administrado", blender: null, motor: null }));
  });

  it("con Blender existente manda su ruta y el motor sigue en null", async () => {
    api.instalacionMolcy.mockResolvedValue({ ...estado, configuracion: { modo: "existente", blender: "D:/Blender/blender.exe" } });
    render(<RendererSettings renderer={incluido} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    await waitFor(() => expect((within(dialog).getByLabelText("cy_blender_path") as HTMLInputElement).value).toBe("D:/Blender/blender.exe"));
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_save_setup" }));
    await waitFor(() => expect(api.configurarMolcy).toHaveBeenCalledWith({ modo: "existente", blender: "D:/Blender/blender.exe", motor: null }));
  });
});

/**
 * Autodetección (2026-10-04): el backend informa de los Blender que halló (instalador oficial en cualquier carpeta, Steam, Tienda, gestores,
 * ZIP). La pantalla los ofrece en una lista en vez de pedir una ruta que el investigador no sabe cuál es.
 */
const hallado = (ruta: string, origen: string, version: string | null, apto: boolean | null) => ({ ruta, origen, version, apto });
const RAIZ_E = hallado("E:/blender.exe", "programa", "5.2.2", true);
const STEAM = hallado("D:/SteamLibrary/steamapps/common/Blender/blender.exe", "steam", "5.2", true);
const VIEJO = hallado("C:/Program Files/Blender Foundation/Blender 4.5/blender.exe", "programa", "4.5", false);
const SIN_VERSION = hallado("C:/Users/yo/Downloads/blender-x/blender.exe", "portatil", null, null);
const con = (...lista: ReturnType<typeof hallado>[]) => ({ ...incluido, blenders_encontrados: lista } as never);

describe("Configuración de Molcy: los Blender encontrados en este equipo", () => {
  it("ofrece el hallado apto de entrada, con su origen y versión, y lo guarda sin pedir ninguna ruta", async () => {
    render(<RendererSettings renderer={con(RAIZ_E, VIEJO)} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    const lista = await within(dialog).findByTestId("blender-encontrado") as HTMLSelectElement;
    await waitFor(() => expect(lista.value).toBe("E:/blender.exe"));
    expect(within(dialog).getByRole("button", { name: "cy_existing" }).getAttribute("aria-pressed")).toBe("true");
    const opciones = Array.from(lista.options).map(o => o.textContent);
    expect(opciones).toContain("cy_origin_programa · 5.2.2 — E:/blender.exe");
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_save_setup" }));
    await waitFor(() => expect(api.configurarMolcy).toHaveBeenCalledWith({ modo: "existente", blender: "E:/blender.exe", motor: null }));
  });

  it("un Blender demasiado viejo se muestra pero no se puede elegir", async () => {
    render(<RendererSettings renderer={con(RAIZ_E, VIEJO)} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    const lista = await within(dialog).findByTestId("blender-encontrado") as HTMLSelectElement;
    const viejo = Array.from(lista.options).find(o => o.value === VIEJO.ruta)!;
    expect(viejo.disabled).toBe(true);
    expect(viejo.textContent).toContain("cy_too_old");
    const bueno = Array.from(lista.options).find(o => o.value === RAIZ_E.ruta)!;
    expect(bueno.disabled).toBe(false);
  });

  it("si sólo hay uno viejo, el Blender de MolDesign (recomendado) queda elegido de entrada", async () => {
    render(<RendererSettings renderer={con(VIEJO)} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "cy_managed" }).getAttribute("aria-pressed")).toBe("true"));
    expect(within(dialog).queryByTestId("blender-encontrado")).toBeNull();  // la lista sólo aparece al elegir «mi Blender»
  });

  it("elegir otra entrada de la lista cambia la ruta que se guarda", async () => {
    render(<RendererSettings renderer={con(RAIZ_E, STEAM)} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    const lista = await within(dialog).findByTestId("blender-encontrado") as HTMLSelectElement;
    await waitFor(() => expect(lista.value).toBe(RAIZ_E.ruta));
    fireEvent.change(lista, { target: { value: STEAM.ruta } });
    expect((within(dialog).getByLabelText("cy_blender_path") as HTMLInputElement).value).toBe(STEAM.ruta);
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_save_setup" }));
    await waitFor(() => expect(api.configurarMolcy).toHaveBeenCalledWith({ modo: "existente", blender: STEAM.ruta, motor: null }));
  });

  it("una ruta escrita a mano que no está en la lista se conserva y la lista muestra «otra ruta»", async () => {
    api.instalacionMolcy.mockResolvedValue({ ...estado, configuracion: { modo: "existente", blender: "Z:/mio/blender.exe" } });
    render(<RendererSettings renderer={con(RAIZ_E)} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    const lista = await within(dialog).findByTestId("blender-encontrado") as HTMLSelectElement;
    await waitFor(() => expect((within(dialog).getByLabelText("cy_blender_path") as HTMLInputElement).value).toBe("Z:/mio/blender.exe"));
    expect(lista.value).toBe("");
    expect(lista.options[0].textContent).toBe("cy_detected_other");
  });

  it("una versión desconocida se dice como tal y se puede elegir (el sondeo decide)", async () => {
    render(<RendererSettings renderer={con(SIN_VERSION)} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    const lista = await within(dialog).findByTestId("blender-encontrado") as HTMLSelectElement;
    const opcion = Array.from(lista.options).find(o => o.value === SIN_VERSION.ruta)!;
    expect(opcion.disabled).toBe(false);
    expect(opcion.textContent).toContain("cy_version_unknown");
    await waitFor(() => expect(lista.value).toBe(SIN_VERSION.ruta));
  });

  it("sin ningún Blender hallado lo dice, deja la ruta a mano y el recomendado queda elegido", async () => {
    render(<RendererSettings renderer={con()} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "cy_managed" }).getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_existing" }));
    expect(within(dialog).getByTestId("sin-blender-encontrado").textContent).toBe("cy_detected_none");
    expect(within(dialog).getByLabelText("cy_blender_path")).toBeTruthy();
    expect(within(dialog).queryByTestId("blender-encontrado")).toBeNull();
  });

  it("una consulta nueva con la misma lista no pisa lo que el investigador ya eligió", async () => {
    const { rerender } = render(<RendererSettings renderer={con(RAIZ_E)} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    await within(dialog).findByTestId("blender-encontrado");
    fireEvent.click(within(dialog).getByRole("button", { name: "cy_managed" }));
    rerender(<RendererSettings renderer={con(hallado(RAIZ_E.ruta, "programa", "5.2.2", true))} onChanged={vi.fn()} busy={false} />);
    expect(within(dialog).getByRole("button", { name: "cy_managed" }).getAttribute("aria-pressed")).toBe("true");
    expect(api.instalacionMolcy).toHaveBeenCalledTimes(1);
  });
});

/**
 * Sin saltos (2026-10-10, medido en el export): la opción salía marcada en «Blender de MolDesign» por defecto y, al llegar
 * la lista de los Blender del equipo, saltaba sola a «Usar mi Blender». Ahora no se marca nada hasta tener la instalación
 * y el renderizador, y se decide una vez.
 */
describe("Configuración de Molcy: la opción de Blender no salta sola", () => {
  it("sin renderizador no marca ninguna opción; al llegar la lista marca directamente la que toca", async () => {
    const marcadas: string[] = [];
    const { rerender } = render(<RendererSettings renderer={null} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(api.instalacionMolcy).toHaveBeenCalled());
    const dialog = abrirModal();
    await Promise.resolve();
    for (const nombre of ["cy_managed", "cy_existing"]) {
      expect(within(dialog).getByRole("button", { name: nombre }).getAttribute("aria-pressed"), nombre).toBe("false");
    }
    expect(within(dialog).getByRole("button", { name: "cy_save_setup" })).toBeDisabled();
    const observador = new MutationObserver(() => {
      const marcada = within(dialog).queryAllByRole("button").find(b => b.getAttribute("aria-pressed") === "true");
      if (marcada && marcadas.at(-1) !== marcada.textContent) marcadas.push(marcada.textContent ?? "");
    });
    observador.observe(dialog, { subtree: true, attributes: true, attributeFilter: ["aria-pressed"] });
    rerender(<RendererSettings renderer={con(RAIZ_E)} onChanged={vi.fn()} busy={false} />);
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "cy_existing" }).getAttribute("aria-pressed")).toBe("true"));
    observador.disconnect();
    expect(marcadas).toEqual(["cy_existing"]);
  });

  it("si el renderizador llega antes que la instalación, tampoco pasa por la opción equivocada", async () => {
    let resolver!: (valor: typeof estado) => void;
    api.instalacionMolcy.mockReturnValueOnce(new Promise(r => { resolver = r; }));
    render(<RendererSettings renderer={con(RAIZ_E)} onChanged={vi.fn()} busy={false} />);
    const dialog = abrirModal();
    expect(within(dialog).getByRole("button", { name: "cy_managed" }).getAttribute("aria-pressed")).toBe("false");
    expect(within(dialog).getByRole("button", { name: "cy_existing" }).getAttribute("aria-pressed")).toBe("false");
    resolver(estado);
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "cy_existing" }).getAttribute("aria-pressed")).toBe("true"));
    expect(within(dialog).getByRole("button", { name: "cy_managed" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("muestra versiones en la tarjeta, anonimiza y acorta rutas de usuario en el modal, y guarda la ruta real", async () => {
    const realBlender = "/home/investigadora/proyectos/molcy-igpu-01/blender/blender";
    const realMn = "/home/investigadora/proyectos/molcy-igpu-01/perfil/extensions";
    api.instalacionMolcy.mockResolvedValue({
      ...estado,
      ruta: "/home/investigadora/MolDesign/data/molcy/blender/blender",
      configuracion: { modo: "existente", blender: realBlender, extensions_dir: realMn },
    });
    render(
      <RendererSettings
        renderer={{
          ...incluido,
          disponible: true,
          blender: realBlender,
          version_blender: [5, 2, 2],
          molecular_nodes: "520.3.0",
          blenders_encontrados: [hallado(realBlender, "portatil", "5.2", true)],
          molecular_nodes_encontrados: [{ ruta: realMn, version: "520.3.0", origen: "portatil" }],
        } as never}
        onChanged={vi.fn()}
        busy={false}
      />,
    );
    const card = screen.getByTestId("molcy-renderer-settings-card");
    expect(within(card).getByTestId("molcy-renderer-versions")).toHaveTextContent("cy_setup_versions");
    await waitFor(() => expect(card.textContent).toContain("/home/user/proyectos/molcy-igpu-01/blender/blender"));
    expect(card.textContent).not.toContain("investigadora");

    const dialog = abrirModal();
    const lista = await within(dialog).findByTestId("blender-encontrado") as HTMLSelectElement;
    expect(lista.options[1].textContent).toContain("/home/user/…/blender/blender");
    expect(dialog.textContent).not.toContain("investigadora");
    expect((within(dialog).getByLabelText("cy_blender_path") as HTMLInputElement).value).toBe(
      "/home/user/proyectos/molcy-igpu-01/blender/blender",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "cy_save_setup" }));
    await waitFor(() =>
      expect(api.configurarMolcy).toHaveBeenCalledWith({
        modo: "existente",
        blender: realBlender,
        motor: null,
        extensions_dir: realMn,
      }),
    );
  });
});

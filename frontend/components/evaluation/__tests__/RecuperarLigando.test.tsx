// El caso que se quedó con el dibujo donde va el SMILES (2026-12-29) se recupera de su corrida, a petición y diciendo qué
// pasó. Lo que no puede ocurrir: cambiarlo sin pulsar, insinuar un daño que no hay o callar que la molécula es otra.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const elevacionDelEditor = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/elevacion", () => ({ elevacionDelEditor }));

import { RecuperarLigando } from "../RecuperarLigando";
import { corridaConSmiles, dibujoEnVezDeSmiles } from "../../../lib/cases/recuperarLigando";
import type { CaseInputs, CaseRun } from "../../../lib/cases/types";

const ASPIRINA = "CC(=O)Oc1ccccc1C(=O)O";
const MOLFILE = "\n  -INDIGO-12292606292D\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    3.1   -5.4    0.0 C   0  0\nM  END\n";
const HUELLA = "sha256:ea44e03b";
const corrida = (extra: Partial<CaseRun> = {}): CaseRun => ({
  taskId: "t-1", executionState: "completed", startedAt: "2026-12-25T11:20:45Z", inputFingerprint: HUELLA,
  ligandSmiles: ASPIRINA, ...extra,
});
const con = (inputSmiles: string): CaseInputs => ({ ligand: { inputSmiles } });
type Props = Parameters<typeof RecuperarLigando>[0];
const vista = (p: Partial<Props>) => (
  <RecuperarLigando inputs={con(MOLFILE)} caseRuns={[corrida()]} ocupado={false} onRecuperar={async () => HUELLA} {...p} />
);
const aviso = () => screen.queryByTestId("recuperar-ligando");

beforeEach(() => {
  elevacionDelEditor.mockReset().mockResolvedValue({ dibujo: { fuente: "ketcher", motivo: null } });
});

describe("a quién se le ofrece", () => {
  it.each([["sano", con(ASPIRINA)], ["vacío", undefined], ["a medio escribir", con("CC(=O")]])("nada en un caso %s", (_n, inputs) => {
    render(vista({ inputs }));
    expect(aviso()).toBeNull();
    expect(elevacionDelEditor).not.toHaveBeenCalled();
  });

  it("reconoce el molfile y elige la corrida más reciente que guardó un SMILES", () => {
    expect(dibujoEnVezDeSmiles(con(MOLFILE))).toBe(MOLFILE);
    const libro = [corrida({ taskId: "vieja", ligandSmiles: "CCO" }), corrida({ taskId: "buena" }),
      corrida({ taskId: "danada", ligandSmiles: MOLFILE }), corrida({ taskId: "v6", ligandSmiles: undefined })];
    expect(corridaConSmiles(libro)?.taskId).toBe("buena");
    expect(corridaConSmiles([])).toBeNull();
  });
});

describe("lo que dice antes de pulsar", () => {
  it("explica qué pasó y qué hará, y no toca el caso", async () => {
    const onRecuperar = vi.fn();
    render(vista({ onRecuperar }));
    expect(aviso()).toHaveTextContent("Un fallo del editor, ya corregido, guardó el dibujo en lugar del SMILES");
    expect(aviso()).toHaveTextContent("resultados siguen intactos");
    expect(aviso()).toHaveTextContent("No lanza ninguna evaluación");
    expect(aviso()).toHaveTextContent(ASPIRINA);
    expect(await screen.findByText(/es esa misma molécula/)).toBeInTheDocument();
    expect(elevacionDelEditor.mock.calls[0]?.[2]).toMatchObject({ molfile: MOLFILE });
    expect(onRecuperar).not.toHaveBeenCalled();
  });

  it("si el dibujo es de otra molécula, lo advierte y el botón lo dice", async () => {
    elevacionDelEditor.mockResolvedValue({ dibujo: { fuente: "rdkit", motivo: "no es la molécula" } });
    render(vista({}));
    expect(await screen.findByRole("button", { name: "Recuperar de todos modos" })).toBeEnabled();
    expect(aviso()).toHaveTextContent("no coincide con esa molécula");
  });

  it("si no se puede comparar, no afirma que coincida", async () => {
    elevacionDelEditor.mockRejectedValue(new Error("sin motor"));
    render(vista({}));
    expect(await screen.findByText(/No se pudo comprobar/)).toBeInTheDocument();
  });

  it("sin ninguna corrida lo explica y no ofrece un botón que no puede cumplir", () => {
    render(vista({ caseRuns: [] }));
    expect(aviso()).toHaveTextContent("escribe o pega su SMILES");
    expect(aviso()).not.toHaveTextContent(/resultados|corridas/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("no cambia el ligando con una evaluación en marcha", () => {
    render(vista({ ocupado: true }));
    expect(screen.getByRole("button", { name: "Recuperar SMILES" })).toBeDisabled();
  });
});

describe("al pulsar", () => {
  const pulsar = async (devuelve: string | null, huellaVigente: string | undefined, extra: Partial<CaseRun> = {}) => {
    let terminar!: (h: string | null) => void;
    const onRecuperar = vi.fn(() => new Promise<string | null>((ok) => { terminar = ok; }));
    const props = { onRecuperar, caseRuns: [corrida(extra)] };
    const { rerender } = render(vista(props));
    fireEvent.click(screen.getByRole("button", { name: "Recuperar SMILES" }));
    expect(onRecuperar).toHaveBeenCalledExactlyOnceWith(ASPIRINA);
    const sano = { ...props, inputs: con(ASPIRINA), huellaVigente };
    rerender(vista(sano));
    expect(aviso()).toHaveTextContent("Repitiendo la comprobación previa");
    await act(async () => terminar(devuelve));
    return (otros: Partial<Props>) => rerender(vista({ ...sano, ...otros }));
  };

  it("con la misma huella, la corrida vuelve a corresponder", async () => {
    await pulsar(HUELLA, HUELLA);
    expect(aviso()).toHaveTextContent("vuelve a corresponder a este caso");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(aviso()).toBeNull();
  });

  it("con otra huella no dice que corresponda", async () => {
    await pulsar("sha256:otra", "sha256:otra");
    expect(aviso()).toHaveTextContent("La configuración del caso cambió");
  });

  it.each([["la comprobación falla", null, {}], ["la corrida es antigua y no guardó huella", HUELLA, { inputFingerprint: undefined }]])(
    "si %s, lo deja para la evaluación", async (_n, huella, extra) => {
      await pulsar(huella, huella ?? undefined, extra);
      expect(aviso()).toHaveTextContent("se hará al evaluar");
    });

  it("retira lo dicho si después cambia la molécula o la configuración", async () => {
    const cambiar = await pulsar(HUELLA, HUELLA);
    cambiar({ huellaVigente: undefined });
    await waitFor(() => expect(aviso()).toBeNull());
    cambiar({});
    expect(aviso()).not.toBeNull();
    cambiar({ inputs: con("CCO") });
    expect(aviso()).toBeNull();
  });

  it("si el caso no aceptó el cambio, el aviso del daño vuelve", async () => {
    render(vista({ onRecuperar: async () => null }));
    fireEvent.click(screen.getByRole("button", { name: "Recuperar SMILES" }));
    expect(await screen.findByRole("button", { name: "Recuperar SMILES" })).toBeEnabled();
  });
});

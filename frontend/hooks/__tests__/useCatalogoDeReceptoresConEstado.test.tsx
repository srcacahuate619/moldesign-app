import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTargets, type Target } from "@/lib/api";
import { invalidarCatalogo } from "@/lib/catalogoDeReceptores";
import { useCatalogoDeReceptoresConEstado } from "../useCatalogoDeReceptores";

vi.mock("@/lib/api", () => ({
  getTargets: vi.fn(),
}));

const MOCK_TARGET = {
  id: "t-1",
  pdb_id: "7E2Y",
  name: "5-HT1A",
} as unknown as Target;

describe("useCatalogoDeReceptoresConEstado (Eje 5A)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidarCatalogo();
  });

  it("carga, maneja error/reintento y propaga invalidación tras subida a instancias hermanas", async () => {
    vi.mocked(getTargets)
      .mockRejectedValueOnce(new Error("sin red"))
      .mockResolvedValueOnce([MOCK_TARGET])
      .mockResolvedValueOnce([MOCK_TARGET, { ...MOCK_TARGET, id: "t-2", pdb_id: "8T69" } as unknown as Target]);

    const { result: a } = renderHook(() => useCatalogoDeReceptoresConEstado());
    await waitFor(() => expect(a.current.failed).toBe(true));
    expect(a.current.targets).toEqual([]);

    act(() => {
      a.current.retry(true);
    });
    await waitFor(() => expect(a.current.targets).toHaveLength(1));
    expect(a.current.failed).toBe(false);

    // Una segunda instancia montada recibe la caché sin nueva llamada HTTP
    const { result: b } = renderHook(() => useCatalogoDeReceptoresConEstado());
    expect(b.current.targets).toHaveLength(1);
    expect(getTargets).toHaveBeenCalledTimes(2);

    // Invalidar tras subida recarga ambas instancias compartiendo la promesa en vuelo
    act(() => {
      b.current.trasSubida();
    });
    await waitFor(() => expect(a.current.targets).toHaveLength(2));
    expect(b.current.targets).toHaveLength(2);
    expect(getTargets).toHaveBeenCalledTimes(3);
  });

  it("repasar un catálogo que ya se enseña no lo cambia por «Cargando…»", async () => {
    vi.mocked(getTargets).mockResolvedValueOnce([MOCK_TARGET]);
    const { result } = renderHook(() => useCatalogoDeReceptoresConEstado());
    await waitFor(() => expect(result.current.targets).toHaveLength(1));

    let llega!: (receptores: Target[]) => void;
    vi.mocked(getTargets).mockReturnValueOnce(new Promise<Target[]>((resolve) => { llega = resolve; }));
    act(() => result.current.retry());
    expect(getTargets).toHaveBeenCalledTimes(2);
    expect(result.current.loading).toBe(false);
    expect(result.current.targets).toHaveLength(1);
    await act(async () => llega([MOCK_TARGET, { ...MOCK_TARGET, id: "t-2", pdb_id: "8T69" } as unknown as Target]));
    expect(result.current.targets).toHaveLength(2);
  });

  it("si el repaso falla se queda el que había; si no había ninguno, se dice", async () => {
    vi.mocked(getTargets).mockResolvedValueOnce([MOCK_TARGET]).mockRejectedValue(new Error("sin red"));
    const { result } = renderHook(() => useCatalogoDeReceptoresConEstado());
    await waitFor(() => expect(result.current.targets).toHaveLength(1));
    await act(async () => result.current.retry());
    expect(result.current.failed).toBe(false);
    expect(result.current.targets).toHaveLength(1);

    act(() => invalidarCatalogo());
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.loading).toBe(false);
  });
});

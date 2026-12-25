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
});

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { TraspasoInvitado } from "../TraspasoInvitado";

vi.mock("@/context/LanguageContext", async load => {
  const real = await load<typeof import("@/context/LanguageContext")>();
  return { ...real, useLanguage: () => ({
    t: (key: string, values?: Readonly<Record<string, string | number>>) =>
      real.interpolar(real.TRANSLATIONS.en[key] ?? key, values),
  }) };
});
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ user: { user_id: "cuenta" } }) }));
vi.mock("../../lib/cases/factory", () => ({ crearRepositorioDeCasos: vi.fn() }));
vi.mock("../../lib/traspaso", async load => ({
  ...await load<typeof import("../../lib/traspaso")>(),
  invitadoPendienteDeTraspaso: () => ({ user_id: "invitado" }),
  inventarioDelInvitado: async () => ({
    casos: [{ id: "caso", name: "Caso QA" }], moleculeIds: [], casosSinResultado: 1,
  }),
  ejecutarTraspaso: async () => { throw new Error("QA response"); },
}));

afterEach(cleanup);

it("Traspaso nombra el fallo real y mantiene el mensaje de reintento", async () => {
  render(<TraspasoInvitado />);
  const offer = await screen.findByRole("region", { name: "Work done as a guest" });
  fireEvent.click(within(offer).getByRole("button", { name: /move/i }));
  expect(await within(offer).findByText("Could not transfer: QA response. Nothing moved; you can try again."))
    .toBeInTheDocument();
});

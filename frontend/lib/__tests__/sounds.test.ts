import { beforeEach, describe, expect, it } from "vitest";
import { isSoundMuted, setSoundMuted } from "../sounds";

describe("SH-06 silencio por identidad", () => {
  beforeEach(() => localStorage.clear());

  it("el motor empieza en silencio sin una preferencia guardada", () => {
    expect(isSoundMuted("invitado-local")).toBe(true);
  });

  it("conserva la elección del invitado sin modificar otra identidad", () => {
    localStorage.setItem("moldesign_auth", JSON.stringify({ user: { user_id: "invitado-local" } }));
    setSoundMuted(false, "invitado-local");
    expect(isSoundMuted()).toBe(false);
    expect(isSoundMuted("otra-cuenta")).toBe(true);
    setSoundMuted(true);
    expect(isSoundMuted("invitado-local")).toBe(true);
  });
});

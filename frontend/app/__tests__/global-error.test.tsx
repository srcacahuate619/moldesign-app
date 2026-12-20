import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import GlobalError from "../global-error";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("recupera el inglés guardado para la identidad actual sin LanguageProvider", async () => {
  localStorage.setItem("moldesign_auth", JSON.stringify({ user: { user_id: "fallback-qa" } }));
  localStorage.setItem("moldesign_locale:user:fallback-qa", "en");
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    render(<GlobalError error={new Error("QA")} reset={vi.fn()} />);
    expect(await screen.findByText("MolDesign could not open the interface")).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("en");
  } finally {
    consoleError.mockRestore();
  }
});

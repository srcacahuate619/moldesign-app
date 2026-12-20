import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SupportContent } from "../SupportPanel";

vi.mock("@/context/LanguageContext", async load => {
  const real = await load<typeof import("@/context/LanguageContext")>();
  return { ...real, useLanguage: () => ({
    t: (key: string, values?: Readonly<Record<string, string | number>>) =>
      real.interpolar(real.TRANSLATIONS.en[key] ?? key, values),
  }) };
});
afterEach(cleanup);

it("Soporte anuncia en inglés que la dirección se copió", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    render(<SupportContent />);
    fireEvent.click(screen.getByRole("button", { name: "Copy Solana address" }));
    expect(await screen.findByRole("button", { name: "Address copied" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Address copied");
    expect(writeText).toHaveBeenCalledOnce();
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

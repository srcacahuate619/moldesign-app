import { expect, test } from "@playwright/test";
import { abrirSuperficie } from "./ayudantes/ux-montaje";

for (const [ruta, titulo] of [
  ["/history", "Historial en espera"],
  ["/launcher", "Modelos y motores"],
] as const) {
  test(`SH-10 ${ruta} aprovecha la altura disponible bajo la barra`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1440 });
    await abrirSuperficie(page, ruta, "light", "es");
    await expect(page.getByRole("heading", { name: titulo })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (
      document.documentElement.scrollHeight - document.documentElement.clientHeight
    ))).toBe(0);
  });
}

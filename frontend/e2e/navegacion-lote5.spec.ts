import { expect, test } from "@playwright/test";

const API = "http://127.0.0.1:8999";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("moldesign_auth", JSON.stringify({
      token: "token-navegacion", refreshToken: "refresh-navegacion",
      user: { user_id: "navegacion", username: "QA", email: "qa@local.test" },
    }));
  });
  await page.route(`${API}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = path === "/history/evaluations"
      ? { items: [], total: 0, page: 1, page_size: 20, has_next: false }
      : path === "/moldex" ? { results: [], total: 0 }
      : path === "/targets/" || path === "/molcy/trabajos" ? []
      : {};
    return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": "http://127.0.0.1:3100" } });
  });
});

for (const route of ["/history", "/moldex"]) {
  test(`T-03 CTA vacío de ${route} conserva el documento`, async ({ page }) => {
    await page.goto(route);
    const cta = page.getByRole("link", { name: /Lanzar pipeline/i });
    await expect(cta).toHaveClass(/button-primary/);
    await cta.focus();
    expect(await cta.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    await page.evaluate(() => { document.documentElement.dataset.documentoQa = "original"; });
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/evaluation\/?$/);
    await expect(page.locator("html")).toHaveAttribute("data-documento-qa", "original");
  });
}

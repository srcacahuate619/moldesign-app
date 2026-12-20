import { expect, test } from "@playwright/test";

test("BA-02 impide comprobar un lote con exhaustividad o poses fuera de rango", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("moldesign_auth", JSON.stringify({
    token: "qa-lotes", refreshToken: "qa-refresh",
    user: { user_id: "qa-lotes", username: "QA", email: "qa@local.test" },
  })));
  await page.route("http://127.0.0.1:8999/**", (route) => route.fulfill({
    json: [], headers: { "Access-Control-Allow-Origin": "http://127.0.0.1:3100" },
  }));
  await page.goto("/evaluation/batch");
  await page.getByRole("textbox", { name: "Nombre de la cohorte" }).fill("Lote QA");
  await page.getByRole("textbox", { name: "Receptor PDB ID" }).fill("7E2Y");
  await page.getByLabel("Archivo de moléculas").setInputFiles({
    name: "qa.csv", mimeType: "text/csv", buffer: Buffer.from("smiles\nCCO\n"),
  });
  const check = page.getByRole("button", { name: "Comprobar cohorte" });
  await expect(check).toBeEnabled();
  for (const [name, invalidos, valido] of [
    ["Exhaustividad", ["", "0", "129", "8.5"], "128"],
    ["Poses", ["", "0", "21", "1.5"], "20"],
  ] as const) {
    const field = page.getByRole("spinbutton", { name, exact: true });
    for (const invalido of invalidos) {
      await field.fill(invalido);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(check).toBeDisabled();
    }
    await field.fill(valido);
    await expect(check).toBeEnabled();
  }
});

import { expect, test } from "@playwright/test";
import { apiAs, ensureRestaurant, loginUi, SLUG, sql } from "./support";

test.beforeAll(() => ensureRestaurant());

test("l'administrateur consulte et filtre le journal d'audit de son restaurant", async ({ page }) => {
  // Génère au moins une entrée de sécurité (fermeture des autres sessions) avant de consulter.
  const call = await apiAs("admin");
  await call("POST", "/tenant/security/users/" + (await call<{ id: string }[]>("GET", "/tenant/security/users"))[0]!.id + "/revoke-sessions").catch(() => undefined);
  await loginUi(page, "admin", "/journal");
  await expect(page.getByRole("heading", { name: "Journal d’audit" })).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  const rows = page.getByRole("row");
  await expect.poll(() => rows.count()).toBeGreaterThan(1);
  await page.getByLabel("Action").selectOption("security.");
  await expect(page).toHaveURL(/action=security\./);
  await expect(page.getByRole("button", { name: "Effacer les filtres" }).first()).toBeVisible();
  // Filtre sans résultat : état vide
  await page.getByLabel("Entité").fill("EntiteInexistante");
  await expect(page.getByText("Aucune entrée pour ces filtres")).toBeVisible();
});

test("le SuperAdmin consulte le journal d'un restaurant", async ({ page }) => {
  const id = sql(`select id from "Tenant" where slug = '${SLUG}'`);
  await page.goto("/admin/login");
  await page.getByLabel("Email").fill("superadmin@restaurant.local");
  await page.getByLabel("Mot de passe", { exact: true }).fill(process.env.SUPERADMIN_PASSWORD ?? "ChangeMe123!");
  await page.getByRole("button", { name: /se connecter/i }).click();
  await page.waitForURL((u) => !u.pathname.endsWith("/login"));
  await page.goto(`/admin/restaurants/${id}?onglet=journal`);
  await expect(page.getByRole("tab", { name: "Journal" })).toBeVisible();
  await expect.poll(() => page.getByRole("row").count()).toBeGreaterThan(1);
  await page.goto("/admin/journal");
  await expect(page.getByRole("heading", { name: "Journal d’audit" })).toBeVisible();
});

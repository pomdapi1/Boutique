import { expect, test } from "@playwright/test";
import { toCsv } from "../../src/lib/csv";
import { SUMUP_HEADERS } from "../../src/lib/product-sheet";

/**
 * Réinitialisation de la base depuis SumUp : ce test EFFACE produits, ventes et reversements.
 * Il ne tourne que sur une base jetable : E2E_RESET=1, serveur lancé avec une copie de la base
 * et SUMUP_MODE=mock (voir README, section Tests).
 */
test.skip(process.env.E2E_RESET !== "1", "Test destructif : E2E_RESET=1 et base jetable requis");

const line = (v: Partial<Record<(typeof SUMUP_HEADERS)[number], string>>) => SUMUP_HEADERS.map((h) => v[h] ?? "");

test("admin : réinitialisation de la base depuis l'export SumUp", async ({ page }) => {
  const stamp = Date.now();
  const newBrand = `Atelier SumUp ${stamp}`;
  const csv = toCsv([
    [...SUMUP_HEADERS],
    line({ "Item name": "Koloro - Print A5", Price: "12.00", Category: "Koloro", Quantity: "7", "Track inventory? (Yes/No)": "Yes", "Tax rate (%)": "20" }),
    line({ "Item name": `${newBrand} - Bougie ${stamp}`, Price: "18.50", Category: newBrand, Quantity: "3", "Track inventory? (Yes/No)": "Yes" }),
  ]);

  await page.setExtraHTTPHeaders({ "x-forwarded-for": "10.99.0.1" });
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@boutique.test");
  await page.getByLabel("Mot de passe", { exact: true }).fill("admin123");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/settings");
  await page.getByRole("button", { name: "Réinitialiser depuis SumUp" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("cette opération écrase la base de données");

  // Sans fichier : produits reconstruits depuis les ventes de l'API ; en simulation il n'y en a aucune → refus
  await dialog.getByRole("button", { name: "Afficher l'aperçu" }).click();
  await expect(dialog).toContainText("Aucun produit à recréer.");
  await expect(dialog.getByRole("button", { name: "Réinitialiser la base" })).toHaveCount(0);

  // Avec l'export CSV des articles (facultatif) : catalogue complet et stocks
  await dialog.getByLabel("Export CSV des articles SumUp").setInputFiles({ name: "articles.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });

  // Aperçu : rien n'est encore modifié
  await expect(dialog).toContainText("Recréé depuis SumUp");
  await expect(dialog).toContainText("2 produit(s) actifs");
  await expect(dialog).toContainText("1 nouveau(x) créateur(s), sans accès");
  await expect(dialog).toContainText(`${newBrand} : 1 produit(s) · nouveau créateur, accès à créer`);
  await expect(dialog).toContainText("aucune vente (mode simulation)");

  // Double confirmation obligatoire
  const go = dialog.getByRole("button", { name: "Réinitialiser la base" });
  await expect(go).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await expect(go).toBeDisabled();
  await dialog.getByLabel(/Pour confirmer, saisissez/).fill("reinitialiser");
  await expect(go).toBeEnabled();
  await go.click();
  await expect(dialog).toContainText(/Réinitialisation terminée : 2 produit\(s\), 1 nouveau\(x\) créateur\(s\) sans accès/, { timeout: 30_000 });
  await dialog.getByRole("button", { name: "Terminé" }).click();

  // Catalogue = exactement le fichier ; stock repris de SumUp
  await page.goto("/admin/products?tab=all");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.getByRole("row", { name: /Print A5/ })).toContainText("7");
  await expect(page.getByRole("row", { name: new RegExp(`Bougie ${stamp}`) })).toContainText("Actif");

  // Ventes et reversements vidés
  await page.goto("/admin/payouts");
  await expect(page.getByText(/Payé/)).toHaveCount(0);

  // Nouveau créateur sans accès → création de l'accès
  await page.goto("/admin/creators");
  const row = page.getByRole("row", { name: new RegExp(newBrand) });
  await expect(row).toContainText("sans accès");
  await row.getByRole("link").first().click();
  await page.getByLabel("Email de connexion").last().fill(`atelier-${stamp}@boutique.test`);
  await page.getByLabel("Mot de passe provisoire").fill("motdepasse123");
  await page.getByRole("button", { name: "Créer l'accès" }).click();
  // La fiche bascule sur la gestion du mot de passe du compte créé
  await expect(page.getByText(`Compte de connexion : atelier-${stamp}@boutique.test`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Créer l'accès du créateur" })).toHaveCount(0);
});

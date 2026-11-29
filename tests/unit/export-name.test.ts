import { describe, expect, it } from "vitest";
import { exportItemName } from "@/lib/product-import";

describe("export CSV : nom d'article sans code interne", () => {
  it("remplace l'ancien format « 012 - Nom - Marque » par « Marque - Nom »", () => {
    expect(exportItemName({ name: "Pot de fleurs", sumupName: "012 - Pot de fleurs - Le jardin" }, "Le jardin")).toBe("Le jardin - Pot de fleurs");
    expect(exportItemName({ name: "Bol", sumupName: "7 – Bol" }, "Koloro")).toBe("Koloro - Bol");
  });
  it("garde un nom de caisse personnalisé et le nom par défaut sinon", () => {
    expect(exportItemName({ name: "Bol", sumupName: "Koloro - Bol bleu (grand)" }, "Koloro")).toBe("Koloro - Bol bleu (grand)");
    expect(exportItemName({ name: "Bol", sumupName: null }, "Koloro")).toBe("Koloro - Bol");
    expect(exportItemName({ name: "Lot 2024", sumupName: "2024 Collection - Lot" }, "Koloro")).toBe("2024 Collection - Lot");
  });
});
import { describe, expect, it } from "vitest";
import { charCount, normalizeText, stripProductCodes } from "@/lib/text";

describe("normalizeText / charCount", () => {
  it("unifie les retours à la ligne et retire les espaces de bord", () => {
    expect(normalizeText("  a\r\nb\rc  ")).toBe("a\nb\nc");
    expect(normalizeText(null)).toBe("");
  });

  it("compte un emoji comme un caractère", () => {
    expect(charCount("crochet 🌸")).toBe(9);
    expect(charCount("é")).toBe(1);
  });
});

describe("notifications : code interne retiré des anciens textes", () => {
  it("retire « 012 - » devant les noms de produits, pas ailleurs", () => {
    expect(stripProductCodes("071 - Produit e2e 123 — Le jardin du crochet")).toBe("Produit e2e 123 — Le jardin du crochet");
    expect(stripProductCodes("Modification · 012 - Pot de fleurs\nPrix trop bas")).toBe("Modification · Pot de fleurs\nPrix trop bas");
    expect(stripProductCodes("Vase\n1012 - Bol")).toBe("Vase\nBol");
    expect(stripProductCodes("Taille 38 - 40, lot de 100 - 200 pièces")).toBe("Taille 38 - 40, lot de 100 - 200 pièces");
    expect(stripProductCodes("Votre relevé de ventes du mois est disponible.")).toBe("Votre relevé de ventes du mois est disponible.");
  });
});
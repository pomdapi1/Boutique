import { describe, expect, it } from "vitest";
import { isResetConfirmed, parisToday, parseSinceDate, productsFromSales } from "@/lib/sumup-reset";
import { readProductRows, SUMUP_HEADERS } from "@/lib/product-sheet";

const line = (v: Partial<Record<(typeof SUMUP_HEADERS)[number], string>>) => SUMUP_HEADERS.map((h) => v[h] ?? "");

describe("réinitialisation depuis SumUp", () => {
  it("accepte des articles sans SKU (export brut de la caisse) uniquement dans ce mode", () => {
    const rows = [
      [...SUMUP_HEADERS],
      line({ "Item name": "Koloro - Print A5", Price: "12.00", Category: "Koloro", Quantity: "4" }),
      line({ "Item name": "Koloro - Carte", Price: "3.00", Category: "Koloro", SKU: "KOL-1" }),
    ];
    const strict = readProductRows(rows, { admin: true });
    expect(strict.errors).toHaveLength(1);
    const loose = readProductRows(rows, { admin: true, reset: true });
    expect(loose.errors).toEqual([]);
    expect(loose.rows.map((r) => r.reference)).toEqual(["", "KOL-1"]);
    expect(loose.rows[0]!.quantity).toBe(4);
  });

  it("SKU en double dans une marque : bloquant à l'import, simple avertissement à la réinitialisation", () => {
    const rows = [
      [...SUMUP_HEADERS],
      line({ "Item name": "A - Un", Price: "1", Category: "A", SKU: "X-1" }),
      line({ "Item name": "A - Deux", Price: "1", Category: "A", SKU: "X-1" }),
      line({ "Item name": "B - Trois", Price: "1", Category: "B", SKU: "X-1" }),
    ];
    const strict = readProductRows(rows, { admin: true });
    expect(strict.errors.map((e) => e.line)).toEqual([3]);
    const reset = readProductRows(rows, { admin: true, reset: true });
    expect(reset.errors).toEqual([]);
    expect(reset.warnings.map((w) => w.line)).toEqual([3]);
    expect(reset.rows.map((r) => r.reference)).toEqual(["X-1", "", "X-1"]); // le doublon est recréé sans référence
  });

  it("stock négatif de la caisse (vendu au-delà du stock) accepté à la réinitialisation", () => {
    const rows = [[...SUMUP_HEADERS], line({ "Item name": "A - Un", Price: "5", Category: "A", SKU: "A1", "Track inventory? (Yes/No)": "Yes", Quantity: "-1" })];
    expect(readProductRows(rows, { admin: true }).errors).toHaveLength(1);
    const reset = readProductRows(rows, { admin: true, reset: true });
    expect(reset.errors).toEqual([]);
    expect(reset.rows[0]!.quantity).toBe(-1);
  });

  it("reconstruit les produits à partir des ventes de l'API (sans export CSV)", () => {
    const sale = (id: string, date: string, lines: [string, number][]) => ({
      externalId: id,
      occurredAt: new Date(date),
      totalCents: 0,
      feeCents: null,
      paymentType: "CARD" as const,
      status: "SUCCESSFUL" as const,
      lines: lines.map(([name, cents]) => ({ name, quantity: 1, unitPriceCents: cents, totalCents: cents })),
    });
    const { rows, skipped } = productsFromSales(
      [
        // Vente la plus récente en premier : c'est elle qui fixe le prix
        sale("2", "2026-03-01", [["Koloro - Print A5", 1500]]),
        sale("1", "2026-02-01", [
          ["Koloro - Print A5", 1200],
          ["Le jardin du crochet - Bague", 900], // marque connue contenant des espaces
          ["Nouvelle Marque - Bougie", 1800], // marque inconnue → nouveau créateur
          ["012 - Vase - Koloro", 2500], // ancien format
          ["Montant libre", 500], // sans marque → ignoré
          ["Koloro - Cadeau", 0], // prix nul → ignoré
        ]),
      ],
      ["Koloro", "Le jardin du crochet"],
    );
    expect(rows.map((r) => [r.brand, r.itemName, r.priceCents, r.quantity])).toEqual([
      ["Koloro", "Koloro - Print A5", 1500, 0],
      ["Le jardin du crochet", "Le jardin du crochet - Bague", 900, 0],
      ["Nouvelle Marque", "Nouvelle Marque - Bougie", 1800, 0],
      ["Koloro", "012 - Vase - Koloro", 2500, 0],
    ]);
    expect(skipped).toHaveLength(2);
    expect(skipped[0]).toMatch(/Montant libre.*pas de marque/);
  });

  it("valide la date de départ des ventes (aujourd'hui inclus, heure de Paris)", () => {
    expect(parseSinceDate("2026-01-01")?.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    // 29/11 à 23h30 UTC = 30/11 à 0h30 à Paris : le 30 est « aujourd'hui », le 1er décembre est futur
    const now = new Date("2026-11-29T23:30:00Z");
    expect(parisToday(now)).toBe("2026-11-30");
    expect(parseSinceDate("2026-11-30", now)).not.toBeNull();
    expect(parseSinceDate("2026-12-01", now)).toBeNull();
    expect(parseSinceDate("01/01/2026")).toBeNull();
    expect(parseSinceDate("2999-01-01")).toBeNull();
    expect(parseSinceDate("")).toBeNull();
  });

  it("confirmation : mot RÉINITIALISER, accents et casse indifférents", () => {
    for (const s of ["RÉINITIALISER", "reinitialiser", " Réinitialiser "]) expect(isResetConfirmed(s)).toBe(true);
    for (const s of ["", "oui", "REINITIALISE"]) expect(isResetConfirmed(s)).toBe(false);
  });
});

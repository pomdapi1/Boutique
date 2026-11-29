import { describe, expect, it } from "vitest";
import { isResetConfirmed, parseSinceDate } from "@/lib/sumup-reset";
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
    const loose = readProductRows(rows, { admin: true, skuOptional: true });
    expect(loose.errors).toEqual([]);
    expect(loose.rows.map((r) => r.reference)).toEqual(["", "KOL-1"]);
    expect(loose.rows[0]!.quantity).toBe(4);
  });

  it("détecte toujours les SKU en double d'une même marque", () => {
    const rows = [
      [...SUMUP_HEADERS],
      line({ "Item name": "A - Un", Price: "1", Category: "A", SKU: "X-1" }),
      line({ "Item name": "A - Deux", Price: "1", Category: "A", SKU: "X-1" }),
      line({ "Item name": "B - Trois", Price: "1", Category: "B", SKU: "X-1" }),
    ];
    const { errors } = readProductRows(rows, { admin: true, skuOptional: true });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.line).toBe(3);
  });

  it("valide la date de départ des ventes", () => {
    expect(parseSinceDate("2026-01-01")?.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(parseSinceDate("01/01/2026")).toBeNull();
    expect(parseSinceDate("2999-01-01")).toBeNull();
    expect(parseSinceDate("")).toBeNull();
  });

  it("confirmation : mot RÉINITIALISER, accents et casse indifférents", () => {
    for (const s of ["RÉINITIALISER", "reinitialiser", " Réinitialiser "]) expect(isResetConfirmed(s)).toBe(true);
    for (const s of ["", "oui", "REINITIALISE"]) expect(isResetConfirmed(s)).toBe(false);
  });
});

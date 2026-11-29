import { afterEach, describe, expect, it, vi } from "vitest";
import { SumUpClient, parseCatalogReference } from "@/lib/sumup/client";
import { fetchCatalogIndex, productsFromSales } from "@/lib/sumup-reset";

const tx = (name: string, cents = 1000) => ({
  externalId: name,
  occurredAt: new Date("2026-11-20T10:00:00Z"),
  totalCents: cents,
  feeCents: null,
  paymentType: "CARD" as const,
  status: "SUCCESSFUL" as const,
  lines: [{ name, quantity: 1, unitPriceCents: cents, totalCents: cents }],
});
const ref = (item: string) => `urn:sumup:pos:variant:MTEST:${item}:v-${item}`;

describe("références SKU via l'API Sales", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lit item id et variant id dans catalog_reference", () => {
    expect(parseCatalogReference("urn:sumup:pos:variant:MCZM9TGQ:8613b9fd-ce13:5e99b119-2ba1")).toEqual({
      itemId: "8613b9fd-ce13",
      variantId: "5e99b119-2ba1",
    });
    expect(parseCatalogReference(undefined)).toEqual({ itemId: null, variantId: null });
    expect(parseCatalogReference("urn:autre:chose")).toEqual({ itemId: null, variantId: null });
  });

  it("parcourt les ventes récentes, s'arrête avant la date de départ, envoie un User-Agent", async () => {
    const pages: Record<string, unknown> = {
      first: {
        items: [
          { id: "s3", closed_at: "2026-11-25T10:00:00Z", items: [{ name: "Adèle Lefeuvre - Beltaine A4", references: { sku: "AL011", catalog_reference: ref("i1") } }] },
          { id: "s2", closed_at: "2026-11-24T10:00:00Z", items: [{ name: "Koloro - Bol", references: { sku: "KO-1" } }, { name: "Montant libre" }] },
        ],
        pagination_token: "p2",
      },
      p2: {
        items: [{ id: "s1", closed_at: "2025-12-01T10:00:00Z", items: [{ name: "Koloro - Vieux", references: { sku: "KO-OLD" } }] }],
        pagination_token: "p3",
      },
    };
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(url);
        expect((init?.headers as Record<string, string>)["User-Agent"]).toBeTruthy();
        const token = new URL(url).searchParams.get("pagination_token") ?? "first";
        return Response.json(pages[token]);
      }),
    );
    const index = await fetchCatalogIndex(new SumUpClient("sk_test", "MTEST"), new Date("2026-01-01T00:00:00Z"));
    expect(index.error).toBeUndefined();
    expect(calls).toHaveLength(2); // page 3 jamais demandée : la page 2 est entièrement antérieure
    expect([...index.byName.keys()].sort()).toEqual(["adele lefeuvre - beltaine a4", "koloro - bol"].sort());
    expect(index.byName.get("adele lefeuvre - beltaine a4")).toEqual({ sku: "AL011", itemId: "i1", variantId: "v-i1" });
  });

  it("une erreur de l'API Sales n'interrompt pas la réinitialisation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("forbidden", { status: 403 })));
    const index = await fetchCatalogIndex(new SumUpClient("sk_test", "MTEST"), new Date("2026-01-01"));
    expect(index.byName.size).toBe(0);
    expect(index.error).toMatch(/SumUp 403/);
  });

  it("applique les SKU aux produits reconstruits : nom exact, nom sans marque, ambigus et doublons écartés", () => {
    const catalog = new Map([
      ["adele lefeuvre - beltaine a4", { sku: "al011", itemId: "i1", variantId: "v1" }], // nom exact
      ["corvides a5", { sku: "AL003", itemId: "i2", variantId: "v2" }], // ligne de vente sans la marque
      ["bol", null], // même nom chez deux marques : ambigu
      ["koloro - carte", { sku: "KO-1", itemId: null, variantId: null }],
      ["koloro - carte postale", { sku: "KO-1", itemId: null, variantId: null }], // SKU déjà pris dans la marque
      ["koloro - affiche", { sku: "réf invalide !", itemId: "i9", variantId: "v9" }],
    ]);
    const { rows, withSku, skipped } = productsFromSales(
      [
        tx("Adèle Lefeuvre - Beltaine A4"),
        tx("Adèle Lefeuvre - Corvidés A5"),
        tx("Koloro - Bol"),
        tx("Koloro - Carte"),
        tx("Koloro - Carte postale"),
        tx("Koloro - Affiche"),
      ],
      ["Adèle Lefeuvre", "Koloro"],
      catalog,
    );
    const byName = Object.fromEntries(rows.map((r) => [r.itemName, [r.reference, r.itemId]]));
    expect(byName).toEqual({
      "Adèle Lefeuvre - Beltaine A4": ["AL011", "i1"],
      "Adèle Lefeuvre - Corvidés A5": ["AL003", "i2"],
      "Koloro - Bol": ["", null],
      "Koloro - Carte": ["KO-1", null],
      "Koloro - Carte postale": ["", null],
      "Koloro - Affiche": ["", "i9"], // identifiants gardés, SKU invalide ignoré
    });
    expect(withSku).toBe(3);
    expect(skipped.some((s) => /KO-1 déjà utilisé/.test(s))).toBe(true);
  });
});

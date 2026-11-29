import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countSumUpSales, fetchSumUpSales } from "@/lib/sumup-reset";

// API SumUp simulée : historique paginé + détail des transactions
function mockSumUp(history: { id: string; status: string; timestamp: string }[], opts: { pageSize?: number; endless?: boolean } = {}) {
  const size = opts.pageSize ?? 100;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk_test_cle");
      const u = new URL(url);
      if (u.pathname.endsWith("/transactions/history")) {
        const page = Number(u.searchParams.get("page") ?? 0);
        // endless : chaque page renvoie des transactions et un lien « next » (historique sans fin)
        const items = opts.endless ? history : history.slice(page * size, (page + 1) * size);
        const more = opts.endless || (page + 1) * size < history.length;
        return Response.json({ items, links: more ? [{ rel: "next", href: `?limit=100&page=${page + 1}` }] : [] });
      }
      const id = u.searchParams.get("id")!;
      const h = history.find((t) => t.id === id)!;
      return Response.json({
        ...h,
        transaction_code: `T${id}`,
        amount: 12,
        currency: "EUR",
        payment_type: "POS",
        products: [{ name: "Koloro - Print A5", quantity: 1, total_with_vat: 12 }],
      });
    }),
  );
  return calls;
}

describe("réinitialisation : lecture de l'historique SumUp", () => {
  beforeEach(() => {
    vi.stubEnv("SUMUP_MODE", "live");
    vi.stubEnv("SUMUP_API_KEY", "sk_test_cle");
    vi.stubEnv("SUMUP_MERCHANT_CODE", "MTEST");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const since = new Date("2026-01-01T00:00:00Z");

  it("suit la pagination, ignore remboursements et ventes antérieures, trie par date", async () => {
    const history = [
      { id: "b", status: "SUCCESSFUL", timestamp: "2026-03-02T10:00:00Z" },
      { id: "a", status: "SUCCESSFUL", timestamp: "2026-02-01T10:00:00Z" },
      { id: "r", status: "REFUNDED", timestamp: "2026-02-05T10:00:00Z" },
      { id: "f", status: "FAILED", timestamp: "2026-02-06T10:00:00Z" },
      { id: "old", status: "SUCCESSFUL", timestamp: "2025-12-20T10:00:00Z" }, // modifiée récemment mais antérieure
    ];
    mockSumUp(history, { pageSize: 2 });
    expect(await countSumUpSales(since)).toBe(2);
    const { transactions, mode } = await fetchSumUpSales(since);
    expect(mode).toBe("live");
    expect(transactions.map((t) => t.externalId)).toEqual(["a", "b"]);
    expect(transactions[0]!.lines[0]).toMatchObject({ name: "Koloro - Print A5", totalCents: 1200 });
  });

  it("refuse un historique tronqué plutôt que de perdre des ventes", async () => {
    mockSumUp([{ id: "x", status: "SUCCESSFUL", timestamp: "2026-02-01T10:00:00Z" }], { endless: true });
    await expect(fetchSumUpSales(since)).rejects.toThrow(/date de départ plus récente/);
  });

  it("propage les erreurs de l'API (rien n'est supprimé par l'appelant)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unauthorized", { status: 401 })));
    await expect(fetchSumUpSales(since)).rejects.toThrow(/SumUp 401/);
  });

  it("mode simulation : aucun appel à SumUp", async () => {
    vi.stubEnv("SUMUP_MODE", "mock");
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await countSumUpSales(since)).toBeNull();
    expect((await fetchSumUpSales(since)).transactions).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });
});

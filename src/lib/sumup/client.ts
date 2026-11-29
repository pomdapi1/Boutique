/**
 * Client minimal pour l'API REST SumUp (https://developer.sumup.com/api).
 * Authentification : clé API secrète (sk_...) en Bearer.
 */
import { majorToCents } from "../money";
import type { NormalizedTransaction } from "../sales";

const BASE_URL = "https://api.sumup.com";

export type SumUpHistoryItem = {
  id: string;
  transaction_code: string;
  amount: number;
  currency: string;
  timestamp: string;
  status: string;
  payment_type?: string;
};

type HistoryResponse = {
  items: SumUpHistoryItem[];
  links?: { rel: string; href: string }[];
};

export type SumUpTransactionDetail = SumUpHistoryItem & {
  fee_amount?: number;
  simple_payment_type?: string;
  product_summary?: string;
  products?: {
    name?: string;
    price?: number;
    price_with_vat?: number;
    quantity?: number;
    total_price?: number;
    total_with_vat?: number;
  }[];
};

/** Vente de l'API Sales (champs utilisés uniquement). */
export type SumUpSale = {
  id: string;
  created_at?: string;
  closed_at?: string;
  items?: {
    type?: string;
    name?: string;
    references?: { sku?: string; catalog_reference?: string };
  }[];
};

/** « urn:sumup:pos:variant:MARCHAND:ITEM_ID:VARIANT_ID » → identifiants de l'article dans la caisse. */
export function parseCatalogReference(ref: string | undefined): { itemId: string | null; variantId: string | null } {
  const m = /^urn:sumup:pos:variant:[^:]*:([^:]+):([^:]+)$/.exec(ref ?? "");
  return m ? { itemId: m[1]!, variantId: m[2]! } : { itemId: null, variantId: null };
}

export class SumUpClient {
  constructor(
    private apiKey: string,
    private merchantCode: string,
  ) {}

  private async get<T>(path: string): Promise<T> {
    const res = await fetch(`${BASE_URL}${path}`, {
      // User-Agent exigé par l'API Sales (réponse 412 sans lui) ; nom générique, sans donnée personnelle
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json", "User-Agent": "boutique-sumup-sync/1.0" },
      cache: "no-store",
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`SumUp ${res.status} sur ${path.split("?")[0]} : ${body.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  }

  /** Vérifie la clé et renvoie le profil marchand. */
  me() {
    return this.get<{ merchant_profile?: { merchant_code?: string; company_name?: string } }>("/v0.1/me");
  }

  /** Toutes les transactions modifiées depuis `since` (pagination suivie). */
  async listChangedSince(since: Date): Promise<SumUpHistoryItem[]> {
    return (await this.listHistory(since, 50)).items;
  }

  /**
   * Historique paginé (100 transactions par page) ; `truncated` = la limite de pages
   * a été atteinte avant la fin, une partie de l'historique manque.
   */
  async listHistory(since: Date, maxPages: number): Promise<{ items: SumUpHistoryItem[]; truncated: boolean }> {
    const base = `/v2.1/merchants/${encodeURIComponent(this.merchantCode)}/transactions/history`;
    let query = `?limit=100&order=ascending&changes_since=${encodeURIComponent(since.toISOString())}`;
    const all: SumUpHistoryItem[] = [];
    for (let page = 0; page < maxPages; page++) {
      const data = await this.get<HistoryResponse>(base + query);
      all.push(...(data.items ?? []));
      const next = data.links?.find((l) => l.rel === "next")?.href;
      if (!next || (data.items ?? []).length === 0) return { items: all, truncated: false };
      query = next.startsWith("?") ? next : `?${next}`;
    }
    return { items: all, truncated: true };
  }

  /**
   * Ventes (API Sales, détail des lignes avec SKU) clôturées depuis `since`. L'API les renvoie de la plus
   * récente à la plus ancienne, 25 par page, sans filtre de date : on s'arrête à la première page
   * entièrement antérieure à `since`. `truncated` = limite de pages atteinte avant.
   */
  async listSales(since: Date, maxPages: number): Promise<{ sales: SumUpSale[]; truncated: boolean }> {
    const base = `/v1.0/merchants/${encodeURIComponent(this.merchantCode)}/sales?pagination_limit=25`;
    const sales: SumUpSale[] = [];
    let token: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const data = await this.get<{ items?: SumUpSale[]; pagination_token?: string }>(
        token ? `${base}&pagination_token=${encodeURIComponent(token)}` : base,
      );
      const items = data.items ?? [];
      const recent = items.filter((s) => new Date(s.closed_at ?? s.created_at ?? 0) >= since);
      sales.push(...recent);
      token = data.pagination_token;
      if (!token || items.length === 0 || recent.length === 0) return { sales, truncated: false };
    }
    return { sales, truncated: true };
  }

  getTransaction(id: string) {
    return this.get<SumUpTransactionDetail>(
      `/v2.1/merchants/${encodeURIComponent(this.merchantCode)}/transactions?id=${encodeURIComponent(id)}`,
    );
  }
}

export function mapPaymentType(t: SumUpTransactionDetail): "CARD" | "CASH" | "OTHER" {
  const p = (t.simple_payment_type ?? t.payment_type ?? "").toUpperCase();
  if (p === "CASH") return "CASH";
  if (["POS", "ECOM", "CARD", "EMV", "CC_SIGNATURE", "CC_CUSTOMER_ENTERED", "MANUAL_ENTRY", "MOTO"].includes(p))
    return "CARD";
  return "OTHER";
}

export function normalizeSumUpTransaction(t: SumUpTransactionDetail): NormalizedTransaction {
  const lines = (t.products ?? [])
    .filter((p) => p.name)
    .map((p) => {
      const quantity = Math.max(1, Math.round(p.quantity ?? 1));
      const total = majorToCents(p.total_with_vat ?? p.total_price ?? (p.price_with_vat ?? p.price ?? 0) * quantity);
      return {
        name: p.name!,
        quantity,
        totalCents: total,
        unitPriceCents: Math.round(total / quantity),
      };
    });

  if (lines.length === 0 && t.product_summary) {
    const total = majorToCents(t.amount);
    lines.push({ name: t.product_summary, quantity: 1, totalCents: total, unitPriceCents: total });
  }

  return {
    externalId: t.id,
    transactionCode: t.transaction_code,
    occurredAt: new Date(t.timestamp),
    totalCents: majorToCents(t.amount),
    feeCents: t.fee_amount != null ? majorToCents(t.fee_amount) : null,
    paymentType: mapPaymentType(t),
    status: t.status === "REFUNDED" ? "REFUNDED" : "SUCCESSFUL",
    lines,
  };
}

/**
 * Réinitialisation de la base depuis SumUp (admin) :
 * - produits : remplacés par ceux de l'export CSV des articles de la caisse ;
 * - créateurs : conservés (comptes, documents, commission) ; les marques présentes dans
 *   la colonne Category mais inconnues sont créées SANS accès de connexion ;
 * - ventes : supprimées puis réimportées depuis l'API SumUp à partir d'une date ;
 * - reversements, mouvements de stock et demandes de modification : supprimés.
 *
 * Le stock de chaque produit est celui de la colonne Quantity de l'export (déjà net des
 * ventes passées dans SumUp) : les ventes réimportées ne le décrémentent donc pas.
 * L'API SumUp est interrogée AVANT toute suppression : en cas d'erreur, rien n'est effacé.
 */
import { prisma } from "./db";
import { normalize } from "./attribution";
import { DEFAULT_COMMISSION_RATE } from "./constants";
import { ingestTransaction, loadIngestContext, type NormalizedTransaction } from "./sales";
import { SETTING_KEYS, getDefaultCommissionRate, getDefaultVatRate, setSetting, sumupConfig } from "./settings";
import { formulaError, looksLikeFormula } from "./text";
import { effectiveItemName } from "./product-import";
import { norm, productNameFromItemName, type SheetError, type SheetRow } from "./product-sheet";
import { notifyAllCreators } from "./notifications";
import { SumUpClient, normalizeSumUpTransaction, parseCatalogReference } from "./sumup/client";
import { normalizeReference } from "./reference";

/** 500 pages de 100 transactions : au-delà, choisir une date de départ plus récente. */
const MAX_HISTORY_PAGES = 500;
/** Appels simultanés à l'API SumUp pour le détail des transactions. */
const DETAIL_CONCURRENCY = 4;
/** Mot à saisir pour confirmer (comparé sans accents ni casse). */
export const RESET_CONFIRM_WORD = "RÉINITIALISER";

export type ResetProduct = {
  line: number;
  brand: string;
  name: string;
  reference: string | null;
  priceCents: number;
  vatRate: number | null | undefined;
  stock: number;
  itemName: string;
  itemId: string | null;
  variantId: string | null;
};

export type ResetPlan = {
  products: ResetProduct[];
  /** Marques de l'export absentes de la base : créées sans accès. */
  newCreators: string[];
  /** Créateurs existants sans aucun produit dans l'export (conservés, catalogue vide). */
  creatorsWithoutProducts: string[];
  errors: SheetError[];
  /** Ce qui sera supprimé. */
  current: { products: number; sales: number; payouts: number; requests: number };
};

/** Date de départ des ventes proposée par défaut : période du 1er janvier 2026 à aujourd'hui. */
export const DEFAULT_RESET_SINCE = "2026-01-01";

/** Date du jour à Paris, « AAAA-MM-JJ » (date maximale de départ des ventes). */
export function parisToday(now = new Date()): string {
  return now.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
}

/** Date de départ des ventes : « AAAA-MM-JJ » jusqu'à aujourd'hui inclus, minuit heure de Paris (approximé en UTC+1). */
export function parseSinceDate(value: unknown, now = new Date()): Date | null {
  const s = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s > parisToday(now) || s < "2012-01-01") return null;
  const d = new Date(`${s}T00:00:00+01:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function planReset(rows: SheetRow[], parseErrors: SheetError[]): Promise<ResetPlan> {
  const errors = [...parseErrors];
  const [creators, products, sales, payouts, requests] = await Promise.all([
    prisma.creator.findMany({ select: { id: true, name: true } }),
    prisma.product.count(),
    prisma.sale.count(),
    prisma.payout.count(),
    prisma.productRequest.count(),
  ]);
  const known = new Map(creators.map((c) => [norm(c.name), c.name]));
  const added = new Map<string, string>(); // norm → orthographe retenue (première rencontrée)
  const out: ResetProduct[] = [];

  for (const r of rows) {
    // Marque : colonne Category, sinon début de l'Item name s'il correspond à un créateur connu
    let brand = r.brand?.trim() || null;
    if (!brand) {
      for (const m of r.itemName.matchAll(/\s+[-–—]\s+/g)) {
        const c = known.get(norm(r.itemName.slice(0, m.index)));
        if (c) {
          brand = c;
          break;
        }
      }
    }
    if (!brand) {
      errors.push({ line: r.line, message: "Marque introuvable : renseignez la colonne Category (nom de la marque du créateur)." });
      continue;
    }
    const key = norm(brand);
    if (!key) {
      errors.push({ line: r.line, message: `Marque « ${brand} » invalide.` });
      continue;
    }
    const existing = known.get(key) ?? added.get(key);
    if (!existing) {
      if (brand.length < 2 || brand.length > 80) {
        errors.push({ line: r.line, message: `Marque « ${brand} » : 2 à 80 caractères.` });
        continue;
      }
      if (looksLikeFormula(brand)) {
        errors.push({ line: r.line, message: formulaError("Le nom de la marque") });
        continue;
      }
      added.set(key, brand);
    }
    const brandName = existing ?? brand;
    const name = productNameFromItemName(r.itemName, brandName);
    if (name.length < 2 || name.length > 120) {
      errors.push({ line: r.line, message: "Nom du produit manquant ou trop long (120 caractères maximum) après la marque." });
      continue;
    }
    if (looksLikeFormula(name)) {
      errors.push({ line: r.line, message: formulaError("Le nom du produit") });
      continue;
    }
    out.push({
      line: r.line,
      brand: brandName,
      name,
      reference: r.reference || null,
      priceCents: r.priceCents,
      vatRate: r.vatRate,
      // Stock de la caisse tel quel (négatif si vendu au-delà du stock) ; vide / non suivi → 0
      stock: r.quantity ?? 0,
      itemName: r.itemName,
      itemId: r.itemId,
      variantId: r.variantId,
    });
  }

  const brandsInFile = new Set(out.map((p) => norm(p.brand)));
  return {
    products: out,
    newCreators: [...added.values()],
    creatorsWithoutProducts: creators.filter((c) => !brandsInFile.has(norm(c.name))).map((c) => c.name),
    errors: errors.sort((a, b) => a.line - b.line),
    current: { products, sales, payouts, requests },
  };
}

/** Références d'un article de la caisse, lues sur les lignes de l'API Sales. */
export type CatalogInfo = { sku: string; itemId: string | null; variantId: string | null };
/**
 * Index des articles vendus par nom (normalisé, tel que sur la ligne de vente) ; null = nom ambigu
 * (plusieurs SKU pour le même nom, ex. même nom d'article chez deux marques). `error` si l'API Sales
 * n'a pas pu être lue.
 */
export type CatalogIndex = { byName: Map<string, CatalogInfo | null>; error?: string };

export type SalesFetch = { transactions: NormalizedTransaction[]; mode: "live" | "mock" | "off"; catalog?: CatalogIndex };

/**
 * Références SKU et identifiants des articles vendus depuis `since`, via l'API Sales.
 * Ne lève jamais d'erreur : en cas d'échec (droits, format inattendu…), index vide + message,
 * et la réinitialisation se fait sans références.
 */
export async function fetchCatalogIndex(client: SumUpClient, since: Date): Promise<CatalogIndex> {
  const byName = new Map<string, CatalogInfo | null>();
  try {
    const { sales, truncated } = await client.listSales(since, MAX_HISTORY_PAGES * 4);
    // Ventes de la plus récente à la plus ancienne : la première référence rencontrée est la plus à jour
    for (const s of sales)
      for (const it of s.items ?? []) {
        const name = it.name?.trim();
        const sku = it.references?.sku?.trim();
        if (!name || !sku) continue;
        const key = normalize(name);
        const info = { sku, ...parseCatalogReference(it.references?.catalog_reference) };
        const known = byName.get(key);
        if (known === undefined) byName.set(key, info);
        // Même nom, autre SKU : ambigu, sauf s'il s'agit du même article (SKU changé depuis, on garde le plus récent)
        else if (known && normalize(known.sku) !== normalize(sku) && !(known.itemId && known.itemId === info.itemId)) byName.set(key, null);
      }
    return truncated ? { byName, error: "historique des ventes tronqué : références partielles." } : { byName };
  } catch (e) {
    return { byName, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Nombre de ventes SumUp réussies depuis `since` (aperçu, sans le détail des articles). */
export async function countSumUpSales(since: Date): Promise<number | null> {
  const cfg = sumupConfig();
  if (cfg.mode !== "live") return null;
  if (!cfg.apiKey || !cfg.merchantCode) throw new Error("SUMUP_API_KEY ou SUMUP_MERCHANT_CODE manquant.");
  const client = new SumUpClient(cfg.apiKey, cfg.merchantCode);
  const { items, truncated } = await client.listHistory(since, MAX_HISTORY_PAGES);
  if (truncated) throw new Error("Historique trop volumineux depuis cette date : choisissez une date de départ plus récente.");
  return items.filter((i) => i.status === "SUCCESSFUL" && new Date(i.timestamp) >= since).length;
}

/**
 * Télécharge les ventes réussies depuis `since`, avec le détail des articles. Ne modifie rien.
 * withCatalog : lit aussi l'API Sales pour retrouver les références SKU (mode sans export CSV).
 */
export async function fetchSumUpSales(since: Date, opts: { withCatalog?: boolean } = {}): Promise<SalesFetch> {
  const cfg = sumupConfig();
  if (cfg.mode !== "live") return { transactions: [], mode: cfg.mode };
  if (!cfg.apiKey || !cfg.merchantCode) throw new Error("SUMUP_API_KEY ou SUMUP_MERCHANT_CODE manquant.");
  const client = new SumUpClient(cfg.apiKey, cfg.merchantCode);
  const { items, truncated } = await client.listHistory(since, MAX_HISTORY_PAGES);
  if (truncated) throw new Error("Historique trop volumineux depuis cette date : choisissez une date de départ plus récente.");
  // Les ventes remboursées ne sont pas réimportées (comme pour la synchronisation habituelle)
  const wanted = items.filter((i) => i.status === "SUCCESSFUL" && new Date(i.timestamp) >= since);

  const transactions: NormalizedTransaction[] = new Array(wanted.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(DETAIL_CONCURRENCY, wanted.length) }, async () => {
      while (next < wanted.length) {
        const i = next++;
        transactions[i] = normalizeSumUpTransaction(await client.getTransaction(wanted[i]!.id));
      }
    }),
  );
  transactions.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const catalog = opts.withCatalog ? await fetchCatalogIndex(client, since) : undefined;
  return { transactions, mode: cfg.mode, ...(catalog ? { catalog } : {}) };
}

export async function applyReset(adminId: string, plan: ResetPlan, sales: SalesFetch, startedAt: Date) {
  if (plan.errors.length) throw new Error("Le fichier contient des erreurs : rien n'a été modifié.");
  const [defaultVat, defaultRate] = await Promise.all([getDefaultVatRate(), getDefaultCommissionRate().catch(() => DEFAULT_COMMISSION_RATE)]);

  await prisma.$transaction(
    async (tx) => {
      // 1. Effacement (ordre imposé par les clés étrangères)
      await tx.stockMovement.deleteMany();
      await tx.saleItem.deleteMany();
      await tx.sale.deleteMany();
      await tx.payout.deleteMany();
      await tx.productRequest.deleteMany();
      await tx.product.deleteMany();

      // 2. Nouvelles marques : créateurs sans accès (l'admin leur crée un accès ensuite)
      for (const name of plan.newCreators) {
        await tx.creator.create({ data: { name, commissionRate: defaultRate, active: true } });
      }
      const creators = await tx.creator.findMany({ select: { id: true, name: true } });
      const idByBrand = new Map(creators.map((c) => [norm(c.name), c.id]));

      // 3. Produits de l'export, actifs, codes internes 001, 002… par créateur
      const counters = new Map<string, number>();
      for (const p of plan.products) {
        const creatorId = idByBrand.get(norm(p.brand))!;
        const n = (counters.get(creatorId) ?? 0) + 1;
        counters.set(creatorId, n);
        const isDefaultName = normalize(p.itemName) === normalize(effectiveItemName({ name: p.name, sumupName: null }, p.brand));
        const product = await tx.product.create({
          data: {
            creatorId,
            code: String(n).padStart(3, "0"),
            reference: p.reference,
            name: p.name,
            priceCents: p.priceCents,
            vatRate: p.vatRate !== undefined ? p.vatRate : defaultVat,
            stock: p.stock,
            category: p.brand,
            status: "ACTIVE",
            sumupName: isDefaultName ? null : p.itemName,
            sumupItemId: p.itemId,
            sumupVariantId: p.variantId,
          },
        });
        if (p.stock > 0)
          await tx.stockMovement.create({
            data: { productId: product.id, delta: p.stock, reason: "RESTOCK", note: "Stock SumUp (réinitialisation)", userId: adminId },
          });
      }
    },
    { timeout: 120_000, maxWait: 10_000 },
  );

  // 4. Ventes réimportées sans toucher aux stocks (déjà à jour dans l'export)
  const ctx = await loadIngestContext();
  let created = 0;
  for (const t of sales.transactions) {
    if ((await ingestTransaction(t, { source: "SUMUP", affectStock: false, context: ctx })) === "created") created++;
  }
  const unassigned = await prisma.saleItem.count({ where: { creatorId: null } });

  // 5. La synchronisation périodique reprend à partir du début de la réinitialisation
  if (sales.mode === "live") {
    await setSetting(SETTING_KEYS.sumupLastSyncAt, new Date(startedAt.getTime() - 120_000).toISOString());
    await setSetting(SETTING_KEYS.sumupLastError, null);
  }

  await notifyAllCreators({
    kind: "INFO",
    title: "Catalogue et ventes resynchronisés avec la caisse",
    body: "Les Songes Créatifs a réaligné les produits, stocks et ventes sur la caisse SumUp. Vérifiez votre catalogue.",
    link: "/creator/products",
  });

  return {
    created,
    unassigned,
    message:
      `Réinitialisation terminée : ${plan.products.length} produit(s), ${plan.newCreators.length} nouveau(x) créateur(s) sans accès, ` +
      (sales.mode === "live"
        ? `${created} vente(s) réimportée(s)${unassigned ? `, ${unassigned} ligne(s) de vente à attribuer (page Ventes)` : ""}.`
        : "aucune vente importée (SumUp en mode simulation)."),
  };
}

/**
 * Produits reconstruits à partir des ventes lues par l'API (SumUp n'expose pas son catalogue) :
 * un produit par article vendu, marque déduite du nom « Marque - Nom » (ou ancien « 012 - Nom - Marque »),
 * prix de la vente la plus récente, stock 0 (inconnu : à compléter ensuite).
 * Les lignes sans marque (montant libre, article mal nommé) sont ignorées : leurs ventes
 * seront « à attribuer » dans la page Ventes.
 */
export function productsFromSales(
  transactions: NormalizedTransaction[],
  creatorNames: string[],
  /** Références SKU / identifiants lus sur l'API Sales (facultatif). */
  catalog?: Map<string, CatalogInfo | null>,
): { rows: SheetRow[]; skipped: string[]; withSku: number } {
  const known = new Map(creatorNames.map((n) => [norm(n), n]));
  const byKey = new Map<string, SheetRow>();
  const skipped = new Map<string, string>();
  const ordered = [...transactions].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

  for (const t of ordered) {
    for (const l of t.lines) {
      const itemName = l.name.trim();
      if (!itemName) continue;
      const seps = [...itemName.matchAll(/\s+[-–—]\s+/g)];
      const seg = (i: number) =>
        itemName.slice(i === 0 ? 0 : seps[i - 1]!.index! + seps[i - 1]![0].length, i < seps.length ? seps[i]!.index : undefined).trim();
      const legacy = seps.length >= 2 && /^\d{1,4}$/.test(seg(0));

      let brand: string | undefined;
      // 1. Préfixe correspondant à un créateur connu (une marque peut contenir « - »)
      for (const m of seps) {
        const c = known.get(norm(itemName.slice(0, m.index)));
        if (c) {
          brand = c;
          break;
        }
      }
      // 2. Ancien format « 012 - Nom - Marque », puis nouvelle marque « Marque - Nom »
      if (!brand && legacy) brand = known.get(norm(seg(seps.length))) ?? seg(seps.length);
      if (!brand && seps.length >= 1) brand = seg(0);
      if (!brand) {
        skipped.set(itemName, "pas de marque dans le nom (attendu « Marque - Nom »)");
        continue;
      }
      if (l.unitPriceCents <= 0) {
        skipped.set(itemName, "prix nul");
        continue;
      }
      const key = `${norm(brand)}|${normalize(productNameFromItemName(itemName, brand))}`;
      // Ventes triées par date : la dernière fixe le prix
      byKey.set(key, {
        line: 0,
        itemName,
        brand,
        reference: "",
        priceCents: l.unitPriceCents,
        quantity: 0,
        itemId: null,
        variantId: null,
      });
    }
  }
  const rows = [...byKey.values()];

  // Références SKU et identifiants SumUp de l'API Sales : par nom d'article exact,
  // sinon par nom sans la marque s'il n'est porté que par un seul article.
  let withSku = 0;
  if (catalog?.size) {
    const seenSku = new Set<string>();
    for (const r of rows) {
      const short = normalize(productNameFromItemName(r.itemName, r.brand!));
      // null = nom ambigu (même nom, SKU différents) : jamais utilisé
      const full = catalog.get(normalize(r.itemName));
      const info = full !== undefined ? full : catalog.get(short);
      if (!info) continue;
      r.itemId = info.itemId;
      r.variantId = info.variantId;
      const ref = normalizeReference(info.sku);
      if ("error" in ref) continue;
      const key = `${norm(r.brand!)}|${ref.value}`;
      if (seenSku.has(key)) {
        skipped.set(r.itemName, `SKU ${ref.value} déjà utilisé par un autre article de la marque : recréé sans référence`);
        continue;
      }
      seenSku.add(key);
      r.reference = ref.value;
      withSku++;
    }
  }
  return { rows, skipped: [...skipped].map(([name, why]) => `« ${name} » : ${why}`), withSku };
}

/** Confirmation saisie : « réinitialiser », sans tenir compte des accents ni de la casse. */
export function isResetConfirmed(value: unknown): boolean {
  return norm(String(value ?? "")) === norm(RESET_CONFIRM_WORD);
}

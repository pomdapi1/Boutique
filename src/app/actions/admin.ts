"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hashPassword, requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { euros, parseEurosToCents } from "@/lib/money";
import { notifyAllCreators, notifyCreator } from "@/lib/notifications";
import { SETTING_KEYS, getDefaultCommissionRate, setSetting, sumupConfig } from "@/lib/settings";
import { assignSaleItem } from "@/lib/sales";
import { computePayouts } from "@/lib/stats";
import { monthLabel, parseMonthKey } from "@/lib/dates";
import { syncSumUp } from "@/lib/sumup/sync";
import { simulateSales } from "@/lib/sumup/simulate";
import { SumUpClient } from "@/lib/sumup/client";
import { productLabel } from "@/lib/utils";
import { normalizeReference } from "@/lib/reference";
import { deleteCreatorFiles } from "@/lib/documents";
import { readCsv, uploadedCsv } from "@/lib/product-import";
import { applyAdminImport, describeAdminUpdate, planAdminImport } from "@/lib/product-import-admin";
import { PRODUCT_STATUS_LABEL, VAT_HINT, VAT_RATES, parseVatRate } from "@/lib/constants";
import type { ImportState, ResetState } from "@/lib/import-state";
import {
  RESET_CONFIRM_WORD,
  applyReset,
  countSumUpSales,
  fetchSumUpSales,
  isResetConfirmed,
  parseSinceDate,
  planReset,
  productsFromSales,
  type SalesFetch,
} from "@/lib/sumup-reset";
import { withSumUpLock } from "@/lib/sumup/sync";
import { isReferenceTaken } from "@/lib/products";
import { formulaError, looksLikeFormula } from "@/lib/text";
import { PASSWORD_MIN } from "@/lib/constants";
import type { ActionState } from "@/components/action-form";

function fail(e: z.ZodError): ActionState {
  return { error: e.issues[0]!.message };
}

const pct = z.coerce.number().min(0, "Taux invalide").max(100, "Taux invalide");
// La marque préfixe le nom des articles et remplit la colonne Category des exports CSV.
const brandName = z
  .string()
  .trim()
  .min(2, "Nom de la marque trop court")
  .max(80)
  .refine((s) => !looksLikeFormula(s), formulaError("Le nom de la marque"));
const ownerName = z
  .string()
  .trim()
  .min(2, "Nom du créateur trop court")
  .max(80)
  .refine((s) => !looksLikeFormula(s), formulaError("Le nom du créateur"));

// ---------- Créateurs ----------

export async function createCreatorAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = z
    .object({
      ownerName,
      name: brandName,
      email: z.string().trim().toLowerCase().email("Email invalide"),
      password: z.string().min(PASSWORD_MIN, `Mot de passe : ${PASSWORD_MIN} caractères minimum`).max(200),
      commission: z.union([z.literal(""), pct]).optional(),
    })
    .safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fail(parsed.error);
  const d = parsed.data;
  if (await prisma.user.findUnique({ where: { email: d.email } })) return { error: "Cet email est déjà utilisé." };
  if (await prisma.creator.findUnique({ where: { name: d.name } })) return { error: "Cette marque existe déjà." };

  const rate = d.commission === "" || d.commission === undefined ? await getDefaultCommissionRate() : Number(d.commission) / 100;
  await prisma.creator.create({
    data: {
      name: d.name,
      ownerName: d.ownerName,
      contactEmail: d.email,
      commissionRate: rate,
      user: { create: { email: d.email, passwordHash: await hashPassword(d.password), role: "CREATOR" } },
    },
  });
  revalidatePath("/admin/creators");
  return { ok: true, message: `Compte créé pour ${d.ownerName} (${d.name}). Transmettez-lui ses identifiants.` };
}

export async function updateCreatorAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = z
    .object({
      id: z.string(),
      ownerName,
      name: brandName,
      email: z.string().trim().toLowerCase().email("Email invalide"),
      commission: pct,
      active: z.string().optional(),
    })
    .safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fail(parsed.error);
  const d = parsed.data;
  const creator = await prisma.creator.findUnique({ where: { id: d.id }, include: { user: true } });
  if (!creator) return { error: "Créateur introuvable." };
  const clash = await prisma.user.findFirst({ where: { email: d.email, NOT: { creatorId: d.id } } });
  if (clash) return { error: "Cet email est déjà utilisé." };
  const brandClash = await prisma.creator.findFirst({ where: { name: d.name, NOT: { id: d.id } } });
  if (brandClash) return { error: "Cette marque existe déjà." };

  await prisma.creator.update({
    where: { id: d.id },
    data: {
      name: d.name,
      ownerName: d.ownerName,
      contactEmail: d.email,
      commissionRate: d.commission / 100,
      active: d.active === "on",
      ...(creator.user ? { user: { update: { email: d.email } } } : {}),
    },
  });
  revalidatePath("/admin/creators");
  return { ok: true, message: "Modifications enregistrées. Le nouveau taux s'applique aux prochaines ventes." };
}

/** Ventes et reversements rattachés : s'il y en a, la suppression est refusée (historique comptable).
 *  Non exportée : dans un fichier "use server", toute fonction exportée devient appelable depuis le navigateur. */
async function creatorHistory(creatorId: string) {
  const [sales, payouts] = await Promise.all([
    prisma.saleItem.count({ where: { creatorId } }),
    prisma.payout.count({ where: { creatorId } }),
  ]);
  return { sales, payouts };
}

export async function deleteCreatorAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const id = String(fd.get("id") ?? "");
  const creator = await prisma.creator.findUnique({ where: { id } });
  if (!creator) return { error: "Créateur introuvable." };
  if (String(fd.get("confirm") ?? "").trim() !== creator.name)
    return { error: `Pour confirmer, saisissez exactement « ${creator.name} ».` };

  const h = await creatorHistory(id);
  if (h.sales > 0 || h.payouts > 0)
    return {
      error: `Suppression impossible : ${h.sales} ligne(s) de vente et ${h.payouts} reversement(s) sont rattachés à ce créateur. Désactivez plutôt son compte.`,
    };

  // Compte de connexion, produits, demandes, documents et notifications sont supprimés en cascade.
  await prisma.creator.delete({ where: { id } });
  await deleteCreatorFiles(id);
  revalidatePath("/admin", "layout");
  return { ok: true, message: `${creator.name} a été supprimé.` };
}

export async function setCreatorActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const active = fd.get("active") === "true";
  const r = await prisma.creator.updateMany({ where: { id: String(fd.get("id") ?? "") }, data: { active } });
  if (r.count === 0) return { error: "Créateur introuvable." };
  revalidatePath("/admin", "layout");
  return { ok: true, message: active ? "Compte réactivé." : "Compte désactivé : le créateur ne peut plus se connecter." };
}

export async function resetPasswordAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const password = String(fd.get("password") ?? "");
  if (password.length < PASSWORD_MIN) return { error: `${PASSWORD_MIN} caractères minimum.` };
  if (password.length > 200) return { error: "Mot de passe trop long." };
  const r = await prisma.user.updateMany({
    where: { creatorId: String(fd.get("creatorId")) },
    // sessionVersion + 1 : les sessions ouvertes du créateur sont révoquées
    data: { passwordHash: await hashPassword(password), sessionVersion: { increment: 1 } },
  });
  if (r.count === 0) return { error: "Compte introuvable." };
  return { ok: true, message: "Mot de passe mis à jour. Le créateur est déconnecté de tous ses appareils." };
}

// ---------- Produits ----------

export async function approveProductAction(fd: FormData) {
  await requireAdmin();
  const product = await prisma.product.update({
    where: { id: String(fd.get("id")) },
    data: { status: "ACTIVE", sumupName: (fd.get("sumupName") as string)?.trim() || undefined },
  });
  await notifyCreator(product.creatorId, {
    kind: "REQUEST",
    title: "Produit validé par Les Songes Créatifs",
    body: productLabel(product),
    link: "/creator/products",
  });
  revalidatePath("/admin/products");
}

export async function rejectProductAction(fd: FormData) {
  await requireAdmin();
  const note = String(fd.get("note") ?? "").trim();
  const product = await prisma.product.update({ where: { id: String(fd.get("id")) }, data: { status: "REJECTED" } });
  await notifyCreator(product.creatorId, {
    kind: "REQUEST",
    title: "Produit refusé",
    body: `${productLabel(product)}${note ? `\n${note}` : ""}`,
    link: "/creator/products",
  });
  revalidatePath("/admin/products");
}

export async function decideRequestAction(fd: FormData) {
  await requireAdmin();
  let approve = fd.get("decision") === "approve";
  const req = await prisma.productRequest.findUnique({ where: { id: String(fd.get("id")) }, include: { product: true } });
  if (!req || req.status !== "PENDING") return;
  const changes = JSON.parse(req.changes) as { name?: string; priceCents?: number; category?: string; reference?: string };
  let note = String(fd.get("note") ?? "") || null;

  // La référence demandée a pu être prise entre-temps par un autre produit du créateur.
  if (approve && changes.reference) {
    const taken = await isReferenceTaken(req.creatorId, changes.reference, req.productId);
    if (taken) {
      approve = false;
      note = taken;
    }
  }

  await prisma.$transaction([
    prisma.productRequest.update({
      where: { id: req.id },
      data: { status: approve ? "APPROVED" : "REJECTED", decidedAt: new Date(), adminNote: note },
    }),
    ...(approve ? [prisma.product.update({ where: { id: req.productId }, data: changes })] : []),
  ]);
  await notifyCreator(req.creatorId, {
    kind: "REQUEST",
    title: approve ? "Modification validée par Les Songes Créatifs" : "Modification refusée",
    body: `Modification · ${productLabel(req.product)}${note ? `\n${note}` : ""}`,
    link: "/creator/products",
  });
  revalidatePath("/admin/products");
}

export async function adminUpdateProductAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const product = await prisma.product.findUnique({ where: { id: String(fd.get("id")) } });
  if (!product) return { error: "Produit introuvable." };
  const priceCents = parseEurosToCents(String(fd.get("price") ?? ""));
  if (priceCents === null || priceCents <= 0) return { error: "Prix invalide." };
  const stock = z.coerce.number().int().min(0).safeParse(fd.get("stock"));
  if (!stock.success) return { error: "Stock invalide." };
  const name = String(fd.get("name") ?? "").trim();
  if (name.length < 2) return { error: "Nom trop court." };
  if (looksLikeFormula(name)) return { error: formulaError("Le nom") };
  const category = String(fd.get("category") ?? "").trim();
  if (looksLikeFormula(category)) return { error: formulaError("La catégorie") };
  const sumupName = String(fd.get("sumupName") ?? "").trim();
  if (looksLikeFormula(sumupName)) return { error: formulaError("Le nom dans la caisse") };
  const status = String(fd.get("status"));
  if (!["PENDING", "ACTIVE", "REJECTED", "ARCHIVED"].includes(status)) return { error: "Statut invalide." };
  const vat = parseVatRate(fd.get("vatRate"));
  if ("error" in vat) return { error: vat.error };
  // Référence facultative côté admin (produits anciens sans référence), mais validée si renseignée.
  let reference: string | null = null;
  if (String(fd.get("reference") ?? "").trim()) {
    const ref = normalizeReference(fd.get("reference"));
    if ("error" in ref) return { error: ref.error };
    const taken = await isReferenceTaken(product.creatorId, ref.value, product.id);
    if (taken) return { error: taken };
    reference = ref.value;
  }

  await prisma.$transaction([
    prisma.product.update({
      where: { id: product.id },
      data: {
        reference,
        name,
        priceCents,
        vatRate: vat.value,
        stock: stock.data,
        status,
        category: category || null,
        sumupName: sumupName || null,
      },
    }),
    ...(stock.data !== product.stock
      ? [
          prisma.stockMovement.create({
            data: { productId: product.id, delta: stock.data - product.stock, reason: "CORRECTION", userId: admin.id, note: "Correction admin" },
          }),
        ]
      : []),
  ]);
  revalidatePath("/admin/products");
  return { ok: true, message: "Produit mis à jour." };
}

/** Import CSV SumUp admin de tout le catalogue : aperçu, puis application après acceptation de l'avertissement. */
export async function importAllProductsAction(_p: ImportState, fd: FormData): Promise<ImportState> {
  const admin = await requireAdmin();
  const upload = await uploadedCsv(fd);
  if ("error" in upload) return { error: upload.error };

  const { rows, errors } = readCsv(upload.text, { admin: true });
  const plan = await planAdminImport(rows, errors);
  const preview: ImportState = {
    mode: "preview",
    creates: plan.creates.map((r) => ({
      line: r.line,
      brand: r.creatorName,
      reference: r.reference,
      name: r.name,
      price: euros(r.priceCents),
      quantity: r.quantity ?? 0,
      status: PRODUCT_STATUS_LABEL.ACTIVE,
    })),
    updates: plan.updates.map((u) => ({ line: u.line, name: `${u.creatorName} — ${u.name}`, details: describeAdminUpdate(u) })),
    unchanged: plan.unchanged,
    errors: plan.errors,
  };
  if (fd.get("mode") !== "apply" || plan.errors.length) return preview;
  if (fd.get("ack") !== "1") return { ...preview, error: "Cochez la case d'avertissement pour confirmer l'import." };
  if (plan.creates.length === 0 && plan.updates.length === 0) return { ...preview, error: "Aucune modification à importer." };

  const { message } = await applyAdminImport(admin.id, plan);
  revalidatePath("/admin", "layout");
  return { mode: "applied", result: { message } };
}

/**
 * Plan de réinitialisation. Produits : export CSV des articles de la caisse s'il est fourni (catalogue
 * complet + stocks), sinon reconstruits depuis les ventes lues par l'API (SumUp n'expose pas son catalogue).
 * Non exportée : dans un fichier "use server", toute fonction exportée devient appelable depuis le navigateur.
 */
async function buildResetPlan(csvText: string | null, sales: SalesFetch | null) {
  if (csvText !== null) {
    const { rows, errors, warnings } = readCsv(csvText, { admin: true, reset: true });
    return { plan: await planReset(rows, errors), skipped: warnings.map((w) => `Ligne ${w.line} : ${w.message}`), apiSku: null };
  }
  const creators = await prisma.creator.findMany({ select: { name: true } });
  const derived = productsFromSales(sales?.transactions ?? [], creators.map((c) => c.name), sales?.catalog?.byName);
  const plan = await planReset(derived.rows, []);
  // Mode API : une ligne de vente inexploitable n'empêche pas la réinitialisation (vente « à attribuer »)
  const skipped = [...derived.skipped, ...plan.errors.map((e) => e.message)];
  const apiSku = sales?.catalog ? { found: derived.withSku, total: plan.products.length, error: sales.catalog.error } : null;
  return { plan: { ...plan, errors: [] }, skipped, apiSku };
}

/**
 * Réinitialisation de la base depuis SumUp : ventes réimportées depuis l'API, produits reconstruits
 * (export CSV facultatif), reversements supprimés ; créateurs conservés (nouvelles marques ajoutées).
 */
export async function resetFromSumUpAction(_p: ResetState, fd: FormData): Promise<ResetState> {
  const admin = await requireAdmin();
  const since = parseSinceDate(fd.get("since"));
  if (!since) return { error: "Date de départ des ventes invalide (jusqu'à aujourd'hui, au format AAAA-MM-JJ)." };
  const file = fd.get("file");
  let csvText: string | null = null;
  if (file instanceof File && file.size > 0) {
    const upload = await uploadedCsv(fd);
    if ("error" in upload) return { error: upload.error };
    csvText = upload.text;
  }

  // Aperçu : avec fichier, simple comptage des ventes ; sans fichier, détail nécessaire pour reconstruire les produits
  let salesToImport: number | null;
  let previewSales: SalesFetch | null = null;
  try {
    if (csvText === null) {
      previewSales = await fetchSumUpSales(since, { withCatalog: true });
      salesToImport = previewSales.mode === "live" ? previewSales.transactions.length : null;
    } else salesToImport = await countSumUpSales(since);
  } catch (e) {
    return { error: `SumUp : ${e instanceof Error ? e.message : String(e)} Rien n'a été modifié.` };
  }
  const { plan, skipped, apiSku } = await buildResetPlan(csvText, previewSales);
  const newKeys = new Set(plan.newCreators);
  const byBrand = new Map<string, number>();
  for (const p of plan.products) byBrand.set(p.brand, (byBrand.get(p.brand) ?? 0) + 1);

  const preview: ResetState = {
    mode: "preview",
    errors: plan.errors,
    summary: {
      source: csvText === null ? "api" : "csv",
      skipped,
      since: since.toLocaleDateString("fr-FR"),
      products: plan.products.length,
      byBrand: [...byBrand].map(([brand, count]) => ({ brand, count, isNew: newKeys.has(brand) })).sort((a, b) => a.brand.localeCompare(b.brand, "fr")),
      newCreators: plan.newCreators,
      creatorsWithoutProducts: plan.creatorsWithoutProducts,
      salesToImport,
      apiSku,
      current: plan.current,
    },
  };
  if (fd.get("mode") !== "apply" || plan.errors.length) return preview;
  if (plan.products.length === 0)
    return {
      ...preview,
      error:
        csvText === null
          ? "Aucun produit à recréer : aucune vente depuis cette date. Choisissez une date antérieure ou ajoutez l'export CSV des articles."
          : "Le fichier ne contient aucun produit.",
    };
  if (fd.get("ack") !== "1") return { ...preview, error: "Cochez la case d'avertissement pour confirmer." };
  if (csvText === null && fd.get("nofile") !== "1")
    return { ...preview, error: "Sans l'export CSV des articles, les stocks seront à 0 : ajoutez le fichier, ou cochez la case de confirmation." };
  if (!isResetConfirmed(fd.get("confirm"))) return { ...preview, error: `Pour confirmer, saisissez ${RESET_CONFIRM_WORD}.` };

  const startedAt = new Date();
  try {
    const result = await withSumUpLock(async () => {
      // Téléchargement complet AVANT toute suppression : une erreur SumUp n'efface rien.
      // Le plan est recalculé sur ces données fraîches (ventes passées depuis l'aperçu).
      const sales = await fetchSumUpSales(since, { withCatalog: csvText === null });
      const fresh = (await buildResetPlan(csvText, sales)).plan;
      if (fresh.errors.length) throw new Error("le fichier contient des erreurs.");
      if (fresh.products.length === 0) throw new Error("aucun produit à recréer.");
      return applyReset(admin.id, fresh, sales, startedAt);
    });
    if (!result) return { ...preview, error: "Une synchronisation SumUp est en cours : réessayez dans une minute." };
    revalidatePath("/", "layout");
    return { mode: "applied", result: { message: result.message } };
  } catch (e) {
    return { ...preview, error: `Réinitialisation interrompue : ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Crée l'accès (email + mot de passe) d'un créateur qui n'en a pas (marque ajoutée depuis SumUp). */
export async function createCreatorAccessAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = z
    .object({
      creatorId: z.string().min(1),
      email: z.string().trim().toLowerCase().email("Email invalide"),
      password: z.string().min(PASSWORD_MIN, `Mot de passe : ${PASSWORD_MIN} caractères minimum`).max(200),
    })
    .safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fail(parsed.error);
  const d = parsed.data;
  const creator = await prisma.creator.findUnique({ where: { id: d.creatorId }, include: { user: true } });
  if (!creator) return { error: "Créateur introuvable." };
  if (creator.user) return { error: "Ce créateur a déjà un accès." };
  if (await prisma.user.findUnique({ where: { email: d.email } })) return { error: "Cet email est déjà utilisé." };
  await prisma.user.create({ data: { email: d.email, passwordHash: await hashPassword(d.password), role: "CREATOR", creatorId: creator.id } });
  await prisma.creator.update({ where: { id: creator.id }, data: { contactEmail: d.email } });
  revalidatePath(`/admin/creators/${creator.id}`);
  revalidatePath("/admin/creators");
  return { ok: true, message: `Accès créé pour ${creator.name}. Transmettez-lui ses identifiants.` };
}

// ---------- Ventes ----------

export async function assignSaleItemAction(fd: FormData) {
  const admin = await requireAdmin();
  const productId = String(fd.get("productId") ?? "");
  if (!productId) return;
  await assignSaleItem(String(fd.get("itemId")), productId, admin.id);
  revalidatePath("/admin/sales");
}

// ---------- Reversements ----------

export async function closeMonthAction(fd: FormData) {
  await requireAdmin();
  const month = parseMonthKey(String(fd.get("month")));
  const rows = await computePayouts(month);
  for (const r of rows) {
    if (r.payout || r.computed.grossCents === 0) continue;
    await prisma.payout.create({
      data: {
        creatorId: r.creator.id,
        month,
        grossCents: r.computed.grossCents,
        feeCents: r.computed.feeCents,
        commissionCents: r.computed.commissionCents,
        netCents: r.computed.netCents,
      },
    });
    await notifyCreator(r.creator.id, {
      kind: "CLOSING",
      title: `Clôture de ${monthLabel(month)}`,
      body: "Votre relevé de ventes du mois est disponible : téléchargez-le en PDF depuis « Mes ventes ».",
      link: `/creator/sales?m=${month}`,
    });
  }
  revalidatePath("/admin/payouts");
}

export async function reopenPayoutAction(fd: FormData) {
  await requireAdmin();
  await prisma.payout.deleteMany({ where: { id: String(fd.get("id")), paidAt: null } });
  revalidatePath("/admin/payouts");
}

export async function togglePayoutPaidAction(fd: FormData) {
  await requireAdmin();
  const p = await prisma.payout.findUnique({ where: { id: String(fd.get("id")) } });
  if (!p) return;
  await prisma.payout.update({ where: { id: p.id }, data: { paidAt: p.paidAt ? null : new Date() } });
  revalidatePath("/admin/payouts");
}

// ---------- Notifications ----------

export async function sendNotificationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const title = String(fd.get("title") ?? "").trim();
  const body = String(fd.get("body") ?? "").trim();
  const target = String(fd.get("target") ?? "all");
  const link = String(fd.get("link") ?? "").trim();
  if (title.length < 2 || body.length < 2) return { error: "Titre et message requis." };
  if (link && !link.startsWith("/") && !/^https:\/\//.test(link)) return { error: "Lien : chemin interne (/creator/...) ou URL https." };
  const n = { kind: "INFO", title, body, link: link || undefined };
  if (target === "all") await notifyAllCreators(n);
  else await notifyCreator(target, n);
  revalidatePath("/admin/notifications");
  return { ok: true, message: "Notification envoyée." };
}

export async function deleteNotificationAction(fd: FormData) {
  await requireAdmin();
  await prisma.notification.deleteMany({ where: { id: String(fd.get("id")) } });
  revalidatePath("/admin/notifications");
}

// ---------- Paramètres & SumUp ----------

export async function updateSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = z
    .object({
      defaultCommission: pct,
      cardFeeRate: z.coerce.number().min(0).max(10),
      vatRate: z.coerce.number().refine((n) => (VAT_RATES as readonly number[]).includes(n), { message: `TVA par défaut : ${VAT_HINT}` }),
    })
    .safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fail(parsed.error);
  await setSetting(SETTING_KEYS.defaultCommissionRate, String(parsed.data.defaultCommission / 100));
  await setSetting(SETTING_KEYS.cardFeeRate, String(parsed.data.cardFeeRate / 100));
  await setSetting(SETTING_KEYS.defaultVatRate, String(parsed.data.vatRate));
  if (fd.get("applyAll") === "on") {
    await prisma.creator.updateMany({ data: { commissionRate: parsed.data.defaultCommission / 100 } });
  }
  revalidatePath("/admin/settings");
  return { ok: true, message: "Paramètres enregistrés." };
}

export async function syncNowAction(_p: ActionState): Promise<ActionState> {
  await requireAdmin();
  if (sumupConfig().mode === "mock") {
    const n = await simulateSales(1);
    revalidatePath("/admin", "layout");
    return { ok: true, message: n ? "Mode mock : 1 vente simulée ajoutée." : "Mode mock : aucun produit actif en stock." };
  }
  const r = await syncSumUp();
  revalidatePath("/admin", "layout");
  if (!r.ok) return { error: r.error ?? "Erreur inconnue" };
  if (r.skipped) return { ok: true, message: `Synchro ignorée : ${r.skipped}.` };
  return { ok: true, message: `${r.fetched} transaction(s) lue(s), ${r.created} vente(s) importée(s), ${r.refunded} remboursement(s).` };
}

export async function testSumUpAction(_p: ActionState): Promise<ActionState> {
  await requireAdmin();
  const cfg = sumupConfig();
  if (!cfg.apiKey) return { error: "SUMUP_API_KEY n'est pas défini dans l'environnement." };
  try {
    const me = await new SumUpClient(cfg.apiKey, cfg.merchantCode).me();
    const code = me.merchant_profile?.merchant_code;
    const name = me.merchant_profile?.company_name ?? "";
    if (cfg.merchantCode && code && code !== cfg.merchantCode)
      return { error: `Clé valide pour le marchand ${code}, mais SUMUP_MERCHANT_CODE vaut ${cfg.merchantCode}.` };
    return { ok: true, message: `Connexion OK — marchand ${code ?? "?"} ${name}`.trim() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

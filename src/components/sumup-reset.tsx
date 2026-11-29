"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, FileSpreadsheet, RotateCcw, X } from "lucide-react";
import { Modal } from "./modal";
import { cn } from "@/lib/utils";
import type { ResetState } from "@/lib/import-state";

type ResetAction = (prev: ResetState, fd: FormData) => Promise<ResetState>;

const CONFIRM_WORD = "RÉINITIALISER";
const sameWord = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toUpperCase() === "REINITIALISER";

function ResetForm({
  action,
  live,
  today,
  defaultSince,
  close,
}: {
  action: ResetAction;
  live: boolean;
  today: string;
  defaultSince: string;
  close: () => void;
}) {
  const [state, dispatch, pending] = useActionState(action, null);
  // Fichier (facultatif) gardé en mémoire entre l'aperçu et la confirmation (voir ProductCsvActions)
  const [file, setFile] = useState<File | null>(null);
  // Par défaut : ventes du 1er janvier 2026 à aujourd'hui
  const [since, setSince] = useState(defaultSince);
  const [ack, setAck] = useState(false);
  // Sans fichier : confirmation explicite que les stocks seront à 0
  const [noFileAck, setNoFileAck] = useState(false);
  const [confirm, setConfirm] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = (mode: "preview" | "apply", f: File | null = file, s: string = since) => {
    const fd = new FormData();
    if (f) fd.append("file", f);
    fd.append("since", s);
    fd.append("mode", mode);
    if (ack) fd.append("ack", "1");
    if (noFileAck && !f) fd.append("nofile", "1");
    fd.append("confirm", confirm);
    startTransition(() => dispatch(fd));
  };
  // Tout changement de paramètre relance l'aperçu s'il est déjà affiché (et invalide la confirmation)
  const changed = (f: File | null, s: string) => {
    setAck(false);
    setNoFileAck(false);
    setConfirm("");
    if (state?.mode === "preview" || f !== file) submit("preview", f, s);
  };

  if (state?.mode === "applied" && state.result) {
    return (
      <div className="space-y-4">
        <p className="flex gap-3 rounded-xl bg-success-bg p-4 text-success">
          <CheckCircle2 size={20} className="mt-0.5 shrink-0" aria-hidden />
          <span>{state.result.message}</span>
        </p>
        <div className="flex justify-end">
          <button type="button" className="btn btn-primary" onClick={close}>
            Terminé
          </button>
        </div>
      </div>
    );
  }

  const s = state?.mode === "preview" ? state.summary : undefined;
  const blocked = !!state?.errors?.length;
  const canApply = !!s && !blocked && s.products > 0;

  return (
    <div className="space-y-5">
      <div role="note" className="flex gap-3 rounded-xl border border-danger-100 bg-danger-50 p-4 text-danger-600">
        <AlertTriangle size={22} className="mt-0.5 shrink-0" aria-hidden />
        <div className="text-sm">
          <p className="text-base font-semibold">Attention : cette opération écrase la base de données.</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              <strong>Toutes les ventes</strong> sont supprimées puis réimportées depuis l&apos;API SumUp à partir de la date choisie ; les
              attributions manuelles sont perdues.
            </li>
            <li>
              <strong>Tous les produits</strong> (et leurs demandes de modification, mouvements de stock) sont remplacés : reconstruits à partir des
              articles vendus, ou repris de l&apos;export CSV des articles s&apos;il est fourni.
            </li>
            <li>
              <strong>Tous les reversements</strong> (mois clôturés, paiements marqués) sont supprimés.
            </li>
            <li>Les créateurs, leurs comptes, documents et commissions sont conservés ; les marques inconnues sont ajoutées sans accès.</li>
          </ul>
          <p className="mt-2">
            Faites d&apos;abord une sauvegarde (instantané Hostinger) et un export du catalogue : l&apos;opération ne peut pas être annulée.
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <p className="font-semibold">1. Export CSV des articles SumUp — nécessaire pour les stocks</p>
        <p className="text-sm text-muted">
          me.sumup.com › Articles › Exporter, juste avant la réinitialisation. Il apporte le catalogue complet, les références SKU et les{" "}
          <strong className="text-ink">quantités en stock</strong> : SumUp ne fournit pas les stocks par son API. Sans ce fichier, seuls les articles
          vendus depuis la date choisie sont recréés, avec un stock à 0.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <div className="sm:order-2">
          <label className="label" htmlFor="reset-since">
            2. Ventes à réimporter depuis le
          </label>
          <input
            id="reset-since"
            type="date"
            value={since}
            max={today}
            onChange={(e) => {
              setSince(e.target.value);
              if (e.target.value) changed(file, e.target.value);
            }}
            className="input"
          />
        </div>
        <div className="sm:order-1">
          <input
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            aria-label="Export CSV des articles SumUp"
            className="hidden"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0] ?? null;
              e.currentTarget.value = "";
              if (f) {
                setFile(f);
                changed(f, since);
              }
            }}
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => inputRef.current?.click()}
              className={cn(
                "flex flex-1 items-center justify-center gap-2 rounded-xl border-2 border-dashed py-3 transition hover:bg-sage-50 hover:text-ink disabled:opacity-60",
                file ? "border-sage-400 bg-sage-50 font-medium text-ink" : "border-sage-300 text-muted hover:border-sage-400",
              )}
            >
              <FileSpreadsheet size={20} aria-hidden />
              {file?.name ?? "Choisir l'export CSV des articles"}
            </button>
            {file && (
              <button
                type="button"
                disabled={pending}
                className="btn btn-outline px-3"
                title="Retirer le fichier"
                onClick={() => {
                  setFile(null);
                  changed(null, since);
                }}
              >
                <X size={16} aria-hidden />
                <span className="sr-only">Retirer le fichier</span>
              </button>
            )}
          </div>
        </div>
      </div>
      {!live && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          SumUp est en mode simulation : aucune vente ne sera réimportée ; seul l&apos;export CSV des articles permet de recréer les produits.
        </p>
      )}

      {!s && (
        <div className="flex justify-end">
          <button type="button" className="btn btn-dark" disabled={pending || !since} onClick={() => submit("preview")}>
            <Eye size={16} aria-hidden /> {pending ? "Lecture des ventes SumUp…" : "Afficher l'aperçu"}
          </button>
        </div>
      )}

      {state?.error && (
        <p role="alert" className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger-600">
          {state.error}
        </p>
      )}

      {blocked && (
        <div className="rounded-xl bg-danger-50 p-4 text-danger-600">
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle size={18} aria-hidden /> {state!.errors!.length} erreur(s) dans le fichier : corrigez-le puis rechoisissez-le. Rien n&apos;a été
            modifié.
          </p>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-sm">
            {state!.errors!.map((e, i) => (
              <li key={i}>
                {e.line > 0 && <strong>Ligne {e.line} : </strong>}
                {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {s && (
        <div className={`grid gap-4 sm:grid-cols-2 ${pending ? "opacity-60" : ""}`} aria-live="polite">
          <div className="rounded-xl border border-danger-100 p-4">
            <p className="font-semibold text-danger-600">Supprimé</p>
            <ul className="mt-1 space-y-0.5 text-sm">
              <li>{s.current.products} produit(s)</li>
              <li>{s.current.sales} vente(s)</li>
              <li>{s.current.payouts} reversement(s)</li>
              <li>{s.current.requests} demande(s) de modification</li>
            </ul>
          </div>
          <div className="rounded-xl border border-line p-4">
            <p className="font-semibold">Recréé depuis SumUp</p>
            <ul className="mt-1 space-y-0.5 text-sm">
              <li>{s.salesToImport === null ? "aucune vente (mode simulation)" : `${s.salesToImport} vente(s) depuis le ${s.since} (API)`}</li>
              <li>
                {s.products} produit(s) actifs {s.source === "api" ? "(articles vendus, stock 0)" : "(export CSV : références SKU et stocks)"}
              </li>
              {s.apiSku && !s.apiSku.error && (
                <li>
                  {s.apiSku.found} / {s.apiSku.total} avec leur référence SKU (API SumUp)
                </li>
              )}
              <li>{s.newCreators.length} nouveau(x) créateur(s), sans accès</li>
            </ul>
          </div>
          {s.source === "api" && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 sm:col-span-2">
              {s.apiSku?.error
                ? `Références SKU non lues via l'API SumUp (${s.apiSku.error}). `
                : s.apiSku && s.apiSku.found < s.apiSku.total
                  ? `${s.apiSku.total - s.apiSku.found} produit(s) sans référence SKU trouvée dans les ventes. `
                  : ""}
              Les stocks ne sont pas fournis par l&apos;API SumUp : tous seront à 0. Ajoutez l&apos;export CSV des articles pour reprendre les
              stocks et toutes les références.
            </p>
          )}
          {s.source === "api" && s.products < s.current.products && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 sm:col-span-2">
              {s.current.products} produit(s) aujourd&apos;hui, {s.products} recréé(s) : les articles non vendus depuis le {s.since} disparaîtront du
              catalogue et tous les stocks seront à 0. Choisissez une date antérieure ou ajoutez l&apos;export CSV des articles pour les conserver.
            </p>
          )}
          <div className="sm:col-span-2">
            <p className="text-sm font-semibold">Produits par marque</p>
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-sm text-muted">
              {s.byBrand.length === 0 && <li className="italic">Aucun produit à recréer.</li>}
              {s.byBrand.map((b) => (
                <li key={b.brand}>
                  {b.brand} : {b.count} produit(s)
                  {b.isNew && <strong className="text-ink"> · nouveau créateur, accès à créer</strong>}
                </li>
              ))}
            </ul>
            {s.creatorsWithoutProducts.length > 0 && (
              <p className="mt-2 text-sm text-amber-800">
                Sans aucun produit après réinitialisation : {s.creatorsWithoutProducts.join(", ")}.
              </p>
            )}
            {s.skipped.length > 0 && (
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer text-amber-800">
                  {s.source === "api"
                    ? `${s.skipped.length} article(s) vendu(s) non recréé(s) : leurs ventes seront « à attribuer » (page Ventes)`
                    : `${s.skipped.length} avertissement(s) dans le fichier (non bloquants)`}
                </summary>
                <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto text-muted">
                  {s.skipped.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      )}

      {canApply && (
        <div className="space-y-3 rounded-xl border border-line bg-white p-4">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 h-4 w-4 accent-danger-600" />
            <span>
              J&apos;ai fait une sauvegarde et je comprends que produits, ventes et reversements actuels seront définitivement remplacés.
            </span>
          </label>
          {s!.source === "api" && (
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={noFileAck}
                onChange={(e) => setNoFileAck(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-danger-600"
              />
              <span>
                Je réinitialise <strong>sans l&apos;export CSV</strong> : tous les stocks seront à 0 et seuls les {s!.products} articles vendus
                depuis le {s!.since} seront recréés.
              </span>
            </label>
          )}
          <div>
            <label className="label" htmlFor="reset-confirm">
              Pour confirmer, saisissez {CONFIRM_WORD}
            </label>
            <input id="reset-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" className="input uppercase" />
          </div>
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-outline" onClick={close} disabled={pending}>
          Annuler
        </button>
        {canApply && (
          <button type="button" className="btn btn-danger-solid" disabled={pending || !ack || (s!.source === "api" && !noFileAck) || !sameWord(confirm)} onClick={() => submit("apply")}>
            <RotateCcw size={16} aria-hidden /> {pending ? "Réinitialisation en cours… (ne fermez pas la page)" : "Réinitialiser la base"}
          </button>
        )}
      </div>
    </div>
  );
}

export function SumUpResetButton(props: { action: ResetAction; live: boolean; today: string; defaultSince: string }) {
  return (
    <Modal
      title="Réinitialiser la base depuis SumUp"
      wide
      triggerClassName="btn btn-danger"
      trigger={
        <>
          <RotateCcw size={18} aria-hidden /> Réinitialiser depuis SumUp
        </>
      }
    >
      {(close) => <ResetForm {...props} close={close} />}
    </Modal>
  );
}

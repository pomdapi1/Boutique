"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, RotateCcw } from "lucide-react";
import { Modal } from "./modal";
import type { ResetState } from "@/lib/import-state";

type ResetAction = (prev: ResetState, fd: FormData) => Promise<ResetState>;

const CONFIRM_WORD = "RÉINITIALISER";
const sameWord = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toUpperCase() === "REINITIALISER";

function ResetForm({ action, live, today, close }: { action: ResetAction; live: boolean; today: string; close: () => void }) {
  const [state, dispatch, pending] = useActionState(action, null);
  // Fichier gardé en mémoire entre l'aperçu et la confirmation (voir ProductCsvActions)
  const [file, setFile] = useState<File | null>(null);
  // Par défaut : ventes du jour uniquement (choisir une date antérieure pour reprendre plus d'historique)
  const [since, setSince] = useState(today);
  const [ack, setAck] = useState(false);
  const [confirm, setConfirm] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = (mode: "preview" | "apply", f: File | null = file, s: string = since) => {
    if (!f) return;
    const fd = new FormData();
    fd.append("file", f);
    fd.append("since", s);
    fd.append("mode", mode);
    if (ack) fd.append("ack", "1");
    fd.append("confirm", confirm);
    startTransition(() => dispatch(fd));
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
              <strong>Tous les produits</strong> (et leurs demandes de modification, mouvements de stock) sont remplacés par ceux du fichier SumUp.
            </li>
            <li>
              <strong>Toutes les ventes</strong> sont supprimées puis réimportées depuis SumUp à partir de la date choisie ; les attributions manuelles
              sont perdues.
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

      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>
          Dans SumUp (me.sumup.com › Articles), <strong className="text-ink">exportez les articles</strong> au format CSV, juste avant la
          réinitialisation : leur stock (colonne Quantity) devient le stock du site.
        </li>
        <li>La colonne Category de chaque article doit contenir la marque du créateur.</li>
        <li>Choisissez la date de départ des ventes, puis le fichier : un aperçu s&apos;affiche avant toute modification.</li>
      </ol>

      <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-end">
        <div>
          <label className="label" htmlFor="reset-since">
            Ventes à réimporter depuis le
          </label>
          <input
            id="reset-since"
            type="date"
            value={since}
            max={today}
            onChange={(e) => {
              setSince(e.target.value);
              if (file && e.target.value) submit("preview", file, e.target.value);
            }}
            className="input"
          />
        </div>
        <div>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            aria-label="Export CSV des articles SumUp"
            className="hidden"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0] ?? null;
              setFile(f);
              e.currentTarget.value = "";
              if (f) submit("preview", f);
            }}
          />
          <button
            type="button"
            disabled={pending}
            onClick={() => inputRef.current?.click()}
            className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line py-3 text-muted transition hover:border-sage-400 hover:bg-sage-50 hover:text-ink disabled:opacity-60"
          >
            <FileSpreadsheet size={20} aria-hidden />
            {pending ? "Analyse…" : (file?.name ?? "Choisir l'export CSV des articles SumUp")}
          </button>
        </div>
      </div>
      {!live && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          SumUp est en mode simulation : les ventes seront supprimées mais aucune ne sera réimportée.
        </p>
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
        <div className="grid gap-4 sm:grid-cols-2" aria-live="polite">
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
              <li>{s.products} produit(s) actifs</li>
              <li>
                {s.salesToImport === null ? "aucune vente (mode simulation)" : `${s.salesToImport} vente(s) depuis le ${s.since}`}
              </li>
              <li>{s.newCreators.length} nouveau(x) créateur(s), sans accès</li>
            </ul>
          </div>
          <div className="sm:col-span-2">
            <p className="text-sm font-semibold">Produits par marque</p>
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-sm text-muted">
              {s.byBrand.map((b) => (
                <li key={b.brand}>
                  {b.brand} : {b.count} produit(s)
                  {b.isNew && <strong className="text-ink"> · nouveau créateur, accès à créer</strong>}
                </li>
              ))}
            </ul>
            {s.creatorsWithoutProducts.length > 0 && (
              <p className="mt-2 text-sm text-amber-800">
                Sans aucun produit dans le fichier (catalogue vide après réinitialisation) : {s.creatorsWithoutProducts.join(", ")}.
              </p>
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
          <div>
            <label className="label" htmlFor="reset-confirm">
              Pour confirmer, saisissez {CONFIRM_WORD}
            </label>
            <input
              id="reset-confirm"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="off"
              className="input uppercase"
            />
          </div>
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-outline" onClick={close} disabled={pending}>
          Annuler
        </button>
        {canApply && (
          <button type="button" className="btn btn-danger-solid" disabled={pending || !ack || !sameWord(confirm)} onClick={() => submit("apply")}>
            <RotateCcw size={16} aria-hidden /> {pending ? "Réinitialisation en cours… (ne fermez pas la page)" : "Réinitialiser la base"}
          </button>
        )}
      </div>
    </div>
  );
}

export function SumUpResetButton(props: { action: ResetAction; live: boolean; today: string }) {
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

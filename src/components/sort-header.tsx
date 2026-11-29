import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cn } from "@/lib/utils";

type SortProps = {
  label: string;
  field: string;
  sort: string;
  dir: "asc" | "desc";
  /** Paramètres d'URL à conserver (onglet, recherche, filtres, mois…). */
  baseParams: Record<string, string>;
};

/** Lien de tri : un clic trie par ce champ, un second clic inverse l'ordre. */
export function SortLink({ label, field, sort, dir, baseParams, wrap }: SortProps & { wrap?: boolean }) {
  const active = sort === field;
  const nextDir = active && dir === "asc" ? "desc" : "asc";
  const qs = new URLSearchParams({ ...baseParams, sort: field, dir: nextDir });
  const Icon = !active ? ArrowUpDown : dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <Link
      href={`?${qs}`}
      title={active ? `Trié par ${label.toLowerCase()} (${dir === "asc" ? "croissant" : "décroissant"})` : `Trier par ${label.toLowerCase()}`}
      className={cn("hover:text-ink", active && "text-ink", wrap ? "inline" : "inline-flex items-center gap-0.5")}
    >
      {label}
      {wrap && " "}
      <Icon size={13} aria-hidden className={cn("shrink-0", wrap && "inline align-[-1px]", active ? "text-ink" : "opacity-50")} />
    </Link>
  );
}

/** En-tête de colonne triable. */
export function SortHeader({
  className,
  wrap,
  ...props
}: SortProps & {
  className?: string;
  /** Autorise le libellé sur plusieurs lignes (colonnes à long titre). */
  wrap?: boolean;
}) {
  const active = props.sort === props.field;
  return (
    <th
      aria-sort={active ? (props.dir === "asc" ? "ascending" : "descending") : undefined}
      className={cn("px-2.5 py-4 font-semibold text-muted", wrap ? "whitespace-normal" : "whitespace-nowrap", className)}
    >
      <SortLink {...props} wrap={wrap} />
    </th>
  );
}

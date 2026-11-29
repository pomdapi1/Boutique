/** Tri des tableaux par colonne (paramètres d'URL ?sort=…&dir=asc|desc, voir SortHeader). */

export type SortDir = "asc" | "desc";

export function readSort<S extends string>(sp: Record<string, string | undefined>, allowed: readonly S[], fallback: S): { sort: S; dir: SortDir } {
  const sort = (allowed as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as S) : fallback;
  return { sort, dir: sp.dir === "desc" ? "desc" : "asc" };
}

/** Trie une copie : nombres numériquement, textes à la française ; `tiebreak` départage les égalités (toujours croissant). */
export function sortRows<T>(rows: T[], key: (row: T) => string | number, dir: SortDir, tiebreak?: (a: T, b: T) => number): T[] {
  return [...rows].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    const c = typeof ka === "number" && typeof kb === "number" ? ka - kb : String(ka).localeCompare(String(kb), "fr");
    return (dir === "asc" ? c : -c) || (tiebreak?.(a, b) ?? 0);
  });
}

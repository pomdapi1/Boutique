/** État renvoyé par les actions d'import CSV SumUp (créateur et admin) à la fenêtre d'import. */
export type ImportState = {
  mode?: "preview" | "applied";
  error?: string;
  creates?: { line: number; brand?: string; reference: string; name: string; price: string; quantity: number; status?: string }[];
  updates?: { line: number; name: string; details: string[] }[];
  unchanged?: number;
  errors?: { line: number; message: string }[];
  result?: { message: string };
} | null;

/** État de la réinitialisation depuis SumUp (aperçu puis résultat). */
export type ResetState = {
  mode?: "preview" | "applied";
  error?: string;
  errors?: { line: number; message: string }[];
  summary?: {
    /** api : produits reconstruits depuis les ventes (stock 0) ; csv : export des articles de la caisse. */
    source: "api" | "csv";
    /** api : articles vendus non recréés (ventes à attribuer) ; csv : avertissements non bloquants (SKU en double…). */
    skipped: string[];
    since: string;
    products: number;
    byBrand: { brand: string; count: number; isNew: boolean }[];
    newCreators: string[];
    creatorsWithoutProducts: string[];
    /** null = SumUp en mode simulation (aucune vente importée). */
    salesToImport: number | null;
    /** Mode api : références SKU retrouvées via l'API Sales (null en mode fichier ou simulation). */
    apiSku: { found: number; total: number; error?: string } | null;
    current: { products: number; sales: number; payouts: number; requests: number };
  };
  result?: { message: string };
} | null;

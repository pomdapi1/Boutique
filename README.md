# Les Songes Créatifs — espace créateurs & administration

Application de gestion de la boutique dépôt-vente : feed des ventes en temps réel, ventes et stocks par créateur, statistiques, documents, reversements mensuels, synchronisation avec la caisse **SumUp**.

- **Stack** : Next.js 15 (App Router, TypeScript) · Tailwind CSS 4 · Prisma + SQLite · sessions JWT signées (jose + bcrypt) · Recharts · @react-pdf/renderer
- **Maquettes** : [docs/maquettes/](docs/maquettes/)
- **Déploiement** : [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md) (Coolify + GitHub)

## Fonctionnement

| Concept | Règle |
|---|---|
| Caisse | Un seul compte SumUp (celui de la boutique), configuré par variables d'environnement. |
| Attribution | Chaque ligne de vente SumUp est rattachée à un produit via son nom : `012 - Pot de fleurs (petit) - Le jardin du crochet` (ou le « nom dans la caisse SumUp » défini par l'admin). Les lignes non reconnues apparaissent dans **Admin › Ventes › Non attribuées**. |
| Stock | Géré dans l'application : décrémenté à chaque vente importée, ré-incrémenté en cas de remboursement. Les créateurs ajoutent / retirent du stock eux-mêmes. |
| Commission | Taux par créateur (30 % par défaut), **sur le CA brut**, figé au moment de la vente. |
| Net à reverser | CA brut − frais SumUp (réels, `fee_amount`, répartis au prorata des lignes) − commission Les Songes Créatifs. |
| Validation | Nouveau produit → « En attente » jusqu'à validation admin. Modification d'un produit actif → demande soumise à l'admin. |
| Clôture | L'admin clôture un mois (montants figés + notification aux créateurs), puis marque chaque reversement payé. |

## Tester en local (Windows / PowerShell)

Prérequis : **Node.js 22+** (testé avec Node 26).

```powershell
npm install
copy .env.example .env
# Éditez .env : remplacez AUTH_SECRET par une longue chaîne aléatoire, par ex. :
#   [Convert]::ToBase64String((1..48 | % { Get-Random -Max 256 }))
npx prisma migrate dev      # crée data/boutique.db puis lance le seed de démo
npm run dev                 # http://localhost:3000
```

`npm run seed` réinitialise la base de démo à tout moment (efface toutes les données locales).

### Comptes de démo

| Rôle | Email | Mot de passe |
|---|---|---|
| Administrateur | `admin@boutique.test` | `admin123` |
| Créateur « Le jardin du crochet » | `crochet@boutique.test` | `demo123` |
| Autres créateurs | `naime@`, `sarradeuxairs@`, `baldck@`, `acre@`… `boutique.test` | `demo123` |

### Scénarios à vérifier

1. **Feed temps réel** — connecté en admin sur le *Tableau de bord*, lancez dans un autre terminal `npm run sumup:simulate -- 3` : les ventes apparaissent sous 30 s (rafraîchissement auto), *CA global* ouvre le CA par créateur. Côté créateur, les nouvelles ventes apparaissent dans *Mes ventes*.
   Variante continue : `MOCK_AUTO_SALE_SECONDS="20"` dans `.env` puis relancez `npm run dev`.
2. **Ventes** — *Mes ventes* : changez de mois, filtrez Carte / Espèces ou par produit, **Exporter en PDF**. Vérifiez : net = brut − frais SumUp − 30 %.
3. **Stock** — *Mes produits* › **Stock** sur un produit : ajoutez puis retirez (impossible de descendre sous 0). Un produit vendu jusqu'à 0 passe dans l'onglet *Rupture de stock* et déclenche une notification 🔔.
4. **Validation produits** — créateur : **Ajouter des produits** → statut « En attente » ; **Modifier** un produit actif → « Modif. en attente ». Admin : *Produits* › **Valider** / **Appliquer** → le créateur est notifié.
5. **Documents** — *Mes documents* : déposez un PDF, remplacez-le, supprimez-le. Un fichier > 2 Mo, un faux PDF (ex. `.txt` renommé) ou un 2ᵉ RIB doivent être refusés. L'admin les consulte dans *Créateurs › fiche*.
6. **Admin** — *Créateurs* : créez un compte, changez un taux de commission ; *Ventes › Non attribuées* : rattachez la ligne « Porte clef moyen crochet » ; *Reversements* : clôturez le mois précédent, marquez payé ; *Notifications* : envoyez un message à tous.
7. **Droits** — un créateur qui ouvre `/admin` est renvoyé vers son espace ; il ne peut pas télécharger le document d'un autre créateur (404).

### Tests automatisés

```powershell
npm test                      # tests unitaires (calculs, attribution, conversion SumUp)
npm run typecheck             # vérification TypeScript
npx playwright install chromium   # une seule fois
npm run e2e                   # parcours navigateur (démarre `next dev` si besoin)
```

Les tests e2e ajoutent des produits « Produit e2e … » : relancez `npm run seed` pour repartir d'une base propre.

Le test de **réinitialisation depuis SumUp** (`tests/e2e/reinitialisation.spec.ts`) efface produits, ventes et
reversements : il est ignoré par défaut. Pour le lancer, sur une **copie jetable** de la base et en mode simulation :

```powershell
copy data\boutique.db data\reset-test.db
$env:DATABASE_URL="file:../data/reset-test.db"; $env:SUMUP_MODE="mock"; $env:SUMUP_API_KEY=""
npm run build; npx next start -p 3101 -H 127.0.0.1     # dans une fenêtre
$env:E2E_PORT="3101"; $env:E2E_RESET="1"; npx playwright test tests/e2e/reinitialisation.spec.ts   # dans une autre
```

### Tester avec le vrai SumUp

1. Dans le tableau de bord SumUp : *Développeurs › Clés API* → créez une **clé secrète** (`sk_…`). Notez votre **code marchand** (*Profil*).
2. Dans `.env` : `SUMUP_MODE="live"`, `SUMUP_API_KEY="sk_…"`, `SUMUP_MERCHANT_CODE="…"`.
3. `npm run dev`, puis *Admin › Paramètres & SumUp* › **Tester la connexion** puis **Synchroniser maintenant** (ou `npm run sumup:sync`). Ensuite la synchro tourne toute seule (`SUMUP_SYNC_INTERVAL_SECONDS`).
4. Nommez les articles de la caisse SumUp au format `Marque - Nom` (le nom attendu est affiché lors de la validation d'un produit ; l'ancien format `NNN - Nom - Marque` reste reconnu). Le plus simple : *Admin › Produits › Exporter (CSV SumUp)* produit un fichier importable directement dans la caisse SumUp.

> La première synchro importe les `SUMUP_INITIAL_DAYS` derniers jours. Une base de démo contient des ventes fictives : pour un test réel, partez d'une base vide (`npx prisma migrate reset --skip-seed`) et créez les créateurs / produits correspondant à votre caisse, ou utilisez *Admin › Paramètres & SumUp › Réinitialiser depuis SumUp* (ventes réimportées depuis l'API ; produits reconstruits à partir des articles vendus, ou depuis l'export CSV des articles de la caisse s'il est fourni, avec les stocks).

## Scripts

| Commande | Rôle |
|---|---|
| `npm run dev` | serveur de développement |
| `npm run build` / `npm start` | build et serveur de production |
| `npm run seed` | base de démo (efface tout) |
| `npm run sumup:simulate -- N` | injecte N ventes simulées |
| `npm run sumup:sync` | synchro SumUp ponctuelle (mode live) |
| `npm test` / `npm run e2e` | tests |

## Arborescence

```
prisma/            schéma, migrations, seed
src/app/creator/   espace créateur (boutique, ventes, produits, stats, documents)
src/app/admin/     espace administrateur
src/app/actions/   server actions (formulaires)
src/app/api/       export PDF, téléchargement de documents
src/lib/           logique métier (ventes, attribution, stats, SumUp, auth…)
src/components/    composants d'interface
tests/             tests unitaires (Vitest) et e2e (Playwright)
```

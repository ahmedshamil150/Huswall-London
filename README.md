# Hasswell London

Custom e-commerce platform for **Hasswell London**, built with plain HTML, CSS
and JavaScript ES modules on Vite and deployed as a **Cloudflare Worker** with
static assets, **Cloudflare D1** for the database and **Cloudflare R2** for
product imagery.

There is no WordPress, WooCommerce, Shopify, Next.js or React in this
repository. The storefront reads its catalogue from the Worker API, so nothing
in the UI hardcodes a product.

**Live:** https://huswall-london.shamilsohaib.workers.dev
**Admin:** https://huswall-london.shamilsohaib.workers.dev/admin

---

## Project status

| Area | Status | Notes |
| --- | --- | --- |
| Storefront | Working | Home, shop, product, cart, checkout, order confirmation, contact, editorial and legal pages. |
| Admin panel | Working | Dashboard, products, orders, inventory, supplier, messages and settings. Cookie-based session, PBKDF2 passwords. |
| Catalogue | Working | 10 seeded products, 6 categories, variants, images and live stock levels in D1. |
| Image uploads | Working | Admin uploads are stored in R2 and served from `/media/*` with immutable caching. |
| Orders and stock | Working | Server-side pricing, atomic stock reservation, idempotent checkout, reservation release on cancellation. |
| Manual bank transfer | Working when configured | Real account details entered in Admin → Settings. An administrator verifies the transfer and marks the order paid. |
| Card payments (Stripe) | Gated | Hosted Checkout and signed webhook are implemented. Stays off until Stripe secrets are set and card payments are enabled in Settings. |
| Customer accounts | Not enabled | Guest checkout and private order links work. Account pages show an honest "accounts open shortly" notice. |
| Supplier engine | Working when configured | Catalogue/stock sync, per-supplier pricing rules and paid-order routing. AW orders queue for manual placement; a custom API connector can submit automatically. |
| Transactional email | Not configured | No email provider is connected, so confirmations are shown on screen. |

---

## Stack

- **Frontend:** HTML5, CSS3, vanilla JavaScript ES modules.
- **Build:** Vite 5.
- **Hosting:** Cloudflare Workers static assets (`dist/`).
- **Database:** Cloudflare D1 (SQLite).
- **Object storage:** Cloudflare R2 (`huswall-media` bucket).
- **Auth:** HttpOnly, HMAC-signed admin session cookie; PBKDF2-SHA256 hashes in D1.
- **Tests:** Node's built-in test runner.

Node.js **26.x** is required (`package.json` and `.nvmrc`).

---

## Quick start

```bash
npm install
copy .env.example .env      # Windows
# cp .env.example .env      # macOS / Linux
npm run dev
```

`npm run dev` serves the Vite storefront on `http://localhost:5173`. To exercise
the real Worker API, run Wrangler instead:

```bash
npx wrangler dev
```

Wrangler uses the D1 and R2 bindings in `wrangler.jsonc`. For a fresh local
database, apply the migrations:

```bash
npx wrangler d1 execute huswall-london-db --local --file=migrations/0001_d1_schema.sql
npx wrangler d1 execute huswall-london-db --local --file=migrations/0002_d1_seed.sql
npx wrangler d1 execute huswall-london-db --local --file=migrations/0003_orders_idempotency.sql
```

### First admin sign-in

The first successful login creates the administrator from the
`ADMIN_EMAIL` and `ADMIN_PASSWORD` Worker secrets. Set them once, sign in, then
change the password in Admin → Settings.

```bash
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_PASSWORD
```

### Deploy

```bash
npm run build
npx wrangler deploy
```

Full instructions, including remote migrations and binding creation, are in
[docs/cloudflare.md](docs/cloudflare.md).

---

## URLs

| Path | Purpose |
| --- | --- |
| `/` | Storefront home |
| `/shop` | Catalogue with search, category and sort filters |
| `/product/:slug` | Product detail |
| `/cart`, `/checkout` | Cart and checkout |
| `/order-confirmation` | Order status, bank-transfer instructions and tracking |
| `/account`, `/login`, `/register` | Customer account pages (currently disabled with an honest notice) |
| `/admin` | Admin SPA (hash routes such as `#/orders`) |
| `/api/health` | Operational health check |
| `/sitemap.xml`, `/robots.txt` | Generated SEO endpoints |
| `/media/*` | R2-backed product imagery |

Clean URLs are produced by `public/_redirects` and served by the Worker assets
binding. `html_handling: "none"` in `wrangler.jsonc` prevents rewrite loops.

---

## Project structure

```text
worker/index.js         Cloudflare Worker: API router, D1/R2 access, admin auth
migrations/             D1 schema, launch seed and order idempotency
store/                  Customer-facing HTML pages, styles and page scripts
admin/                  Admin SPA shell, styles and hash-routed views
shared/js/              Browser modules shared by storefront pages
public/                 Brand assets, redirects and security headers
tests/                  Unit tests for money, validation, Stripe and AW mapping
dist/                   Production build output (generated)
wrangler.jsonc          Worker entry, bindings and asset routing
vite.config.js          Multi-page build and development clean-URL middleware
```

The `api/`, `server/`, `supabase/` and `integrations/` directories are legacy
Vercel/Supabase code kept for reference and unit tests. They are not deployed.

---

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Vite development server with clean-URL middleware |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm test` | Run all unit tests |
| `npm run lint` | Minimal syntax check used as a placeholder |

`npm run build` and `npm test` must both pass before deployment. The suite
contains 43 tests covering money handling, validation, pricing rules, Stripe
signature verification, AW feed mapping and shipping/settings rules.

---

## Core design decisions

- **Money is integer minor units.** Prices and totals are stored in pence. The
  browser never supplies a price that the server trusts.
- **The database is the source of truth for stock.** Checkout re-reads products,
  prices and stock from D1, then reserves inventory with a conditional update.
- **Payment and fulfilment are separate.** `payment_status` and
  `fulfilment_status` have independent values and timestamped history.
- **Payment is verified server-side.** A customer cannot mark an order paid.
  Bank transfers are verified by an administrator before dispatch.
- **Bank transfer is real and gated.** Checkout is only offered after genuine
  account details are saved in Settings. Nothing is invented.
- **Nothing unpaid reaches a supplier.** Supplier submission requires a paid
  order, and the supplier connector refuses to run without credentials.
- **Secrets stay on the server.** `SESSION_SECRET`, `ADMIN_PASSWORD` and any
  supplier or payment keys are Worker secrets, never bundled into the browser.
- **Guest orders use an unguessable access token.** The confirmation link is
  derived with HMAC-SHA256 and does not expose sequential order IDs.
- **Admin sessions are cookies, not localStorage.** The `hl_admin` cookie is
  `HttpOnly`, `Secure`, `SameSite=Strict` and expires after seven days.

---

## Admin capabilities

- Dashboard: revenue, order counts, low/out-of-stock counts, recent orders and
  best sellers.
- Products: create, edit, archive, variants, categories, images and uploads.
- Orders: search, filter, inspect events and payments, verify bank transfer,
  record shipment and tracking, cancel with stock release.
- Inventory: per-variant stock, low-stock filter and manual adjustments with an
  audit trail.
- Messages: contact enquiries with read/replied/archived states.
- Supplier: universal supplier engine. Connectors are AW Dropship (catalogue and
  stock), a custom JSON order API, and manual. Per-supplier markup, margin or RRP
  pricing; SKU matching; draft creation; R2 image import; twice-daily stock
  refresh; and a paid-order queue that submits automatically only when the
  connector advertises an order API and auto-submit is on.
- Settings: store identity, delivery, payments (bank transfer and Stripe),
  legal details and password change.

---

## Environment and secrets

`.env.example` is the canonical list of browser build variables. Never commit
real values; `.env` is gitignored.

Worker secrets (set with `npx wrangler secret put`):

- `SESSION_SECRET` — signs admin and order tokens.
- `ADMIN_EMAIL`, `ADMIN_PASSWORD` — one-time bootstrap for the first admin.
- `AW_DROPSHIP_API_TOKEN` — optional; supplier actions stay disabled without it.
- `AW_DROPSHIP_BASE_URL` — optional supplier base URL.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` — optional; card payments stay
  disabled until both are set and enabled in Settings. The webhook endpoint is
  `/api/stripe/webhook`.

Public build variables (safe in the browser):

- `VITE_STORE_URL`
- `VITE_GA_MEASUREMENT_ID` (optional)
- `VITE_GOOGLE_SITE_VERIFICATION` (optional)

D1 bindings: `DB` → `huswall-london-db`.
R2 binding: `MEDIA` → `huswall-media`.

---

## Known limitations

- Card payments are implemented but not enabled. Set Stripe secrets, add the
  webhook endpoint and enable card payments in Settings; test with Stripe test
  keys before going live.
- Customer accounts are not enabled yet; guest checkout and private order links
  are the supported flow.
- Transactional email is not connected, so order confirmation is on screen.
- AW Dropship catalogue and stock sync works once the API token is configured.
  AW has no public order API, so its paid orders are queued for manual placement.
  Automatic submission needs a supplier with a real order endpoint.
- Split payments where the supplier is paid directly from the customer's card
  require Stripe Connect and supplier onboarding; the current model is customer
  pays store, store pays supplier.
- The launch catalogue uses generated SVG artwork. Replace it with licensed
  product photography before launch.
- Shipping defaults to free with no invented delivery estimate. Configure real
  rates and estimates in Admin → Settings.
- Legal pages are implementation drafts and need review by the client or a
  qualified adviser.

These are launch tasks, not hidden simulations. Every disabled capability is
labelled in the admin UI and in this document.

---

## Documentation

| Document | Contents |
| --- | --- |
| [docs/cloudflare.md](docs/cloudflare.md) | Cloudflare Worker, D1 and R2 setup, migrations, secrets and smoke tests |
| [docs/handover.md](docs/handover.md) | Client inputs and launch blockers |
| [docs/security.md](docs/security.md) | Security controls and pre-launch actions |

The older `docs/architecture.md`, `docs/database.md`, `docs/deployment.md`,
`docs/setup.md`, `docs/testing.md` and `docs/aw-dropship.md` describe the
previous Supabase/Vercel implementation. They remain for historical reference;
`docs/cloudflare.md` is authoritative for the live deployment.

---

## Ownership

This repository was built for Hasswell London. It is a private client project;
do not publish credentials, customer data or supplier pricing.

# Cloudflare deployment

This is the authoritative deployment guide for the current stack:

- **Cloudflare Worker** `huswall-london` serves the static site from `dist/`.
- **D1** database `huswall-london-db` (binding `DB`).
- **R2** bucket `huswall-media` (binding `MEDIA`).

The Worker entry is `worker/index.js`. Only `/api/*`, `/media/*`,
`/sitemap.xml` and `/robots.txt` are routed to the Worker first; every other
path is served from the assets binding.

---

## 1. Prerequisites

- Node.js 26.x (`nvm use`).
- A Cloudflare account with Workers, D1 and R2 enabled.
- Wrangler 4 (`npx wrangler@4 --version`).
- Authenticate once:

```bash
npx wrangler login
```

For CI, use a scoped API token with **Workers Scripts: Edit**, **D1: Edit** and
**R2: Edit** for this account only. Never commit the token.

---

## 2. Create the resources

```bash
npx wrangler d1 create huswall-london-db
npx wrangler r2 bucket create huswall-media
```

Copy the returned `database_id` into `wrangler.jsonc`:

```jsonc
"d1_databases": [
  { "binding": "DB", "database_name": "huswall-london-db", "database_id": "..." }
]
```

The R2 binding is already configured as `MEDIA` → `huswall-media`.

---

## 3. Apply migrations

Run these **in order**, once per database:

```bash
npx wrangler d1 execute huswall-london-db --remote --file=migrations/0001_d1_schema.sql
npx wrangler d1 execute huswall-london-db --remote --file=migrations/0002_d1_seed.sql
npx wrangler d1 execute huswall-london-db --remote --file=migrations/0003_orders_idempotency.sql
npx wrangler d1 execute huswall-london-db --remote --file=migrations/0004_supplier_automation.sql
npx wrangler d1 execute huswall-london-db --remote --file=migrations/0005_default_rrp_pricing.sql
```

`0004` adds supplier pricing and order-submission fields, supplier order
items, the Stripe webhook event log and the Stripe settings keys. `0005` switches
any supplier still on the old 25% default to the supplier RRP rule so an existing
catalogue is not silently repriced.

`0002` is idempotent: it seeds the launch catalogue and derives product and
variant availability from inventory. Re-running it will not duplicate rows or
overwrite edited settings.

For a local database, replace `--remote` with `--local`.

Verify:

```bash
npx wrangler d1 execute huswall-london-db --remote --command \
  "SELECT count(*) AS products FROM products; SELECT count(*) AS orders FROM orders;"
```

---

## 4. Set secrets

```bash
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_PASSWORD
```

- `SESSION_SECRET` should be at least 32 random bytes, hex or base64.
- `ADMIN_EMAIL` and `ADMIN_PASSWORD` are used **once** to create the first
  administrator when `admin_users` is empty. After signing in, change the
  password in Admin → Settings.

Optional supplier secrets (leave unset to keep supplier actions disabled):

```bash
npx wrangler secret put AW_DROPSHIP_API_TOKEN
npx wrangler secret put AW_DROPSHIP_BASE_URL
```

Optional Stripe secrets (card payments stay off until both are set **and**
card payments are enabled in Admin → Settings):

```bash
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```

- `STRIPE_SECRET_KEY` is the `sk_live_…` or `sk_test_…` secret key. It is used
  only by the Worker, never sent to the browser.
- `STRIPE_WEBHOOK_SECRET` is the `whsec_…` signing secret for the endpoint
  `https://YOUR_DOMAIN/api/stripe/webhook`. Payment is only marked paid after a
  correctly signed webhook — never from the browser return URL.
- `STRIPE_API_BASE` is optional and only for local Stripe mocks.

`ADMIN_EMAIL` is also present as a non-secret `vars` entry in `wrangler.jsonc`
so the public health check can report whether bootstrap is configured.

---

## 5. Build and deploy

```bash
npm test
npm run build
npx wrangler deploy
```

Wrangler uploads `dist/` as static assets, publishes `worker/index.js` and
applies the bindings from `wrangler.jsonc`.

Preview locally against the real bindings:

```bash
npx wrangler dev
```

---

## 6. First sign-in and store configuration

1. Open `/admin`.
2. Sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
3. Change the password in **Settings → Administrator password**.
4. Confirm the store identity, currency, delivery regions and legal details.
5. Configure bank transfer in **Settings → Payments**:
   - enable bank-transfer checkout;
   - enter the real bank name, account name, sort code and account number;
   - add any payment wording.
6. Checkout stays disabled until those details are present. This is deliberate:
   the store never invents payment details.

Verify the public configuration:

```bash
curl https://YOUR_DOMAIN/api/store/config
```

`payment_provider` becomes `"manual"` only when real account details exist.

### 6.1 Enable Stripe card payments

Hosted Stripe Checkout is built in. Card checkout stays disabled until **all**
of these are true:

1. `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are set as Worker secrets.
2. Card payments are enabled in **Settings → Payments**.
3. A Stripe webhook endpoint exists for
   `https://YOUR_DOMAIN/api/stripe/webhook`, subscribed to
   `checkout.session.completed`, `checkout.session.async_payment_succeeded` and
   `checkout.session.expired`.

The publishable key can be stored in Settings for reference, but hosted Checkout
does not need it in the browser. An order is marked paid only when the signed
webhook arrives; returning from Stripe without a webhook does not mark it paid.
Unpaid card orders are cancelled and their reserved stock released after 90
minutes. Test end-to-end with `sk_test_…` keys and Stripe's test card before
switching to live keys.

---

## 7. Products and images

- Create products in **Admin → Products**.
- Upload images through the product form. Files are written to R2 under
  `products/` and returned as `/media/...` URLs.
- Accepted formats: JPEG, PNG, WebP, AVIF, GIF; maximum 8 MB.
- R2 objects are served with `cache-control: public, max-age=31536000, immutable`.

The seed catalogue uses generated SVG artwork from `public/assets/products/`.
Replace it with licensed photography before launch.

---

## 8. Supplier catalogue sync (AW Dropship)

The **Admin → Supplier** page imports your AW Dropship catalogue into D1 and
refreshes stock for products that share a SKU. It never publishes products
automatically and never submits orders.

### 8.1 Configure the credentials

The token is generated inside your AW Dropship account (aw-dropship.com /
aiku.io), one per Manual/API channel:

1. Sign in at <https://www.aw-dropship.com/app/login>.
2. If you do not already have a **Manual/API** channel for this store, open
   **Channels → Add Sales Channel → Manual/API → Create** and name it (for
   example *Hasswell London*).
3. Add the products you want to sell to that channel's **My Products** list.
   The API only returns products added there, so an empty list gives an empty
   sync.
4. Open the channel's **API → API tokens** tab and press **Generate API token**.
5. Tick **Read only (cannot create, change or submit orders)** — the sync only
   reads catalogue and stock, so it never needs write access.
6. Press **Click to Generate**, then copy the token immediately. It is shown
   only once; if it is lost, generate a new one and delete the old one.

Store it as a Worker secret — never in the database, the repo or a `VITE_`
variable:

```bash
npx wrangler secret put AW_DROPSHIP_API_TOKEN
# Optional: override the API origin (defaults to https://api.aiku.io)
npx wrangler secret put AW_DROPSHIP_BASE_URL
```

Redeploy after adding secrets so the running Worker picks them up.

### 8.2 Run a sync

1. Open **Admin → Supplier**.
2. Confirm **API token → Configured**. If it says *Missing*, the secret name is
   wrong or the Worker has not been redeployed.
3. Click **Test connection**. A success message reports how many feed products
   the token can see. This validates the token before any data is written.
4. Optionally tick **Create missing store products on sync**.
5. Click **Sync catalogue & stock**.

How the sync behaves:

- Every supplier row is upserted into `supplier_products` and linked to a store
  product by **SKU** (product SKU first, then variant SKU).
- With *Create missing* ticked, unmatched SKUs become **draft** products with a
  generated slug, the supplier RRP/price and the supplier's availability. When
  the feed includes a photo it is downloaded into the `huswall-media` R2 bucket
  and attached to the product, so drafts are closer to publish-ready. Edit the
  copy and price, then publish when ready.
- Images are only imported for products that have **no image yet**. An image you
  upload in the admin panel is never replaced by the supplier's.
- For linked SKUs, `supplier_stock` and on-hand stock are refreshed, then
  product/variant availability is recalculated. A product-level SKU that belongs
  to a product with variants records stock but is not applied, because it cannot
  be mapped to a single variant.
- A product that has been sold through the store has its reserved stock
  preserved; the sync never sets on-hand below reserved.
- Each run writes a row to `supplier_sync_logs` (status, processed, failed,
  error). Failures are recorded and surfaced in the admin UI.

Re-running a sync is idempotent: existing supplier rows are updated, not
duplicated.

### 8.3 Automatic stock refresh

`wrangler.jsonc` defines a Cron Trigger at `17 3,15 * * *` (03:17 and 15:17
UTC). The scheduled handler refreshes stock for active AW Dropship accounts that
have a token. It never creates or publishes products — that remains a manual
action so the catalogue cannot change behind your back.

Automation requires **both**:

- the supplier account is **Active** in Admin → Supplier;
- `AW_DROPSHIP_API_TOKEN` is configured.

If either is missing the scheduled run exits without touching data. Runs appear
in the sync history like manual runs.

### 8.4 Pricing rules

Each supplier has a pricing rule applied **only when the sync writes a price**.
The storefront never calls the supplier at request time.

| Rule | Meaning |
| --- | --- |
| `rrp` | Use the supplier's published RRP; fall back to their cost. Default, and the safest choice for an existing catalogue. |
| `markup_percent` | Cost plus a percentage. `2500` means +25%. |
| `margin_percent` | Price so that the percentage of the sale price is margin. `4000` means a 40% margin. |
| `fixed_markup` | Cost plus a fixed number of pence. |

`min_margin_minor` is a profit floor applied after the rule, and
`round_to_minor` rounds the result up (for example `100` rounds to whole pounds).
The sync only reprices a product while its current price still equals the price
the previous sync wrote, so a manual price edit in Admin → Products is never
overwritten. The supplier RRP is also stored as the compare-at price when it is
higher than the selling price.

### 8.5 Supplier order routing

Paid orders are split by supplier into `supplier_orders`, with one row per
order and supplier. Routing is automatic after payment when the supplier is
active, `auto_submit_orders` is on and the connector advertises an order API;
otherwise the row waits in the supplier queue in **Admin → Orders** and
**Admin → Supplier**.

- **AW Dropship** has no public order-creation API, so its rows are always queued
  for manual placement in the AW dashboard. Use **Record** to save the supplier
  reference, carrier and tracking number against the store order.
- **Custom API** posts a JSON order to the supplier base URL plus `order_path`,
  authenticated with the Worker secret named in `credentials_ref`. Use this only
  with a supplier that has given you a real order endpoint and schema.
- **Manual** never contacts anyone; the queue is the workflow.

Unpaid orders are never routed. A failed submission is recorded with its error
and can be retried from the queue.

### 8.6 Money flow

The normal dropship model is: the customer pays the store through Stripe, the
store pays the supplier on their terms, and the supplier ships to the customer.
The store does not take a simultaneous cut of the customer's payment. True split
payments require Stripe Connect and supplier onboarding, which is a separate
integration.

---

## 9. Health and smoke checks

```bash
curl https://YOUR_DOMAIN/api/health
curl https://YOUR_DOMAIN/api/catalog/products?pageSize=3
curl https://YOUR_DOMAIN/api/catalog/categories
curl https://YOUR_DOMAIN/api/store/config
curl https://YOUR_DOMAIN/sitemap.xml
curl https://YOUR_DOMAIN/robots.txt
```

Expected: `200` responses; `database: "ok"`; catalogue items; a valid sitemap.

Admin checks:

1. Sign in at `/admin`.
2. Dashboard shows figures.
3. Create a draft product, upload an image, publish it, confirm it appears in
   `/shop`, then archive it.
4. Adjust stock in **Inventory** and confirm the storefront availability
   changes.
5. Submit the contact form and confirm the message appears in **Messages**.

Manual-order checks (only after real bank details are entered):

1. Add an item to the bag and complete checkout.
2. Confirm the confirmation page shows the bank instructions and reference.
3. In **Admin → Orders**, open the order and choose **Mark paid**.
4. Confirm stock moves from reserved to sold and the dashboard revenue updates.
5. Record a shipment with carrier and tracking number.

---

## 10. Backups and maintenance

Export D1:

```bash
npx wrangler d1 export huswall-london-db --remote --output backup-$(date +%F).sql
```

List R2 objects:

```bash
npx wrangler r2 object list huswall-media
```

Operational notes:

- D1 is SQLite. Use `TEXT` UUIDs, integer booleans, ISO timestamps and
  application-side validation. There is no `gen_random_uuid()`.
- Keep PBKDF2 iterations modest (currently 100,000) to stay inside Workers CPU
  limits.
- Rotate any API token that has been shared in plain text, and scope it to this
  account only.
- Never deploy over, rename or delete the unrelated `wts` Worker.

---

## 11. Custom domain

Add the domain in the Cloudflare dashboard under **Workers & Pages →
huswall-london → Settings → Domains & Routes**, then point DNS at the Worker.
After the domain resolves, update `VITE_STORE_URL` for canonical URLs and
redeploy so metadata and the sitemap use the final origin.

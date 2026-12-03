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
```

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

## 8. Health and smoke checks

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

## 9. Backups and maintenance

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

## 10. Custom domain

Add the domain in the Cloudflare dashboard under **Workers & Pages →
huswall-london → Settings → Domains & Routes**, then point DNS at the Worker.
After the domain resolves, update `VITE_STORE_URL` for canonical URLs and
redeploy so metadata and the sitemap use the final origin.

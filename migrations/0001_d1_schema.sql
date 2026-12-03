-- ===========================================================================
-- Hasswell London — Cloudflare D1 schema
--
-- Replaces the Supabase/Postgres schema. SQLite types only. Money is stored in
-- integer minor units (pence). Timestamps are ISO-8601 UTC strings. JSON is
-- stored as TEXT and parsed by the Worker.
-- ===========================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Administrators (email + password, PBKDF2 hash)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_users (
  id                  TEXT PRIMARY KEY,
  email               TEXT NOT NULL UNIQUE,
  full_name           TEXT,
  password_hash       TEXT NOT NULL,
  password_salt       TEXT NOT NULL,
  password_iterations INTEGER NOT NULL DEFAULT 210000,
  role                TEXT NOT NULL DEFAULT 'admin',
  is_active           INTEGER NOT NULL DEFAULT 1,
  last_login_at       TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS admin_users_email_idx ON admin_users (lower(email));

-- ---------------------------------------------------------------------------
-- Catalogue
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS categories (
  id          TEXT PRIMARY KEY,
  parent_id   TEXT REFERENCES categories (id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  description TEXT,
  image_url   TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS categories_active_idx ON categories (is_active, sort_order);

CREATE TABLE IF NOT EXISTS products (
  id                     TEXT PRIMARY KEY,
  sku                    TEXT NOT NULL UNIQUE,
  slug                   TEXT NOT NULL UNIQUE,
  name                   TEXT NOT NULL,
  brand                  TEXT NOT NULL DEFAULT 'Hasswell London',
  short_description      TEXT,
  description            TEXT,
  price_minor            INTEGER NOT NULL CHECK (price_minor >= 0),
  compare_at_price_minor INTEGER CHECK (compare_at_price_minor IS NULL OR compare_at_price_minor >= 0),
  currency               TEXT NOT NULL DEFAULT 'GBP',
  status                 TEXT NOT NULL DEFAULT 'draft'
                           CHECK (status IN ('draft','active','archived')),
  availability           TEXT NOT NULL DEFAULT 'out_of_stock'
                           CHECK (availability IN ('in_stock','low_stock','out_of_stock','preorder','unavailable')),
  is_featured            INTEGER NOT NULL DEFAULT 0,
  is_best_seller         INTEGER NOT NULL DEFAULT 0,
  is_new_arrival         INTEGER NOT NULL DEFAULT 0,
  weight_grams           INTEGER CHECK (weight_grams IS NULL OR weight_grams > 0),
  meta_title             TEXT,
  meta_description       TEXT,
  sales_count            INTEGER NOT NULL DEFAULT 0,
  published_at           TEXT,
  archived_at            TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS products_status_idx ON products (status, published_at DESC);
CREATE INDEX IF NOT EXISTS products_featured_idx ON products (is_featured) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS products_price_idx ON products (price_minor);

CREATE TABLE IF NOT EXISTS product_images (
  id         TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  url        TEXT NOT NULL,
  alt        TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_primary INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS product_images_product_idx ON product_images (product_id, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS product_images_one_primary_uidx
  ON product_images (product_id) WHERE is_primary = 1;

CREATE TABLE IF NOT EXISTS product_categories (
  product_id  TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
  PRIMARY KEY (product_id, category_id)
);

CREATE INDEX IF NOT EXISTS product_categories_category_idx ON product_categories (category_id);

CREATE TABLE IF NOT EXISTS product_variants (
  id                     TEXT PRIMARY KEY,
  product_id             TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  sku                    TEXT NOT NULL UNIQUE,
  name                   TEXT NOT NULL,
  options                TEXT NOT NULL DEFAULT '{}',
  price_minor            INTEGER NOT NULL CHECK (price_minor >= 0),
  compare_at_price_minor INTEGER CHECK (compare_at_price_minor IS NULL OR compare_at_price_minor >= 0),
  availability           TEXT NOT NULL DEFAULT 'out_of_stock',
  is_active              INTEGER NOT NULL DEFAULT 1,
  sort_order             INTEGER NOT NULL DEFAULT 0,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS product_variants_product_idx ON product_variants (product_id, sort_order);

-- ---------------------------------------------------------------------------
-- Inventory
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory (
  id                  TEXT PRIMARY KEY,
  product_id          TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  variant_id          TEXT REFERENCES product_variants (id) ON DELETE CASCADE,
  stock_on_hand       INTEGER NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
  stock_reserved      INTEGER NOT NULL DEFAULT 0 CHECK (stock_reserved >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 3 CHECK (low_stock_threshold >= 0),
  supplier_stock      INTEGER CHECK (supplier_stock IS NULL OR supplier_stock >= 0),
  last_synced_at      TEXT,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (stock_reserved <= stock_on_hand)
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_product_variant_uidx
  ON inventory (product_id, COALESCE(variant_id, ''));

CREATE TABLE IF NOT EXISTS inventory_movements (
  id             TEXT PRIMARY KEY,
  product_id     TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  variant_id     TEXT REFERENCES product_variants (id) ON DELETE SET NULL,
  delta_on_hand  INTEGER NOT NULL DEFAULT 0,
  delta_reserved INTEGER NOT NULL DEFAULT 0,
  reason         TEXT NOT NULL DEFAULT 'manual_adjustment',
  reference_type TEXT,
  reference_id   TEXT,
  note           TEXT,
  actor          TEXT NOT NULL DEFAULT 'system',
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS inventory_movements_product_idx
  ON inventory_movements (product_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Customers, orders and payments
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customers (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL,
  full_name         TEXT,
  phone             TEXT,
  accepts_marketing INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS customers_email_lower_uidx ON customers (lower(email));

CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,
  order_number      TEXT NOT NULL UNIQUE,
  customer_id       TEXT REFERENCES customers (id) ON DELETE SET NULL,
  email             TEXT NOT NULL,
  phone             TEXT,
  shipping_name     TEXT NOT NULL,
  shipping_line1    TEXT NOT NULL,
  shipping_line2    TEXT,
  shipping_city     TEXT NOT NULL,
  shipping_region   TEXT,
  shipping_postcode TEXT NOT NULL,
  shipping_country  TEXT NOT NULL DEFAULT 'GB',
  delivery_notes    TEXT,
  admin_notes       TEXT,
  subtotal_minor    INTEGER NOT NULL CHECK (subtotal_minor >= 0),
  shipping_minor    INTEGER NOT NULL DEFAULT 0 CHECK (shipping_minor >= 0),
  discount_minor    INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  total_minor       INTEGER NOT NULL CHECK (total_minor >= 0),
  currency          TEXT NOT NULL DEFAULT 'GBP',
  payment_status    TEXT NOT NULL DEFAULT 'pending',
  fulfilment_status TEXT NOT NULL DEFAULT 'unfulfilled',
  status            TEXT NOT NULL DEFAULT 'pending_payment',
  payment_provider  TEXT,
  carrier           TEXT,
  tracking_number   TEXT,
  tracking_url      TEXT,
  placed_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  paid_at           TEXT,
  dispatched_at     TEXT,
  delivered_at      TEXT,
  cancelled_at      TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS orders_placed_idx ON orders (placed_at DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status, payment_status);

CREATE TABLE IF NOT EXISTS order_items (
  id               TEXT PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id       TEXT REFERENCES products (id) ON DELETE SET NULL,
  variant_id       TEXT REFERENCES product_variants (id) ON DELETE SET NULL,
  name             TEXT NOT NULL,
  variant_name     TEXT,
  sku              TEXT NOT NULL,
  quantity         INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor INTEGER NOT NULL CHECK (line_total_minor >= 0),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items (order_id);

CREATE TABLE IF NOT EXISTS order_events (
  id          TEXT PRIMARY KEY,
  order_id    TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  event_type  TEXT NOT NULL,
  from_status TEXT,
  to_status   TEXT,
  message     TEXT,
  actor       TEXT NOT NULL DEFAULT 'system',
  metadata    TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS order_events_order_idx ON order_events (order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id                 TEXT PRIMARY KEY,
  order_id           TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  provider           TEXT NOT NULL,
  provider_reference TEXT,
  amount_minor       INTEGER NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'GBP',
  status             TEXT NOT NULL,
  failure_reason     TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS payment_transactions_order_idx ON payment_transactions (order_id);

-- ---------------------------------------------------------------------------
-- Supplier
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS supplier_accounts (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  slug            TEXT NOT NULL UNIQUE,
  connector       TEXT NOT NULL DEFAULT 'aw-dropship',
  is_active       INTEGER NOT NULL DEFAULT 0,
  api_base_url    TEXT,
  credentials_ref TEXT,
  capabilities    TEXT NOT NULL DEFAULT '{}',
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS supplier_products (
  id                    TEXT PRIMARY KEY,
  supplier_id           TEXT NOT NULL REFERENCES supplier_accounts (id) ON DELETE CASCADE,
  product_id            TEXT REFERENCES products (id) ON DELETE SET NULL,
  supplier_sku          TEXT NOT NULL,
  supplier_price_minor  INTEGER,
  supplier_stock        INTEGER,
  supplier_availability TEXT,
  last_synced_at        TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS supplier_products_uidx
  ON supplier_products (supplier_id, supplier_sku);

CREATE TABLE IF NOT EXISTS supplier_orders (
  id                 TEXT PRIMARY KEY,
  order_id           TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  supplier_id        TEXT REFERENCES supplier_accounts (id) ON DELETE SET NULL,
  external_reference TEXT,
  external_order_id  TEXT,
  status             TEXT NOT NULL DEFAULT 'pending',
  attempts           INTEGER NOT NULL DEFAULT 0,
  last_error         TEXT,
  carrier            TEXT,
  tracking_number    TEXT,
  tracking_url       TEXT,
  raw_payload        TEXT,
  idempotency_key    TEXT UNIQUE,
  submitted_at       TEXT,
  dispatched_at      TEXT,
  last_synced_at     TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS supplier_orders_order_idx ON supplier_orders (order_id);

CREATE TABLE IF NOT EXISTS supplier_sync_logs (
  id                TEXT PRIMARY KEY,
  supplier_id       TEXT REFERENCES supplier_accounts (id) ON DELETE CASCADE,
  job_type          TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'running',
  records_processed INTEGER NOT NULL DEFAULT 0,
  records_failed    INTEGER NOT NULL DEFAULT 0,
  error_message     TEXT,
  started_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at       TEXT
);

-- ---------------------------------------------------------------------------
-- Messages, newsletter, settings, email log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contact_messages (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  subject    TEXT NOT NULL,
  message    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS contact_messages_status_idx ON contact_messages (status, created_at DESC);

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  source     TEXT,
  confirmed  INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS newsletter_email_lower_uidx
  ON newsletter_subscribers (lower(email));

CREATE TABLE IF NOT EXISTS store_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  is_public  INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS email_log (
  id         TEXT PRIMARY KEY,
  order_id   TEXT,
  to_email   TEXT NOT NULL,
  template   TEXT NOT NULL,
  subject    TEXT,
  status     TEXT NOT NULL DEFAULT 'logged',
  provider   TEXT,
  error      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

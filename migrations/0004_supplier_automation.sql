-- ===========================================================================
-- Hasswell London — supplier automation + Stripe checkout
--
-- Adds per-supplier pricing rules, automated order routing bookkeeping and
-- Stripe webhook idempotency. Nothing here enables a supplier automatically:
-- auto-submit stays off until an administrator turns it on for an account whose
-- connector actually supports order creation.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Supplier pricing and submission rules
-- ---------------------------------------------------------------------------
-- pricing_mode:
--   markup_percent  — retail = cost * (1 + pricing_value / 10000)
--   margin_percent  — retail = cost / (1 - pricing_value / 10000)
--   fixed_markup    — retail = cost + pricing_value (pence)
-- pricing_value is basis points for the percentage modes and pence for
-- fixed_markup. min_margin_minor is a floor applied after the rule.
ALTER TABLE supplier_accounts ADD COLUMN pricing_mode TEXT NOT NULL DEFAULT 'markup_percent';
ALTER TABLE supplier_accounts ADD COLUMN pricing_value INTEGER NOT NULL DEFAULT 2500;
ALTER TABLE supplier_accounts ADD COLUMN min_margin_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE supplier_accounts ADD COLUMN round_to_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE supplier_accounts ADD COLUMN auto_submit_orders INTEGER NOT NULL DEFAULT 0;
ALTER TABLE supplier_accounts ADD COLUMN order_path TEXT;
ALTER TABLE supplier_accounts ADD COLUMN shipping_cost_minor INTEGER NOT NULL DEFAULT 0;

-- The retail price last written by the sync. A product is only repriced while
-- its current price still matches this value, so manual price edits survive.
ALTER TABLE supplier_products ADD COLUMN retail_price_minor INTEGER;

-- ---------------------------------------------------------------------------
-- Supplier order routing
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS supplier_order_items (
  id                TEXT PRIMARY KEY,
  supplier_order_id TEXT NOT NULL REFERENCES supplier_orders (id) ON DELETE CASCADE,
  order_item_id     TEXT NOT NULL REFERENCES order_items (id) ON DELETE CASCADE,
  supplier_sku      TEXT NOT NULL,
  quantity          INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost_minor   INTEGER,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS supplier_order_items_order_idx
  ON supplier_order_items (supplier_order_id);

CREATE UNIQUE INDEX IF NOT EXISTS supplier_order_items_uidx
  ON supplier_order_items (supplier_order_id, order_item_id);

ALTER TABLE supplier_orders ADD COLUMN sent_manually INTEGER NOT NULL DEFAULT 0;

ALTER TABLE payment_transactions ADD COLUMN checkout_url TEXT;
ALTER TABLE payment_transactions ADD COLUMN expires_at TEXT;

-- ---------------------------------------------------------------------------
-- Webhook idempotency (Stripe and future providers)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_events (
  id         TEXT PRIMARY KEY,
  provider   TEXT NOT NULL,
  event_id   TEXT NOT NULL,
  event_type TEXT,
  status     TEXT NOT NULL DEFAULT 'received',
  error      TEXT,
  payload    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS webhook_events_provider_event_uidx
  ON webhook_events (provider, event_id);

-- ---------------------------------------------------------------------------
-- Stripe settings (keys themselves are Worker secrets)
-- ---------------------------------------------------------------------------
INSERT INTO store_settings (key, value, is_public) VALUES
  ('payments.stripe_enabled', 'false', 0),
  ('payments.stripe_publishable_key', '""', 1)
ON CONFLICT (key) DO NOTHING;

-- Prevent duplicate orders when a checkout request is retried (double click,
-- network retry, or a resumed browser tab). The Worker stores the
-- Idempotency-Key header supplied by the storefront.
ALTER TABLE orders ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS orders_idempotency_uidx
  ON orders (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Keep the supplier RRP as the default retail price until the owner chooses a
-- markup or margin rule. This preserves prices imported before pricing rules
-- existed and avoids silently repricing the catalogue on the next sync.
UPDATE supplier_accounts
   SET pricing_mode = 'rrp', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE pricing_mode = 'markup_percent'
   AND pricing_value = 2500;

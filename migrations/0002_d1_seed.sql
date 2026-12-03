-- ===========================================================================
-- Hasswell London — D1 launch seed
--
-- Mirrors the previous Supabase launch catalogue. Imagery is branded SVG
-- artwork in /assets/products until real photography is uploaded through the
-- admin panel to R2.
-- ===========================================================================

-- Store settings ------------------------------------------------------------
INSERT INTO store_settings (key, value, is_public) VALUES
  ('store.name', '"Hasswell London"', 1),
  ('store.tagline', '"Considered objects for the modern British home."', 1),
  ('store.email', '"hello@hasswelllondon.co.uk"', 1),
  ('store.phone', '""', 1),
  ('store.address', '"London, United Kingdom"', 1),
  ('store.currency', '"GBP"', 1),
  ('store.announcement', '"Complimentary UK delivery on orders over £75"', 1),
  ('shipping.flat_rate_minor', '0', 1),
  ('shipping.free_threshold_minor', '0', 1),
  ('shipping.estimate', '""', 1),
  ('shipping.regions', '["GB"]', 1),
  ('shipping.returns_window_days', '30', 1),
  ('store.social.instagram', '"https://instagram.com/"', 1),
  ('legal.company_number', '""', 1),
  ('legal.vat_number', '""', 1),
  ('payments.manual_enabled', 'true', 0),
  ('payments.bank_name', '""', 0),
  ('payments.account_name', '""', 0),
  ('payments.sort_code', '""', 0),
  ('payments.account_number', '""', 0),
  ('payments.instructions', '""', 0)
ON CONFLICT (key) DO NOTHING;

-- Supplier account (inactive until credentials are configured) --------------
INSERT INTO supplier_accounts (
  id, name, slug, connector, is_active, api_base_url, credentials_ref,
  capabilities, notes
) VALUES (
  '44444444-4444-4444-8444-444444444401',
  'AW Dropship',
  'aw-dropship',
  'aw-dropship',
  0,
  'https://api.aiku.io',
  'AW_DROPSHIP_API_TOKEN',
  '{"product_import":true,"stock_sync":true,"price_sync":true,"order_submission":true,"order_status_polling":true,"tracking_retrieval":true,"webhooks":false,"verified_live":false}',
  'Capabilities are based on AW Dropship published documentation. Order submission body shapes must be verified before enabling.'
)
ON CONFLICT (slug) DO NOTHING;

-- Categories ----------------------------------------------------------------
INSERT INTO categories (id, name, slug, description, sort_order) VALUES
  ('11111111-1111-4111-8111-111111111101', 'Candles', 'candles', 'Hand-poured candles with a considered, slow burn.', 10),
  ('11111111-1111-4111-8111-111111111102', 'Home Fragrance', 'home-fragrance', 'Reed diffusers and room mists for quiet rooms.', 20),
  ('11111111-1111-4111-8111-111111111103', 'Bath & Body', 'bath-body', 'Everyday washes and creams made in small batches.', 30),
  ('11111111-1111-4111-8111-111111111104', 'Home & Living', 'home-living', 'Textiles and objects that soften a room.', 40),
  ('11111111-1111-4111-8111-111111111105', 'Kitchen', 'kitchen', 'Simple tools for the daily ritual of making.', 50),
  ('11111111-1111-4111-8111-111111111106', 'Tea & Pantry', 'tea-pantry', 'Teas and small provisions from British makers.', 60)
ON CONFLICT (slug) DO NOTHING;

-- Products ------------------------------------------------------------------
INSERT INTO products (
  id, sku, slug, name, brand, short_description, description,
  price_minor, compare_at_price_minor, status, availability, is_featured,
  is_best_seller, is_new_arrival, weight_grams, meta_title, meta_description,
  published_at
) VALUES
  (
    '22222222-2222-4222-8222-222222222201', 'HL-CAN-001', 'cedar-amber-candle',
    'Cedar & Amber Candle', 'Hasswell London',
    'Cedarwood, amber and a trace of woodsmoke. Hand-poured in small batches.',
    'A grounded evening scent. Virginia cedarwood is warmed with amber resin and a trace of woodsmoke, then poured into a hand-finished amber glass vessel. The cotton wick is centred by hand so the wax burns evenly to the edge. Presented in a recycled board box, ready to give.',
    3800, 4500, 'active', 'in_stock', 1, 1, 0, 620,
    'Cedar & Amber Candle | Hasswell London',
    'A hand-poured cedarwood and amber candle in amber glass. Made in small batches in the United Kingdom.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222202', 'HL-FRG-002', 'fig-cassis-reed-diffuser',
    'Fig & Cassis Reed Diffuser', 'Hasswell London',
    'Black fig, cassis leaf and cedar. Six months of quiet fragrance.',
    'A still-life for a hallway or study. Ripe fig and sharp cassis leaf settle into a soft cedar base, carried on natural rattan reeds. The frosted glass vessel holds enough oil for several months of continuous scent. Turn the reeds weekly to refresh.',
    4200, NULL, 'active', 'in_stock', 1, 1, 1, 540,
    'Fig & Cassis Reed Diffuser | Hasswell London',
    'Fig, cassis and cedar reed diffuser in frosted glass. Long-lasting home fragrance.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222203', 'HL-BTH-003', 'hawthorn-hand-wash',
    'Hawthorn Hand Wash', 'Hasswell London',
    'A gentle daily wash with hawthorn, birch and bergamot.',
    'Made in small batches with a low-foaming, pH-balanced base. Hawthorn and birch extracts are joined by cold-pressed bergamot for a clean, green finish. The aluminium pump bottle is designed to be refilled rather than replaced.',
    2400, NULL, 'active', 'low_stock', 0, 0, 1, 420,
    'Hawthorn Hand Wash | Hasswell London',
    'Gentle hawthorn and bergamot hand wash in a refillable aluminium bottle.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222204', 'HL-HOM-004', 'british-wool-throw',
    'British Wool Throw', 'Hasswell London',
    'Woven in Yorkshire from undyed British wool. A generous 180 × 130cm.',
    'A throw with weight and warmth. Woven on traditional looms in Yorkshire from undyed British wool, with a hand-knotted fringe and a soft, slightly rustic handle. The natural ecru colour comes from the fleece itself — no dye is used.',
    12000, 14500, 'active', 'in_stock', 1, 0, 0, 1400,
    'British Wool Throw | Hasswell London',
    'Undyed British wool throw, woven in Yorkshire. 180 × 130cm with hand-knotted fringe.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222205', 'HL-KIT-005', 'stoneware-pour-over-set',
    'Stoneware Pour-Over Set', 'Hasswell London',
    'A hand-thrown dripper and carafe in a warm oatmeal glaze.',
    'For a slower morning. The dripper and carafe are thrown by hand in Stoke-on-Trent, then finished in a matte oatmeal glaze that softens with use. The ribbed funnel takes a standard paper filter. Each piece varies slightly in tone and weight.',
    5800, NULL, 'active', 'out_of_stock', 0, 1, 0, 1100,
    'Stoneware Pour-Over Set | Hasswell London',
    'Hand-thrown stoneware coffee dripper and carafe in an oatmeal glaze. Made in Stoke-on-Trent.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222206', 'HL-TEA-006', 'earl-grey-no-7',
    'Earl Grey No. 7', 'Hasswell London',
    'Ceylon black tea, bergamot and a little blue cornflower.',
    'A cleaner, less perfumed Earl Grey. Single-origin Ceylon leaves are scented with cold-pressed bergamot and finished with blue cornflower petals. Loose leaf, packed in a resealable tin. Brew for three minutes in water just off the boil.',
    1800, NULL, 'active', 'in_stock', 0, 0, 1, 180,
    'Earl Grey No. 7 | Hasswell London',
    'Loose-leaf Ceylon Earl Grey with cold-pressed bergamot, packed in a resealable tin.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222207', 'HL-BTH-007', 'botanists-hand-cream-trio',
    'Botanist''s Hand Cream Trio', 'Hasswell London',
    'Three 30ml creams: hawthorn, wild rose and sweet fennel.',
    'A trio of unfussy hand creams for desk, bag and bedside. Each is made with shea butter and British botanical extracts, absorbs without residue and is scented lightly enough to layer. Boxed as a set of three 30ml aluminium tubes.',
    3200, 3800, 'active', 'in_stock', 1, 1, 0, 260,
    'Botanist''s Hand Cream Trio | Hasswell London',
    'Three 30ml botanical hand creams with shea butter: hawthorn, wild rose and sweet fennel.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222208', 'HL-HOM-008', 'oak-leather-desk-tray',
    'Oak & Leather Desk Tray', 'Hasswell London',
    'Solid oak with a vegetable-tanned leather base.',
    'A place for the things that accumulate on a desk. The frame is solid European oak, finished with hard wax oil; the base is vegetable-tanned leather that darkens with handling. Felt pads protect the surface beneath.',
    6400, NULL, 'active', 'in_stock', 0, 0, 0, 780,
    'Oak & Leather Desk Tray | Hasswell London',
    'Solid oak desk tray with a vegetable-tanned leather base. Made in small batches.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222209', 'HL-HOM-009', 'washed-linen-cushion',
    'Washed Linen Cushion', 'Hasswell London',
    'Stonewashed European linen in a soft, undyed ecru.',
    'A cushion that looks better creased. Woven from European flax and stonewashed for a soft, lived-in handle, with a concealed zip and a duck-feather pad included. The ecru shade is undyed, so tone varies gently between pieces.',
    5400, NULL, 'active', 'in_stock', 0, 0, 1, 900,
    'Washed Linen Cushion | Hasswell London',
    'Stonewashed European linen cushion in undyed ecru, with duck-feather pad included.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ),
  (
    '22222222-2222-4222-8222-222222222210', 'HL-BTH-010', 'rosemary-mint-soap',
    'Rosemary & Mint Soap', 'Hasswell London',
    'Cold-processed soap with rosemary, peppermint and olive oil.',
    'Cured for six weeks and cut by hand. Olive and coconut oils make a dense, creamy lather; rosemary and peppermint oils leave a clean, herbal finish. Each bar is stamped and wrapped in paper. 120g.',
    1400, NULL, 'active', 'in_stock', 0, 0, 0, 140,
    'Rosemary & Mint Soap | Hasswell London',
    'Cold-processed rosemary and peppermint soap, cured for six weeks. 120g bar.',
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  )
ON CONFLICT (id) DO NOTHING;

-- Product images ------------------------------------------------------------
INSERT INTO product_images (id, product_id, url, alt, sort_order, is_primary) VALUES
  ('55555555-5555-4555-8555-555555555501', '22222222-2222-4222-8222-222222222201', '/assets/products/cedar-amber-candle.svg', 'Cedar & Amber Candle in amber glass', 0, 1),
  ('55555555-5555-4555-8555-555555555502', '22222222-2222-4222-8222-222222222202', '/assets/products/fig-cassis-diffuser.svg', 'Fig & Cassis Reed Diffuser in frosted glass', 0, 1),
  ('55555555-5555-4555-8555-555555555503', '22222222-2222-4222-8222-222222222203', '/assets/products/hawthorn-hand-wash.svg', 'Hawthorn Hand Wash in an aluminium pump bottle', 0, 1),
  ('55555555-5555-4555-8555-555555555504', '22222222-2222-4222-8222-222222222204', '/assets/products/british-wool-throw.svg', 'British Wool Throw folded on a bench', 0, 1),
  ('55555555-5555-4555-8555-555555555505', '22222222-2222-4222-8222-222222222205', '/assets/products/pour-over-set.svg', 'Stoneware pour-over dripper and carafe', 0, 1),
  ('55555555-5555-4555-8555-555555555506', '22222222-2222-4222-8222-222222222206', '/assets/products/earl-grey-tin.svg', 'Earl Grey No. 7 tea tin', 0, 1),
  ('55555555-5555-4555-8555-555555555507', '22222222-2222-4222-8222-222222222207', '/assets/products/hand-cream-trio.svg', 'Three botanical hand cream tubes', 0, 1),
  ('55555555-5555-4555-8555-555555555508', '22222222-2222-4222-8222-222222222208', '/assets/products/oak-desk-tray.svg', 'Oak and leather desk tray', 0, 1),
  ('55555555-5555-4555-8555-555555555509', '22222222-2222-4222-8222-222222222209', '/assets/products/linen-cushion.svg', 'Washed linen cushion in ecru', 0, 1),
  ('55555555-5555-4555-8555-555555555510', '22222222-2222-4222-8222-222222222210', '/assets/products/rosemary-mint-soap.svg', 'Rosemary and mint soap bar', 0, 1)
ON CONFLICT (id) DO NOTHING;

-- Product ↔ category --------------------------------------------------------
INSERT INTO product_categories (product_id, category_id) VALUES
  ('22222222-2222-4222-8222-222222222201', '11111111-1111-4111-8111-111111111101'),
  ('22222222-2222-4222-8222-222222222202', '11111111-1111-4111-8111-111111111102'),
  ('22222222-2222-4222-8222-222222222203', '11111111-1111-4111-8111-111111111103'),
  ('22222222-2222-4222-8222-222222222204', '11111111-1111-4111-8111-111111111104'),
  ('22222222-2222-4222-8222-222222222205', '11111111-1111-4111-8111-111111111105'),
  ('22222222-2222-4222-8222-222222222206', '11111111-1111-4111-8111-111111111106'),
  ('22222222-2222-4222-8222-222222222207', '11111111-1111-4111-8111-111111111103'),
  ('22222222-2222-4222-8222-222222222208', '11111111-1111-4111-8111-111111111104'),
  ('22222222-2222-4222-8222-222222222209', '11111111-1111-4111-8111-111111111104'),
  ('22222222-2222-4222-8222-222222222210', '11111111-1111-4111-8111-111111111103')
ON CONFLICT DO NOTHING;

-- Variants ------------------------------------------------------------------
INSERT INTO product_variants (
  id, product_id, sku, name, options, price_minor, is_active, sort_order
) VALUES
  ('33333333-3333-4333-8333-333333333301', '22222222-2222-4222-8222-222222222201', 'HL-CAN-001-S', '180g', '{"size":"180g"}', 3800, 1, 0),
  ('33333333-3333-4333-8333-333333333302', '22222222-2222-4222-8222-222222222201', 'HL-CAN-001-L', '380g', '{"size":"380g"}', 5800, 1, 1),
  ('33333333-3333-4333-8333-333333333303', '22222222-2222-4222-8222-222222222206', 'HL-TEA-006-40', '40g tin', '{"size":"40g"}', 1800, 1, 0),
  ('33333333-3333-4333-8333-333333333304', '22222222-2222-4222-8222-222222222206', 'HL-TEA-006-100', '100g tin', '{"size":"100g"}', 3400, 1, 1)
ON CONFLICT (id) DO NOTHING;

-- Inventory -----------------------------------------------------------------
INSERT INTO inventory (
  id, product_id, variant_id, stock_on_hand, stock_reserved, low_stock_threshold, supplier_stock
) VALUES
  ('66666666-6666-4666-8666-666666666601', '22222222-2222-4222-8222-222222222201', '33333333-3333-4333-8333-333333333301', 24, 0, 5, NULL),
  ('66666666-6666-4666-8666-666666666602', '22222222-2222-4222-8222-222222222201', '33333333-3333-4333-8333-333333333302', 9, 0, 3, NULL),
  ('66666666-6666-4666-8666-666666666603', '22222222-2222-4222-8222-222222222202', NULL, 18, 0, 4, NULL),
  ('66666666-6666-4666-8666-666666666604', '22222222-2222-4222-8222-222222222203', NULL, 3, 0, 5, NULL),
  ('66666666-6666-4666-8666-666666666605', '22222222-2222-4222-8222-222222222204', NULL, 6, 0, 2, NULL),
  ('66666666-6666-4666-8666-666666666606', '22222222-2222-4222-8222-222222222205', NULL, 0, 0, 3, NULL),
  ('66666666-6666-4666-8666-666666666607', '22222222-2222-4222-8222-222222222206', '33333333-3333-4333-8333-333333333303', 40, 0, 8, NULL),
  ('66666666-6666-4666-8666-666666666608', '22222222-2222-4222-8222-222222222206', '33333333-3333-4333-8333-333333333304', 12, 0, 4, NULL),
  ('66666666-6666-4666-8666-666666666609', '22222222-2222-4222-8222-222222222207', NULL, 31, 0, 6, NULL),
  ('66666666-6666-4666-8666-666666666610', '22222222-2222-4222-8222-222222222208', NULL, 7, 0, 2, NULL),
  ('66666666-6666-4666-8666-666666666611', '22222222-2222-4222-8222-222222222209', NULL, 15, 0, 4, NULL),
  ('66666666-6666-4666-8666-666666666612', '22222222-2222-4222-8222-222222222210', NULL, 52, 0, 10, NULL)
ON CONFLICT (id) DO NOTHING;

-- Availability is always derived from inventory, never hand-seeded, so the
-- storefront cannot show "out of stock" for an item that has stock on hand.
UPDATE product_variants
SET availability = CASE
  WHEN (SELECT COALESCE(SUM(i.stock_on_hand - i.stock_reserved), 0)
        FROM inventory i WHERE i.variant_id = product_variants.id) <= 0
    THEN 'out_of_stock'
  WHEN (SELECT COALESCE(SUM(i.stock_on_hand - i.stock_reserved), 0)
        FROM inventory i WHERE i.variant_id = product_variants.id)
       <= (SELECT COALESCE(MAX(i.low_stock_threshold), 1)
           FROM inventory i WHERE i.variant_id = product_variants.id)
    THEN 'low_stock'
  ELSE 'in_stock'
END;

UPDATE products
SET availability = CASE
  WHEN (SELECT COALESCE(SUM(i.stock_on_hand - i.stock_reserved), 0)
        FROM inventory i WHERE i.product_id = products.id) <= 0
    THEN 'out_of_stock'
  WHEN (SELECT COALESCE(SUM(i.stock_on_hand - i.stock_reserved), 0)
        FROM inventory i WHERE i.product_id = products.id)
       <= (SELECT COALESCE(MAX(i.low_stock_threshold), 1)
           FROM inventory i WHERE i.product_id = products.id)
    THEN 'low_stock'
  ELSE 'in_stock'
END;

-- Opening stock movements ---------------------------------------------------
INSERT INTO inventory_movements (
  id, product_id, variant_id, delta_on_hand, reason, note, actor
)
SELECT
  '77777777-7777-4777-8777-' || substr('000000000000' || printf('%012d', rowid), -12),
  product_id, variant_id, stock_on_hand, 'import',
  'Opening stock recorded at launch seed.', 'seed'
FROM inventory
WHERE NOT EXISTS (
  SELECT 1 FROM inventory_movements m
  WHERE m.product_id = inventory.product_id
    AND COALESCE(m.variant_id, '') = COALESCE(inventory.variant_id, '')
);

/**
 * AW Dropship payload mapper.
 *
 * The JSON feed's exact row shape is not guaranteed across workspace
 * configurations, so extraction is deliberately tolerant. Anything that cannot
 * be identified by SKU is skipped rather than guessed.
 *
 * Prices: AW catalogue prices are retail figures in major units. A field named
 * *price_minor is treated as integer pence; generic price fields are parsed as
 * decimal pounds. This is documented in docs/aw-dropship.md.
 */

const LIST_KEYS = ['data', 'products', 'items', 'results', 'result', 'my_products', 'myProducts', 'records'];

export function extractRows(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;

  // The AW data feed returns { schema: [{ field_code }], data: [[...], ...] }
  // where each row is a positional array. Zip the two so the rest of the
  // mapper can work with named fields.
  if (Array.isArray(payload.schema) && Array.isArray(payload.data)) {
    const codes = payload.schema.map((field) => field?.field_code).filter(Boolean);
    if (codes.length) {
      return payload.data.map((row) => {
        if (!Array.isArray(row)) return row;
        const object = {};
        for (let index = 0; index < codes.length; index += 1) {
          object[codes[index]] = row[index] ?? null;
        }
        return object;
      });
    }
  }

  for (const key of LIST_KEYS) {
    if (Array.isArray(payload[key])) return payload[key];
  }

  // Some feeds nest the list one level deeper.
  for (const key of LIST_KEYS) {
    const value = payload[key];
    if (value && typeof value === 'object') {
      const nested = extractRows(value);
      if (nested.length) return nested;
    }
  }

  return [];
}

function first(object, keys) {
  for (const key of keys) {
    const value = object?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function toInteger(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.round(number));
}

export function parseMajorUnits(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value * 100));
  const cleaned = String(value).replace(/[^0-9.,-]/g, '').replace(/,/g, '');
  if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? Math.max(0, Math.round(number * 100)) : null;
}

const IMAGE_VARIANT_KEYS = [
  'webp_2x',
  'png_2x',
  'original_2x',
  'avif_2x',
  'webp',
  'png',
  'original',
  'avif',
  'jpg',
  'jpeg'
];

/**
 * AW exposes one image as an object of size/format variants, or as a
 * comma-separated string of links. Return absolute URLs in preference order.
 */
function collectImageUrls(value) {
  if (!value) return [];
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => /^https?:\/\//i.test(part));
  }
  if (Array.isArray(value)) return value.flatMap((entry) => collectImageUrls(entry));
  if (typeof value === 'object') {
    for (const key of IMAGE_VARIANT_KEYS) {
      if (typeof value[key] === 'string' && value[key].trim()) return [value[key].trim()];
    }
    for (const entry of Object.values(value)) {
      if (typeof entry === 'string' && /^https?:\/\//i.test(entry)) return [entry];
    }
  }
  return [];
}

function normaliseAvailability(value, stock) {
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim().toLowerCase();
    // AW exposes stock as a level: Normal, Low, VeryLow, OutofStock,
    // Discontinuing or Discontinued (see the AW CSV/API field list).
    if (/(out\s*of\s*stock|outofstock|unavailable|sold\s*out|discontinu|not\s*for\s*sale|^no$|^0$)/.test(text)) {
      return 'out_of_stock';
    }
    if (/(pre[\s-]?order|back[\s-]?order)/.test(text)) return 'preorder';
    if (/(very\s*low|low|few)/.test(text)) return 'low_stock';
    if (/(in\s*stock|instock|available|normal|active|^yes$)/.test(text)) return 'in_stock';
  }
  if (typeof stock === 'number') return stock > 0 ? 'in_stock' : 'out_of_stock';
  return null;
}

function unitsPerOuter(row) {
  const value = Number(first(row, ['units_per_outer', 'unitsPerOuter']));
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * AW prices the "outer" (the pack you order) in product_price and the single
 * unit in product_unit_price. The store sells units, so prefer the unit price
 * and derive it from the outer price when only that is present.
 */
function parseUnitPriceMinor(row) {
  const explicitMinor = first(row, [
    'price_minor',
    'priceMinor',
    'trade_price_minor',
    'tradePriceMinor',
    'cost_minor'
  ]);
  if (explicitMinor !== undefined) return toInteger(explicitMinor);

  const unit = first(row, [
    'product_unit_price',
    'productUnitPrice',
    'unit_price',
    'unitPrice',
    'trade_price',
    'tradePrice',
    'price',
    'cost',
    'wholesale_price',
    'wholesalePrice'
  ]);
  if (unit !== undefined) return parseMajorUnits(unit);

  const outer = first(row, ['product_price', 'productPrice']);
  if (outer !== undefined) {
    const minor = parseMajorUnits(outer);
    return minor === null ? null : Math.max(0, Math.round(minor / unitsPerOuter(row)));
  }
  return null;
}

function parseUnitRrpMinor(row) {
  const explicitMinor = first(row, ['rrp_minor', 'rrpMinor', 'retail_price_minor', 'retailPriceMinor']);
  if (explicitMinor !== undefined) return toInteger(explicitMinor);

  const unit = first(row, [
    'product_unit_rrp',
    'productUnitRrp',
    'unit_rrp',
    'unitRrp',
    'rrp',
    'retail_price',
    'retailPrice',
    'recommended_retail_price'
  ]);
  if (unit !== undefined) return parseMajorUnits(unit);

  const outer = first(row, ['product_rrp', 'productRrp']);
  if (outer !== undefined) {
    const minor = parseMajorUnits(outer);
    return minor === null ? null : Math.max(0, Math.round(minor / unitsPerOuter(row)));
  }
  return null;
}

export function normaliseProductRow(row) {
  if (!row || typeof row !== 'object') return null;

  const sku = String(
    first(row, ['supplier_sku', 'supplierSku', 'sku', 'SKU', 'product_code', 'productCode', 'code']) ?? ''
  ).trim();
  if (!sku) return null;

  const name = String(
    first(row, [
      'name',
      'title',
      'product_name',
      'productName',
      // AW's Unit Name is the product name.
      'product_unit_name',
      'productUnitName',
      'family',
      'description'
    ]) ?? sku
  ).trim();
  const stock = toInteger(
    first(row, [
      'stock',
      'stock_level',
      'stockLevel',
      'stock_quantity',
      'stockQuantity',
      'product_stock',
      'productStock',
      'quantity_left',
      'quantityLeft',
      'quantity',
      'qty',
      'available',
      'available_quantity',
      'availableQuantity'
    ])
  );
  const availabilityText = first(row, [
    'availability',
    'stock_status',
    'stockStatus',
    // Prefer the live stock level over the product lifecycle status.
    'product_stock',
    'productStock',
    'product_status',
    'productStatus',
    'status',
    'in_stock',
    'inStock'
  ]);

  return {
    supplierSku: sku,
    supplierProductId: first(row, ['supplier_product_id', 'supplierProductId', 'product_id', 'productId', 'id'])
      ? String(first(row, ['supplier_product_id', 'supplierProductId', 'product_id', 'productId', 'id']))
      : null,
    name: name.slice(0, 300),
    priceMinor: parseUnitPriceMinor(row),
    rrpMinor: parseUnitRrpMinor(row),
    stock,
    availability: normaliseAvailability(availabilityText, stock),
    images: collectImageUrls(first(row, ['images', 'image', 'image_url', 'imageUrl', 'image_urls'])),
    raw: row
  };
}

export function normaliseFeed(payload) {
  const rows = extractRows(payload);
  const products = [];
  const seen = new Set();

  for (const row of rows) {
    const normalised = normaliseProductRow(row);
    if (!normalised) continue;
    const key = normalised.supplierSku.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    products.push(normalised);
  }

  return products;
}

/** Maps AW order status text onto our supplier_order_status enum. */
export function mapOrderStatus(value) {
  const text = String(value || '').trim().toLowerCase();
  if (text.includes('dispatch')) return 'dispatched';
  if (text.includes('delivered')) return 'delivered';
  if (text.includes('cancel')) return 'cancelled';
  if (text.includes('fail') || text.includes('error')) return 'failed';
  if (text.includes('pack') || text.includes('pick') || text.includes('warehouse') || text.includes('final'))
    return 'processing';
  if (text.includes('submit')) return 'submitted';
  return 'pending';
}

export function extractTracking(payload) {
  const row = payload?.order ?? payload?.data ?? payload ?? {};
  const number = first(row, ['tracking_number', 'trackingNumber', 'tracking_no', 'trackingNo', 'consignment_number']);
  const carrier = first(row, ['carrier', 'courier', 'shipping_carrier', 'shippingCarrier']);
  const url = first(row, ['tracking_url', 'trackingUrl', 'tracking_link', 'trackingLink']);
  return {
    number: number ? String(number) : null,
    carrier: carrier ? String(carrier) : null,
    url: url ? String(url) : null
  };
}

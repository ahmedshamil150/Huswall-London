import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractRows,
  normaliseFeed,
  parseMajorUnits,
  normaliseProductRow,
  mapOrderStatus,
  extractTracking
} from '../integrations/suppliers/aw-dropship/mapper.js';

test('feed rows are found under common wrapper keys', () => {
  assert.deepEqual(extractRows([{ sku: 'A' }]), [{ sku: 'A' }]);
  assert.deepEqual(extractRows({ data: [{ sku: 'A' }] }), [{ sku: 'A' }]);
  assert.deepEqual(extractRows({ result: { products: [{ sku: 'A' }] } }), [{ sku: 'A' }]);
  assert.deepEqual(extractRows({ nothing: true }), []);
});

test('major-unit prices convert to integer pence', () => {
  assert.equal(parseMajorUnits('12.34'), 1234);
  assert.equal(parseMajorUnits('£1,299.00'), 129900);
  assert.equal(parseMajorUnits(12), 1200);
  assert.equal(parseMajorUnits('n/a'), null);
});

test('product rows normalise and skip rows without a SKU', () => {
  const row = normaliseProductRow({
    sku: ' AW-100 ',
    name: 'Cedar Candle',
    price: '24.00',
    rrp: '30.00',
    stock: '7',
    status: 'In stock'
  });
  assert.equal(row.supplierSku, 'AW-100');
  assert.equal(row.name, 'Cedar Candle');
  assert.equal(row.priceMinor, 2400);
  assert.equal(row.rrpMinor, 3000);
  assert.equal(row.stock, 7);
  assert.equal(row.availability, 'in_stock');
  assert.equal(normaliseProductRow({ name: 'No SKU' }), null);
});

test('explicit minor-unit fields take priority and duplicate SKUs collapse', () => {
  const products = normaliseFeed({
    products: [
      { sku: 'A', name: 'One', price_minor: 999, price: '99.99' },
      { sku: 'a', name: 'Duplicate' },
      { sku: 'B', name: 'Two', availability: 'out of stock', stock: 0 }
    ]
  });
  assert.equal(products.length, 2);
  assert.equal(products[0].priceMinor, 999);
  assert.equal(products[1].availability, 'out_of_stock');
});

test('schema plus positional data rows are zipped into named fields', () => {
  const rows = extractRows({
    schema: [
      { field_code: 'product_code' },
      { field_code: 'product_unit_name' },
      { field_code: 'product_stock' }
    ],
    data: [['AATOM-11', 'Milan Atomiser', 172]]
  });
  assert.deepEqual(rows, [
    { product_code: 'AATOM-11', product_unit_name: 'Milan Atomiser', product_stock: 172 }
  ]);
});

test('paginated product quantity_left drives stock', () => {
  const row = normaliseProductRow({
    code: 'AATOM-11',
    name: 'Milan Atomiser',
    price: '6.20',
    quantity_left: 172,
    product_status: 'for-sale'
  });
  assert.equal(row.supplierSku, 'AATOM-11');
  assert.equal(row.stock, 172);
  assert.equal(row.availability, 'in_stock');
});

test('AW feed field codes map name, unit price, RRP and stock level', () => {
  const row = normaliseProductRow({
    product_code: 'AW-200',
    product_unit_name: 'Lavender Pillow Mist',
    product_status: 'Active',
    product_stock: 'Low',
    product_price: '24.00',
    units_per_outer: '6',
    product_unit_price: '4.00',
    product_unit_rrp: '9.99'
  });
  assert.equal(row.supplierSku, 'AW-200');
  assert.equal(row.name, 'Lavender Pillow Mist');
  assert.equal(row.priceMinor, 400);
  assert.equal(row.rrpMinor, 999);
  assert.equal(row.stock, null);
  assert.equal(row.availability, 'low_stock');
});

test('outer price is divided by units per outer when unit price is absent', () => {
  const row = normaliseProductRow({
    product_code: 'AW-201',
    product_unit_name: 'Cedar Diffuser',
    product_price: '24.00',
    units_per_outer: '6',
    product_stock: 'Normal'
  });
  assert.equal(row.priceMinor, 400);
  assert.equal(row.availability, 'in_stock');
});

test('AW stock levels map to storefront availability', () => {
  assert.equal(normaliseProductRow({ product_code: 'A', product_stock: 'Normal' }).availability, 'in_stock');
  assert.equal(normaliseProductRow({ product_code: 'B', product_stock: 'VeryLow' }).availability, 'low_stock');
  assert.equal(normaliseProductRow({ product_code: 'C', product_stock: 'OutofStock' }).availability, 'out_of_stock');
  assert.equal(
    normaliseProductRow({ product_code: 'D', product_status: 'Discontinued' }).availability,
    'out_of_stock'
  );
});

test('supplier image variants resolve to one absolute URL', () => {
  const row = normaliseProductRow({
    product_code: 'AW-300',
    product_unit_name: 'Image Test',
    images: {
      png: 'https://media.aiku.io/example.png',
      webp_2x: 'https://media.aiku.io/example-2x.webp'
    }
  });
  assert.deepEqual(row.images, ['https://media.aiku.io/example-2x.webp']);
});

test('comma separated image links are split and trimmed', () => {
  const row = normaliseProductRow({
    product_code: 'AW-301',
    image_url: 'https://media.aiku.io/one.jpg, https://media.aiku.io/two.jpg'
  });
  assert.deepEqual(row.images, ['https://media.aiku.io/one.jpg', 'https://media.aiku.io/two.jpg']);
});

test('order statuses map onto the supplier enum', () => {
  assert.equal(mapOrderStatus('Dispatched'), 'dispatched');
  assert.equal(mapOrderStatus('delivered'), 'delivered');
  assert.equal(mapOrderStatus('Cancelled by supplier'), 'cancelled');
  assert.equal(mapOrderStatus('Picking in warehouse'), 'processing');
  assert.equal(mapOrderStatus('Submitted'), 'submitted');
  assert.equal(mapOrderStatus('something else'), 'pending');
});

test('tracking details are extracted from nested payloads', () => {
  const tracking = extractTracking({
    data: { tracking_number: 'TRACK123', courier: 'Royal Mail', tracking_url: 'https://track.example/123' }
  });
  assert.deepEqual(tracking, {
    number: 'TRACK123',
    carrier: 'Royal Mail',
    url: 'https://track.example/123'
  });
});

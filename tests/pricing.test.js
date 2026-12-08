import test from 'node:test';
import assert from 'node:assert/strict';
import { canReprice, computeRetailPrice, normalisePricingRule } from '../shared/js/pricing.js';

test('markup percentage is applied to supplier cost', () => {
  assert.equal(computeRetailPrice(1000, { pricing_mode: 'markup_percent', pricing_value: 2500 }), 1250);
});

test('target margin percentage divides by the remaining share', () => {
  assert.equal(computeRetailPrice(1000, { pricing_mode: 'margin_percent', pricing_value: 5000 }), 2000);
  assert.equal(computeRetailPrice(1500, { pricing_mode: 'margin_percent', pricing_value: 4000 }), 2500);
});

test('fixed markup adds pence to cost', () => {
  assert.equal(computeRetailPrice(1000, { pricing_mode: 'fixed_markup', pricing_value: 350 }), 1350);
});

test('minimum margin is a floor, not an addition', () => {
  const rule = { pricing_mode: 'markup_percent', pricing_value: 1000, min_margin_minor: 500 };
  assert.equal(computeRetailPrice(1000, rule), 1500);
});

test('rounding rounds up to the nearest step', () => {
  const rule = { pricing_mode: 'markup_percent', pricing_value: 2500, round_to_minor: 100 };
  assert.equal(computeRetailPrice(1001, rule), 1300);
});

test('margin percent is capped so the division cannot explode', () => {
  assert.equal(computeRetailPrice(1000, { pricing_mode: 'margin_percent', pricing_value: 10000 }), 20000);
});

test('missing or invalid cost yields null instead of inventing a price', () => {
  assert.equal(computeRetailPrice(null, {}), null);
  assert.equal(computeRetailPrice('not-a-number', {}), null);
  assert.equal(computeRetailPrice(-5, {}), null);
});

test('RRP mode uses the supplier retail price and falls back to cost', () => {
  assert.equal(computeRetailPrice(1000, { pricing_mode: 'rrp' }, 2499), 2499);
  assert.equal(computeRetailPrice(1000, { pricing_mode: 'rrp' }, null), 1000);
});

test('rules normalise to safe integer values', () => {
  assert.deepEqual(normalisePricingRule({ pricing_mode: 'nonsense', pricing_value: -3 }), {
    pricing_mode: 'rrp',
    pricing_value: 0,
    min_margin_minor: 0,
    round_to_minor: 0
  });
});

test('reprice only when the current price is still the one the sync wrote', () => {
  assert.equal(canReprice(1500, 1500), true);
  assert.equal(canReprice(1500, 1200), false);
  assert.equal(canReprice(1500, null, { isDraft: true }), true);
  assert.equal(canReprice(1500, null, { isDraft: false }), false);
});

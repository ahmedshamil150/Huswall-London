/**
 * Supplier pricing rules.
 *
 * Prices are integer minor units (pence). Rules are stored per supplier account
 * and are applied by the catalogue sync, never by the storefront request path.
 */

export const PRICING_MODES = ['rrp', 'markup_percent', 'margin_percent', 'fixed_markup'];

export function normalisePricingRule(input = {}) {
  const mode = PRICING_MODES.includes(input.pricing_mode) ? input.pricing_mode : 'rrp';
  const value = Math.max(0, Math.round(Number(input.pricing_value ?? 0)));
  const minMargin = Math.max(0, Math.round(Number(input.min_margin_minor ?? 0)));
  const roundTo = Math.max(0, Math.round(Number(input.round_to_minor ?? 0)));
  return {
    pricing_mode: mode,
    pricing_value: value,
    min_margin_minor: minMargin,
    round_to_minor: roundTo
  };
}

/**
 * Compute a retail price from the supplier's cost.
 *
 * A null cost means the supplier did not publish a price, so the caller must
 * keep whatever price the product already has rather than inventing one.
 */
export function computeRetailPrice(costMinor, rule = {}, rrpMinor = null) {
  if (costMinor === null || costMinor === undefined || costMinor === '') return null;
  const cost = Number(costMinor);
  if (!Number.isFinite(cost) || cost < 0) return null;

  const { pricing_mode: mode, pricing_value: value, min_margin_minor: minMargin, round_to_minor: roundTo } =
    normalisePricingRule(rule);

  // The safest default: trust the supplier's published retail price, and only
  // fall back to cost when the supplier does not publish one.
  if (mode === 'rrp') {
    const rrp = Number(rrpMinor);
    return Number.isFinite(rrp) && rrp > 0 ? Math.round(rrp) : Math.round(cost);
  }

  let price;
  if (mode === 'fixed_markup') {
    price = cost + value;
  } else if (mode === 'margin_percent') {
    // Cap at 95% so the division can never blow up to infinity.
    const margin = Math.min(0.95, value / 10000);
    price = cost / (1 - margin);
  } else {
    price = cost * (1 + value / 10000);
  }

  price = Math.max(price, cost + minMargin);

  if (roundTo > 0) price = Math.ceil(price / roundTo) * roundTo;

  return Math.round(price);
}

/**
 * Decide whether the sync may overwrite a product's current retail price.
 *
 * `lastApplied` is the price the sync wrote previously (supplier_products.
 * retail_price_minor). When it matches the product's current price, the admin
 * has not edited it and the sync may reprice. Anything else is left alone.
 */
export function canReprice(currentPriceMinor, lastAppliedMinor, { isDraft = false } = {}) {
  const current = Number(currentPriceMinor);
  if (!Number.isFinite(current)) return false;
  if (lastAppliedMinor === null || lastAppliedMinor === undefined) {
    // Legacy rows predate price tracking: only untouched drafts are adopted.
    return Boolean(isDraft);
  }
  return Number(lastAppliedMinor) === current;
}

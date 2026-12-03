/**
 * Public store settings, loaded from the Worker API and cached for the page
 * lifetime. Only rows marked is_public in D1 are returned.
 */

const DEFAULTS = {
  'store.name': 'Hasswell London',
  'store.tagline': 'Considered objects for the modern British home.',
  'store.email': 'hello@hasswelllondon.co.uk',
  'store.phone': '',
  'store.address': 'London, United Kingdom',
  'store.currency': 'GBP',
  'store.announcement': '',
  'shipping.flat_rate_minor': 0,
  'shipping.free_threshold_minor': 0,
  'shipping.estimate': '',
  'shipping.regions': ['GB'],
  'shipping.returns_window_days': 30,
  'legal.company_number': '',
  'legal.vat_number': ''
};

let cache = null;
let pending = null;

export async function getSettings() {
  if (cache) return cache;
  if (pending) return pending;

  pending = (async () => {
    let payload = null;
    try {
      const response = await fetch('/api/store/settings', { headers: { accept: 'application/json' } });
      if (response.ok) payload = await response.json();
    } catch {
      payload = null;
    }

    const merged = { ...DEFAULTS };
    for (const [key, value] of Object.entries(payload?.settings ?? {})) merged[key] = value;
    cache = merged;
    return merged;
  })().finally(() => {
    pending = null;
  });

  return pending;
}

export function clearSettingsCache() {
  cache = null;
}

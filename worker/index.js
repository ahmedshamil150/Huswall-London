/**
 * Hasswell London — Cloudflare Worker API
 *
 * Replaces the previous Vercel/Supabase backend with:
 *   • D1  (env.DB)    — catalogue, orders, settings, admin accounts
 *   • R2  (env.MEDIA) — product imagery served from /media/*
 *
 * The static storefront is served from ./dist by the Workers assets binding.
 * Only /api/* and /media/* are routed here (see wrangler.jsonc).
 */

import { extractRows, normaliseFeed } from '../integrations/suppliers/aw-dropship/mapper.js';

const SESSION_COOKIE = 'hl_admin';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const PBKDF2_ITERATIONS = 100000;
const MAX_JSON_BYTES = 512 * 1024;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

class ApiError extends Error {
  constructor(message, status = 400, code = 'REQUEST_FAILED', details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/* =========================================================================
   Small helpers
   ========================================================================= */

const encoder = new TextEncoder();

function nowIso() {
  return new Date().toISOString();
}

function randomId() {
  return crypto.randomUUID();
}

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers
    }
  });
}

function ok(data = {}, status = 200, headers = {}) {
  return jsonResponse({ ok: true, ...data }, status, headers);
}

function fail(error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  const body = {
    ok: false,
    error: {
      code: error?.code || (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED'),
      message:
        status >= 500 && !error?.expose
          ? 'Something went wrong on our side. Please try again shortly.'
          : error?.message || 'Request failed.'
    }
  };
  if (error?.details) body.error.details = error.details;
  return jsonResponse(body, status);
}

function assert(condition, message, status = 400, code = 'INVALID_REQUEST', details) {
  if (!condition) throw new ApiError(message, status, code, details);
}

function cleanText(value, max = 500) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(value, max = 10000) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\r\n/g, '\n').trim().slice(0, max);
}

function asInt(value, { min = -Infinity, max = Infinity, fallback = null } = {}) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number)) return fallback;
  if (number < min || number > max) return fallback;
  return number;
}

function asBool(value) {
  if (value === true || value === 1 || value === '1' || value === 'true' || value === 'on') return 1;
  return 0;
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function parseJson(text, fallback = null) {
  if (text === null || text === undefined || text === '') return fallback;
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function isEmail(value) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value || ''));
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function base64UrlEncode(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function timingSafeEqual(a, b) {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

function parseCookies(request) {
  const header = request.headers.get('cookie') || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) cookies[key] = decodeURIComponent(value);
  }
  return cookies;
}

async function readJson(request) {
  const contentType = request.headers.get('content-type') || '';
  assert(contentType.includes('application/json'), 'Send JSON with a content-type of application/json.', 415, 'UNSUPPORTED_MEDIA_TYPE');
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_JSON_BYTES) throw new ApiError('That request is too large.', 413, 'PAYLOAD_TOO_LARGE');
  try {
    return await request.json();
  } catch {
    throw new ApiError('The request body was not valid JSON.', 400, 'INVALID_JSON');
  }
}

/* =========================================================================
   Password hashing and sessions
   ========================================================================= */

async function hashPassword(password, saltHex, iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBytes(saltHex), iterations, hash: 'SHA-256' },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return base64UrlEncode(new Uint8Array(signature));
}

async function createSession(admin, env) {
  const secret = env.SESSION_SECRET;
  if (!secret) {
    const error = new ApiError('The server is missing SESSION_SECRET.', 500, 'CONFIGURATION_ERROR');
    error.expose = true;
    throw error;
  }
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: admin.id,
      email: admin.email,
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS
    })
  );
  return `${payload}.${await hmac(payload, secret)}`;
}

async function verifySession(token, env) {
  if (!token || !env.SESSION_SECRET) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = await hmac(payload, env.SESSION_SECRET);
  if (!timingSafeEqual(signature, expected)) return null;
  let data;
  try {
    data = JSON.parse(base64UrlDecode(payload));
  } catch {
    return null;
  }
  if (!data?.sub || !data?.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
  return data;
}

function sessionCookie(token, maxAge = SESSION_TTL_SECONDS) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

async function currentAdmin(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  const session = await verifySession(token, env);
  if (!session) return null;
  const admin = await env.DB.prepare(
    'SELECT id, email, full_name, role, is_active FROM admin_users WHERE id = ?'
  )
    .bind(session.sub)
    .first();
  if (!admin || !admin.is_active) return null;
  return admin;
}

async function requireAdmin(request, env) {
  const admin = await currentAdmin(request, env);
  if (!admin) throw new ApiError('Sign in to continue.', 401, 'UNAUTHORISED');
  return admin;
}

function assertSameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) {
    throw new ApiError('Cross-origin requests are not allowed.', 403, 'FORBIDDEN');
  }
}

/* =========================================================================
   Settings specification (mirrors the previous server/admin.js)
   ========================================================================= */

const SETTINGS_SPEC = {
  'store.name': { type: 'string', max: 120, public: true },
  'store.tagline': { type: 'string', max: 200, public: true },
  'store.email': { type: 'email', max: 254, public: true },
  'store.phone': { type: 'string', max: 40, public: true },
  'store.address': { type: 'string', max: 300, public: true },
  'store.currency': { type: 'currency', public: true },
  'store.announcement': { type: 'string', max: 200, public: true },
  'store.social.instagram': { type: 'string', max: 300, public: true },
  'shipping.flat_rate_minor': { type: 'int', min: 0, max: 100000, public: true },
  'shipping.free_threshold_minor': { type: 'int', min: 0, max: 1000000, public: true },
  'shipping.estimate': { type: 'string', max: 200, public: true },
  'shipping.regions': { type: 'regions', public: true },
  'shipping.returns_window_days': { type: 'int', min: 0, max: 365, public: true },
  'legal.company_number': { type: 'string', max: 40, public: true },
  'legal.vat_number': { type: 'string', max: 40, public: true },
  'payments.manual_enabled': { type: 'bool', public: false },
  'payments.bank_name': { type: 'string', max: 120, public: false },
  'payments.account_name': { type: 'string', max: 120, public: false },
  'payments.sort_code': { type: 'string', max: 20, public: false },
  'payments.account_number': { type: 'string', max: 34, public: false },
  'payments.instructions': { type: 'string', max: 600, public: false }
};

/**
 * Bank-transfer checkout is only offered when the owner has entered real
 * account details in Settings. Nothing is invented on their behalf.
 */
function manualPaymentDetails(settings) {
  if (settings['payments.manual_enabled'] === false) return null;
  const accountName = cleanText(settings['payments.account_name'], 120);
  const sortCode = cleanText(settings['payments.sort_code'], 20);
  const accountNumber = cleanText(settings['payments.account_number'], 34);
  if (!accountName || !sortCode || !accountNumber) return null;

  const lines = [
    `Bank: ${cleanText(settings['payments.bank_name'], 120) || 'See account details below'}`,
    `Account name: ${accountName}`,
    `Sort code: ${sortCode}`,
    `Account number: ${accountNumber}`
  ];
  const extra = cleanMultiline(settings['payments.instructions'], 600);
  if (extra) lines.push('', extra);
  return lines.join('\n');
}

function paymentProviderFor(settings) {
  return manualPaymentDetails(settings) ? 'manual' : null;
}

function validateSettingsInput(body) {
  const raw = body?.settings;
  assert(raw && typeof raw === 'object' && !Array.isArray(raw), 'Settings payload is invalid.', 400, 'INVALID_SETTINGS');
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const spec = SETTINGS_SPEC[key];
    if (!spec) continue;
    if (spec.type === 'string') {
      out[key] = cleanText(value, spec.max);
    } else if (spec.type === 'email') {
      const email = cleanText(value, spec.max).toLowerCase();
      if (email && !isEmail(email)) {
        throw new ApiError('Enter a valid store email address.', 400, 'INVALID_SETTINGS', { field: key });
      }
      out[key] = email;
    } else if (spec.type === 'currency') {
      const currency = cleanText(value, 10).toUpperCase();
      assert(/^[A-Z]{3}$/.test(currency), 'Currency must be a 3-letter code.', 400, 'INVALID_SETTINGS', { field: key });
      out[key] = currency;
    } else if (spec.type === 'int') {
      const number = asInt(value, { min: spec.min, max: spec.max, fallback: null });
      assert(number !== null, `Enter a valid number for ${key}.`, 400, 'INVALID_SETTINGS', { field: key });
      out[key] = number;
    } else if (spec.type === 'bool') {
      out[key] = Boolean(asBool(value));
    } else if (spec.type === 'regions') {
      assert(Array.isArray(value), 'Delivery regions must be a list.', 400, 'INVALID_SETTINGS', { field: key });
      const regions = [...new Set(value.map((code) => String(code).trim().toUpperCase()))].filter((code) =>
        /^[A-Z]{2}$/.test(code)
      );
      assert(regions.length, 'Choose at least one delivery region.', 400, 'INVALID_SETTINGS', { field: key });
      out[key] = regions;
    }
  }
  assert(Object.keys(out).length, 'No valid settings were provided.', 400, 'INVALID_SETTINGS');
  return out;
}

async function loadSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value, is_public FROM store_settings').all();
  const map = {};
  for (const row of results) map[row.key] = parseJson(row.value, row.value);
  return map;
}

async function loadPublicSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM store_settings WHERE is_public = 1').all();
  const map = {};
  for (const row of results) map[row.key] = parseJson(row.value, row.value);
  return map;
}

/* =========================================================================
   Product validation and persistence
   ========================================================================= */

function optionalInt(value, { min = 0, max = 100000000, field = 'value' } = {}) {
  if (value === null || value === undefined || value === '') return null;
  const number = asInt(value, { min, max, fallback: null });
  assert(number !== null, `Enter a valid value for ${field}.`, 400, 'INVALID_FIELD', { field });
  return number;
}

function imageUrl(value) {
  const url = cleanText(value, 800);
  if (!url) return null;
  if (url.startsWith('/')) return url;
  try {
    const parsed = new URL(url);
    return ['https:', 'http:'].includes(parsed.protocol) ? url : null;
  } catch {
    return null;
  }
}

function validateImages(raw, { max = 12 } = {}) {
  if (raw === undefined) return undefined;
  assert(Array.isArray(raw), 'Images must be a list.', 400, 'INVALID_IMAGES');
  assert(raw.length <= max, `Use at most ${max} images.`, 400, 'INVALID_IMAGES');
  const images = raw
    .map((image, index) => {
      const url = imageUrl(image?.url);
      if (!url) return null;
      return {
        url,
        alt: cleanText(image?.alt, 250) || null,
        sort_order: asInt(image?.sort_order, { min: 0, max: 999, fallback: index }) ?? index,
        is_primary: asBool(image?.is_primary)
      };
    })
    .filter(Boolean);
  if (images.length && !images.some((image) => image.is_primary)) images[0].is_primary = 1;
  let primarySeen = false;
  for (const image of images) {
    if (image.is_primary && primarySeen) image.is_primary = 0;
    if (image.is_primary) primarySeen = true;
  }
  return images;
}

function validateCategoryIds(raw) {
  if (raw === undefined) return undefined;
  assert(Array.isArray(raw), 'Categories must be a list.', 400, 'INVALID_CATEGORIES');
  return [...new Set(raw.map((id) => String(id)))];
}

function validateVariants(raw) {
  if (raw === undefined) return undefined;
  assert(Array.isArray(raw), 'Options must be a list.', 400, 'INVALID_VARIANTS');
  assert(raw.length <= 50, 'Too many product options.', 400, 'INVALID_VARIANTS');
  return raw.map((variant, index) => {
    const sku = cleanText(variant?.sku, 80);
    const name = cleanText(variant?.name, 120);
    const price = optionalInt(variant?.price_minor, { field: 'option price' });
    assert(sku, 'Each option needs a SKU.', 400, 'INVALID_VARIANTS');
    assert(name, 'Each option needs a name.', 400, 'INVALID_VARIANTS');
    assert(price !== null, 'Each option needs a price.', 400, 'INVALID_VARIANTS');
    return {
      id: variant?.id || null,
      sku,
      name,
      price_minor: price,
      compare_at_price_minor: optionalInt(variant?.compare_at_price_minor, { field: 'compare-at price' }),
      options: variant?.options && typeof variant.options === 'object' && !Array.isArray(variant.options) ? variant.options : {},
      is_active: variant?.is_active === undefined ? 1 : asBool(variant.is_active),
      sort_order: asInt(variant?.sort_order, { min: 0, max: 999, fallback: index }) ?? index
    };
  });
}

function validateProductInput(body, { partial = false } = {}) {
  assert(body && typeof body === 'object', 'Product details were not provided.', 400, 'INVALID_REQUEST');
  const out = {};
  const assignString = (key, value, { max, field = key, required = false } = {}) => {
    if (value === undefined && partial) return;
    const text = cleanText(value, max);
    assert(!required || text, `Enter a value for ${field}.`, 400, 'INVALID_FIELD', { field: key });
    out[key] = text || null;
  };

  if (!partial || body.name !== undefined) assignString('name', body.name, { max: 200, field: 'name', required: true });
  if (!partial || body.sku !== undefined) assignString('sku', body.sku, { max: 80, field: 'SKU', required: true });
  if (body.slug !== undefined) out.slug = slugify(body.slug || body.name);
  if (body.brand !== undefined) out.brand = cleanText(body.brand, 120) || 'Hasswell London';
  if (body.short_description !== undefined) out.short_description = cleanText(body.short_description, 400) || null;
  if (body.description !== undefined) out.description = cleanMultiline(body.description, 12000) || null;

  if (!partial || body.price_minor !== undefined) {
    const price = optionalInt(body.price_minor, { field: 'price' });
    assert(price !== null, 'Enter a price.', 400, 'INVALID_FIELD', { field: 'price_minor' });
    out.price_minor = price;
  }
  if (body.compare_at_price_minor !== undefined) {
    out.compare_at_price_minor = optionalInt(body.compare_at_price_minor, { field: 'compare-at price' });
    if (out.compare_at_price_minor !== null && out.price_minor !== undefined && out.compare_at_price_minor < out.price_minor) {
      throw new ApiError('Compare-at price cannot be lower than the price.', 400, 'INVALID_FIELD', { field: 'compare_at_price_minor' });
    }
  }
  if (body.status !== undefined) {
    assert(['draft', 'active', 'archived'].includes(body.status), 'Choose a valid product status.', 400, 'INVALID_FIELD', { field: 'status' });
    out.status = body.status;
  }
  for (const key of ['is_featured', 'is_best_seller', 'is_new_arrival']) {
    if (body[key] !== undefined) out[key] = asBool(body[key]);
  }
  if (body.weight_grams !== undefined) {
    out.weight_grams = optionalInt(body.weight_grams, { min: 0, max: 100000, field: 'weight' });
  }
  if (body.meta_title !== undefined) out.meta_title = cleanText(body.meta_title, 160) || null;
  if (body.meta_description !== undefined) out.meta_description = cleanText(body.meta_description, 320) || null;

  return {
    product: out,
    images: validateImages(body.images),
    categoryIds: validateCategoryIds(body.category_ids),
    variants: validateVariants(body.variants)
  };
}

function availabilityFor(available, threshold) {
  if (available <= 0) return 'out_of_stock';
  if (available <= Math.max(1, threshold || 0)) return 'low_stock';
  return 'in_stock';
}

async function ensureInventoryRow(env, productId, variantId) {
  const existing = await env.DB.prepare(
    "SELECT id FROM inventory WHERE product_id = ? AND COALESCE(variant_id, '') = ?"
  )
    .bind(productId, variantId || '')
    .first();
  if (existing) return;
  await env.DB.prepare('INSERT OR IGNORE INTO inventory (id, product_id, variant_id) VALUES (?, ?, ?)')
    .bind(randomId(), productId, variantId || null)
    .run();
}

async function refreshAvailability(env, productId) {
  const { results } = await env.DB.prepare(
    'SELECT variant_id, stock_on_hand - stock_reserved AS available, low_stock_threshold FROM inventory WHERE product_id = ?'
  )
    .bind(productId)
    .all();
  let total = 0;
  let threshold = 0;
  for (const row of results) {
    total += row.available;
    threshold = Math.max(threshold, row.low_stock_threshold || 0);
    if (row.variant_id) {
      await env.DB.prepare('UPDATE product_variants SET availability = ? WHERE id = ?')
        .bind(availabilityFor(row.available, row.low_stock_threshold), row.variant_id)
        .run();
    }
  }
  await env.DB.prepare('UPDATE products SET availability = ? WHERE id = ?')
    .bind(availabilityFor(total, threshold), productId)
    .run();
}

async function replaceImages(env, productId, images) {
  if (images === undefined) return;
  await env.DB.prepare('DELETE FROM product_images WHERE product_id = ?').bind(productId).run();
  for (const image of images) {
    await env.DB.prepare(
      'INSERT INTO product_images (id, product_id, url, alt, sort_order, is_primary) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(randomId(), productId, image.url, image.alt, image.sort_order, image.is_primary)
      .run();
  }
}

async function replaceCategories(env, productId, categoryIds) {
  if (categoryIds === undefined) return;
  await env.DB.prepare('DELETE FROM product_categories WHERE product_id = ?').bind(productId).run();
  for (const categoryId of categoryIds) {
    await env.DB.prepare('INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)')
      .bind(productId, categoryId)
      .run();
  }
}

async function syncVariants(env, productId, variants) {
  if (variants === undefined) return;
  const { results: existing } = await env.DB.prepare('SELECT id, is_active FROM product_variants WHERE product_id = ?')
    .bind(productId)
    .all();
  const existingIds = new Set(existing.map((row) => row.id));
  const keep = new Set();

  for (const variant of variants) {
    const payload = [
      variant.sku,
      variant.name,
      JSON.stringify(variant.options || {}),
      variant.price_minor,
      variant.compare_at_price_minor,
      variant.is_active,
      variant.sort_order
    ];
    if (variant.id && existingIds.has(variant.id)) {
      await env.DB.prepare(
        'UPDATE product_variants SET sku = ?, name = ?, options = ?, price_minor = ?, compare_at_price_minor = ?, is_active = ?, sort_order = ?, updated_at = ? WHERE id = ?'
      )
        .bind(...payload, nowIso(), variant.id)
        .run();
      keep.add(variant.id);
      await ensureInventoryRow(env, productId, variant.id);
    } else {
      const id = randomId();
      await env.DB.prepare(
        'INSERT INTO product_variants (id, product_id, sku, name, options, price_minor, compare_at_price_minor, is_active, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
        .bind(id, productId, ...payload)
        .run();
      keep.add(id);
      await ensureInventoryRow(env, productId, id);
    }
  }

  for (const variant of existing) {
    if (!keep.has(variant.id) && variant.is_active) {
      await env.DB.prepare('UPDATE product_variants SET is_active = 0 WHERE id = ?').bind(variant.id).run();
    }
  }
}

async function loadAdminProduct(env, id) {
  const product = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  if (!product) throw new ApiError('That product could not be found.', 404, 'PRODUCT_NOT_FOUND');
  const [images, links, variants, inventory, supplierProducts] = await Promise.all([
    env.DB.prepare('SELECT id, url, alt, sort_order, is_primary FROM product_images WHERE product_id = ? ORDER BY is_primary DESC, sort_order').bind(id).all(),
    env.DB.prepare(
      'SELECT pc.category_id, c.id, c.name, c.slug FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = ? ORDER BY c.sort_order'
    ).bind(id).all(),
    env.DB.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY sort_order').bind(id).all(),
    env.DB.prepare('SELECT * FROM inventory WHERE product_id = ? ORDER BY variant_id').bind(id).all(),
    env.DB.prepare('SELECT * FROM supplier_products WHERE product_id = ?').bind(id).all()
  ]);

  return {
    ...product,
    product_images: images.results,
    product_categories: links.results.map((row) => ({
      category_id: row.category_id,
      categories: { id: row.id, name: row.name, slug: row.slug }
    })),
    product_variants: variants.results.map((row) => ({ ...row, options: parseJson(row.options, {}) })),
    inventory: inventory.results,
    supplier_products: supplierProducts.results
  };
}

/* =========================================================================
   Admin API
   ========================================================================= */

async function handleAdmin(request, env, url, segments) {
  const method = request.method;
  const [resource, id, action] = segments;

  if (resource === 'login' && method === 'POST') return adminLogin(request, env, url);
  if (resource === 'logout' && method === 'POST') return adminLogout();
  if (resource === 'me' && method === 'GET') {
    const admin = await requireAdmin(request, env);
    return ok({
      admin: {
        id: admin.id,
        email: admin.email,
        full_name: admin.full_name,
        role: admin.role,
        is_active: admin.is_active
      }
    });
  }

  assertSameOrigin(request, url);
  const admin = await requireAdmin(request, env);

  if (resource === 'dashboard' && method === 'GET') return adminDashboard(env, admin);
  if (resource === 'products') return adminProducts(request, env, method, id);
  if (resource === 'categories') return adminCategories(request, env, method, id);
  if (resource === 'inventory') return adminInventory(request, env, method);
  if (resource === 'messages') return adminMessages(request, env, method);
  if (resource === 'orders') return adminOrders(request, env, method, id, admin);
  if (resource === 'settings') return adminSettings(request, env, method);
  if (resource === 'suppliers') return adminSuppliers(request, env, method, admin);
  if (resource === 'uploads' && method === 'POST') return adminUpload(request, env);
  if (resource === 'password' && method === 'POST') return adminPassword(request, env, admin);

  throw new ApiError('Not found.', 404, 'NOT_FOUND');
}

async function adminLogin(request, env, url) {
  assertSameOrigin(request, url);
  const body = await readJson(request);
  const email = cleanText(body.email, 254).toLowerCase();
  const password = String(body.password || '');
  assert(email && password, 'Enter your email address and password.', 400, 'INVALID_CREDENTIALS');

  const count = await env.DB.prepare('SELECT count(*) AS count FROM admin_users').first();
  if (!count || count.count === 0) {
    const bootstrapEmail = cleanText(env.ADMIN_EMAIL, 254).toLowerCase();
    const bootstrapPassword = String(env.ADMIN_PASSWORD || '');
    if (!bootstrapEmail || !bootstrapPassword) {
      throw new ApiError(
        'No administrator has been created yet. Set the ADMIN_EMAIL and ADMIN_PASSWORD Worker secrets, then sign in once to create the account.',
        503,
        'ADMIN_NOT_CONFIGURED'
      );
    }
    if (email !== bootstrapEmail || !timingSafeEqual(password, bootstrapPassword)) {
      throw new ApiError('Those details were not recognised.', 401, 'INVALID_CREDENTIALS');
    }
    const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    const id = randomId();
    await env.DB.prepare(
      'INSERT INTO admin_users (id, email, full_name, password_hash, password_salt, password_iterations) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(id, bootstrapEmail, 'Administrator', await hashPassword(password, salt), salt, PBKDF2_ITERATIONS)
      .run();
  }

  const admin = await env.DB.prepare('SELECT * FROM admin_users WHERE lower(email) = ?').bind(email).first();
  if (!admin || !admin.is_active) throw new ApiError('Those details were not recognised.', 401, 'INVALID_CREDENTIALS');
  const hash = await hashPassword(password, admin.password_salt, admin.password_iterations);
  if (!timingSafeEqual(hash, admin.password_hash)) {
    throw new ApiError('Those details were not recognised.', 401, 'INVALID_CREDENTIALS');
  }

  await env.DB.prepare('UPDATE admin_users SET last_login_at = ?, updated_at = ? WHERE id = ?')
    .bind(nowIso(), nowIso(), admin.id)
    .run();

  const token = await createSession(admin, env);
  return ok(
    {
      admin: {
        id: admin.id,
        email: admin.email,
        full_name: admin.full_name,
        role: admin.role,
        is_active: admin.is_active
      }
    },
    200,
    { 'set-cookie': sessionCookie(token) }
  );
}

function adminLogout() {
  return ok({ signed_out: true }, 200, { 'set-cookie': clearSessionCookie() });
}

async function adminPassword(request, env, admin) {
  const body = await readJson(request);
  const current = String(body.current_password || '');
  const next = String(body.new_password || '');
  assert(next.length >= 12, 'Use a password of at least 12 characters.', 400, 'WEAK_PASSWORD');
  const row = await env.DB.prepare('SELECT password_hash, password_salt, password_iterations FROM admin_users WHERE id = ?')
    .bind(admin.id)
    .first();
  const currentHash = await hashPassword(current, row.password_salt, row.password_iterations);
  assert(timingSafeEqual(currentHash, row.password_hash), 'Your current password is incorrect.', 400, 'INVALID_PASSWORD');
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  await env.DB.prepare(
    'UPDATE admin_users SET password_hash = ?, password_salt = ?, password_iterations = ?, updated_at = ? WHERE id = ?'
  )
    .bind(await hashPassword(next, salt), salt, PBKDF2_ITERATIONS, nowIso(), admin.id)
    .run();
  return ok({ updated: true });
}

async function adminDashboard(env, admin) {
  const totals = await env.DB.prepare(`
    SELECT
      (SELECT count(*) FROM orders) AS total_orders,
      (SELECT COALESCE(sum(total_minor), 0) FROM orders WHERE payment_status = 'paid') AS revenue_minor,
      (SELECT count(*) FROM orders WHERE status = 'pending_payment') AS pending_orders,
      (SELECT count(*) FROM orders WHERE status IN ('paid','awaiting_supplier','submitted_to_supplier','supplier_processing')) AS processing_orders,
      (SELECT count(*) FROM orders WHERE status IN ('dispatched','delivered')) AS completed_orders,
      (SELECT count(*) FROM inventory WHERE stock_on_hand - stock_reserved > 0 AND stock_on_hand - stock_reserved <= low_stock_threshold) AS low_stock_count,
      (SELECT count(*) FROM inventory WHERE stock_on_hand - stock_reserved = 0) AS out_of_stock_count
  `).first();

  const recent = await env.DB.prepare(
    `SELECT id, order_number, email, shipping_name, total_minor, currency, status, payment_status, fulfilment_status, placed_at
     FROM orders ORDER BY placed_at DESC LIMIT 8`
  ).all();
  const best = await env.DB.prepare(
    `SELECT id, name, sku, sales_count, price_minor FROM products
     WHERE status = 'active' AND sales_count > 0 ORDER BY sales_count DESC LIMIT 6`
  ).all();

  return ok({
    admin: { email: admin.email, name: admin.full_name || admin.email },
    stats: { ...totals, recent_orders: recent.results, best_sellers: best.results }
  });
}

async function adminProducts(request, env, method, id) {
  if (!id) {
    if (method === 'GET') {
      const url = new URL(request.url);
      const page = Math.max(1, asInt(url.searchParams.get('page'), { min: 1, max: 100000, fallback: 1 }));
      const pageSize = Math.min(100, Math.max(1, asInt(url.searchParams.get('pageSize'), { min: 1, max: 100, fallback: 20 })));
      const q = cleanText(url.searchParams.get('q'), 60);
      const status = url.searchParams.get('status');
      const categoryId = url.searchParams.get('category');
      const where = [];
      const params = [];
      if (status && ['draft', 'active', 'archived'].includes(status)) {
        where.push('p.status = ?');
        params.push(status);
      }
      if (q) {
        where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.slug LIKE ?)');
        const like = `%${q.replace(/[%_]/g, ' ')}%`;
        params.push(like, like, like);
      }
      if (categoryId) {
        where.push('EXISTS (SELECT 1 FROM product_categories pc WHERE pc.product_id = p.id AND pc.category_id = ?)');
        params.push(categoryId);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const totalRow = await env.DB.prepare(`SELECT count(*) AS count FROM products p ${clause}`).bind(...params).first();
      const rows = await env.DB.prepare(
        `SELECT p.*,
          (SELECT url FROM product_images i WHERE i.product_id = p.id ORDER BY i.is_primary DESC, i.sort_order LIMIT 1) AS primary_image
         FROM products p ${clause}
         ORDER BY p.updated_at DESC LIMIT ? OFFSET ?`
      )
        .bind(...params, pageSize, (page - 1) * pageSize)
        .all();

      const ids = rows.results.map((row) => row.id);
      const categories = ids.length
        ? await env.DB.prepare(
            `SELECT pc.product_id, c.id, c.name, c.slug FROM product_categories pc
             JOIN categories c ON c.id = pc.category_id WHERE pc.product_id IN (${ids.map(() => '?').join(',')})`
          ).bind(...ids).all()
        : { results: [] };
      const byProduct = new Map();
      for (const row of categories.results) {
        if (!byProduct.has(row.product_id)) byProduct.set(row.product_id, []);
        byProduct.get(row.product_id).push({ id: row.id, name: row.name, slug: row.slug });
      }

      return ok({
        items: rows.results.map((row) => ({
          ...row,
          primary_image: row.primary_image || '/assets/products/placeholder.svg',
          categories: byProduct.get(row.id) || []
        })),
        total: totalRow.count,
        page,
        pageSize
      });
    }

    if (method === 'POST') {
      const body = await readJson(request);
      const { product, images, categoryIds, variants } = validateProductInput(body);
      assert(product.name && product.sku, 'A product needs a name and SKU.', 400, 'INVALID_FIELD');
      assert(product.price_minor !== undefined, 'A product needs a price.', 400, 'INVALID_FIELD');
      const slug = product.slug || slugify(product.name);
      assert(slug, 'Enter a valid URL slug.', 400, 'INVALID_SLUG');
      const id = randomId();
      const insert = {
        ...product,
        id,
        slug,
        brand: product.brand || 'Hasswell London',
        status: product.status || 'draft',
        currency: 'GBP',
        published_at: product.status === 'active' ? nowIso() : null
      };
      try {
        await env.DB.prepare(
          `INSERT INTO products (id, sku, slug, name, brand, short_description, description, price_minor,
             compare_at_price_minor, currency, status, is_featured, is_best_seller, is_new_arrival,
             weight_grams, meta_title, meta_description, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            insert.id,
            insert.sku,
            insert.slug,
            insert.name,
            insert.brand,
            insert.short_description ?? null,
            insert.description ?? null,
            insert.price_minor,
            insert.compare_at_price_minor ?? null,
            insert.currency,
            insert.status,
            insert.is_featured ?? 0,
            insert.is_best_seller ?? 0,
            insert.is_new_arrival ?? 0,
            insert.weight_grams ?? null,
            insert.meta_title ?? null,
            insert.meta_description ?? null,
            insert.published_at
          )
          .run();
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) {
          throw new ApiError('A product with that SKU or slug already exists.', 409, 'DUPLICATE_PRODUCT');
        }
        throw error;
      }

      try {
        await replaceImages(env, id, images || []);
        await replaceCategories(env, id, categoryIds || []);
        await syncVariants(env, id, variants || []);
        if (!variants || !variants.length) await ensureInventoryRow(env, id, null);
        await refreshAvailability(env, id);
      } catch (error) {
        await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
        throw error;
      }

      return ok({ product: await loadAdminProduct(env, id) }, 201);
    }

    throw new ApiError('Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
  }

  const existing = await loadAdminProduct(env, id);
  if (method === 'GET') return ok({ product: existing });
  if (method === 'DELETE') {
    await env.DB.prepare("UPDATE products SET status = 'archived', archived_at = ?, is_featured = 0, updated_at = ? WHERE id = ?")
      .bind(nowIso(), nowIso(), id)
      .run();
    return ok({ archived: true });
  }
  if (method === 'PATCH') {
    const body = await readJson(request);
    const { product, images, categoryIds, variants } = validateProductInput(body, { partial: true });
    const effectivePrice = product.price_minor ?? existing.price_minor;
    const effectiveCompare =
      product.compare_at_price_minor !== undefined ? product.compare_at_price_minor : existing.compare_at_price_minor;
    if (effectiveCompare !== null && effectiveCompare !== undefined && effectiveCompare < effectivePrice) {
      throw new ApiError('Compare-at price cannot be lower than the price.', 400, 'INVALID_FIELD', { field: 'compare_at_price_minor' });
    }
    if (product.status === 'active' && !existing.published_at) product.published_at = nowIso();
    if (product.status === 'archived') product.archived_at = nowIso();

    const columns = Object.keys(product);
    if (columns.length) {
      const set = columns.map((column) => `${column} = ?`).join(', ');
      try {
        await env.DB.prepare(`UPDATE products SET ${set}, updated_at = ? WHERE id = ?`)
          .bind(...columns.map((column) => product[column]), nowIso(), id)
          .run();
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) {
          throw new ApiError('A product with that SKU or slug already exists.', 409, 'DUPLICATE_PRODUCT');
        }
        throw error;
      }
    }
    await replaceImages(env, id, images);
    await replaceCategories(env, id, categoryIds);
    await syncVariants(env, id, variants);
    if (variants && !variants.length) await ensureInventoryRow(env, id, null);
    await refreshAvailability(env, id);
    return ok({ product: await loadAdminProduct(env, id) });
  }
  throw new ApiError('Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
}

async function adminCategories(request, env, method, id) {
  if (!id) {
    if (method === 'GET') {
      const { results } = await env.DB.prepare(
        `SELECT c.*, (SELECT count(*) FROM product_categories pc WHERE pc.category_id = c.id) AS product_count
         FROM categories c ORDER BY c.sort_order, c.name`
      ).all();
      return ok({ items: results });
    }
    if (method === 'POST') {
      const body = await readJson(request);
      const name = cleanText(body.name, 120);
      assert(name, 'Enter a category name.', 400, 'INVALID_CATEGORY', { field: 'name' });
      const slug = slugify(body.slug || name);
      assert(slug, 'Enter a valid URL slug.', 400, 'INVALID_SLUG', { field: 'slug' });
      const newId = randomId();
      try {
        await env.DB.prepare(
          'INSERT INTO categories (id, name, slug, description, image_url, sort_order, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
          .bind(
            newId,
            name,
            slug,
            cleanText(body.description, 500) || null,
            cleanText(body.image_url, 800) || null,
            asInt(body.sort_order, { min: 0, max: 9999, fallback: 0 }),
            body.is_active === undefined ? 1 : asBool(body.is_active)
          )
          .run();
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) {
          throw new ApiError('A category with that slug already exists.', 409, 'DUPLICATE_CATEGORY');
        }
        throw error;
      }
      const category = await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(newId).first();
      return ok({ category }, 201);
    }
    throw new ApiError('Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
  }

  const existing = await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first();
  if (!existing) throw new ApiError('That category could not be found.', 404, 'CATEGORY_NOT_FOUND');
  if (method === 'DELETE') {
    await env.DB.prepare('UPDATE categories SET is_active = 0, updated_at = ? WHERE id = ?').bind(nowIso(), id).run();
    return ok({ archived: true });
  }
  if (method === 'PATCH') {
    const body = await readJson(request);
    const updates = {};
    if (body.name !== undefined) {
      updates.name = cleanText(body.name, 120);
      assert(updates.name, 'Enter a category name.', 400, 'INVALID_CATEGORY', { field: 'name' });
    }
    if (body.slug !== undefined) {
      updates.slug = slugify(body.slug || updates.name || existing.name);
      assert(updates.slug, 'Enter a valid URL slug.', 400, 'INVALID_SLUG', { field: 'slug' });
    }
    if (body.description !== undefined) updates.description = cleanText(body.description, 500) || null;
    if (body.image_url !== undefined) updates.image_url = cleanText(body.image_url, 800) || null;
    if (body.sort_order !== undefined) updates.sort_order = asInt(body.sort_order, { min: 0, max: 9999, fallback: 0 });
    if (body.is_active !== undefined) updates.is_active = asBool(body.is_active);
    const columns = Object.keys(updates);
    assert(columns.length, 'No changes were provided.', 400, 'INVALID_CATEGORY');
    try {
      await env.DB.prepare(`UPDATE categories SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .bind(...columns.map((c) => updates[c]), nowIso(), id)
        .run();
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        throw new ApiError('A category with that slug already exists.', 409, 'DUPLICATE_CATEGORY');
      }
      throw error;
    }
    return ok({ category: await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first() });
  }
  throw new ApiError('Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
}

async function adminInventory(request, env, method) {
  if (method === 'GET') {
    const url = new URL(request.url);
    const lowOnly = url.searchParams.get('low') === '1';
    const q = cleanText(url.searchParams.get('q'), 60).toLowerCase();
    const page = Math.max(1, asInt(url.searchParams.get('page'), { min: 1, max: 10000, fallback: 1 }));
    const pageSize = Math.min(100, Math.max(1, asInt(url.searchParams.get('pageSize'), { min: 1, max: 100, fallback: 50 })));
    const { results } = await env.DB.prepare(
      `SELECT i.*, p.name AS product_name, p.sku AS product_sku,
              v.name AS variant_name, v.sku AS variant_sku
       FROM inventory i
       JOIN products p ON p.id = i.product_id
       LEFT JOIN product_variants v ON v.id = i.variant_id
       ORDER BY i.updated_at DESC LIMIT 2000`
    ).all();
    let items = results.map((row) => ({
      ...row,
      available: Math.max(0, row.stock_on_hand - row.stock_reserved)
    }));
    if (lowOnly) items = items.filter((row) => row.available <= row.low_stock_threshold);
    if (q) {
      items = items.filter(
        (row) =>
          row.product_name.toLowerCase().includes(q) ||
          row.product_sku.toLowerCase().includes(q) ||
          (row.variant_sku || '').toLowerCase().includes(q)
      );
    }
    const total = items.length;
    const from = (page - 1) * pageSize;
    return ok({ items: items.slice(from, from + pageSize), total, page, pageSize });
  }

  if (method === 'POST') {
    const body = await readJson(request);
    const productId = cleanText(body.product_id, 64);
    const variantId = cleanText(body.variant_id, 64) || null;
    const delta = asInt(body.delta, { min: -100000, max: 100000, fallback: null });
    assert(productId && delta !== null && delta !== 0, 'Enter a non-zero stock adjustment.', 400, 'INVALID_STOCK_CHANGE');

    const product = await env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first();
    assert(product, 'That product could not be found.', 404, 'PRODUCT_NOT_FOUND');
    await ensureInventoryRow(env, productId, variantId);
    const row = await env.DB.prepare(
      "SELECT * FROM inventory WHERE product_id = ? AND COALESCE(variant_id, '') = ?"
    )
      .bind(productId, variantId || '')
      .first();
    const next = Math.max(0, row.stock_on_hand + delta);
    const applied = next - row.stock_on_hand;
    await env.DB.prepare('UPDATE inventory SET stock_on_hand = ?, updated_at = ? WHERE id = ?')
      .bind(next, nowIso(), row.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO inventory_movements (id, product_id, variant_id, delta_on_hand, reason, note, actor)
       VALUES (?, ?, ?, ?, 'manual_adjustment', ?, ?)`
    )
      .bind(randomId(), productId, variantId, applied, cleanText(body.note, 300) || null, 'admin')
      .run();
    await refreshAvailability(env, productId);
    return ok({ inventory: await env.DB.prepare('SELECT * FROM inventory WHERE id = ?').bind(row.id).first() });
  }

  throw new ApiError('Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
}

async function adminMessages(request, env, method) {
  if (method === 'GET') {
    const url = new URL(request.url);
    const page = Math.max(1, asInt(url.searchParams.get('page'), { min: 1, max: 100000, fallback: 1 }));
    const pageSize = Math.min(100, Math.max(1, asInt(url.searchParams.get('pageSize'), { min: 1, max: 100, fallback: 25 })));
    const status = url.searchParams.get('status');
    const where = [];
    const params = [];
    if (status && ['new', 'read', 'replied', 'archived'].includes(status)) {
      where.push('status = ?');
      params.push(status);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await env.DB.prepare(`SELECT count(*) AS count FROM contact_messages ${clause}`).bind(...params).first();
    const { results } = await env.DB.prepare(
      `SELECT id, name, email, subject, message, status, created_at FROM contact_messages ${clause}
       ORDER BY created_at DESC LIMIT ? OFFSET ?`
    )
      .bind(...params, pageSize, (page - 1) * pageSize)
      .all();
    return ok({ items: results, total: total.count, page, pageSize });
  }

  if (method === 'PATCH') {
    const body = await readJson(request);
    const id = cleanText(body.id, 64);
    const status = cleanText(body.status, 20);
    assert(id && ['new', 'read', 'replied', 'archived'].includes(status), 'Choose a valid message status.', 400, 'INVALID_MESSAGE');
    await env.DB.prepare('UPDATE contact_messages SET status = ? WHERE id = ?').bind(status, id).run();
    return ok({ updated: true });
  }

  throw new ApiError('Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
}

async function orderStockItems(env, orderId) {
  const { results } = await env.DB.prepare(
    'SELECT product_id, variant_id, quantity FROM order_items WHERE order_id = ? AND product_id IS NOT NULL'
  )
    .bind(orderId)
    .all();
  return results;
}

/** Convert a pending reservation into a sale once payment is verified. */
async function commitReservedStock(env, orderId) {
  const items = await orderStockItems(env, orderId);
  for (const item of items) {
    await env.DB.prepare(
      `UPDATE inventory SET stock_on_hand = MAX(0, stock_on_hand - ?),
         stock_reserved = MAX(0, stock_reserved - ?), updated_at = ?
       WHERE product_id = ? AND COALESCE(variant_id, '') = ?`
    )
      .bind(item.quantity, item.quantity, nowIso(), item.product_id, item.variant_id || '')
      .run();
    await env.DB.prepare(
      `INSERT INTO inventory_movements
         (id, product_id, variant_id, delta_on_hand, delta_reserved, reason, reference_type, reference_id, note, actor)
       VALUES (?, ?, ?, ?, ?, 'sale', 'order', ?, 'Payment verified.', 'admin')`
    )
      .bind(randomId(), item.product_id, item.variant_id, -item.quantity, -item.quantity, orderId)
      .run();
  }
  for (const productId of new Set(items.map((item) => item.product_id))) {
    await refreshAvailability(env, productId);
  }
}

/** Release a reservation when an unpaid order is cancelled. */
async function releaseOrderReservation(env, orderId) {
  const items = await orderStockItems(env, orderId);
  for (const item of items) {
    await env.DB.prepare(
      `UPDATE inventory SET stock_reserved = MAX(0, stock_reserved - ?), updated_at = ?
       WHERE product_id = ? AND COALESCE(variant_id, '') = ?`
    )
      .bind(item.quantity, nowIso(), item.product_id, item.variant_id || '')
      .run();
    await env.DB.prepare(
      `INSERT INTO inventory_movements
         (id, product_id, variant_id, delta_reserved, reason, reference_type, reference_id, note, actor)
       VALUES (?, ?, ?, ?, 'order_cancelled', 'order', ?, 'Reservation released.', 'admin')`
    )
      .bind(randomId(), item.product_id, item.variant_id, -item.quantity, orderId)
      .run();
  }
  for (const productId of new Set(items.map((item) => item.product_id))) {
    await refreshAvailability(env, productId);
  }
}

/** Return stock to the shelf when a paid order is cancelled. */
async function restockOrder(env, orderId, reason) {
  const items = await orderStockItems(env, orderId);
  for (const item of items) {
    await env.DB.prepare(
      `UPDATE inventory SET stock_on_hand = stock_on_hand + ?, updated_at = ?
       WHERE product_id = ? AND COALESCE(variant_id, '') = ?`
    )
      .bind(item.quantity, nowIso(), item.product_id, item.variant_id || '')
      .run();
    await env.DB.prepare(
      `INSERT INTO inventory_movements
         (id, product_id, variant_id, delta_on_hand, reason, reference_type, reference_id, note, actor)
       VALUES (?, ?, ?, ?, ?, 'order', ?, 'Stock returned after cancellation.', 'admin')`
    )
      .bind(randomId(), item.product_id, item.variant_id, item.quantity, reason, orderId)
      .run();
  }
  for (const productId of new Set(items.map((item) => item.product_id))) {
    await refreshAvailability(env, productId);
  }
}

async function adminOrders(request, env, method, id, admin) {
  if (!id) {
    assert(method === 'GET', 'Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
    const url = new URL(request.url);
    const page = Math.max(1, asInt(url.searchParams.get('page'), { min: 1, max: 100000, fallback: 1 }));
    const pageSize = Math.min(100, Math.max(1, asInt(url.searchParams.get('pageSize'), { min: 1, max: 100, fallback: 25 })));
    const q = cleanText(url.searchParams.get('q'), 80);
    const status = url.searchParams.get('status');
    const paymentStatus = url.searchParams.get('payment_status');
    const where = [];
    const params = [];
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    if (paymentStatus) {
      where.push('payment_status = ?');
      params.push(paymentStatus);
    }
    if (q) {
      where.push('(order_number LIKE ? OR email LIKE ? OR shipping_name LIKE ?)');
      const like = `%${q.replace(/[%_]/g, ' ')}%`;
      params.push(like, like, like);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await env.DB.prepare(`SELECT count(*) AS count FROM orders ${clause}`).bind(...params).first();
    const { results } = await env.DB.prepare(
      `SELECT id, order_number, email, shipping_name, total_minor, currency, status, payment_status,
              fulfilment_status, payment_provider, carrier, tracking_number, placed_at, paid_at, dispatched_at
       FROM orders ${clause} ORDER BY placed_at DESC LIMIT ? OFFSET ?`
    )
      .bind(...params, pageSize, (page - 1) * pageSize)
      .all();
    return ok({ items: results, total: total.count, page, pageSize });
  }

  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  if (!order) throw new ApiError('That order could not be found.', 404, 'ORDER_NOT_FOUND');

  if (method === 'GET') {
    const [items, events, payments, supplierOrders] = await Promise.all([
      env.DB.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY created_at').bind(id).all(),
      env.DB.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at DESC LIMIT 100').bind(id).all(),
      env.DB.prepare('SELECT * FROM payment_transactions WHERE order_id = ? ORDER BY created_at DESC').bind(id).all(),
      env.DB.prepare('SELECT * FROM supplier_orders WHERE order_id = ? ORDER BY created_at DESC').bind(id).all()
    ]);
    return ok({
      order,
      items: items.results,
      events: events.results,
      payments: payments.results,
      supplier_orders: supplierOrders.results,
      manual_payment_instructions: `Bank transfer reference: ${order.order_number}. Verify the payment against the business bank account before marking it paid.`
    });
  }

  if (method === 'PATCH') {
    const body = await readJson(request);
    const notes = cleanMultiline(body.admin_notes, 4000) || null;
    await env.DB.prepare('UPDATE orders SET admin_notes = ?, updated_at = ? WHERE id = ?').bind(notes, nowIso(), id).run();
    return ok({ order: await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first() });
  }

  assert(method === 'POST', 'Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
  const body = await readJson(request);
  const action = cleanText(body.action, 40);
  const actor = `admin:${admin.email}`;

  if (action === 'mark_paid') {
    if (order.payment_status === 'paid') return ok({ already_paid: true });
    await commitReservedStock(env, id);
    await env.DB.prepare(
      "UPDATE orders SET payment_status = 'paid', status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?"
    )
      .bind(nowIso(), nowIso(), id)
      .run();
    await env.DB.prepare(
      `INSERT INTO payment_transactions (id, order_id, provider, provider_reference, amount_minor, currency, status)
       VALUES (?, ?, ?, ?, ?, ?, 'paid')`
    )
      .bind(
        randomId(),
        id,
        order.payment_provider === 'stripe' ? 'stripe' : 'manual',
        cleanText(body.reference, 160) || `manual:${id}`,
        order.total_minor,
        order.currency
      )
      .run();
    await env.DB.prepare(
      `INSERT INTO order_events (id, order_id, event_type, message, actor) VALUES (?, ?, 'payment_verified_by_admin', ?, ?)`
    )
      .bind(randomId(), id, `Payment verified by ${admin.email}.`, actor)
      .run();
    return ok({ marked_paid: true });
  }

  if (action === 'update_status') {
    const status = cleanText(body.status, 40);
    const allowed = ['paid', 'awaiting_supplier', 'submitted_to_supplier', 'supplier_processing', 'dispatched', 'delivered'];
    assert(allowed.includes(status), 'That status change is not allowed here.', 400, 'INVALID_STATUS', { field: 'status' });
    assert(status !== 'dispatched', 'Record the carrier and tracking number to mark an order dispatched.', 400, 'USE_RECORD_SHIPMENT', { field: 'status' });
    if (status === 'delivered') {
      assert(order.tracking_number, 'Record dispatch and tracking before marking an order delivered.', 409, 'TRACKING_REQUIRED', { field: 'status' });
    }
    const fulfilment = status === 'delivered' ? 'delivered' : status;
    await env.DB.prepare('UPDATE orders SET status = ?, fulfilment_status = ?, updated_at = ? WHERE id = ?')
      .bind(status, fulfilment, nowIso(), id)
      .run();
    await env.DB.prepare(
      `INSERT INTO order_events (id, order_id, event_type, from_status, to_status, message, actor)
       VALUES (?, ?, 'status_changed', ?, ?, ?, ?)`
    )
      .bind(randomId(), id, order.status, status, cleanText(body.note, 500) || null, actor)
      .run();
    return ok({ updated: true });
  }

  if (action === 'cancel') {
    const reason = cleanText(body.reason, 300);
    assert(reason.length >= 3, 'Enter a cancellation reason.', 400, 'REASON_REQUIRED', { field: 'reason' });
    if (order.payment_status === 'paid') {
      await restockOrder(env, id, 'refund_return');
    } else {
      await releaseOrderReservation(env, id);
    }
    await env.DB.prepare(
      "UPDATE orders SET status = 'cancelled', fulfilment_status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?"
    )
      .bind(nowIso(), nowIso(), id)
      .run();
    await env.DB.prepare(
      `INSERT INTO order_events (id, order_id, event_type, message, actor) VALUES (?, ?, 'order_cancelled', ?, ?)`
    )
      .bind(randomId(), id, reason, actor)
      .run();
    return ok({ cancelled: true });
  }

  if (action === 'record_shipment') {
    const carrier = cleanText(body.carrier, 80);
    const trackingNumber = cleanText(body.tracking_number, 120);
    const trackingUrl = cleanText(body.tracking_url, 500);
    assert(carrier && trackingNumber, 'Enter the carrier and tracking number.', 400, 'TRACKING_REQUIRED');
    if (trackingUrl) assert(/^https?:\/\//i.test(trackingUrl), 'Tracking URL must start with http:// or https://.', 400, 'INVALID_TRACKING_URL', { field: 'tracking_url' });
    await env.DB.prepare(
      `UPDATE orders SET carrier = ?, tracking_number = ?, tracking_url = ?, status = 'dispatched',
         fulfilment_status = 'dispatched', dispatched_at = ?, updated_at = ? WHERE id = ?`
    )
      .bind(carrier, trackingNumber, trackingUrl || null, nowIso(), nowIso(), id)
      .run();
    await env.DB.prepare(
      `INSERT INTO order_events (id, order_id, event_type, message, actor) VALUES (?, ?, 'shipment_recorded', ?, ?)`
    )
      .bind(randomId(), id, `${carrier} — ${trackingNumber}`, actor)
      .run();
    return ok({ dispatched: true });
  }

  if (action === 'add_note') {
    const note = cleanMultiline(body.note, 2000);
    assert(note, 'Enter a note.', 400, 'NOTE_REQUIRED');
    await env.DB.prepare(
      `INSERT INTO order_events (id, order_id, event_type, message, actor) VALUES (?, ?, 'admin_note', ?, ?)`
    )
      .bind(randomId(), id, note, actor)
      .run();
    return ok({ added: true });
  }

  if (action === 'submit_supplier') {
    assert(order.payment_status === 'paid', 'Only paid orders can be sent to the supplier.', 409, 'PAYMENT_NOT_CONFIRMED');
    const supplier = await env.DB.prepare("SELECT id FROM supplier_accounts WHERE connector = 'aw-dropship' LIMIT 1").first();
    await env.DB.prepare(
      `INSERT INTO supplier_orders (id, order_id, supplier_id, external_reference, status, attempts, submitted_at, raw_payload, idempotency_key)
       VALUES (?, ?, ?, ?, 'submitted', 1, ?, ?, ?)`
    )
      .bind(
        randomId(),
        id,
        supplier?.id || null,
        order.order_number,
        nowIso(),
        JSON.stringify({ manual: true, submitted_by: admin.email }),
        `order:${id}`
      )
      .run();
    await env.DB.prepare("UPDATE orders SET status = 'submitted_to_supplier', fulfilment_status = 'submitted_to_supplier', updated_at = ? WHERE id = ?")
      .bind(nowIso(), id)
      .run();
    return ok({ manual: true });
  }

  if (action === 'sync_supplier') {
    throw new ApiError('Supplier API credentials are not configured.', 503, 'SUPPLIER_NOT_CONFIGURED');
  }

  throw new ApiError('That order action is not supported.', 400, 'INVALID_ACTION');
}

async function adminSettings(request, env, method) {
  if (method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT key, value, is_public, updated_at FROM store_settings ORDER BY key'
    ).all();
    return ok({
      items: results.map((row) => ({ ...row, value: parseJson(row.value, row.value) })),
      spec: SETTINGS_SPEC
    });
  }
  if (method === 'PATCH') {
    const body = await readJson(request);
    const settings = validateSettingsInput(body);
    for (const [key, value] of Object.entries(settings)) {
      await env.DB.prepare(
        `INSERT INTO store_settings (key, value, is_public, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, is_public = excluded.is_public, updated_at = excluded.updated_at`
      )
        .bind(key, JSON.stringify(value), SETTINGS_SPEC[key].public ? 1 : 0, nowIso())
        .run();
    }
    const { results } = await env.DB.prepare('SELECT key, value, is_public, updated_at FROM store_settings ORDER BY key').all();
    return ok({ items: results.map((row) => ({ ...row, value: parseJson(row.value, row.value) })) });
  }
  throw new ApiError('Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
}

/* =========================================================================
   AW Dropship supplier sync
   ========================================================================= */

const AW_DEFAULT_BASE = 'https://api.aiku.io';
const AW_FEED_PATH = '/dropshipping/my-products-data-feed-json';
const AW_PRODUCTS_PATH = '/dropshipping/products/my-products';
const AW_SYNC_CHUNK = 40;

function supplierCredentialsRef(account) {
  const ref = String(account?.credentials_ref || '').trim();
  return /^[A-Z0-9_]+$/.test(ref) ? ref : 'AW_DROPSHIP_API_TOKEN';
}

function supplierToken(env, account) {
  const value = env?.[supplierCredentialsRef(account)];
  return value ? String(value) : '';
}

function supplierBaseUrl(env, account) {
  return String(env.AW_DROPSHIP_BASE_URL || account?.api_base_url || AW_DEFAULT_BASE).replace(/\/+$/, '');
}

async function awRequest(env, account, path, query = null) {
  const token = supplierToken(env, account);
  if (!token) {
    throw new ApiError(
      'The AW Dropship API token is not configured. Add it as a Worker secret, then try again.',
      503,
      'SUPPLIER_NOT_CONFIGURED'
    );
  }

  const url = new URL(`${supplierBaseUrl(env, account)}${path}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
  }

  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json'
      },
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new ApiError(
      'The supplier API could not be reached. Check the base URL and try again.',
      504,
      'SUPPLIER_NETWORK_ERROR'
    );
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ApiError(
        'The supplier rejected the API token. Check that the token is current and has catalogue access.',
        502,
        'SUPPLIER_UNAUTHORISED'
      );
    }
    const providerMessage =
      payload?.message || payload?.error?.message || payload?.error || `Supplier responded ${response.status}.`;
    throw new ApiError(
      `The supplier request failed: ${String(providerMessage).slice(0, 200)}`,
      502,
      'SUPPLIER_REQUEST_FAILED'
    );
  }

  return payload;
}

async function fetchSupplierCatalogue(env, account) {
  let payload = null;
  try {
    payload = await awRequest(env, account, AW_FEED_PATH);
  } catch (error) {
    if (error.code === 'SUPPLIER_NOT_CONFIGURED' || error.code === 'SUPPLIER_UNAUTHORISED') throw error;
    // The JSON feed is the documented path; the paginated list is the fallback.
    payload = null;
  }

  const fromFeed = normaliseFeed(payload);
  if (fromFeed.length) return fromFeed;

  const rows = [];
  for (let page = 1; page <= 50; page += 1) {
    const result = await awRequest(env, account, AW_PRODUCTS_PATH, { page, per_page: 100 });
    const pageRows = extractRows(result);
    rows.push(...pageRows);
    if (pageRows.length < 100) break;
  }
  return normaliseFeed({ data: rows });
}

function supplierSlugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function supplierShortHash(value) {
  let hash = 2166136261;
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const MAX_SUPPLIER_IMAGES_PER_SYNC = 20;
const MAX_SUPPLIER_IMAGES_PER_PRODUCT = 4;
const MAX_SUPPLIER_IMAGE_BYTES = 8 * 1024 * 1024;

function imageExtension(url, contentType) {
  const match = String(url)
    .toLowerCase()
    .match(/\.(jpe?g|png|webp|avif|gif)(?:\?|#|$)/);
  if (match) return match[1] === 'jpeg' ? 'jpg' : match[1];
  if (contentType.includes('png')) return 'png';
  if (contentType.includes('webp')) return 'webp';
  if (contentType.includes('avif')) return 'avif';
  if (contentType.includes('gif')) return 'gif';
  return 'jpg';
}

/**
 * Copies a supplier photo into the R2 bucket and returns the public URL.
 * Nothing is hotlinked from the supplier, so images keep working even if the
 * supplier changes its media URLs.
 */
async function importSupplierImage(env, productId, alt, sourceUrl) {
  if (!env.MEDIA) throw new Error('Image storage is not configured.');

  const response = await fetch(sourceUrl, {
    headers: { accept: 'image/*' },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`image request failed (${response.status})`);

  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!contentType.startsWith('image/')) throw new Error('supplier did not return an image');

  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_SUPPLIER_IMAGE_BYTES) {
    throw new Error('image size is outside the allowed range');
  }

  const extension = imageExtension(sourceUrl, contentType);
  const key = `products/${productId}/${supplierShortHash(sourceUrl)}.${extension}`;
  await env.MEDIA.put(key, bytes, {
    httpMetadata: { contentType, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { source: 'aw-dropship', sourceUrl }
  });

  return `/media/${key}`;
}

async function supplierSync(env, account, createMissingProducts) {
  const logId = randomId();
  await env.DB.prepare(
    "INSERT INTO supplier_sync_logs (id, supplier_id, job_type, status) VALUES (?, ?, 'catalogue_sync', 'running')"
  )
    .bind(logId, account.id)
    .run();

  let seen = 0;
  let updated = 0;
  let created = 0;
  const failed = 0;
  let linked = 0;
  let imagesImported = 0;

  try {
    const products = await fetchSupplierCatalogue(env, account);
    seen = products.length;

    const [productRows, variantRows, imageRows] = await Promise.all([
      env.DB.prepare('SELECT id, sku, status, price_minor FROM products').all(),
      env.DB.prepare('SELECT id, product_id, sku FROM product_variants').all(),
      env.DB.prepare('SELECT product_id, COUNT(*) AS image_count FROM product_images GROUP BY product_id').all()
    ]);

    const productBySku = new Map(productRows.results.map((row) => [String(row.sku).toLowerCase(), row]));
    const variantBySku = new Map(
      variantRows.results.map((row) => [
        String(row.sku).toLowerCase(),
        { product_id: row.product_id, variant_id: row.id }
      ])
    );
    const productsWithVariants = new Set(variantRows.results.map((row) => row.product_id));
    const productsWithImages = new Set(
      imageRows.results.filter((row) => Number(row.image_count) > 0).map((row) => row.product_id)
    );

    const statements = [];
    const touched = new Set();
    const syncedAt = nowIso();

    for (const item of products) {
      const key = item.supplierSku.toLowerCase();
      let link = null;
      if (productBySku.has(key)) {
        const product = productBySku.get(key);
        link = { product_id: product.id, variant_id: null, product };
      } else if (variantBySku.has(key)) {
        link = variantBySku.get(key);
      }

      if (!link && createMissingProducts) {
        const productId = randomId();
        const slug = `${supplierSlugify(item.name) || 'supplier-product'}-${supplierShortHash(item.supplierSku)}`;
        const price = item.rrpMinor ?? item.priceMinor ?? 0;
        statements.push(
          env.DB.prepare(
            `INSERT INTO products (id, sku, slug, name, brand, price_minor, currency, status, availability, meta_title)
             VALUES (?, ?, ?, ?, 'Hasswell London', ?, 'GBP', 'draft', ?, ?)`
          ).bind(
            productId,
            item.supplierSku,
            slug,
            item.name,
            price,
            item.availability || 'out_of_stock',
            `${item.name} | Hasswell London`
          )
        );
        statements.push(
          env.DB.prepare('INSERT INTO inventory (id, product_id, variant_id) VALUES (?, ?, NULL)').bind(
            randomId(),
            productId
          )
        );
        productBySku.set(key, { id: productId, status: 'draft', price_minor: price });
        link = { product_id: productId, variant_id: null };
        created += 1;
      }

      statements.push(
        env.DB.prepare(
          `INSERT INTO supplier_products
             (id, supplier_id, product_id, supplier_sku, supplier_price_minor, supplier_stock,
              supplier_availability, last_synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (supplier_id, supplier_sku) DO UPDATE SET
             product_id = excluded.product_id,
             supplier_price_minor = excluded.supplier_price_minor,
             supplier_stock = excluded.supplier_stock,
             supplier_availability = excluded.supplier_availability,
             last_synced_at = excluded.last_synced_at`
        ).bind(
          randomId(),
          account.id,
          link?.product_id || null,
          item.supplierSku,
          item.priceMinor,
          item.stock,
          item.availability,
          syncedAt
        )
      );
      updated += 1;

      if (link) {
        linked += 1;

        // Copy the supplier's photo into R2 so imported products are closer to
        // publish-ready. Existing images are never replaced, so an image the
        // owner uploads (or edits) always wins over the supplier's.
        if (
          item.images.length &&
          !productsWithImages.has(link.product_id) &&
          imagesImported < MAX_SUPPLIER_IMAGES_PER_SYNC
        ) {
          let sortOrder = 0;
          for (const sourceUrl of item.images.slice(0, MAX_SUPPLIER_IMAGES_PER_PRODUCT)) {
            if (imagesImported >= MAX_SUPPLIER_IMAGES_PER_SYNC) break;
            try {
              const url = await importSupplierImage(env, link.product_id, item.name, sourceUrl);
              statements.push(
                env.DB.prepare(
                  `INSERT INTO product_images (id, product_id, url, alt, sort_order, is_primary)
                   VALUES (?, ?, ?, ?, ?, ?)`
                ).bind(randomId(), link.product_id, url, item.name, sortOrder, sortOrder === 0 ? 1 : 0)
              );
              imagesImported += 1;
              sortOrder += 1;
            } catch (error) {
              console.error('[worker] supplier image import failed:', sourceUrl, error?.message || error);
            }
          }
          if (sortOrder > 0) productsWithImages.add(link.product_id);
        }

        // Drafts created by an earlier sync may still carry the supplier cost
        // because the RRP was not parsed yet. Replace it only when the draft
        // still has exactly that cost, so an admin-set price is never lost.
        if (
          link.product &&
          item.rrpMinor !== null &&
          link.product.status === 'draft' &&
          Number(link.product.price_minor) === Number(item.priceMinor ?? 0)
        ) {
          statements.push(
            env.DB.prepare('UPDATE products SET price_minor = ?, updated_at = ? WHERE id = ?').bind(
              item.rrpMinor,
              syncedAt,
              link.product.id
            )
          );
        }

        // A product-level SKU match on a product that has variants cannot be
        // mapped to one variant, so its stock is recorded but not applied.
        const canApplyStock =
          item.stock !== null && !(link.variant_id === null && productsWithVariants.has(link.product_id));

        if (canApplyStock) {
          statements.push(
            env.DB.prepare('INSERT OR IGNORE INTO inventory (id, product_id, variant_id) VALUES (?, ?, ?)').bind(
              randomId(),
              link.product_id,
              link.variant_id || null
            )
          );
          statements.push(
            env.DB.prepare(
              `UPDATE inventory
                  SET supplier_stock = ?, stock_on_hand = MAX(?, stock_reserved),
                      last_synced_at = ?, updated_at = ?
                WHERE product_id = ? AND COALESCE(variant_id, '') = ?`
            ).bind(item.stock, item.stock, syncedAt, syncedAt, link.product_id, link.variant_id || '')
          );
          touched.add(link.product_id);
        }
      }
    }

    for (let offset = 0; offset < statements.length; offset += AW_SYNC_CHUNK) {
      await env.DB.batch(statements.slice(offset, offset + AW_SYNC_CHUNK));
    }

    for (const productId of touched) {
      try {
        await refreshAvailability(env, productId);
      } catch (error) {
        console.error('[worker] supplier availability refresh failed:', error);
      }
    }

    await env.DB.prepare(
      `UPDATE supplier_sync_logs
          SET status = ?, records_processed = ?, records_failed = ?, finished_at = ?
        WHERE id = ?`
    )
      .bind(failed ? 'partial' : 'success', updated, failed, nowIso(), logId)
      .run();

    return ok({ result: { productsSeen: seen, productsUpdated: updated, created, linked, imagesImported, failed } });
  } catch (error) {
    await env.DB.prepare(
      `UPDATE supplier_sync_logs
          SET status = 'failed', records_processed = ?, records_failed = ?, error_message = ?, finished_at = ?
        WHERE id = ?`
    )
      .bind(updated, Math.max(failed, 1), String(error?.message || error).slice(0, 500), nowIso(), logId)
      .run();
    throw error;
  }
}

/**
 * Scheduled stock refresh. Runs only when the AW Dropship account is active and
 * a token is configured. Draft creation is deliberately manual: a cron job must
 * never add products to the store on its own.
 */
async function runScheduledSupplierSync(env) {
  const account = await env.DB.prepare(
    "SELECT * FROM supplier_accounts WHERE connector = 'aw-dropship' AND is_active = 1 ORDER BY created_at LIMIT 1"
  ).first();
  if (!account || !supplierToken(env, account)) return;

  try {
    const response = await supplierSync(env, account, false);
    const payload = await response.json();
    console.log('[worker] scheduled supplier sync:', JSON.stringify(payload.result || {}));
  } catch (error) {
    console.error('[worker] scheduled supplier sync failed:', error?.message || error);
  }
}

async function adminSuppliers(request, env, method, admin) {
  if (method === 'GET') {
    const accounts = await env.DB.prepare('SELECT * FROM supplier_accounts ORDER BY created_at').all();
    const logs = await env.DB.prepare('SELECT * FROM supplier_sync_logs ORDER BY started_at DESC LIMIT 20').all();
    const counts = await env.DB.prepare(
      'SELECT supplier_id, count(*) AS products, sum(CASE WHEN product_id IS NOT NULL THEN 1 ELSE 0 END) AS linked FROM supplier_products GROUP BY supplier_id'
    ).all();
    const bySupplier = new Map(counts.results.map((row) => [row.supplier_id, row]));
    return ok({
      items: accounts.results.map((account) => ({
        ...account,
        capabilities: parseJson(account.capabilities, {}),
        counts: bySupplier.get(account.id) || { products: 0, linked: 0 },
        runtime: {
          token_configured: Boolean(supplierToken(env, account)),
          credentials_ref: supplierCredentialsRef(account),
          base_url: supplierBaseUrl(env, account),
          order_submission_enabled: false,
          order_submission_verified: false,
          manual_submission_required: true
        }
      })),
      logs: logs.results
    });
  }

  assert(method === 'POST', 'Method not allowed.', 405, 'METHOD_NOT_ALLOWED');
  const body = await readJson(request);
  const action = cleanText(body.action, 40);
  const supplierId = cleanText(body.supplier_id, 64);
  const account = await env.DB.prepare('SELECT * FROM supplier_accounts WHERE id = ?').bind(supplierId).first();
  assert(account, 'That supplier account could not be found.', 404, 'SUPPLIER_NOT_FOUND');

  if (action === 'toggle') {
    await env.DB.prepare('UPDATE supplier_accounts SET is_active = ?, updated_at = ? WHERE id = ?')
      .bind(asBool(body.is_active), nowIso(), account.id)
      .run();
    return ok({ is_active: Boolean(asBool(body.is_active)) });
  }

  if (action === 'update') {
    const updates = {};
    if (body.name !== undefined) {
      updates.name = cleanText(body.name, 120);
      assert(updates.name, 'Enter a supplier name.', 400, 'INVALID_SUPPLIER');
    }
    if (body.api_base_url !== undefined) {
      const baseUrl = cleanText(body.api_base_url, 300);
      if (baseUrl) assert(/^https:\/\//i.test(baseUrl), 'Supplier base URL must use https.', 400, 'INVALID_SUPPLIER');
      updates.api_base_url = baseUrl || null;
    }
    if (body.notes !== undefined) updates.notes = cleanText(body.notes, 1000) || null;
    if (body.credentials_ref !== undefined) {
      const ref = cleanText(body.credentials_ref, 80);
      if (ref) {
        assert(
          /^[A-Z0-9_]+$/.test(ref),
          'Enter the name of the Worker secret that holds the token (for example AW_DROPSHIP_API_TOKEN). Do not paste the token itself — it is stored as a Worker secret, not in this form.',
          400,
          'INVALID_SUPPLIER'
        );
      }
      updates.credentials_ref = ref || null;
    }
    const columns = Object.keys(updates);
    assert(columns.length, 'No changes were provided.', 400, 'INVALID_SUPPLIER');
    await env.DB.prepare(
      `UPDATE supplier_accounts SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`
    )
      .bind(...columns.map((c) => updates[c]), nowIso(), account.id)
      .run();
    return ok({ updated: true });
  }

  if (action === 'test') {
    const products = await fetchSupplierCatalogue(env, account);
    return ok({ products_found: products.length, base_url: supplierBaseUrl(env, account) });
  }

  if (action === 'sync') {
    return supplierSync(env, account, asBool(body.create_missing_products));
  }

  throw new ApiError('That supplier action is not supported.', 400, 'INVALID_ACTION');
}

async function adminUpload(request, env) {
  const contentType = request.headers.get('content-type') || '';
  assert(contentType.includes('multipart/form-data'), 'Upload a file using multipart/form-data.', 415, 'UNSUPPORTED_MEDIA_TYPE');
  const form = await request.formData();
  const file = form.get('file');
  assert(file && typeof file === 'object' && typeof file.arrayBuffer === 'function', 'Choose an image to upload.', 400, 'NO_FILE');
  assert(file.size > 0 && file.size <= MAX_UPLOAD_BYTES, 'Images must be 8MB or smaller.', 413, 'FILE_TOO_LARGE');

  const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);
  assert(allowed.has(file.type), 'Use a JPEG, PNG, WebP, AVIF or GIF image.', 415, 'UNSUPPORTED_IMAGE');
  assert(env.MEDIA, 'Image storage is not configured.', 503, 'MEDIA_NOT_CONFIGURED');

  const folder = cleanText(form.get('folder'), 40).replace(/[^a-z0-9-]/gi, '') || 'products';
  const safeName = String(file.name || 'image')
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .slice(-80);
  const key = `${folder}/${randomId()}-${safeName}`;
  await env.MEDIA.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { originalName: safeName }
  });

  return ok({ url: `/media/${key}`, key, size: file.size, contentType: file.type }, 201);
}

/* =========================================================================
   Public API
   ========================================================================= */

async function handlePublic(request, env, url, path) {
  const method = request.method;

  if (path === '/health' && method === 'GET') {
    let database = 'ok';
    try {
      await env.DB.prepare('SELECT 1').first();
    } catch {
      database = 'error';
    }
    return ok({
      status: database === 'ok' ? 'ok' : 'degraded',
      checks: {
        database,
        media: Boolean(env.MEDIA),
        session_secret: Boolean(env.SESSION_SECRET),
        admin_configured: Boolean(env.ADMIN_EMAIL && env.ADMIN_PASSWORD)
      }
    });
  }

  if (path === '/store/settings' && method === 'GET') {
    return ok({ settings: await loadPublicSettings(env) });
  }

  if (path === '/store/config' && method === 'GET') {
    const settings = await loadSettings(env);
    const currency = settings['store.currency'] || 'GBP';
    const regions = Array.isArray(settings['shipping.regions']) ? settings['shipping.regions'] : ['GB'];
    const provider = paymentProviderFor(settings);
    return ok({
      store_name: settings['store.name'] || 'Hasswell London',
      currency,
      payment_provider: provider,
      payment_status: provider
        ? { available: true, provider, reason: 'Bank transfer, verified by our team before dispatch.' }
        : {
            available: false,
            reason:
              'Online payment is not available yet. The store owner can enable bank transfer by adding real account details in Settings.'
          },
      shipping_countries: regions,
      shipping_note: settings['shipping.estimate'] || ''
    });
  }

  if (path === '/catalog/categories' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.name, c.slug, c.description, c.image_url, c.sort_order,
              (SELECT count(*) FROM product_categories pc JOIN products p ON p.id = pc.product_id
               WHERE pc.category_id = c.id AND p.status = 'active') AS product_count
       FROM categories c WHERE c.is_active = 1 ORDER BY c.sort_order, c.name`
    ).all();
    return ok({ items: results });
  }

  if (path === '/catalog/products' && method === 'GET') return publicProducts(env, url);
  if (path === '/catalog/product' && method === 'GET') return publicProduct(env, url);
  if (path === '/catalog/stock' && method === 'GET') {
    const productId = cleanText(url.searchParams.get('productId'), 64);
    if (!productId) return ok({ items: [] });
    const { results } = await env.DB.prepare(
      'SELECT variant_id, MAX(0, stock_on_hand - stock_reserved) AS available FROM inventory WHERE product_id = ?'
    )
      .bind(productId)
      .all();
    return ok({ items: results });
  }

  if (path === '/contact' && method === 'POST') {
    assertSameOrigin(request, url);
    const body = await readJson(request);
    const name = cleanText(body.name, 120);
    const email = cleanText(body.email, 254).toLowerCase();
    const subject = cleanText(body.subject, 160) || 'Website enquiry';
    const message = cleanMultiline(body.message, 5000);
    assert(name && email && message, 'Please complete your name, email and message.', 400, 'INVALID_CONTACT');
    assert(isEmail(email), 'Enter a valid email address.', 400, 'INVALID_EMAIL');
    const id = randomId();
    await env.DB.prepare(
      'INSERT INTO contact_messages (id, name, email, subject, message, status) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(id, name, email, subject, message, 'new')
      .run();
    return ok({ received: true, id }, 201);
  }

  if (path === '/newsletter' && method === 'POST') {
    assertSameOrigin(request, url);
    const body = await readJson(request);
    const email = cleanText(body.email, 254).toLowerCase();
    assert(isEmail(email), 'Enter a valid email address.', 400, 'INVALID_EMAIL');
    await env.DB.prepare(
      'INSERT INTO newsletter_subscribers (id, email, source, confirmed) VALUES (?, ?, ?, 1) ON CONFLICT DO NOTHING'
    )
      .bind(randomId(), email, cleanText(body.source, 60) || 'storefront')
      .run();
    return ok({ subscribed: true }, 201);
  }

  if (path === '/cart/validate' && method === 'POST') return cartValidate(request, env);
  if (path === '/checkout/create-order' && method === 'POST') return createOrder(request, env);
  if (path === '/orders/status' && method === 'GET') return orderStatus(env, url);

  if (path === '/checkout/retry-payment' && method === 'POST') {
    throw new ApiError(
      'There is no card payment to retry. Bank-transfer orders are confirmed once we verify your payment.',
      409,
      'PAYMENT_NOT_RETRYABLE'
    );
  }

  throw new ApiError('Not found.', 404, 'NOT_FOUND');
}

async function publicProducts(env, url) {
  const page = Math.max(1, asInt(url.searchParams.get('page'), { min: 1, max: 100000, fallback: 1 }));
  const pageSize = Math.min(48, Math.max(1, asInt(url.searchParams.get('pageSize'), { min: 1, max: 48, fallback: 12 })));
  const search = cleanText(url.searchParams.get('search'), 60);
  const category = cleanText(url.searchParams.get('category'), 80);
  const sort = cleanText(url.searchParams.get('sort'), 20) || 'featured';
  const featured = url.searchParams.get('featured') === '1';
  const best = url.searchParams.get('best') === '1';
  const isNew = url.searchParams.get('new') === '1';
  const inStock = url.searchParams.get('in_stock') === '1';
  const exclude = cleanText(url.searchParams.get('exclude'), 64);

  const where = ["p.status = 'active'"];
  const params = [];
  if (category) {
    where.push(
      'EXISTS (SELECT 1 FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = p.id AND c.slug = ? AND c.is_active = 1)'
    );
    params.push(category);
  }
  if (search) {
    where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.short_description LIKE ? OR p.brand LIKE ?)');
    const like = `%${search.replace(/[%_]/g, ' ')}%`;
    params.push(like, like, like, like);
  }
  if (featured) where.push('p.is_featured = 1');
  if (best) where.push('p.is_best_seller = 1');
  if (isNew) where.push('p.is_new_arrival = 1');
  if (inStock) where.push("p.availability IN ('in_stock','low_stock','preorder')");
  if (exclude) {
    where.push('p.id <> ?');
    params.push(exclude);
  }

  const sortSql = {
    featured: 'p.is_featured DESC, p.published_at DESC',
    newest: 'p.published_at DESC',
    popular: 'p.sales_count DESC',
    price_asc: 'p.price_minor ASC',
    price_desc: 'p.price_minor DESC',
    name_asc: 'p.name ASC'
  }[sort] || 'p.is_featured DESC, p.published_at DESC';

  const clause = `WHERE ${where.join(' AND ')}`;
  const total = await env.DB.prepare(`SELECT count(*) AS count FROM products p ${clause}`).bind(...params).first();
  const { results } = await env.DB.prepare(
    `SELECT p.* FROM products p ${clause} ORDER BY ${sortSql}, p.created_at DESC LIMIT ? OFFSET ?`
  )
    .bind(...params, pageSize, (page - 1) * pageSize)
    .all();

  const items = await attachProductRelations(env, results);
  return ok({
    items,
    total: total.count,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total.count / pageSize))
  });
}

async function publicProduct(env, url) {
  const slug = cleanText(url.searchParams.get('slug'), 120);
  assert(slug, 'A product slug is required.', 400, 'INVALID_SLUG');
  const row = await env.DB.prepare("SELECT * FROM products WHERE slug = ? AND status = 'active'").bind(slug).first();
  if (!row) return ok({ product: null });
  const [product] = await attachProductRelations(env, [row]);
  return ok({ product });
}

async function attachProductRelations(env, rows) {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const [images, links, variants] = await Promise.all([
    env.DB.prepare(
      `SELECT product_id, url, alt, sort_order, is_primary FROM product_images WHERE product_id IN (${placeholders}) ORDER BY is_primary DESC, sort_order`
    ).bind(...ids).all(),
    env.DB.prepare(
      `SELECT pc.product_id, c.id, c.name, c.slug FROM product_categories pc
       JOIN categories c ON c.id = pc.category_id WHERE pc.product_id IN (${placeholders})`
    ).bind(...ids).all(),
    env.DB.prepare(
      `SELECT product_id, id, sku, name, options, price_minor, compare_at_price_minor, availability, is_active, sort_order
       FROM product_variants WHERE product_id IN (${placeholders}) AND is_active = 1 ORDER BY sort_order`
    ).bind(...ids).all()
  ]);

  const imagesBy = new Map();
  for (const row of images.results) {
    if (!imagesBy.has(row.product_id)) imagesBy.set(row.product_id, []);
    imagesBy.get(row.product_id).push(row);
  }
  const linksBy = new Map();
  for (const row of links.results) {
    if (!linksBy.has(row.product_id)) linksBy.set(row.product_id, []);
    linksBy.get(row.product_id).push({ categories: { id: row.id, name: row.name, slug: row.slug } });
  }
  const variantsBy = new Map();
  for (const row of variants.results) {
    if (!variantsBy.has(row.product_id)) variantsBy.set(row.product_id, []);
    variantsBy.get(row.product_id).push({ ...row, options: parseJson(row.options, {}) });
  }

  return rows.map((row) => ({
    ...row,
    product_images: imagesBy.get(row.id) || [],
    product_categories: linksBy.get(row.id) || [],
    product_variants: variantsBy.get(row.id) || []
  }));
}

async function resolveCart(env, requested, settings) {
  const issues = [];
  const items = [];

  for (const entry of requested) {
    const productId = cleanText(entry?.product_id, 64);
    const variantId = cleanText(entry?.variant_id, 64) || null;
    const quantity = Math.min(99, Math.max(1, asInt(entry?.quantity, { min: 1, max: 99, fallback: 1 })));
    if (!productId) continue;

    const product = await env.DB.prepare(
      "SELECT id, name, sku, slug, price_minor, status, availability FROM products WHERE id = ?"
    )
      .bind(productId)
      .first();
    if (!product || product.status !== 'active') {
      issues.push({ code: 'REMOVED', message: 'An item is no longer available and was removed.' });
      continue;
    }

    let variant = null;
    if (variantId) {
      variant = await env.DB.prepare(
        'SELECT id, sku, name, price_minor, availability, is_active FROM product_variants WHERE id = ? AND product_id = ?'
      )
        .bind(variantId, productId)
        .first();
      if (!variant || !variant.is_active) {
        issues.push({ code: 'REMOVED', message: `${product.name} is no longer available in that option.` });
        continue;
      }
    }

    const stock = await env.DB.prepare(
      "SELECT stock_on_hand - stock_reserved AS available FROM inventory WHERE product_id = ? AND COALESCE(variant_id, '') = ?"
    )
      .bind(productId, variantId || '')
      .first();
    const available = stock ? Math.max(0, stock.available) : 0;
    if (available < quantity) {
      issues.push({
        code: 'STOCK',
        message:
          available === 0
            ? `${product.name} is out of stock.`
            : `Only ${available} of ${product.name} remain. Reduce the quantity to continue.`
      });
    }

    const unitPrice = variant ? variant.price_minor : product.price_minor;
    const image = await env.DB.prepare(
      'SELECT url FROM product_images WHERE product_id = ? ORDER BY is_primary DESC, sort_order LIMIT 1'
    )
      .bind(productId)
      .first();

    items.push({
      product_id: productId,
      variant_id: variantId,
      sku: variant ? variant.sku : product.sku,
      slug: product.slug,
      name: product.name,
      variant_name: variant ? variant.name : null,
      image: image?.url || '/assets/products/placeholder.svg',
      quantity,
      unit_price_minor: unitPrice,
      line_total_minor: unitPrice * quantity,
      available
    });
  }

  const subtotal = items.reduce((sum, item) => sum + item.line_total_minor, 0);
  const flat = Number(settings['shipping.flat_rate_minor'] || 0);
  const threshold = Number(settings['shipping.free_threshold_minor'] || 0);
  const shipping = threshold > 0 && subtotal >= threshold ? 0 : flat;
  const regions = Array.isArray(settings['shipping.regions']) ? settings['shipping.regions'] : ['GB'];

  return {
    items,
    subtotal,
    shipping,
    total: subtotal + shipping,
    currency: settings['store.currency'] || 'GBP',
    issues,
    regions
  };
}

async function cartValidate(request, env) {
  assertSameOrigin(request, new URL(request.url));
  const body = await readJson(request);
  const requested = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
  const settings = await loadSettings(env);
  const cart = await resolveCart(env, requested, settings);

  return ok({
    items: cart.items,
    subtotal_minor: cart.subtotal,
    shipping_minor: cart.shipping,
    total_minor: cart.total,
    currency: cart.currency,
    issues: cart.issues,
    removed_count: Math.max(0, requested.length - cart.items.length),
    shipping_countries: cart.regions,
    shipping_note: settings['shipping.estimate'] || '',
    payment_provider: paymentProviderFor(settings)
  });
}

/* -------------------------------------------------------------------------
   Manual bank-transfer checkout

   No card processor is emulated. An order is only created when the owner has
   entered real account details in Settings. Payment is verified by an
   administrator in the dashboard before the order is dispatched.
   ------------------------------------------------------------------------- */

async function orderToken(order, env) {
  if (!env.SESSION_SECRET) throw new ApiError('The server is missing SESSION_SECRET.', 500, 'CONFIGURATION_ERROR');
  return hmac(`order:${order.id}`, env.SESSION_SECRET);
}

async function nextOrderNumber(env) {
  const now = new Date();
  const stamp = [
    String(now.getUTCFullYear()).slice(2),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0')
  ].join('');

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const random = base64UrlEncode(crypto.getRandomValues(new Uint8Array(6)))
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 6)
      .toUpperCase();
    const candidate = `HL-${stamp}-${random}`;
    const exists = await env.DB.prepare('SELECT 1 AS found FROM orders WHERE order_number = ?').bind(candidate).first();
    if (!exists) return candidate;
  }
  throw new ApiError('We could not allocate an order number. Please try again.', 500, 'ORDER_NUMBER_FAILED');
}

function validateCustomer(raw, regions) {
  assert(raw && typeof raw === 'object', 'Enter your delivery details.', 400, 'INVALID_ADDRESS');
  const customer = {
    email: cleanText(raw.email, 254).toLowerCase(),
    phone: cleanText(raw.phone, 40) || null,
    shipping_name: cleanText(raw.shipping_name, 160),
    shipping_line1: cleanText(raw.shipping_line1, 200),
    shipping_line2: cleanText(raw.shipping_line2, 200) || null,
    shipping_city: cleanText(raw.shipping_city, 120),
    shipping_region: cleanText(raw.shipping_region, 120) || null,
    shipping_postcode: cleanText(raw.shipping_postcode, 20).toUpperCase(),
    shipping_country: cleanText(raw.shipping_country, 2).toUpperCase() || 'GB',
    delivery_notes: cleanMultiline(raw.delivery_notes, 500) || null
  };

  assert(isEmail(customer.email), 'Enter a valid email address.', 400, 'INVALID_EMAIL', { field: 'email' });
  assert(customer.shipping_name.length >= 2, 'Enter the recipient’s full name.', 400, 'INVALID_ADDRESS', { field: 'shipping_name' });
  assert(customer.shipping_line1, 'Enter the first line of the address.', 400, 'INVALID_ADDRESS', { field: 'shipping_line1' });
  assert(customer.shipping_city, 'Enter a town or city.', 400, 'INVALID_ADDRESS', { field: 'shipping_city' });
  assert(customer.shipping_postcode, 'Enter a postcode.', 400, 'INVALID_ADDRESS', { field: 'shipping_postcode' });
  assert(
    regions.includes(customer.shipping_country),
    'We do not currently deliver to that country.',
    400,
    'INVALID_ADDRESS',
    { field: 'shipping_country' }
  );
  return customer;
}

async function releaseReservations(env, items) {
  for (const item of items) {
    await env.DB.prepare(
      `UPDATE inventory SET stock_reserved = MAX(0, stock_reserved - ?), updated_at = ?
       WHERE product_id = ? AND COALESCE(variant_id, '') = ?`
    )
      .bind(item.quantity, nowIso(), item.product_id, item.variant_id || '')
      .run();
  }
}

async function createOrder(request, env) {
  assertSameOrigin(request, new URL(request.url));
  const settings = await loadSettings(env);
  const instructions = manualPaymentDetails(settings);
  if (!instructions) {
    throw new ApiError(
      'Online payment is not available yet. Please contact us to place an order, or add bank-transfer details in the admin settings.',
      503,
      'PAYMENTS_NOT_CONFIGURED'
    );
  }

  const body = await readJson(request);
  const requested = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
  assert(requested.length, 'Your bag is empty.', 400, 'CART_EMPTY');
  const regions = Array.isArray(settings['shipping.regions']) ? settings['shipping.regions'] : ['GB'];
  const customer = validateCustomer(body.customer, regions);
  const idempotencyKey = cleanText(request.headers.get('idempotency-key'), 100) || null;

  const existingForKey = async () => {
    if (!idempotencyKey) return null;
    return env.DB.prepare('SELECT * FROM orders WHERE idempotency_key = ?').bind(idempotencyKey).first();
  };

  const replay = await existingForKey();
  if (replay) {
    return ok({
      order_number: replay.order_number,
      access_token: await orderToken(replay, env),
      total_minor: replay.total_minor,
      currency: replay.currency,
      payment: { provider: replay.payment_provider }
    });
  }

  const cart = await resolveCart(env, requested, settings);
  if (cart.issues.some((issue) => issue.code === 'STOCK')) {
    throw new ApiError('One of the pieces in your bag is no longer available in that quantity.', 409, 'INSUFFICIENT_STOCK');
  }
  if (cart.issues.some((issue) => issue.code === 'REMOVED')) {
    throw new ApiError('One of the pieces in your bag is no longer available. Please review your bag.', 409, 'PRODUCT_UNAVAILABLE');
  }
  assert(cart.items.length, 'Your bag is empty.', 400, 'CART_EMPTY');

  const orderId = randomId();
  const reserved = [];
  let orderNumber;

  try {
    for (const item of cart.items) {
      const result = await env.DB.prepare(
        `UPDATE inventory SET stock_reserved = stock_reserved + ?, updated_at = ?
         WHERE product_id = ? AND COALESCE(variant_id, '') = ? AND stock_on_hand - stock_reserved >= ?`
      )
        .bind(item.quantity, nowIso(), item.product_id, item.variant_id || '', item.quantity)
        .run();
      if (!result.meta?.changes) {
        throw new ApiError(`${item.name} no longer has enough stock.`, 409, 'INSUFFICIENT_STOCK');
      }
      reserved.push(item);
      await env.DB.prepare(
        `INSERT INTO inventory_movements
           (id, product_id, variant_id, delta_reserved, reason, reference_type, reference_id, note, actor)
         VALUES (?, ?, ?, ?, 'order_reservation', 'order', ?, 'Reserved at checkout.', 'customer')`
      )
        .bind(randomId(), item.product_id, item.variant_id, item.quantity, orderId)
        .run();
    }

    orderNumber = await nextOrderNumber(env);
    const placedAt = nowIso();
    const statements = [
      env.DB.prepare(
        `INSERT INTO orders
           (id, order_number, email, phone, shipping_name, shipping_line1, shipping_line2,
            shipping_city, shipping_region, shipping_postcode, shipping_country, delivery_notes,
            subtotal_minor, shipping_minor, discount_minor, total_minor, currency,
            payment_status, fulfilment_status, status, payment_provider, placed_at, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'pending', 'unfulfilled',
                 'pending_payment', 'manual', ?, ?)`
      ).bind(
        orderId,
        orderNumber,
        customer.email,
        customer.phone,
        customer.shipping_name,
        customer.shipping_line1,
        customer.shipping_line2,
        customer.shipping_city,
        customer.shipping_region,
        customer.shipping_postcode,
        customer.shipping_country,
        customer.delivery_notes,
        cart.subtotal,
        cart.shipping,
        cart.total,
        cart.currency,
        placedAt,
        idempotencyKey
      ),
      ...cart.items.map((item) =>
        env.DB.prepare(
          `INSERT INTO order_items
             (id, order_id, product_id, variant_id, name, variant_name, sku, quantity, unit_price_minor, line_total_minor)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          randomId(),
          orderId,
          item.product_id,
          item.variant_id,
          item.name,
          item.variant_name,
          item.sku,
          item.quantity,
          item.unit_price_minor,
          item.line_total_minor
        )
      ),
      env.DB.prepare(
        `INSERT INTO order_events (id, order_id, event_type, message, actor)
         VALUES (?, ?, 'order_created', ?, 'customer')`
      ).bind(randomId(), orderId, `Order placed for ${cart.currency} ${(cart.total / 100).toFixed(2)}.`)
    ];

    await env.DB.batch(statements);
  } catch (error) {
    await releaseReservations(env, reserved);

    // A concurrent retry may have won the idempotency race. Return that order
    // rather than surfacing a constraint error to the customer.
    const replayAfterRace = await existingForKey();
    if (replayAfterRace) {
      return ok({
        order_number: replayAfterRace.order_number,
        access_token: await orderToken(replayAfterRace, env),
        total_minor: replayAfterRace.total_minor,
        currency: replayAfterRace.currency,
        payment: { provider: replayAfterRace.payment_provider }
      });
    }
    throw error;
  }

  // The order exists at this point. Availability is a derived cache, so a
  // failure here must never release the reservation or fail the request.
  for (const productId of new Set(cart.items.map((item) => item.product_id))) {
    try {
      await refreshAvailability(env, productId);
    } catch (error) {
      console.error('[worker] availability refresh failed:', error);
    }
  }

  return ok(
    {
      order_number: orderNumber,
      access_token: await orderToken({ id: orderId }, env),
      total_minor: cart.total,
      currency: cart.currency,
      payment: { provider: 'manual', instructions }
    },
    201
  );
}

async function orderStatus(env, url) {
  const orderNumber = cleanText(url.searchParams.get('order'), 40);
  const token = cleanText(url.searchParams.get('token'), 300);
  assert(orderNumber && token, 'The order link is incomplete.', 400, 'INVALID_ORDER_LINK');

  const order = await env.DB.prepare('SELECT * FROM orders WHERE order_number = ?').bind(orderNumber).first();
  if (!order) throw new ApiError('That order could not be found.', 404, 'ORDER_NOT_FOUND');
  if (!timingSafeEqual(token, await orderToken(order, env))) {
    throw new ApiError('That order link is not valid.', 403, 'FORBIDDEN');
  }

  const [items, events] = await Promise.all([
    env.DB.prepare(
      'SELECT name, variant_name, quantity, unit_price_minor, line_total_minor FROM order_items WHERE order_id = ? ORDER BY created_at'
    )
      .bind(order.id)
      .all(),
    env.DB.prepare(
      'SELECT event_type, message, created_at FROM order_events WHERE order_id = ? ORDER BY created_at DESC LIMIT 40'
    )
      .bind(order.id)
      .all()
  ]);

  const settings = await loadSettings(env);
  const instructions =
    order.payment_provider === 'manual' && order.payment_status === 'pending' && order.status === 'pending_payment'
      ? manualPaymentDetails(settings)
      : null;

  return ok({
    order: {
      order_number: order.order_number,
      status: order.status,
      payment_status: order.payment_status,
      paid_at: order.paid_at,
      created_at: order.created_at,
      currency: order.currency,
      subtotal_minor: order.subtotal_minor,
      shipping_minor: order.shipping_minor,
      total_minor: order.total_minor,
      email: order.email,
      items: items.results,
      events: events.results,
      shipping: {
        name: order.shipping_name,
        line1: order.shipping_line1,
        line2: order.shipping_line2,
        city: order.shipping_city,
        region: order.shipping_region,
        postcode: order.shipping_postcode,
        country: order.shipping_country
      },
      tracking: order.tracking_number
        ? { carrier: order.carrier, number: order.tracking_number, url: order.tracking_url }
        : null,
      payment: {
        provider: order.payment_provider,
        instructions: instructions || undefined
      }
    }
  });
}

/* =========================================================================
   SEO endpoints (the previous Vercel functions no longer exist)
   ========================================================================= */

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function handleSitemap(env, url) {
  const base = url.origin;
  const [products, categories] = await Promise.all([
    env.DB.prepare("SELECT slug, updated_at FROM products WHERE status = 'active' ORDER BY updated_at DESC").all(),
    env.DB.prepare('SELECT slug, updated_at FROM categories WHERE is_active = 1 ORDER BY sort_order').all()
  ]);

  const staticPaths = [
    ['/', 'weekly', '1.0'],
    ['/shop', 'daily', '0.9'],
    ['/about', 'monthly', '0.5'],
    ['/contact', 'monthly', '0.5'],
    ['/delivery-returns', 'monthly', '0.4'],
    ['/faqs', 'monthly', '0.4'],
    ['/privacy', 'yearly', '0.3'],
    ['/cookies', 'yearly', '0.3'],
    ['/terms', 'yearly', '0.3']
  ];

  const entries = [
    ...staticPaths.map(
      ([path, changefreq, priority]) =>
        `  <url><loc>${base}${path}</loc><changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`
    ),
    ...categories.results.map(
      (row) =>
        `  <url><loc>${base}/shop?category=${encodeURIComponent(row.slug)}</loc><lastmod>${String(
          row.updated_at
        ).slice(0, 10)}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>`
    ),
    ...products.results.map(
      (row) =>
        `  <url><loc>${base}/product/${encodeURIComponent(row.slug)}</loc><lastmod>${String(
          row.updated_at
        ).slice(0, 10)}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`
    )
  ];

  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join(
      '\n'
    )}\n</urlset>\n`,
    {
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        'cache-control': 'public, max-age=3600',
        'x-content-type-options': 'nosniff'
      }
    }
  );
}

function handleRobots(url) {
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /api/',
    'Disallow: /cart',
    'Disallow: /checkout',
    'Disallow: /order-confirmation',
    '',
    `Sitemap: ${url.origin}/sitemap.xml`,
    ''
  ].join('\n');
  return new Response(body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=3600'
    }
  });
}

/* =========================================================================
   R2 media
   ========================================================================= */

async function handleMedia(request, env, url) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const key = decodeURIComponent(url.pathname.replace(/^\/media\//, ''));
  if (!key || key.includes('..')) return new Response('Not found', { status: 404 });

  const object = await env.MEDIA.get(key);
  if (!object) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'public, max-age=31536000, immutable');
  headers.set('x-content-type-options', 'nosniff');
  if (!headers.has('content-type')) headers.set('content-type', 'application/octet-stream');

  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(object.body, { status: 200, headers });
}

/* =========================================================================
   Entry point
   ========================================================================= */

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduledSupplierSync(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);

    try {
      if (url.pathname.startsWith('/api/')) {
        const path = url.pathname.replace(/^\/api/, '') || '/';
        if (path === '/admin' || path.startsWith('/admin/')) {
          const segments = path.replace(/^\/admin\/?/, '').split('/').filter(Boolean);
          return await handleAdmin(request, env, url, segments);
        }
        return await handlePublic(request, env, url, path);
      }

      if (url.pathname === '/sitemap.xml' && request.method === 'GET') return handleSitemap(env, url);
      if (url.pathname === '/robots.txt' && request.method === 'GET') return handleRobots(url);

      if (url.pathname.startsWith('/media/')) return await handleMedia(request, env, url);

      return env.ASSETS.fetch(request);
    } catch (error) {
      if (!(error instanceof ApiError)) console.error('[worker]', error);
      return fail(error);
    }
  }
};

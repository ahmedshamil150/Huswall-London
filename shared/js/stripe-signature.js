/**
 * Stripe webhook signature verification.
 *
 * Stripe signs `${timestamp}.${rawBody}` with the endpoint's signing secret and
 * sends `t=<timestamp>,v1=<hex signature>` (sometimes several v1 values while a
 * secret is being rolled). Verification must use the raw request body, before
 * any JSON parsing.
 */

function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a, b) {
  const left = String(a);
  const right = String(b);
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export async function stripeSignature(payload, timestamp, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`)
  );
  return toHex(new Uint8Array(signature));
}

export async function verifyStripeSignature({
  payload,
  header,
  secret,
  toleranceSeconds = 300,
  now = Date.now()
}) {
  if (!payload || !header || !secret) return false;

  const parts = {};
  const signatures = [];
  for (const piece of String(header).split(',')) {
    const index = piece.indexOf('=');
    if (index === -1) continue;
    const key = piece.slice(0, index).trim();
    const value = piece.slice(index + 1).trim();
    if (key === 'v1') signatures.push(value);
    else parts[key] = value;
  }

  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || !signatures.length) return false;
  if (Math.abs(Math.floor(now / 1000) - timestamp) > Math.max(0, toleranceSeconds)) return false;

  const expected = await stripeSignature(payload, String(parts.t), secret);
  return signatures.some((signature) => constantTimeEqual(signature, expected));
}

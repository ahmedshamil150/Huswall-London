import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyStripeSignature } from '../shared/js/stripe-signature.js';

const SECRET = 'whsec_test_secret';
const PAYLOAD = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });

function sign(payload, timestamp, secret = SECRET) {
  return createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
}

test('a correctly signed Stripe webhook verifies', async () => {
  const timestamp = Math.floor(Date.now() / 1000);
  const header = `t=${timestamp},v1=${sign(PAYLOAD, timestamp)}`;
  assert.equal(await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET }), true);
});

test('a tampered payload fails verification', async () => {
  const timestamp = Math.floor(Date.now() / 1000);
  const header = `t=${timestamp},v1=${sign(PAYLOAD, timestamp)}`;
  assert.equal(
    await verifyStripeSignature({ payload: `${PAYLOAD} `, header, secret: SECRET }),
    false
  );
});

test('the wrong secret fails verification', async () => {
  const timestamp = Math.floor(Date.now() / 1000);
  const header = `t=${timestamp},v1=${sign(PAYLOAD, timestamp, 'whsec_other')}`;
  assert.equal(await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET }), false);
});

test('stale timestamps are rejected', async () => {
  const timestamp = Math.floor(Date.now() / 1000) - 3600;
  const header = `t=${timestamp},v1=${sign(PAYLOAD, timestamp)}`;
  assert.equal(await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET }), false);
});

test('multiple v1 signatures are accepted while a secret is rolled', async () => {
  const timestamp = Math.floor(Date.now() / 1000);
  const good = sign(PAYLOAD, timestamp);
  const header = `t=${timestamp},v1=deadbeef,v1=${good}`;
  assert.equal(await verifyStripeSignature({ payload: PAYLOAD, header, secret: SECRET }), true);
});

test('missing signature or secret is rejected', async () => {
  assert.equal(await verifyStripeSignature({ payload: PAYLOAD, header: '', secret: SECRET }), false);
  assert.equal(await verifyStripeSignature({ payload: PAYLOAD, header: 't=1,v1=abc', secret: '' }), false);
});

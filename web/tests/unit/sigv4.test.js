import assert from 'node:assert/strict';
import { test } from 'node:test';

import { presignIotUrl } from '../../src/shared/sigv4.js';

const input = {
  endpoint: 'abc-ats.iot.us-east-2.amazonaws.com',
  region: 'us-east-2',
  credentials: {
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    sessionToken: 'token+/=',
  },
  now: new Date('2026-11-22T21:40:00.123Z'),
};

test('signature matches an independent Python implementation', async () => {
  const url = new URL(await presignIotUrl(input));

  // Expected value computed with hmac/hashlib from the Python standard library
  assert.equal(url.searchParams.get('X-Amz-Signature'), 'b0ed863d37a498890620c2e4614292c8aeb190e33af38a710a3e308dbe0d968d');
  assert.equal(url.searchParams.get('X-Amz-Date'), '20261122T214000Z');
  assert.equal(url.searchParams.get('X-Amz-Credential'), 'AKIDEXAMPLE/20261122/us-east-2/iotdevicegateway/aws4_request');
});

test('url targets the MQTT websocket path and carries the encoded session token', async () => {
  const url = await presignIotUrl(input);

  assert.ok(url.startsWith('wss://abc-ats.iot.us-east-2.amazonaws.com/mqtt?'));
  assert.ok(url.endsWith('&X-Amz-Security-Token=token%2B%2F%3D'));
});

test('session token is optional', async () => {
  const { sessionToken, ...credentials } = input.credentials;

  const url = await presignIotUrl({ ...input, credentials });

  assert.ok(!url.includes('X-Amz-Security-Token'));
});

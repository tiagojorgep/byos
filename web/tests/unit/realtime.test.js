import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { createRealtime, reconnectDelay } from '../../src/shared/realtime.js';

const credentials = { accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'ST' };

// Minimal stand-in for an mqtt.js client
class FakeClient extends EventEmitter {
  connected = true;
  subscribed = [];
  published = [];
  ended = false;
  subscribe(topic, options, callback) {
    this.subscribed.push({ topic, options });
    callback?.(null);
  }
  publish(topic, payload, options, callback) {
    this.published.push({ topic, payload, options });
    callback(null);
  }
  end(_force, _options, callback) {
    this.ended = true;
    callback();
  }
}

function setup(overrides = {}) {
  const clients = [];
  const statuses = [];
  const messages = [];
  const urls = [];
  const realtime = createRealtime({
    mqttLib: {
      connect(url, options) {
        urls.push({ url, options });
        const client = new FakeClient();
        clients.push(client);
        return client;
      },
    },
    endpoint: 'abc-ats.iot.us-east-2.amazonaws.com',
    region: 'us-east-2',
    clientId: 'viewer-abcde12345-xyz',
    getCredentials: async () => credentials,
    subscriptions: ['presentation/abcde12345/state'],
    onStatus: (status) => statuses.push(status),
    onMessage: (topic, payload) => messages.push({ topic, payload }),
    ...overrides,
  });
  return { realtime, clients, statuses, messages, urls };
}

test('connects with a presigned url and subscribes once connected', async () => {
  const { realtime, clients, statuses, urls } = setup();

  await realtime.connect();
  clients[0].emit('connect');

  assert.match(urls[0].url, /^wss:\/\/abc-ats\.iot\.us-east-2\.amazonaws\.com\/mqtt\?/);
  assert.equal(urls[0].options.clientId, 'viewer-abcde12345-xyz');
  assert.equal(urls[0].options.reconnectPeriod, 0);
  assert.deepEqual(clients[0].subscribed, [{ topic: 'presentation/abcde12345/state', options: { qos: 1 } }]);
  assert.deepEqual(statuses, ['connecting', 'connected']);
  await realtime.disconnect();
});

test('forwards messages as strings', async () => {
  const { realtime, clients, messages } = setup();
  await realtime.connect();

  clients[0].emit('message', 'presentation/abcde12345/state', Buffer.from('{"slide":1}'));

  assert.deepEqual(messages, [{ topic: 'presentation/abcde12345/state', payload: '{"slide":1}' }]);
  await realtime.disconnect();
});

test('publishes with qos 1 and the retain flag', async () => {
  const { realtime, clients } = setup();
  await realtime.connect();

  await realtime.publish('t', 'payload', { retain: true });

  assert.deepEqual(clients[0].published[0].options, { qos: 1, retain: true });
  await realtime.disconnect();
});

test('publish fails when not connected', async () => {
  const { realtime } = setup();

  await assert.rejects(realtime.publish('t', 'x'), /Not connected/);
});

test('publish times out when the broker never acknowledges', async () => {
  const { realtime, clients } = setup();
  await realtime.connect();
  clients[0].publish = () => {};

  await assert.rejects(realtime.publish('t', 'x', { timeoutMs: 20 }), /timed out/);
  await realtime.disconnect();
});

test('publish surfaces broker errors', async () => {
  const { realtime, clients } = setup();
  await realtime.connect();
  clients[0].publish = (_topic, _payload, _options, callback) => callback(new Error('denied'));

  await assert.rejects(realtime.publish('t', 'x'), /denied/);
  await realtime.disconnect();
});

test('reconnects after a close with fresh credentials, and not after disconnect', async () => {
  let credentialCalls = 0;
  const { realtime, clients, statuses } = setup({
    getCredentials: async () => {
      credentialCalls += 1;
      return credentials;
    },
  });
  await realtime.connect();

  clients[0].emit('close');
  await new Promise((resolve) => setTimeout(resolve, 1100));

  assert.equal(clients.length, 2);
  assert.equal(credentialCalls, 2);
  assert.ok(statuses.includes('reconnecting'));

  await realtime.disconnect();
  clients[1].emit('close');
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(clients.length, 2);
  assert.equal(statuses.at(-1), 'closed');
});

test('credential failures are reported and retried', async () => {
  const errors = [];
  const { realtime, statuses } = setup({
    getCredentials: async () => {
      throw new Error('boom');
    },
    onError: (error) => errors.push(error.message),
  });

  await realtime.connect();
  await realtime.disconnect();

  assert.deepEqual(errors, ['boom']);
  assert.ok(statuses.includes('reconnecting'));
});

test('disconnect resolves for a client the broker already closed', async () => {
  const { realtime, clients } = setup();
  await realtime.connect();
  clients[0].connected = false;
  clients[0].end = function (force) {
    this.forced = force;
  };

  await realtime.disconnect();

  assert.equal(clients[0].forced, true);
});

test('reconnect delay grows exponentially and is capped', () => {
  assert.equal(reconnectDelay(0, () => 0), 500);
  assert.equal(reconnectDelay(0, () => 1), 1000);
  assert.equal(reconnectDelay(2, () => 1), 4000);
  assert.equal(reconnectDelay(20, () => 1), 15000);
});

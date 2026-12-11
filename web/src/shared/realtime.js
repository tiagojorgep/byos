// MQTT over WebSocket client for AWS IoT Core with its own reconnect loop.
//
// The presigned URL is short-lived and mqtt.js cannot refresh it asynchronously, so
// every (re)connection signs a new URL with credentials from getCredentials().

import { presignIotUrl } from './sigv4.js';

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 15000;
const PUBLISH_TIMEOUT_MS = 5000;

export function reconnectDelay(attempt, random = Math.random) {
  const exponential = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
  return exponential / 2 + random() * (exponential / 2);
}

// status values: connecting, connected, reconnecting, closed
export function createRealtime({
  mqttLib,
  endpoint,
  region,
  clientId,
  getCredentials,
  subscriptions = [],
  onMessage = () => {},
  onStatus = () => {},
  onError = () => {},
}) {
  let client = null;
  let stopped = true;
  let attempt = 0;
  let timer = null;

  async function open() {
    if (stopped) return;
    try {
      const credentials = await getCredentials();
      const url = await presignIotUrl({ endpoint, region, credentials });
      if (stopped) return;
      client = mqttLib.connect(url, {
        clientId,
        protocolVersion: 4,
        clean: true,
        keepalive: 30,
        connectTimeout: 10000,
        reconnectPeriod: 0,
      });
    } catch (error) {
      onError(error);
      scheduleReconnect();
      return;
    }

    const current = client;
    current.on('connect', () => {
      attempt = 0;
      onStatus('connected');
      for (const topic of subscriptions) {
        current.subscribe(topic, { qos: 1 }, (error) => error && onError(error));
      }
    });
    current.on('message', (topic, payload) => onMessage(topic, payload.toString()));
    current.on('error', onError);
    current.on('close', () => {
      if (current === client) scheduleReconnect();
    });
  }

  function scheduleReconnect() {
    if (stopped) return;
    onStatus('reconnecting');
    clearTimeout(timer);
    timer = setTimeout(open, reconnectDelay(attempt));
    attempt += 1;
  }

  return {
    connect() {
      stopped = false;
      attempt = 0;
      onStatus('connecting');
      return open();
    },
    publish(topic, payload, { retain = false, qos = 1, timeoutMs = PUBLISH_TIMEOUT_MS } = {}) {
      return new Promise((resolve, reject) => {
        if (!client || !client.connected) {
          reject(new Error('Not connected.'));
          return;
        }
        // The broker drops the connection on unauthorized publishes and a reconnect replaces
        // the client, so the QoS 1 callback may never fire. The timeout bounds the wait.
        const timeout = setTimeout(() => reject(new Error('Publish timed out.')), timeoutMs);
        client.publish(topic, payload, { qos, retain }, (error) => {
          clearTimeout(timeout);
          if (error) reject(error);
          else resolve();
        });
      });
    },
    disconnect() {
      stopped = true;
      clearTimeout(timer);
      const closing = client;
      client = null;
      onStatus('closed');
      if (!closing) return Promise.resolve();
      // mqtt.js never calls the end() callback on a client that is already closed
      if (!closing.connected) {
        closing.end(true);
        return Promise.resolve();
      }
      return new Promise((resolve) => closing.end(false, {}, resolve));
    },
  };
}

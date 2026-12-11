// SigV4 query-string signing for AWS IoT Core MQTT over WebSocket (WebCrypto, no dependencies).

const SERVICE = 'iotdevicegateway';
const ALGORITHM = 'AWS4-HMAC-SHA256';
const encoder = new TextEncoder();

const toHex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

async function hmac(key, text) {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(text));
}

async function signingKey(secretAccessKey, dateStamp, region) {
  let key = await hmac(encoder.encode(`AWS4${secretAccessKey}`), dateStamp);
  for (const part of [region, SERVICE, 'aws4_request']) {
    key = await hmac(key, part);
  }
  return key;
}

// The session token is appended after signing: IoT Core does not include it in the signature.
export async function presignIotUrl({ endpoint, region, credentials, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${region}/${SERVICE}/aws4_request`;

  const query = [
    ['X-Amz-Algorithm', ALGORITHM],
    ['X-Amz-Credential', `${credentials.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-SignedHeaders', 'host'],
  ]
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');

  const canonicalRequest = ['GET', '/mqtt', query, `host:${endpoint}`, '', 'host', await sha256Hex('')].join('\n');
  const stringToSign = [ALGORITHM, amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');
  const key = await signingKey(credentials.secretAccessKey, dateStamp, region);
  const signature = toHex(await hmac(key, stringToSign));

  const token = credentials.sessionToken ? `&X-Amz-Security-Token=${encodeURIComponent(credentials.sessionToken)}` : '';
  return `wss://${endpoint}/mqtt?${query}&X-Amz-Signature=${signature}${token}`;
}

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AuthError, getCredentials, login, refresh } from '../../src/shared/cognito.js';

const config = {
  region: 'us-east-2',
  userPoolId: 'us-east-2_pool',
  userPoolClientId: 'client',
  identityPoolId: 'us-east-2:pool',
};

// Builds a fetch stub that returns the queued responses in order and records the calls
function fakeFetch(...responses) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, target: init.headers['X-Amz-Target'], body: JSON.parse(init.body) });
    const { status = 200, body } = responses.shift();
    return { ok: status < 300, status, json: async () => body };
  };
  return { fetchFn, calls };
}

test('login returns tokens with an absolute expiry', async () => {
  const { fetchFn, calls } = fakeFetch({
    body: { AuthenticationResult: { IdToken: 'id', RefreshToken: 'refresh', ExpiresIn: 3600 } },
  });

  const tokens = await login(config, 'a@b.c', 'secret', { fetchFn, now: () => 1000 });

  assert.deepEqual(tokens, { idToken: 'id', refreshToken: 'refresh', expiresAt: 3_601_000 });
  assert.equal(calls[0].url, 'https://cognito-idp.us-east-2.amazonaws.com/');
  assert.equal(calls[0].body.AuthFlow, 'USER_PASSWORD_AUTH');
});

test('login hides the reason behind a generic message', async () => {
  const { fetchFn } = fakeFetch({ status: 400, body: { __type: 'UserNotFoundException' } });

  await assert.rejects(login(config, 'a@b.c', 'x', { fetchFn }), new AuthError('Invalid email or password.'));
});

test('login rejects challenges it cannot handle', async () => {
  const { fetchFn } = fakeFetch({ body: { ChallengeName: 'NEW_PASSWORD_REQUIRED' } });

  await assert.rejects(login(config, 'a@b.c', 'x', { fetchFn }), AuthError);
});

test('refresh keeps the previous refresh token', async () => {
  const { fetchFn } = fakeFetch({ body: { AuthenticationResult: { IdToken: 'id2', ExpiresIn: 60 } } });

  const tokens = await refresh(config, 'refresh-1', { fetchFn, now: () => 0 });

  assert.equal(tokens.refreshToken, 'refresh-1');
  assert.equal(tokens.idToken, 'id2');
});

test('presenter credentials use the user pool login', async () => {
  const { fetchFn, calls } = fakeFetch(
    { body: { IdentityId: 'us-east-2:identity' } },
    { body: { Credentials: { AccessKeyId: 'AK', SecretKey: 'SK', SessionToken: 'ST', Expiration: 2000 } } },
  );

  const result = await getCredentials(config, { idToken: 'id' }, { fetchFn });

  const loginKey = 'cognito-idp.us-east-2.amazonaws.com/us-east-2_pool';
  assert.deepEqual(calls[0].body.Logins, { [loginKey]: 'id' });
  assert.equal(result.identityId, 'us-east-2:identity');
  assert.deepEqual(result.credentials, { accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'ST' });
  assert.equal(result.expiresAt, 2_000_000);
});

test('viewer credentials skip GetId when the identity is cached and send no logins', async () => {
  const { fetchFn, calls } = fakeFetch({
    body: { Credentials: { AccessKeyId: 'AK', SecretKey: 'SK', SessionToken: 'ST', Expiration: 1 } },
  });

  const result = await getCredentials(config, { identityId: 'us-east-2:cached' }, { fetchFn });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, 'AWSCognitoIdentityService.GetCredentialsForIdentity');
  assert.equal(calls[0].body.Logins, undefined);
  assert.equal(result.identityId, 'us-east-2:cached');
});

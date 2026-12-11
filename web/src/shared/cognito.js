// Minimal Cognito client over fetch: user pool login and identity pool credentials.

export class AuthError extends Error {}

const FRIENDLY_ERRORS = {
  NotAuthorizedException: 'Invalid email or password.',
  UserNotFoundException: 'Invalid email or password.',
  PasswordResetRequiredException: 'Password reset is required.',
  UserNotConfirmedException: 'Account is not confirmed.',
  TooManyRequestsException: 'Too many attempts. Try again in a moment.',
  LimitExceededException: 'Too many attempts. Try again in a moment.',
};

async function call(service, target, body, region, fetchFn) {
  const response = await fetchFn(`https://${service}.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': target,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const type = String(data.__type || '').split('#').pop();
    throw new AuthError(FRIENDLY_ERRORS[type] || 'Authentication failed.');
  }
  return data;
}

function toTokens(result, previousRefreshToken, now) {
  return {
    idToken: result.IdToken,
    refreshToken: result.RefreshToken || previousRefreshToken,
    expiresAt: now() + result.ExpiresIn * 1000,
  };
}

export async function login(config, email, password, { fetchFn = fetch, now = Date.now } = {}) {
  const data = await call(
    'cognito-idp',
    'AWSCognitoIdentityProviderService.InitiateAuth',
    {
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: config.userPoolClientId,
      AuthParameters: { USERNAME: email, PASSWORD: password },
    },
    config.region,
    fetchFn,
  );
  if (!data.AuthenticationResult) {
    throw new AuthError('Additional authentication steps are not supported.');
  }
  return toTokens(data.AuthenticationResult, null, now);
}

export async function refresh(config, refreshToken, { fetchFn = fetch, now = Date.now } = {}) {
  const data = await call(
    'cognito-idp',
    'AWSCognitoIdentityProviderService.InitiateAuth',
    {
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: config.userPoolClientId,
      AuthParameters: { REFRESH_TOKEN: refreshToken },
    },
    config.region,
    fetchFn,
  );
  return toTokens(data.AuthenticationResult, refreshToken, now);
}

// Pass idToken for the authenticated (presenter) role, or null for the anonymous (viewer) role.
export async function getCredentials(config, { idToken = null, identityId = null } = {}, { fetchFn = fetch } = {}) {
  const logins = idToken ? { [`cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`]: idToken } : undefined;
  let resolvedIdentityId = identityId;
  if (!resolvedIdentityId) {
    const identity = await call(
      'cognito-identity',
      'AWSCognitoIdentityService.GetId',
      { IdentityPoolId: config.identityPoolId, Logins: logins },
      config.region,
      fetchFn,
    );
    resolvedIdentityId = identity.IdentityId;
  }
  const data = await call(
    'cognito-identity',
    'AWSCognitoIdentityService.GetCredentialsForIdentity',
    { IdentityId: resolvedIdentityId, Logins: logins },
    config.region,
    fetchFn,
  );
  return {
    identityId: resolvedIdentityId,
    credentials: {
      accessKeyId: data.Credentials.AccessKeyId,
      secretAccessKey: data.Credentials.SecretKey,
      sessionToken: data.Credentials.SessionToken,
    },
    expiresAt: data.Credentials.Expiration * 1000,
  };
}

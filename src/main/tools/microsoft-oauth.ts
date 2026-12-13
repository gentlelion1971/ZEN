// Microsoft OAuth2 (device-code flow) for Outlook / Hotmail mail access.
//
// Why this exists: Microsoft turned off password (basic-auth) login for
// IMAP in Exchange Online in 2023. A Hotmail/Outlook mailbox now answers
// a plain LOGIN with "Login is disabled" no matter how correct the
// password is — the only supported way in is OAuth2 with the XOAUTH2
// mechanism. Gmail and Yahoo still accept app passwords, so this module
// is only used for Outlook / Hotmail accounts.
//
// Flow (device code, no redirect server needed):
//   1. POST /consumers/oauth2/v2.0/devicecode -> user code + verification URL
//   2. The user opens microsoft.com/devicelogin and enters the code
//   3. Poll /consumers/oauth2/v2.0/token until the user approves
//   4. The refresh token is stored encrypted (Windows Credential Manager);
//      the access token lives only in memory and is refreshed on demand.
// The app needs a Microsoft Client ID: a free app registration at
// portal.azure.com (App registrations -> New registration, personal
// Microsoft accounts, "Allow public client flows" on). The client ID is
// stored in Settings under key "ms_client_id".
// All code, comments, log messages and docs in this project are English only.

import { getSecret, setSecret, deleteSecret } from '../credentials.js';
import { getSetting } from '../store.js';

export const MS_AUTHORITY = 'https://login.microsoftonline.com/consumers';
/** Delegated scopes for mail: IMAP + SMTP + offline access (refresh tokens).
 *  openid/profile are included so the token response carries an id_token
 *  with the signed-in email address. */
export const MS_SCOPES =
  'openid profile offline_access https://outlook.office365.com/IMAP.AccessAsUser.All https://outlook.office365.com/SMTP.Send';

/** Key under which the Microsoft Client ID is stored in Settings. */
export const MS_CLIENT_ID_SETTING = 'ms_client_id';

export function getMicrosoftClientId(): string {
  return getSetting(MS_CLIENT_ID_SETTING, '').trim();
}

export function refreshTokenKey(accountId: string): string {
  return `ms-oauth-refresh-${accountId}`;
}

export interface DeviceCodeInfo {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  deviceCode: string;
  expiresIn: number;
  interval: number;
}

export interface TokenResult {
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  expiresIn: number;
}

async function postForm(url: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const err = (data.error as string) || `HTTP ${res.status}`;
    const desc = (data.error_description as string) || '';
    const e = new Error(desc ? `${err}: ${desc}` : err);
    (e as Error & { oauthError?: string }).oauthError = err;
    throw e;
  }
  return data;
}

function toTokenResult(data: Record<string, unknown>): TokenResult {
  return {
    accessToken: String(data.access_token ?? ''),
    refreshToken: data.refresh_token ? String(data.refresh_token) : null,
    idToken: data.id_token ? String(data.id_token) : null,
    expiresIn: Number(data.expires_in ?? 3600),
  };
}

/** Step 1 of the device-code flow: ask Microsoft for a user code. */
export async function startDeviceCodeFlow(clientId: string): Promise<DeviceCodeInfo> {
  const data = await postForm(`${MS_AUTHORITY}/oauth2/v2.0/devicecode`, {
    client_id: clientId,
    scope: MS_SCOPES,
  });
  return {
    userCode: String(data.user_code ?? ''),
    verificationUri: String(data.verification_uri ?? 'https://microsoft.com/devicelogin'),
    verificationUriComplete: String(data.verification_uri_complete ?? ''),
    deviceCode: String(data.device_code ?? ''),
    expiresIn: Number(data.expires_in ?? 900),
    interval: Number(data.interval ?? 5),
  };
}

/** Step 2: poll until the user approves (or the code expires). Throws on
 *  expiry / denial; returns the tokens on success. */
export async function pollDeviceCode(
  deviceCode: string,
  clientId: string,
  intervalSeconds: number,
  expiresInSeconds: number,
): Promise<TokenResult> {
  const deadline = Date.now() + expiresInSeconds * 1000;
  let interval = Math.max(5, intervalSeconds) * 1000;
  for (;;) {
    if (Date.now() > deadline) throw new Error('The sign-in code expired. Start the Microsoft sign-in again.');
    await sleep(interval);
    try {
      const data = await postForm(`${MS_AUTHORITY}/oauth2/v2.0/token`, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: clientId,
        device_code: deviceCode,
      });
      return toTokenResult(data);
    } catch (e) {
      const oauthError = (e as Error & { oauthError?: string }).oauthError ?? '';
      if (oauthError === 'authorization_pending') continue;
      if (oauthError === 'slow_down') {
        interval += 5000;
        continue;
      }
      if (oauthError === 'expired_token') {
        throw new Error('The sign-in code expired. Start the Microsoft sign-in again.');
      }
      if (oauthError === 'authorization_declined' || oauthError === 'access_denied') {
        throw new Error('The Microsoft sign-in was declined.');
      }
      throw e;
    }
  }
}

/** Exchange a refresh token for a new access token (and a rotated refresh token). */
export async function refreshAccessToken(refreshToken: string, clientId: string): Promise<TokenResult> {
  const data = await postForm(`${MS_AUTHORITY}/oauth2/v2.0/token`, {
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
    scope: MS_SCOPES,
  });
  return toTokenResult(data);
}

// ---------------------------------------------------------------------------
// Access-token cache (memory only; access tokens live ~1 hour)
// ---------------------------------------------------------------------------

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();

export function clearAccessTokenCache(accountId: string): void {
  tokenCache.delete(accountId);
}

export function storeRefreshToken(accountId: string, refreshToken: string): void {
  setSecret(refreshTokenKey(accountId), refreshToken);
}

export function deleteRefreshToken(accountId: string): void {
  tokenCache.delete(accountId);
  try {
    deleteSecret(refreshTokenKey(accountId));
  } catch {
    // The secret may never have been stored; ignore.
  }
}

/** A valid access token for an OAuth account, refreshing it when needed.
 *  Throws a plain-language error when the account must be signed in again. */
export async function getValidAccessToken(accountId: string, forceRefresh = false): Promise<string> {
  const clientId = getMicrosoftClientId();
  if (!clientId) {
    throw new Error('No Microsoft Client ID is set. Enter it in Settings → Microsoft sign-in first (the setup steps are there), then sign in with Microsoft again.');
  }
  const cached = tokenCache.get(accountId);
  if (!forceRefresh && cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.accessToken;
  }
  const refreshToken = getSecret(refreshTokenKey(accountId));
  if (!refreshToken) {
    throw new Error('The Microsoft sign-in has expired. Sign in with Microsoft again in the Email view.');
  }
  let result: TokenResult;
  try {
    result = await refreshAccessToken(refreshToken, clientId);
  } catch (e) {
    throw new Error(
      `Could not refresh the Microsoft sign-in (${e instanceof Error ? e.message : String(e)}). Sign in with Microsoft again in the Email view.`,
    );
  }
  if (!result.accessToken) throw new Error('Microsoft returned no access token. Sign in with Microsoft again.');
  tokenCache.set(accountId, {
    accessToken: result.accessToken,
    expiresAt: Date.now() + Math.max(60, result.expiresIn - 60) * 1000,
  });
  // Microsoft rotates refresh tokens; keep the newest one.
  if (result.refreshToken) storeRefreshToken(accountId, result.refreshToken);
  return result.accessToken;
}

/** The signed-in email address from an id_token (JWT payload, no signature
 *  check — it is only used as a display name / username, never as proof). */
export function decodeIdTokenEmail(idToken: string | null): string | null {
  if (!idToken) return null;
  try {
    const parts = idToken.split('.');
    if (parts.length < 2) return null;
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Record<
      string,
      unknown
    >;
    const email = payload.preferred_username ?? payload.email ?? payload.upn;
    return typeof email === 'string' && email.includes('@') ? email : null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

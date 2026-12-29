import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import secureSession from '@fastify/secure-session';
import { OAuth2Client } from 'google-auth-library';
import { verifyGoogleIdentity, revokeLegacyGoogleGrant } from '../src/auth/googleLogin.js';
import { registerGoogleLoginRoutes } from '../src/web/googleLoginRoutes.js';
import { collectorUserWhere, assertActiveSource } from '../src/collector/eligibility.js';
import { listCollectors, registerCollector } from '../src/collector/registry.js';
import collectFinance from '../src/collector/sources/finance.js';

const clientId = 'fixture-client.apps.googleusercontent.com';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const verifier = new OAuth2Client(clientId);
verifier.getFederatedSignonCertsAsync = async () => ({ certs: { fixture: publicKey.export({ type: 'spki', format: 'pem' }) } });
const baseClaims = () => ({ iss: 'https://accounts.google.com', aud: clientId, sub: '123456789012345678901',
  iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
  nonce: 'fixture-nonce', email: 'fixture@example.test', email_verified: true, name: 'Fixture' });
const jwt = claims => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signed = `${header}.${payload}`;
  return `${signed}.${crypto.sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}`;
};
const verify = claims => verifyGoogleIdentity(jwt(claims), { clientId, nonce: 'fixture-nonce', client: verifier });

test('Google library verifies a signed ID token before accepting its identity', async () => {
  assert.equal((await verify(baseClaims())).sub, '123456789012345678901');
});
for (const [label, patch] of [
  ['wrong issuer', { iss: 'https://other.test' }], ['wrong audience', { aud: 'other-client' }],
  ['expired token', { exp: Math.floor(Date.now() / 1000) - 1 }], ['wrong nonce', { nonce: 'another-nonce' }],
  ['unverified email', { email_verified: false }], ['missing subject', { sub: '' }],
]) test(`Google login rejects ${label}`, async () => { await assert.rejects(verify({ ...baseClaims(), ...patch })); });
test('Google login rejects a modified signed payload', async () => {
  const token = jwt(baseClaims()).split('.');
  token[1] = Buffer.from(JSON.stringify({ ...baseClaims(), sub: 'modified' })).toString('base64url');
  await assert.rejects(verifyGoogleIdentity(token.join('.'), { clientId, nonce: 'fixture-nonce', client: verifier }));
});

async function routes(t, options = {}) {
  const app = Fastify();
  await app.register(cookie);
  await app.register(secureSession, { key: crypto.randomBytes(32), cookie: { path: '/', httpOnly: true, sameSite: 'lax' } });
  const calls = [];
  const linked = [];
  const settings = {
    db: {}, clientId, clientSecret: 'fixture-secret', callbackUrl: 'https://journal.test/api/oauth/google/callback', publicUrl: 'https://journal.test',
    getSessionUser: async req => req.headers['x-fixture-user'] ? { id: req.headers['x-fixture-user'] } : null,
    signSession: userId => `signed-${userId}`,
    request: async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ id_token: 'fixture-id-token', refresh_token: 'must-not-store', access_token: 'must-not-store' }) }; },
    verifyIdentity: async (token, { nonce }) => { assert.equal(token, 'fixture-id-token'); assert(nonce); return { sub: 'fixture-subject', email: 'fixture@example.test' }; },
    resolveUser: async (_db, profile, context) => { linked.push(context); return { id: context.linkUserId || 'existing-user' }; },
    ...options,
  };
  registerGoogleLoginRoutes(app, settings);
  app.get('/fixture/expire-login', async req => {
    const pending = req.session.get('google_login');
    req.session.set('google_login', { ...pending, createdAt: Date.now() - 700000 });
    return { ok: true };
  });
  await app.ready(); t.after(() => app.close());
  const start = async (linkUserId = null) => {
    const result = await app.inject(linkUserId ? { method: 'POST', url: '/api/auth/google/link', headers: { Origin: 'https://journal.test', 'x-fixture-user': linkUserId } } : { url: '/api/oauth/google/start' });
    const url = new URL(linkUserId ? result.json().authorizeUrl : result.headers.location);
    const cookieHeader = result.cookies.map(item => `${item.name}=${encodeURIComponent(item.value)}`).join('; ');
    return { result, url, cookie: cookieHeader };
  };
  return { app, calls, linked, start };
}

test('authorization uses fixed identity scopes, nonce/state/PKCE and no offline or incremental grant', async t => {
  const old = process.env.GOOGLE_SCOPES;
  process.env.GOOGLE_SCOPES = 'openid email https://www.googleapis.com/auth/drive';
  t.after(() => { if (old === undefined) delete process.env.GOOGLE_SCOPES; else process.env.GOOGLE_SCOPES = old; });
  const { start } = await routes(t);
  const { url } = await start();
  assert.equal(url.searchParams.get('scope'), 'openid email profile');
  for (const key of ['access_type', 'include_granted_scopes', 'prompt']) assert.equal(url.searchParams.has(key), false);
  for (const key of ['nonce', 'state', 'code_challenge']) assert(url.searchParams.get(key));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
});

test('valid callback creates only a Journal session and keeps Google credentials transient', async t => {
  const { app, start, calls, linked } = await routes(t);
  const { url, cookie } = await start();
  const response = await app.inject({ url: `/api/oauth/google/callback?state=${url.searchParams.get('state')}&code=fixture-code`, headers: { Cookie: cookie } });
  assert.equal(response.statusCode, 302); assert.equal(response.headers.location, '/');
  assert(response.cookies.some(item => item.name === 'journal_auth' && item.value === 'signed-existing-user'));
  assert.equal(calls.length, 1);
  assert.equal(new URLSearchParams(calls[0].init.body).get('grant_type'), 'authorization_code');
  assert.equal(linked.length, 1);
  assert(!response.body.includes('must-not-store'));
  // Replay with the updated session cookie is rejected before exchanging a code.
  const updatedCookie = response.cookies.filter(item => item.name !== 'journal_auth').map(item => `${item.name}=${encodeURIComponent(item.value)}`).join('; ');
  assert.equal((await app.inject({ url: `/api/oauth/google/callback?state=${url.searchParams.get('state')}&code=fixture-code`, headers: { Cookie: updatedCookie } })).statusCode, 400);
  assert.equal(calls.length, 1);
});

test('bad state or cancelled consent never exchanges tokens or resolves an identity', async t => {
  const { app, start, calls } = await routes(t);
  let flow = await start();
  assert.equal((await app.inject({ url: '/api/oauth/google/callback?state=wrong&code=x', headers: { Cookie: flow.cookie } })).statusCode, 400);
  flow = await start();
  assert.equal((await app.inject({ url: `/api/oauth/google/callback?state=${flow.url.searchParams.get('state')}&error=access_denied`, headers: { Cookie: flow.cookie } })).statusCode, 400);
  assert.equal(calls.length, 0);
});

test('invalid ID tokens cannot establish a Journal session', async t => {
  const { app, start } = await routes(t, { verifyIdentity: async () => { throw new Error('private token details must not appear'); } });
  const flow = await start();
  const response = await app.inject({ url: `/api/oauth/google/callback?state=${flow.url.searchParams.get('state')}&code=x`, headers: { Cookie: flow.cookie } });
  assert.equal(response.statusCode, 502); assert(!response.body.includes('private token'));
  assert(!response.cookies.some(item => item.name === 'journal_auth'));
});

test('linking requires authenticated same-origin initiation and the same session at callback', async t => {
  const { app, start, linked } = await routes(t);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/google/link', headers: { Origin: 'https://journal.test' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/google/link', headers: { Origin: 'https://other.test', 'x-fixture-user': 'alice' } })).statusCode, 403);
  let flow = await start('alice');
  assert.equal((await app.inject({ url: `/api/oauth/google/callback?state=${flow.url.searchParams.get('state')}&code=x`, headers: { Cookie: flow.cookie } })).statusCode, 401);
  flow = await start('alice');
  const response = await app.inject({ url: `/api/oauth/google/callback?state=${flow.url.searchParams.get('state')}&code=x`, headers: { Cookie: flow.cookie, 'x-fixture-user': 'alice' } });
  assert.equal(response.statusCode, 302); assert.equal(response.headers.location, '/settings');
  assert.equal(linked[0].linkUserId, 'alice');
});

test('grant retirement deletes local credentials only after remote success, and keeps failures retryable', async () => {
  let removed = 0;
  const db = { authIdentity: { findFirst: async () => ({ id: 'identity' }) }, connectedAccount: { findMany: async () => [{ id: 'account', oauthTokens: [{ refreshToken: 'fixture-refresh', accessToken: 'fixture-access' }] }] }, oAuthToken: { deleteMany: async () => { removed++; } } };
  const failure = await revokeLegacyGoogleGrant(db, 'alice', { request: async () => ({ ok: false }) });
  assert.equal(failure.failed, 1); assert.equal(removed, 0);
  const success = await revokeLegacyGoogleGrant(db, 'alice', { request: async (_url, init) => { assert.equal(new URLSearchParams(init.body).get('token'), 'fixture-refresh'); return { ok: true }; } });
  assert.equal(success.removed, 1); assert.equal(removed, 1);
});

test('Finance cannot register or run as a collector; Google login does not confer collection eligibility', async () => {
  assert.throws(() => assertActiveSource('finance'), /retired/);
  await assert.rejects(collectFinance(), /retired/);
  assert(!listCollectors().some(item => item.source === 'finance'));
  assert.throws(() => registerCollector({ source: 'finance', collect: async () => ({ items: [] }) }), /retired/);
  const query = collectorUserWhere('alice');
  assert.equal(query.id, 'alice');
  assert(!query.OR[0].connectedAccounts.some.provider.in.includes('google'));
  assert(query.OR.some(condition => condition.timelineUpload));
});


test('expired login transactions fail before exchanging a code', async t => {
  const { app, start, calls } = await routes(t);
  const flow = await start();
  const expired = await app.inject({ url: '/fixture/expire-login', headers: { Cookie: flow.cookie } });
  const cookie = expired.cookies.map(item => `${item.name}=${encodeURIComponent(item.value)}`).join('; ');
  const response = await app.inject({ url: `/api/oauth/google/callback?state=${flow.url.searchParams.get('state')}&code=x`, headers: { Cookie: cookie } });
  assert.equal(response.statusCode, 400); assert.equal(calls.length, 0);
});

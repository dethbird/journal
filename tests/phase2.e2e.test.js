import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { migrateGoogleLoginOnly } from '../src/auth/migrateGoogleLogin.js';
import { renderTextDigest } from '../src/digest/renderers/text.js';
import { renderEmailHtml } from '../src/digest/renderers/email.js';

test('live HTTP app retires Finance and exposes Google as identity only', { skip: !process.env.PHASE2_TEST_DATABASE_URL, timeout: 60000 }, async t => {
  const url = new URL(process.env.PHASE2_TEST_DATABASE_URL); url.searchParams.delete('schema');
  const sql = new pg.Client({ connectionString: url.toString() }); await sql.connect();
  const schema = `phase2_http_${crypto.randomBytes(8).toString('hex')}`;
  let db, server;
  t.after(async () => {
    if (server && server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
    await db?.$disconnect(); await sql.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await sql.end();
  });
  await sql.query(`CREATE SCHEMA "${schema}"`); await sql.query(`SET search_path TO "${schema}"`);
  const { stdout } = await promisify(execFile)(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', 'prisma/schema.prisma', '--script']);
  await sql.query(stdout); url.searchParams.set('schema', schema);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const alice = await db.user.create({ data: { email: 'google-only@example.test' } });
  const account = await db.connectedAccount.create({ data: { userId: alice.id, provider: 'google', providerAccountId: '123456789012345678901', scopes: 'openid email profile https://www.googleapis.com/auth/drive.readonly' } });
  const source = await db.googleDriveSource.create({ data: { connectedAccountId: account.id, sourceType: 'finance' } });
  await db.oAuthToken.create({ data: { connectedAccountId: account.id, accessToken: 'fixture-private-token', refreshToken: 'fixture-private-refresh' } });
  await db.event.create({ data: { userId: alice.id, source: 'finance', eventType: 'transaction', payload: { description: 'retired-private-transaction' }, occurredAt: new Date() } });
  const bob = await db.user.create({ data: { email: 'github-only@example.test' } });
  await db.connectedAccount.create({ data: { userId: bob.id, provider: 'github', providerAccountId: 'fixture-github' } });
  await migrateGoogleLoginOnly(db);
  const socket = createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`; const secret = crypto.randomBytes(32).toString('hex');
  const env = { ...process.env, DATABASE_URL: url.toString(), HOST: '127.0.0.1', PORT: String(port), PUBLIC_URL: base, SESSION_SECRET: secret,
    REDIS_CACHE_ENABLED: 'false', NODE_ENV: 'test', GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_CLIENT_SECRET: 'fixture-secret', GOOGLE_SCOPES: 'https://www.googleapis.com/auth/drive' };
  delete env.NODE_TEST_CONTEXT;
  server = spawn(process.execPath, ['src/web/server.js'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
  for (let attempt = 0; ; attempt++) {
    if (server.exitCode !== null) throw new Error('Isolated phase 2 server failed to start');
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* startup */ }
    if (attempt > 100) throw new Error('Server startup timed out'); await delay(100);
  }
  const cookie = user => {
    const payload = Buffer.from(user.id).toString('base64url');
    return `journal_auth=${payload}.${crypto.createHmac('sha256', secret).update(payload).digest('base64url')}`;
  };
  const get = (path, user = alice) => fetch(`${base}${path}`, { headers: { Cookie: cookie(user) } });
  for (const path of ['/api/finance-sources', '/api/google/access-token', '/api/google/client-id', '/api/archive/finance', '/api/archive/%66inance?year=2025', '/api/events?source=finance', '/api/events/date-range?source=finance']) {
    assert.equal((await fetch(`${base}${path}`)).status, 401, path);
    const response = await get(path); assert.equal(response.status, 410, path);
    assert.match(response.headers.get('content-type'), /application\/json/);
  }
  for (const method of ['POST', 'PATCH', 'DELETE']) assert.equal((await fetch(`${base}/api/finance-sources`, { method, headers: { Cookie: cookie(alice), Origin: base } })).status, 410);
  const me = await (await get('/api/me')).json();
  assert.equal(me.id, alice.id); assert.equal(me.connectedAccounts.length, 0);
  assert.equal(me.loginMethods[0].provider, 'google');
  assert(!JSON.stringify(me).includes('fixture-private'));
  const start = await fetch(`${base}/api/oauth/google/start`, { redirect: 'manual' });
  const authorize = new URL(start.headers.get('location'));
  assert.equal(authorize.searchParams.get('scope'), 'openid email profile');
  assert.equal(authorize.searchParams.has('access_type'), false);
  assert.equal((await (await get('/api/auth/google/grant-status')).json()).requiresCleanup, true);
  const status = await (await get('/api/collector/status')).json(); assert.equal(status.canStart, false);
  assert.equal((await fetch(`${base}/api/collector/start`, { method: 'POST', headers: { Cookie: cookie(alice), Origin: base } })).status, 400);
  assert.equal(await db.collectorRun.count(), 0);
  const digest = await (await get('/api/digest')).json();
  assert(!JSON.stringify(digest).includes('retired-private-transaction'));
  assert(!digest.sections?.some(section => section.kind === 'finance'));
  assert(!renderTextDigest(digest).includes('retired-private-transaction'));
  assert(!renderEmailHtml(digest).includes('retired-private-transaction'));
  assert.deepEqual(await (await get('/api/events')).json(), []);
  // Login methods cannot be removed through collector disconnect actions.
  const disconnect = provider => fetch(`${base}/api/disconnect`, { method: 'POST', headers: { Cookie: cookie(provider === 'google' ? alice : bob), Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider }) });
  assert.equal((await disconnect('google')).status, 409);
  assert.equal((await disconnect('github')).status, 409);
  await db.authIdentity.create({ data: { userId: bob.id, provider: 'google', providerSubject: '222222222222222222222' } });
  assert.equal((await disconnect('github')).status, 200);
  const charlie = await db.user.create({ data: {} });
  for (const provider of ['github', 'spotify']) await db.connectedAccount.create({ data: { userId: charlie.id, provider, providerAccountId: `fixture-${provider}` } });
  const competing = await Promise.all(['github', 'spotify'].map(provider => fetch(`${base}/api/disconnect`, {
    method: 'POST', headers: { Cookie: cookie(charlie), Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider }),
  })));
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
  assert.equal(await db.connectedAccount.count({ where: { userId: charlie.id } }), 1);
  assert.equal(await db.event.count(), 1);
  assert.equal((await db.googleDriveSource.findUnique({ where: { id: source.id } })).enabled, false);
  assert.equal(await db.oAuthToken.count(), 1); // The test does not revoke a real Google grant.
});

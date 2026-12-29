import crypto from 'node:crypto';
import { GOOGLE_LOGIN_SCOPES, GoogleLoginError, resolveGoogleUser, verifyGoogleIdentity, revokeLegacyGoogleGrant } from '../auth/googleLogin.js';
import { assertSameOrigin } from './timelineRoutes.js';

export function registerGoogleLoginRoutes(app, {
  db, getSessionUser, signSession, clientId = process.env.GOOGLE_CLIENT_ID,
  clientSecret = process.env.GOOGLE_CLIENT_SECRET, callbackUrl = process.env.GOOGLE_CALLBACK_URL || 'http://localhost:3000/api/oauth/google/callback',
  verifyIdentity = verifyGoogleIdentity, resolveUser = resolveGoogleUser, request = fetch, publicUrl,
}) {
  const configured = () => {
    if (!clientId || !clientSecret) throw new GoogleLoginError('Google login is not configured.', 503);
  };
  const begin = async (req, linkUserId = null) => {
    configured();
    const state = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    req.session.set('google_login', { state, nonce, verifier, linkUserId, createdAt: Date.now() });
    const params = new URLSearchParams({
      client_id: clientId, redirect_uri: callbackUrl, response_type: 'code',
      scope: GOOGLE_LOGIN_SCOPES.join(' '), state, nonce,
      code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  };
  const requireUser = async (req, reply) => {
    const user = await getSessionUser(req);
    if (!user) { reply.code(401).send({ error: 'Not authenticated' }); return null; }
    return user;
  };

  app.get('/api/oauth/google/start', async (req, reply) => reply.redirect(await begin(req)));
  app.post('/api/auth/google/link', async (req, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    assertSameOrigin(req, publicUrl);
    return { authorizeUrl: await begin(req, user.id) };
  });
  app.get('/api/oauth/google/callback', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    configured();
    const pending = req.session.get('google_login');
    req.session.delete('google_login');
    if (!pending || !Number.isFinite(pending.createdAt) || !pending.verifier || !pending.nonce
      || typeof req.query.state !== 'string' || req.query.state !== pending.state
      || Date.now() - pending.createdAt > 600000 || Date.now() < pending.createdAt) {
      return reply.code(400).send({ error: 'Google sign-in expired or its state was invalid. Please try again.' });
    }
    if (req.query.error || typeof req.query.code !== 'string' || !req.query.code) {
      return reply.code(400).send({ error: 'Google sign-in was cancelled or did not complete. Please try again.' });
    }
    try {
      if (pending.linkUserId) {
        const current = await getSessionUser(req);
        if (current?.id !== pending.linkUserId) throw new GoogleLoginError('Sign in again before linking your Google account.', 401);
      }
      const response = await request('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: req.query.code, redirect_uri: callbackUrl,
          client_id: clientId, client_secret: clientSecret, code_verifier: pending.verifier }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new GoogleLoginError('Google sign-in could not complete. Please try again.', 502);
      const tokens = await response.json();
      const profile = await verifyIdentity(tokens.id_token, { clientId, nonce: pending.nonce });
      const user = await resolveUser(db, profile, { linkUserId: pending.linkUserId });
      reply.setCookie('journal_auth', signSession(user.id), { path: '/', httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
      return reply.redirect(pending.linkUserId ? '/settings' : '/');
    } catch (error) {
      return reply.code(error instanceof GoogleLoginError ? error.statusCode : 502)
        .send({ error: error instanceof GoogleLoginError ? error.message : 'Google sign-in could not complete. Please try again.' });
    }
  });

  app.get('/api/auth/google/grant-status', async (req, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    reply.header('Cache-Control', 'no-store');
    const pending = await db.oAuthToken.count({ where: { connectedAccount: { userId: user.id, provider: 'google' } } });
    return { requiresCleanup: pending > 0 };
  });
  app.post('/api/auth/google/retire-grant', async (req, reply) => {
    const user = await requireUser(req, reply); if (!user) return;
    assertSameOrigin(req, publicUrl);
    if (req.body?.acknowledgeProjectImpact !== true) return reply.code(400).send({ error: 'Confirm the Google project impact before removing previous permissions.' });
    const result = await revokeLegacyGoogleGrant(db, user.id, { request });
    return reply.code(result.failed ? 502 : 200).send({ ...result,
      ...(result.failed ? { error: 'Google did not confirm removal of the previous grant. Your login still works; you can retry cleanup.' } : {}),
    });
  });
}

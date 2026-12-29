import { OAuth2Client } from 'google-auth-library';

export const GOOGLE_LOGIN_SCOPES = Object.freeze(['openid', 'email', 'profile']);
const googleTokenVerifier = new OAuth2Client({ transporterOptions: { timeout: 15000 } });
export class GoogleLoginError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}

export async function verifyGoogleIdentity(idToken, { clientId, nonce, client = googleTokenVerifier, now } = {}) {
  if (!idToken || !nonce || !clientId) throw new GoogleLoginError('Google sign-in could not be verified. Please try again.');
  let claims;
  try {
    const ticket = await client.verifyIdToken({ idToken, audience: clientId });
    claims = ticket.getPayload();
  } catch {
    throw new GoogleLoginError('Google sign-in could not be verified. Please try again.');
  }
  if (!claims || !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
    || claims.aud !== clientId || !Number.isFinite(claims.exp) || claims.exp * 1000 <= (now ?? Date.now())
    || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255
    || typeof claims.email !== 'string' || !claims.email || claims.email_verified !== true) {
    throw new GoogleLoginError('Google sign-in could not be verified. Please try again.');
  }
  return { sub: claims.sub, email: claims.email, name: typeof claims.name === 'string' ? claims.name : null };
}

export async function resolveGoogleUser(db, profile, { linkUserId = null } = {}) {
  const resolve = async tx => {
    const key = { provider: 'google', providerSubject: profile.sub };
    const identity = await tx.authIdentity.findUnique({ where: { provider_providerSubject: key } });
    if (identity) {
      if (linkUserId && identity.userId !== linkUserId) throw new GoogleLoginError('This Google account is already linked to another Journal account.', 409);
      await tx.authIdentity.update({ where: { id: identity.id }, data: { email: profile.email, lastLoginAt: new Date() } });
      return tx.user.findUniqueOrThrow({ where: { id: identity.userId } });
    }

    // Compatibility during migration: a legacy Google subject is stronger than
    // an email match. Ambiguous legacy subjects must never merge users.
    const legacy = await tx.connectedAccount.findMany({ where: { provider: 'google', providerAccountId: profile.sub }, select: { userId: true } });
    const owners = [...new Set(legacy.map(account => account.userId))];
    if (owners.length > 1 || (linkUserId && owners.some(id => id !== linkUserId))) throw new GoogleLoginError('This Google identity needs an account-linking review.', 409);
    let user;
    if (linkUserId || owners[0]) {
      user = await tx.user.findUniqueOrThrow({ where: { id: linkUserId || owners[0] } });
    } else {
      const emailOwner = await tx.user.findUnique({ where: { email: profile.email } });
      if (emailOwner) throw new GoogleLoginError('An account with this email already exists. Sign in with its existing login method, then link Google under Settings → Login methods.', 409);
      user = await tx.user.create({ data: { email: profile.email, displayName: profile.name || profile.email } });
    }
    await tx.authIdentity.create({ data: { ...key, userId: user.id, email: profile.email, lastLoginAt: new Date() } });
    return user;
  };
  try { return await db.$transaction(resolve); }
  catch (error) {
    if (error.code === 'P2002') throw new GoogleLoginError('An account link changed during sign-in. Please try again using your existing login method.', 409);
    throw error;
  }
}

export async function revokeLegacyGoogleGrant(db, userId, { request = fetch } = {}) {
  const identity = await db.authIdentity.findFirst({ where: { userId, provider: 'google' } });
  if (!identity) throw new GoogleLoginError('Link your Google login before removing its previous permissions.', 409);
  const accounts = await db.connectedAccount.findMany({
    where: { userId, provider: 'google' }, include: { oauthTokens: { orderBy: { createdAt: 'desc' } } },
  });
  let removed = 0, failed = 0;
  for (const account of accounts) {
    if (!account.oauthTokens.length) continue;
    // A successful revocation invalidates the associated grant, including older
    // tokens. Keep inactive credentials on failure so cleanup can be retried.
    const token = account.oauthTokens.find(row => row.refreshToken)?.refreshToken || account.oauthTokens[0].accessToken;
    let revoked = false;
    try {
      const response = await request('https://oauth2.googleapis.com/revoke', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }), signal: AbortSignal.timeout(15000),
      });
      revoked = response.ok;
    } catch { /* Record a retryable failure without logging credentials. */ }
    if (revoked) {
      await db.oAuthToken.deleteMany({ where: { connectedAccountId: account.id } });
      removed++;
    } else failed++;
  }
  return { removed, failed, requiresCleanup: failed > 0 };
}

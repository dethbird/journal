export async function migrateGoogleLoginOnly(db) {
  return db.$transaction(async tx => {
    const accounts = await tx.connectedAccount.findMany({ where: { provider: 'google' }, include: { user: { select: { email: true } } } });
    const bySubject = new Map();
    for (const account of accounts) {
      // The old callback used Google's numeric userinfo ID, with email/name as
      // fallbacks. Never turn a fallback string into a trusted OIDC subject.
      if (!/^\d{10,255}$/.test(account.providerAccountId)) throw new Error('A legacy Google identity needs manual review before migration. No changes were applied.');
      const owner = bySubject.get(account.providerAccountId);
      if (owner && owner !== account.userId) throw new Error('A Google subject belongs to multiple Journal users. No changes were applied.');
      bySubject.set(account.providerAccountId, account.userId);
      const identity = await tx.authIdentity.findUnique({ where: { provider_providerSubject: { provider: 'google', providerSubject: account.providerAccountId } } });
      if (identity && identity.userId !== account.userId) throw new Error('A Google identity conflicts with an existing login. No changes were applied.');
      if (!identity) await tx.authIdentity.create({ data: { userId: account.userId, provider: 'google', providerSubject: account.providerAccountId, email: account.user.email } });
    }
    const sources = await tx.googleDriveSource.updateMany({ where: { enabled: true }, data: { enabled: false } });
    const retired = await tx.connectedAccount.updateMany({ where: { provider: 'google', status: { not: 'retired' } }, data: { status: 'retired' } });
    return { googleAccounts: accounts.length, disabledDriveSources: sources.count, retiredAccounts: retired.count };
  });
}

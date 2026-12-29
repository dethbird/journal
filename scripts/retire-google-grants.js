import 'dotenv/config';
import prisma from '../src/lib/prismaClient.js';
import { revokeLegacyGoogleGrant } from '../src/auth/googleLogin.js';

// Revocation affects Google's grant across clients in the same Cloud project.
// Run only after confirming that Journal's project is dedicated and login works.
try {
  if (!process.argv.includes('--confirm-project-is-dedicated')) throw new Error('Confirm the project is dedicated before revoking grants: --confirm-project-is-dedicated');
  const identities = await prisma.authIdentity.findMany({ where: { provider: 'google' }, select: { userId: true } });
  let removed = 0, failed = 0;
  for (const userId of new Set(identities.map(identity => identity.userId))) {
    const result = await revokeLegacyGoogleGrant(prisma, userId);
    removed += result.removed; failed += result.failed;
  }
  console.log('Old Google grants retired:', removed);
  console.log('Grant retirements requiring retry:', failed);
  console.log('Remaining inactive Google credential rows:', await prisma.oAuthToken.count({ where: { connectedAccount: { provider: 'google' } } }));
  if (failed) process.exitCode = 1;
} catch (error) {
  console.error('Google grant cleanup could not complete:', error.code || 'cleanup_precondition_or_request_failed');
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }

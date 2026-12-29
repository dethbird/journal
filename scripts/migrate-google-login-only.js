import 'dotenv/config';
import prisma from '../src/lib/prismaClient.js';
import { migrateGoogleLoginOnly } from '../src/auth/migrateGoogleLogin.js';

try {
  console.log('Google login-only identity/source migration:', await migrateGoogleLoginOnly(prisma));
  console.log('History and inactive legacy credentials retained. Revoke old grants after deploying and verifying login.');
} catch (error) {
  console.error('Google login-only migration failed:', error.code || error.message);
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }

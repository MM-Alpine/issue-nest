import { PrismaClient, type Prisma } from '@prisma/client';
import { isProduction, isTest } from '../config/env';

/**
 * Either the shared client or an interactive-transaction client. Services that must write
 * a domain row and its notification outbox row atomically take this, so the same function
 * works inside and outside `$transaction`.
 */
export type Db = Prisma.TransactionClient;

/**
 * One shared Prisma Client for the whole process (docs/02 §2).
 * Cached on globalThis so `tsx watch` reloads don't exhaust the connection pool.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    // Silent under test: constraint violations are asserted behaviour there, not noise.
    log: isTest ? [] : ['warn', 'error'],
  });

if (!isProduction) globalForPrisma.prisma = prisma;

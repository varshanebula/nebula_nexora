import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SystemRole } from '@prisma/client';
import { config } from '../config.js';
import { db } from './db.js';
import { AppError, forbidden, unauthorized } from './errors.js';
import { loadSecurity } from './security.js';
import { can, type Permission } from './permissions.js';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const SESSION_COOKIE = 'nexora_session';

export interface AuthUser {
  id: string;
  organizationId: string;
  email: string;
  name: string;
  systemRole: SystemRole;
  employeeId: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `authenticate`. Routes behind it can rely on it being present. */
    user: AuthUser;
    /** The session this request is using, so it can be told apart from the person's other sessions. */
    sessionId: string;
  }
}

// ── Passwords (scrypt, per-password random salt) ──

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}

// ── Sessions (opaque random token in an httpOnly cookie; only its hash is stored) ──

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(userId: string, req: FastifyRequest, reply: FastifyReply) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * 86_400_000);
  await db.session.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt,
      userAgent: req.headers['user-agent']?.slice(0, 255),
      ipAddress: req.ip,
    },
  });
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    path: '/',
    expires: expiresAt,
  });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await db.session.deleteMany({ where: { tokenHash: hashToken(token) } });
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** preHandler: requires a valid session and loads the user. */
export async function authenticate(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) throw unauthorized();
  const session = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });
  if (!session || session.expiresAt < new Date() || !session.user.isActive) {
    // A cookie the server no longer accepts is removed, so the browser stops presenting it.
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    throw unauthorized();
  }
  const u = session.user;
  req.user = {
    id: u.id,
    organizationId: u.organizationId,
    email: u.email,
    name: u.name,
    systemRole: u.systemRole,
    employeeId: u.employeeId,
  };
  req.sessionId = session.id;
  // Where the organisation requires two-step sign-in for this role, nothing but the account
  // pages works until it is set up. Signing in is still possible, so that it can be.
  if (!u.twoFactorEnabledAt && !/^\/api\/(auth|account)(\/|\?|$)/.test(req.url) && (await loadSecurity(u.organizationId)).requireTwoFactorFor.includes(u.systemRole)) {
    throw new AppError(403, 'TWO_FACTOR_REQUIRED', 'Set up two-step sign-in to continue.');
  }
}

/** preHandler factory: requires a capability. Use after `authenticate`. */
export function requirePermission(permission: Permission) {
  return async (req: FastifyRequest) => {
    if (!can(req.user.systemRole, permission)) throw forbidden();
  };
}

/**
 * Rejects state-changing requests that come from another site. Together with
 * the SameSite=Lax cookie and JSON-only bodies this covers CSRF.
 */
export async function checkOrigin(req: FastifyRequest) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const origin = req.headers.origin;
  if (origin && !config.appOrigins.includes(origin)) throw forbidden('Cross-site request blocked.');
}

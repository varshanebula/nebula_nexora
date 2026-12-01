import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { db } from './db.js';

/** Organisation security policy, the password rule, and one-time tokens. */

export const SECURITY_KEY = 'security.policy';
export const securityInput = z.object({
  /** Roles that must use two-step sign-in. People in them are held at the setup screen until they turn it on. */
  requireTwoFactorFor: z.array(z.enum(['ADMIN', 'HR', 'MANAGER', 'IT', 'SECURITY', 'EMPLOYEE', 'PAYROLL'])).max(7).default([]),
  /** Whether someone must accept the privacy notice before submitting their own personal details. */
  requireConsentForDetails: z.boolean().default(false),
});
export type SecurityPolicy = z.infer<typeof securityInput>;

// Checked on every request, so it is cached briefly. Saving the policy clears the cache in this process.
const cache = new Map<string, { at: number; policy: SecurityPolicy }>();
export async function loadSecurity(organizationId: string): Promise<SecurityPolicy> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < 30_000) return hit.policy;
  const row = await db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: SECURITY_KEY } } });
  const parsed = securityInput.safeParse(row?.value ?? {});
  const policy = parsed.success ? parsed.data : securityInput.parse({});
  cache.set(organizationId, { at: Date.now(), policy });
  return policy;
}
export const forgetSecurity = (organizationId: string) => cache.delete(organizationId);

export const passwordRule = z.string().min(10, 'Use at least 10 characters.').max(200).refine((p) => new Set(p).size >= 5, 'Choose something less repetitive.');

/** Only the hash of a link token or recovery code is ever stored. */
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

/** Ten single-use codes for when the phone is lost. Shown once; stored hashed. */
export function newRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: 10 }, () => { const raw = randomBytes(5).toString('hex'); return `${raw.slice(0, 5)}-${raw.slice(5)}`; });
  return { codes, hashes: codes.map(sha256) };
}
export const normaliseRecoveryCode = (text: string) => text.trim().toLowerCase().replace(/\s/g, '');

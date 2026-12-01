import type { DetailKind } from '@prisma/client';
import { z } from 'zod';

/**
 * What each personal detail consists of: how it is validated, what is kept
 * (encrypted), what may be shown without revealing it, and whether proof is
 * needed. Adding a kind means adding an entry here and an enum value.
 */

// Verhoeff checksum, used by Aadhaar numbers to catch typing mistakes.
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
export function verhoeffValid(digits: string): boolean {
  let c = 0;
  [...digits].reverse().forEach((ch, i) => { c = D[c]![P[i % 8]![Number(ch)]!]!; });
  return c === 0;
}

const digits = (v: unknown) => (typeof v === 'string' ? v.replace(/[\s-]/g, '') : v);
const text = (min: number, max: number, message: string) => z.string().trim().min(min, message).max(max);
const mobile = z.preprocess(digits, z.string().regex(/^(\+91)?[6-9]\d{9}$/, 'Enter a 10-digit mobile number.')).transform((v) => v.slice(-10));
const tail = (v: string, n: number) => v.slice(-n);

interface KindSpec<S extends z.ZodType> {
  label: string;
  /** Must a file be attached before this counts as submitted? */
  needsDocument: boolean;
  schema: S;
  /** What is encrypted and kept. May deliberately be less than what was entered. */
  store: (v: z.infer<S>) => Record<string, unknown>;
  /** Display-safe summary, stored in the clear. */
  mask: (v: z.infer<S>) => Record<string, string>;
}
const spec = <S extends z.ZodType>(s: KindSpec<S>) => s;

export const KINDS = {
  AADHAAR: spec({
    label: 'Aadhaar',
    needsDocument: true,
    schema: z.object({
      number: z.preprocess(digits, z.string().regex(/^[2-9]\d{11}$/, 'Enter the 12-digit Aadhaar number.').refine(verhoeffValid, 'This Aadhaar number is not valid. Check for a typing mistake.')),
    }),
    // The full number is checked, then discarded: only the last four digits are kept.
    store: (v) => ({ last4: tail(v.number, 4) }),
    mask: (v) => ({ number: `XXXX XXXX ${tail(v.number, 4)}` }),
  }),
  PAN: spec({
    label: 'PAN',
    needsDocument: true,
    schema: z.object({ number: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'Enter the PAN as on the card, e.g. ABCDE1234F.') }),
    store: (v) => ({ number: v.number }),
    mask: (v) => ({ number: `${v.number.slice(0, 2)}••••••${tail(v.number, 2)}` }),
  }),
  BANK_ACCOUNT: spec({
    label: 'Bank account',
    needsDocument: true,
    schema: z.object({
      holderName: text(2, 100, 'Enter the account holder name as on the bank record.'),
      accountNumber: z.preprocess(digits, z.string().regex(/^\d{9,18}$/, 'Enter the account number (9 to 18 digits).')),
      ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter the 11-character IFSC, e.g. HDFC0001234.'),
      bankName: text(2, 80, 'Enter the bank name.'),
    }),
    store: (v) => v,
    mask: (v) => ({ holderName: v.holderName, accountNumber: `•••• ${tail(v.accountNumber, 4)}`, ifsc: v.ifsc, bankName: v.bankName }),
  }),
  ADDRESS: spec({
    label: 'Address',
    needsDocument: true,
    schema: z.object({
      current: text(10, 300, 'Enter the full current address.'),
      city: text(2, 60, 'Enter the city.'),
      state: text(2, 60, 'Enter the state.'),
      pincode: z.preprocess(digits, z.string().regex(/^[1-9]\d{5}$/, 'Enter the 6-digit PIN code.')),
      permanent: z.string().trim().max(300).optional().transform((v) => v || undefined),
    }),
    store: (v) => v,
    mask: (v) => ({ city: v.city, state: v.state, pincode: `${v.pincode.slice(0, 3)}•••` }),
  }),
  PHONE: spec({
    label: 'Phone and emergency contact',
    needsDocument: false,
    schema: z.object({
      mobile,
      emergencyName: text(2, 80, 'Enter the name of someone we can call in an emergency.'),
      emergencyRelation: z.string().trim().max(40).optional().transform((v) => v || undefined),
      emergencyPhone: mobile,
    }),
    store: (v) => v,
    mask: (v) => ({ mobile: `••••••• ${tail(v.mobile, 3)}`, emergencyName: v.emergencyName, emergencyPhone: `••••••• ${tail(v.emergencyPhone, 3)}` }),
  }),
} satisfies Record<DetailKind, KindSpec<z.ZodType>>;

/** Validates raw input for a kind and returns what to encrypt and what to show. Throws ZodError on bad input. */
export function prepare(kind: DetailKind, input: unknown): { stored: Record<string, unknown>; masked: Record<string, string> } {
  const k = KINDS[kind] as unknown as KindSpec<z.ZodType<Record<string, unknown>>>;
  const value = k.schema.parse(input);
  return { stored: k.store(value), masked: k.mask(value) };
}

export const ALL_KINDS = Object.keys(KINDS) as DetailKind[];
export const kindParam = z.enum(ALL_KINDS as [DetailKind, ...DetailKind[]]);

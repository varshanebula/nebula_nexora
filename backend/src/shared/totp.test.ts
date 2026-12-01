import assert from 'node:assert/strict';
import { test } from 'node:test';
import { base32Decode, base32Encode, codeAt, newSecret, otpauthUrl, stepAt, verifyCode } from './totp.js';

// RFC 6238 appendix B uses the ASCII secret "12345678901234567890" with SHA-1.
const secret = base32Encode(Buffer.from('12345678901234567890'));
const at = (seconds: number) => new Date(seconds * 1000);

test('base32 round-trips and matches the known encoding', () => {
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.equal(base32Decode('gezd gnbv gy3t qojq').toString(), '1234567890');
  assert.equal(base32Decode(newSecret()).length, 20);
});

test('codes match the RFC 6238 test vectors (last six digits)', () => {
  assert.equal(codeAt(secret, stepAt(at(59))), '287082');
  assert.equal(codeAt(secret, stepAt(at(1111111109))), '081804');
  assert.equal(codeAt(secret, stepAt(at(1111111111))), '050471');
  assert.equal(codeAt(secret, stepAt(at(1234567890))), '005924');
  assert.equal(codeAt(secret, stepAt(at(2000000000))), '279037');
});

test('a code is accepted in its own step and one either side, and nowhere else', () => {
  const now = at(1111111109);
  assert.equal(verifyCode(secret, '081804', null, now), stepAt(now));
  assert.equal(verifyCode(secret, '081 804', null, now), stepAt(now)); // spaces as shown by some apps
  assert.equal(verifyCode(secret, '081804', null, at(1111111109 + 30)), stepAt(now)); // one step late
  assert.equal(verifyCode(secret, '081804', null, at(1111111109 - 30)), stepAt(now)); // one step early
  assert.equal(verifyCode(secret, '081804', null, at(1111111109 + 61)), null);
  assert.equal(verifyCode(secret, '000000', null, now), null);
  assert.equal(verifyCode(secret, '81804', null, now), null);
  assert.equal(verifyCode(secret, 'abcdef', null, now), null);
});

test('a code cannot be used twice', () => {
  const now = at(1111111109);
  const step = verifyCode(secret, '081804', null, now)!;
  assert.equal(verifyCode(secret, '081804', step, now), null);
  assert.equal(verifyCode(secret, '081804', step - 1, now), step);
});

test('the setup link carries what an authenticator app needs', () => {
  assert.equal(otpauthUrl('ABC', 'dev@example.com', 'NEXORA'), 'otpauth://totp/NEXORA%3Adev%40example.com?secret=ABC&issuer=NEXORA&algorithm=SHA1&digits=6&period=30');
});

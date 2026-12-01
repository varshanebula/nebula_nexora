import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Private object storage. Files are only reachable through authorised API
 * routes; keys are random and never derived from user input.
 *
 * Every file is encrypted before it reaches the driver (AES-256-GCM, key from
 * DATA_ENCRYPTION_KEY), so whoever can read the disk or bucket still cannot
 * read the documents. The local driver is for development; an S3-compatible
 * driver implements the same three methods (Phase 8).
 */
interface Driver {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

class LocalDriver implements Driver {
  constructor(private root: string) {}
  private resolve(key: string) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Invalid storage key');
    return full;
  }
  async put(key: string, data: Buffer) {
    const full = this.resolve(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data);
  }
  get(key: string) {
    return readFile(this.resolve(key));
  }
  async remove(key: string) {
    await rm(this.resolve(key), { force: true });
  }
}

// Stored layout: "NXE1" | 12-byte IV | 16-byte auth tag | ciphertext
const MAGIC = Buffer.from('NXE1');
const encryptionKey = Buffer.from(config.DATA_ENCRYPTION_KEY, 'base64');

function seal(plain: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

function open(stored: Buffer): Buffer {
  // Files written before encryption was introduced are returned as they are.
  if (stored.length < 32 || !stored.subarray(0, 4).equals(MAGIC)) return stored;
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, stored.subarray(4, 16));
  decipher.setAuthTag(stored.subarray(16, 32));
  return Buffer.concat([decipher.update(stored.subarray(32)), decipher.final()]);
}

const driver: Driver = new LocalDriver(config.STORAGE_DIR);

export const storage = {
  put: (key: string, data: Buffer) => driver.put(key, seal(data)),
  /** Returns the decrypted file. Uploads are capped at a few megabytes, so holding one in memory is fine. */
  read: async (key: string) => open(await driver.get(key)),
  remove: (key: string) => driver.remove(key),
};

export const newStorageKey = (organizationId: string) => `${organizationId}/${randomUUID()}`;

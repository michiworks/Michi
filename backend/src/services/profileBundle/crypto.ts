import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  PROFILE_BUNDLE_FORMAT,
  PROFILE_BUNDLE_VERSION,
  PROFILE_PASSPHRASE_MIN_LENGTH,
  type ProfileBundleEnvelope,
} from 'michi-shared';
import { ProfileBundleError } from './errors';

/**
 * Passphrase encryption of a profile bundle, after age's scrypt recipient
 * (github.com/FiloSottile/age) and Bitwarden's password-protected export:
 * scrypt (OWASP's minimum, N=2^17 r=8 p=1) derives a 256-bit key from the
 * passphrase and a random salt; AES-256-GCM seals the gzipped payload, with
 * every other field of the file as additional data.
 *
 * The file's creator picks the work factor. A reader caps it (as age does)
 * so a crafted file cannot make this backend allocate gigabytes; a low one
 * only weakens that file. One derivation runs at a time: 128 MiB at the
 * default work factor, 256 MiB at the cap.
 */

export const DEFAULT_KDF = { logN: 17, r: 8, p: 1 } as const;
const MIN_LOG_N = 10;
const MAX_LOG_N = 18;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** A decrypted payload larger than this is refused before it is parsed (a gzip bomb). */
const MAX_PAYLOAD_BYTES = 128 * 1024 * 1024;

let queue: Promise<unknown> = Promise.resolve();

function serialized<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

function deriveKey(passphrase: string, salt: Buffer, kdf: { logN: number; r: number; p: number }): Promise<Buffer> {
  const N = 2 ** kdf.logN;
  // scrypt needs about 128·N·r bytes; Node refuses above maxmem (32 MiB by default).
  const maxmem = 128 * N * kdf.r + 32 * 1024 * 1024;
  return serialized(() => new Promise<Buffer>((resolve, reject) => {
    scrypt(passphrase.normalize('NFC'), salt, KEY_BYTES, { N, r: kdf.r, p: kdf.p, maxmem }, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  }));
}

/** The fields the tag covers besides the ciphertext, in a fixed order. */
function additionalData(envelope: Omit<ProfileBundleEnvelope, 'data' | 'cipher'> & { cipher: { name: string; iv: string } }): Buffer {
  const { format, version, createdAt, kdf, cipher } = envelope;
  return Buffer.from(JSON.stringify([format, version, createdAt, kdf.name, kdf.logN, kdf.r, kdf.p, kdf.salt, cipher.name, cipher.iv]));
}

export function assertPassphrase(passphrase: unknown): asserts passphrase is string {
  if (typeof passphrase !== 'string' || [...passphrase.normalize('NFC')].length < PROFILE_PASSPHRASE_MIN_LENGTH) {
    throw new ProfileBundleError('weak_passphrase', `The passphrase must be at least ${PROFILE_PASSPHRASE_MIN_LENGTH} characters`);
  }
  if (passphrase.length > 1024) throw new ProfileBundleError('weak_passphrase', 'The passphrase is too long');
}

export async function sealProfileBundle(payload: unknown, passphrase: string,
  options: { now?: number; kdf?: { logN: number; r: number; p: number } } = {}): Promise<ProfileBundleEnvelope> {
  assertPassphrase(passphrase);
  const kdfParams = options.kdf ?? DEFAULT_KDF;
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const header: Omit<ProfileBundleEnvelope, 'data' | 'cipher'> & { cipher: { name: 'aes-256-gcm'; iv: string } } = {
    format: PROFILE_BUNDLE_FORMAT,
    version: PROFILE_BUNDLE_VERSION,
    createdAt: options.now ?? Date.now(),
    kdf: { name: 'scrypt', logN: kdfParams.logN, r: kdfParams.r, p: kdfParams.p, salt: salt.toString('base64') },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64') },
  };
  const key = await deriveKey(passphrase, salt, kdfParams);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(additionalData(header));
  const data = Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'))), cipher.final()]);
  return { ...header, cipher: { ...header.cipher, tag: cipher.getAuthTag().toString('base64') }, data: data.toString('base64') };
}

function invalid(message: string): ProfileBundleError {
  return new ProfileBundleError('invalid_file', message);
}

function base64(value: unknown, bytes?: number): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw invalid('This is not a Michi profile file');
  const decoded = Buffer.from(value, 'base64');
  if (bytes !== undefined && decoded.length !== bytes) throw invalid('This is not a Michi profile file');
  return decoded;
}

/** The envelope's fields, checked; throws invalid_file or unsupported_version. */
export function parseEnvelope(raw: unknown): ProfileBundleEnvelope {
  const value = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { throw invalid('This is not a Michi profile file'); } })() : raw;
  if (!value || typeof value !== 'object' || (value as { format?: unknown }).format !== PROFILE_BUNDLE_FORMAT) {
    throw invalid('This is not a Michi profile file');
  }
  const envelope = value as ProfileBundleEnvelope;
  if (envelope.version !== PROFILE_BUNDLE_VERSION) {
    throw new ProfileBundleError('unsupported_version', 'This profile was written by a newer Michi; update this one first');
  }
  const { kdf, cipher } = envelope;
  if (!kdf || kdf.name !== 'scrypt' || !Number.isInteger(kdf.logN) || kdf.logN < MIN_LOG_N || kdf.logN > MAX_LOG_N
    || kdf.r !== 8 || !Number.isInteger(kdf.p) || kdf.p < 1 || kdf.p > 4) {
    throw invalid('This profile file uses settings this Michi does not read');
  }
  if (!cipher || cipher.name !== 'aes-256-gcm' || !Number.isFinite(envelope.createdAt)) throw invalid('This is not a Michi profile file');
  base64(kdf.salt, SALT_BYTES);
  base64(cipher.iv, IV_BYTES);
  base64(cipher.tag, TAG_BYTES);
  base64(envelope.data);
  return envelope;
}

/** The payload, decrypted and authenticated; wrong_passphrase when the passphrase (or the file) does not match. */
export async function openProfileBundle(raw: unknown, passphrase: unknown): Promise<unknown> {
  const envelope = parseEnvelope(raw);
  if (typeof passphrase !== 'string' || !passphrase) throw new ProfileBundleError('wrong_passphrase', 'Enter the passphrase this profile was exported with');
  const key = await deriveKey(passphrase, base64(envelope.kdf.salt), envelope.kdf);
  const decipher = createDecipheriv('aes-256-gcm', key, base64(envelope.cipher.iv), { authTagLength: TAG_BYTES });
  decipher.setAAD(additionalData(envelope));
  decipher.setAuthTag(base64(envelope.cipher.tag));
  let compressed: Buffer;
  try {
    compressed = Buffer.concat([decipher.update(base64(envelope.data)), decipher.final()]);
  } catch {
    throw new ProfileBundleError('wrong_passphrase', 'The passphrase is wrong, or the file was changed');
  }
  try {
    return JSON.parse(gunzipSync(compressed, { maxOutputLength: MAX_PAYLOAD_BYTES }).toString('utf8'));
  } catch {
    throw invalid('The profile file is damaged');
  }
}

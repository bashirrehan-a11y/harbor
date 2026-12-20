import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretError";
  }
}

export function parseTokenEncryptionKey(base64: string): Buffer {
  let key: Buffer;
  try {
    key = Buffer.from(base64, "base64");
  } catch {
    throw new SecretError("TOKEN_ENCRYPTION_KEY must be valid base64");
  }
  if (key.length !== 32) {
    throw new SecretError("TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes");
  }
  return key;
}

export function generateTokenEncryptionKey(): string {
  return randomBytes(32).toString("base64");
}

/**
 * AES-256-GCM encrypted envelope: v1.<iv>.<tag>.<ciphertext> (base64url).
 * The additional authenticated data must be stable for the stored location.
 */
export function encryptSecret(key: Buffer, plaintext: string, aad: string): string {
  if (key.length !== 32) throw new SecretError("Encryption key must be 32 bytes");
  if (!aad) throw new SecretError("AAD is required");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptSecret(key: Buffer, envelope: string, aad: string): string {
  if (key.length !== 32) throw new SecretError("Encryption key must be 32 bytes");
  if (!aad) throw new SecretError("AAD is required");
  const parts = envelope.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretError("Unsupported encrypted secret format");
  const iv = Buffer.from(parts[1] ?? "", "base64url");
  const tag = Buffer.from(parts[2] ?? "", "base64url");
  const ciphertext = Buffer.from(parts[3] ?? "", "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SecretError("Invalid encrypted secret");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretError("Encrypted secret could not be decrypted");
  }
}

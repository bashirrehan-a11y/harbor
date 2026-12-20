import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptSecret, encryptSecret, generateTokenEncryptionKey, parseTokenEncryptionKey, SecretError } from "../src/server/secrets.ts";

test("AES-256-GCM secrets round-trip and are bound to their AAD", () => {
  const key = parseTokenEncryptionKey(generateTokenEncryptionKey());
  assert.equal(key.length, 32);
  const sealed = encryptSecret(key, "access-sandbox-very-secret", "plaid-access-token:con_1");
  assert.doesNotMatch(sealed, /access-sandbox/);
  assert.match(sealed, /^v1\./);
  assert.equal(decryptSecret(key, sealed, "plaid-access-token:con_1"), "access-sandbox-very-secret");
  assert.throws(() => decryptSecret(key, sealed, "plaid-access-token:con_2"), /could not be decrypted/);
  const tampered = sealed.slice(0, -2) + (sealed.endsWith("AA") ? "BB" : "AA");
  assert.throws(() => decryptSecret(key, tampered, "plaid-access-token:con_1"), /could not be decrypted/);
});

test("encryption keys must be exactly 32 bytes", () => {
  assert.throws(() => parseTokenEncryptionKey("not-a-key"), SecretError);
  assert.throws(() => encryptSecret(Buffer.alloc(16), "x", "aad"), /32 bytes/);
});

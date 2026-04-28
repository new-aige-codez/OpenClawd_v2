// ─── PiClawd: AES-256-GCM encryption utility ─────────────────────────────────
// Used to encrypt the memory sync payload between Pi and ThinkStation.
// Key must be 32 bytes (256 bits) — derive from MEMORY_SYNC_SECRET via scrypt/sha256.

import { createCipheriv, createDecipheriv, randomBytes, createHash } from "crypto";

export interface EncryptedPayload {
  iv: string;   // hex
  tag: string;  // hex (GCM auth tag, 16 bytes)
  data: string; // base64-encoded ciphertext
}

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

export function encrypt(plaintext: string, secret: string): EncryptedPayload {
  const key = deriveKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("hex"),
    tag: tag.toString("hex"),
    data: encrypted.toString("base64"),
  };
}

export function decrypt(payload: EncryptedPayload, secret: string): string {
  const key = deriveKey(secret);
  const iv = Buffer.from(payload.iv, "hex");
  const tag = Buffer.from(payload.tag, "hex");
  const data = Buffer.from(payload.data, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

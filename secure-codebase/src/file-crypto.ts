// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: harden the Domain 1 indexer (JWT auth, row-level authz, manuscript encryption, audit, rate limit)"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/file-crypto.test.ts, tests/security.test.ts ("manuscript encryption")
// Confidence: Medium

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Step 1: stored layout = MAGIC (4) | nonce (12) | auth tag (16) | ciphertext.
// The tag sits right next to the ciphertext, and the magic lets us refuse files that were never encrypted.
const MAGIC = Buffer.from("PPE1", "ascii");
const NONCE_BYTES = 12; // the size GCM is designed for
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + NONCE_BYTES + TAG_BYTES;

// Step 2: the artifact id is bound in as "additional authenticated data", so an encrypted file
// copied onto another manuscript record fails to decrypt instead of leaking under the wrong record.
const aadFor = (artifactId: string) => Buffer.from(`pp-manuscript:${artifactId}`, "utf8");

export function encryptManuscript(key: Buffer, artifactId: string, plaintext: Buffer): Buffer {
  const nonce = randomBytes(NONCE_BYTES); // fresh random nonce for every single value
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadFor(artifactId));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, nonce, cipher.getAuthTag(), ciphertext]);
}

// Step 3: decrypt the whole value and verify the tag BEFORE returning anything,
// so a tampered file never releases unauthenticated bytes. Throws on any mismatch.
export function decryptManuscript(key: Buffer, artifactId: string, stored: Buffer): Buffer {
  if (stored.length < HEADER_BYTES || !stored.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("stored manuscript is not in the encrypted format");
  }
  const nonce = stored.subarray(MAGIC.length, MAGIC.length + NONCE_BYTES);
  const tag = stored.subarray(MAGIC.length + NONCE_BYTES, HEADER_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(aadFor(artifactId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(stored.subarray(HEADER_BYTES)), decipher.final()]);
}

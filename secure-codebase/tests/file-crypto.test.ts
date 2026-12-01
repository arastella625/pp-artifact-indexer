// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: unit tests for AES-256-GCM manuscript encryption"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: this file (npm test)
// Confidence: Medium

import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptManuscript, encryptManuscript } from "../src/file-crypto.js";

const key = randomBytes(32);
const artifact = "11111111-1111-4111-8111-111111111111";
const plaintext = Buffer.from("%PDF-1.4 secret manuscript bytes \u0000\u0001ÿ");

describe("AES-256-GCM manuscript encryption", () => {
  it("round-trips and stores magic | 12-byte nonce | 16-byte tag | ciphertext", () => {
    const blob = encryptManuscript(key, artifact, plaintext);
    expect(blob.subarray(0, 4).toString()).toBe("PPE1");
    expect(blob.length).toBe(4 + 12 + 16 + plaintext.length);
    expect(blob.includes(plaintext)).toBe(false);
    expect(decryptManuscript(key, artifact, blob).equals(plaintext)).toBe(true);
  });

  it("uses a unique nonce per value (same input, different output)", () => {
    const a = encryptManuscript(key, artifact, plaintext);
    const b = encryptManuscript(key, artifact, plaintext);
    expect(a.subarray(4, 16).equals(b.subarray(4, 16))).toBe(false);
    expect(a.equals(b)).toBe(false);
  });

  it("rejects tampered ciphertext, tag or nonce", () => {
    const blob = encryptManuscript(key, artifact, plaintext);
    for (const pos of [5, 20, blob.length - 1]) {
      const bad = Buffer.from(blob);
      bad[pos] ^= 0x01;
      expect(() => decryptManuscript(key, artifact, bad)).toThrow();
    }
  });

  it("rejects the wrong key, the wrong record (AAD) and unencrypted data", () => {
    const blob = encryptManuscript(key, artifact, plaintext);
    expect(() => decryptManuscript(randomBytes(32), artifact, blob)).toThrow();
    expect(() => decryptManuscript(key, "22222222-2222-4222-8222-222222222222", blob)).toThrow();
    expect(() => decryptManuscript(key, artifact, plaintext)).toThrow();
  });
});

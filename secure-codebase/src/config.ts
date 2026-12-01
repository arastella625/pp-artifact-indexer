// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: harden the Domain 1 indexer (JWT auth, row-level authz, manuscript encryption, audit, rate limit)"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/security.test.ts ("startup configuration")
// Confidence: Medium

import { readFileSync } from "node:fs";
import path from "node:path";
import type { JSONWebKeySet } from "jose";

// Step 1: the only algorithms we will ever accept. "none" and every HS* algorithm are impossible by construction.
export const ALLOWED_ALGORITHMS = ["RS256", "ES256"] as const;
export type AllowedAlgorithm = (typeof ALLOWED_ALGORITHMS)[number];

export interface SecurityConfig {
  issuer: string;
  audience: string;
  algorithms: AllowedAlgorithm[];
  jwks: JSONWebKeySet;
  encryptionKey: Buffer;
}

// Thrown when the service must not start; the message names the setting but never its value.
export class ConfigError extends Error {}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`Missing required configuration: ${name}`);
  return value;
}

// Step 2: JWT_ALGORITHMS may narrow the allowlist (e.g. "RS256") but can never widen it.
function parseAlgorithms(raw: string): AllowedAlgorithm[] {
  const list = [...new Set(raw.split(",").map((a) => a.trim()).filter(Boolean))];
  const allowed = ALLOWED_ALGORITHMS as readonly string[];
  if (list.length === 0 || list.some((a) => !allowed.includes(a))) {
    throw new ConfigError("JWT_ALGORITHMS may only contain RS256 and/or ES256");
  }
  return list as AllowedAlgorithm[];
}

// Step 3: the issuer's public keys come from a local JWKS file. We never fetch keys over HTTP,
// and we only keep public RSA/EC keys (a JWKS with private or symmetric keys is refused).
function loadJwks(file: string): JSONWebKeySet {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path.resolve(file), "utf8"));
  } catch {
    throw new ConfigError("JWKS_PATH does not point to a readable JSON Web Key Set");
  }
  const keys = (parsed as { keys?: unknown }).keys;
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new ConfigError("JWKS_PATH contains no keys");
  }
  for (const k of keys as Record<string, unknown>[]) {
    if ((k.kty !== "RSA" && k.kty !== "EC") || "d" in k || typeof k.kid !== "string") {
      throw new ConfigError("JWKS_PATH must contain only public RSA/EC keys with a kid");
    }
  }
  return { keys } as JSONWebKeySet;
}

// Step 4: TOKEN_ENCRYPTION_KEY is base64 of exactly 32 random bytes (AES-256).
// We re-encode the decoded bytes to catch junk that Buffer.from would silently skip.
function parseEncryptionKey(raw: string): Buffer {
  const key = Buffer.from(raw, "base64");
  const canonical = key.toString("base64").replace(/=+$/, "");
  if (key.length !== 32 || canonical !== raw.replace(/=+$/, "")) {
    throw new ConfigError("TOKEN_ENCRYPTION_KEY must be base64-encoded 32 bytes");
  }
  return key;
}

// Step 5: read and check everything once, at startup. Any problem throws, so the process refuses to start.
export function loadSecurityConfig(env: NodeJS.ProcessEnv = process.env): SecurityConfig {
  return {
    issuer: required(env, "JWT_ISSUER"),
    audience: required(env, "JWT_AUDIENCE"),
    algorithms: parseAlgorithms(required(env, "JWT_ALGORITHMS")),
    jwks: loadJwks(required(env, "JWKS_PATH")),
    encryptionKey: parseEncryptionKey(required(env, "TOKEN_ENCRYPTION_KEY")),
  };
}

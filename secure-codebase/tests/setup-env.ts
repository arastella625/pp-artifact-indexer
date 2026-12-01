// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: test harness env (local .env, JWKS path, throwaway encryption key)"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: loaded by vitest.config.ts before every test file
// Confidence: Medium

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";

// Step 1: use the developer's local (git-ignored) .env when present; real environment variables win.
if (existsSync(".env")) process.loadEnvFile(".env");

// Step 2: harness defaults from the assignment. The encryption key is random per run and never written anywhere.
process.env.JWT_ISSUER ??= "http://localhost:9000";
process.env.JWT_AUDIENCE ??= "cs763-api";
process.env.JWT_ALGORITHMS ??= "RS256,ES256";
process.env.JWKS_PATH ??= "keys/jwks.json";
process.env.TEST_SIGNING_KEY_PATH ??= "keys/private.pem";
process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

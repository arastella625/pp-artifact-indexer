// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: local dev helper that mints a short-lived RS256 token from the harness key"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: used by scripts/happy-path-demo.sh and the docker compose smoke run
// Confidence: Medium
//
// Usage: node scripts/mint-dev-token.mjs <sub> [role ...]   (prints the token to stdout)
// DEV/TEST ONLY: needs the git-ignored keys/private.pem (TEST_SIGNING_KEY_PATH). It is not part of the image.

import { createPrivateKey, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";

// Step 1: identity from the command line; roles default to "student".
const [sub, ...roles] = process.argv.slice(2);
if (!sub) {
  console.error("usage: node scripts/mint-dev-token.mjs <sub> [role ...]");
  process.exit(2);
}

// Step 2: same claims as the test harness, valid for 15 minutes.
const key = createPrivateKey(readFileSync(process.env.TEST_SIGNING_KEY_PATH ?? "keys/private.pem"));
const iat = Math.floor(Date.now() / 1000);
const finalRoles = roles.length ? roles : ["student"];
const token = await new SignJWT({
  iss: process.env.JWT_ISSUER ?? "http://localhost:9000",
  aud: process.env.JWT_AUDIENCE ?? "cs763-api",
  sub,
  iat,
  nbf: iat,
  exp: iat + 900,
  jti: randomUUID(),
  roles: finalRoles,
  scope: finalRoles.join(" "),
})
  .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: "LkMmS7SLVN_K94ApdDxIU2eeZjEOtOlsGoMJEWNgw04" })
  .sign(key);
process.stdout.write(`${token}\n`);

// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: mint fresh RS256 test tokens from the harness private key"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: used by every API test file
// Confidence: Medium

import { createPrivateKey, randomUUID, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Express } from "express";
import { SignJWT } from "jose";
import request from "supertest";

// Step 1: must match the kid in keys/jwks.json.
export const KID = "LkMmS7SLVN_K94ApdDxIU2eeZjEOtOlsGoMJEWNgw04";

// Step 2: distinct identities for the authorization tests. Subs match mock-data/users.json:
// u-cur-01 teaches c-cs763-f26 and directs lab-sail; u-cur-02 teaches c-cs673-f26 and directs lab-hci.
export const IDS = {
  faculty: { sub: "u-cur-01", roles: ["faculty_instructor"] },
  faculty2: { sub: "u-cur-02", roles: ["faculty_instructor"] },
  admin: { sub: "u-adm-01", roles: ["admin"] },
  student: { sub: "u-stu-01", roles: ["student"] },
  student2: { sub: "u-stu-03", roles: ["student"] },
} as const;
export type Identity = { sub: string; roles: readonly string[] };

let key: KeyObject | undefined;
const signingKey = () => (key ??= createPrivateKey(readFileSync(process.env.TEST_SIGNING_KEY_PATH ?? "keys/private.pem")));

// Step 3: a valid token is minted inside the test run (never a pre-generated one that may have expired).
// Overrides let the negative tests change one claim or header field at a time.
export async function mintToken(
  id: Identity,
  opts: { claims?: Record<string, unknown>; header?: Record<string, unknown> } = {},
): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "http://localhost:9000",
    aud: "cs763-api",
    sub: id.sub,
    iat,
    nbf: iat,
    exp: iat + 3600,
    jti: randomUUID(),
    roles: [...id.roles],
    scope: id.roles.join(" "),
    ...opts.claims,
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: KID, ...opts.header } as { alg: string })
    .sign(signingKey());
}

// Step 4: a supertest agent that sends the bearer token on every request.
export async function agentFor(app: Express, id: Identity) {
  return request.agent(app).set("Authorization", `Bearer ${await mintToken(id)}`);
}
export type Api = Awaited<ReturnType<typeof agentFor>>;

// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: harden the Domain 1 indexer (JWT auth, row-level authz, manuscript encryption, audit, rate limit)"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/security.test.ts ("authentication")
// Confidence: Medium

import type { Request, RequestHandler } from "express";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { SecurityConfig } from "./config.js";
import { AppError } from "./errors.js";

// Step 1: the verified identity we put on every request. It is the ONLY source of "who is calling".
export interface AuthUser {
  sub: string;
  roles: string[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const unauthorized = () => new AppError(401, "unauthorized", "Authentication required");

// A compact JWS is three base64url parts; anything else is rejected before we try to parse it.
const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/;
const MAX_TOKEN_LENGTH = 8192;

// Step 2: build the middleware once, from the config that was checked at startup.
export function authenticate(config: SecurityConfig): RequestHandler {
  const keys = createLocalJWKSet(config.jwks); // local file only, the issuer is never contacted
  const allowed = config.algorithms as string[];

  return async (req, _res, next) => {
    try {
      const header = req.headers.authorization;
      const match = typeof header === "string" && header.length <= MAX_TOKEN_LENGTH ? BEARER_RE.exec(header) : null;
      if (!match) throw unauthorized();
      const token = match[1];

      // Step 3: refuse "none", HS256 and anything else off the allowlist before touching keys
      // (jwtVerify checks this again below; two locks on the same door).
      const { alg } = decodeProtectedHeader(token);
      if (typeof alg !== "string" || !allowed.includes(alg)) throw unauthorized();

      // Step 4: signature (key chosen by kid from our JWKS), exp, nbf, iss and aud, with no clock skew.
      const { payload } = await jwtVerify(token, keys, {
        algorithms: allowed,
        issuer: config.issuer,
        audience: config.audience,
        requiredClaims: ["exp", "sub"],
        clockTolerance: 0,
      });

      // Step 5: sub must be a non-empty string and roles (if present) an array of strings.
      const roles = payload.roles ?? [];
      if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 256) throw unauthorized();
      if (!Array.isArray(roles) || roles.some((r) => typeof r !== "string")) throw unauthorized();

      req.user = { sub: payload.sub, roles: roles as string[] };
      next();
    } catch (err) {
      // Step 6: one generic 401 for every failure. We log only the error class/code, never the token.
      const code = (err as { code?: string }).code ?? (err instanceof AppError ? "bad_header" : "invalid_token");
      console.warn("auth rejected", { code, path: req.path });
      next(unauthorized());
    }
  };
}

// Step 7: routes call this to get the caller; it can only be missing if a route was mounted before the middleware.
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export const isAdmin = (u: AuthUser) => u.roles.includes("admin");
export const isFacultyInstructor = (u: AuthUser) => u.roles.includes("faculty_instructor");

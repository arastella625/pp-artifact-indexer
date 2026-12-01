// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: wire rate limiting + JWT auth on every route except /health; PA2 original: Express app wiring"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/health.test.ts, tests/security.test.ts, all route tests
// Confidence: Medium

import express from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { authenticate } from "./auth.js";
import { loadSecurityConfig, type SecurityConfig } from "./config.js";
import { getPool } from "./db.js";
import { AppError, errorHandler, notFoundHandler } from "./errors.js";
import { artifactsRouter } from "./routes/artifacts.js";
import { manuscriptFilesRouter } from "./routes/manuscript-files.js";
import { projectsRouter } from "./routes/projects.js";

export interface AppOptions {
  security?: SecurityConfig;
  rateLimit?: { windowMs: number; limit: number };
}

const envInt = (name: string, def: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : def;
};

// Step 1: we build the app in a function so tests can hand in a pool for their own test schema.
// Security config is loaded (and checked) here: missing/invalid JWKS, issuer, audience, algorithms
// or encryption key throws, so the service refuses to start instead of running unprotected.
export function createApp(db: () => pg.Pool = getPool, options: AppOptions = {}) {
  const security = options.security ?? loadSecurityConfig();
  const limits = options.rateLimit ?? {
    windowMs: envInt("RATE_LIMIT_WINDOW_MS", 60_000),
    limit: envInt("RATE_LIMIT_MAX", 300),
  };
  const app = express();
  app.disable("x-powered-by");

  // Step 2: health check used by Docker and by tests. The ONLY route without authentication.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Step 3: per-client rate limit (keyed by client IP, IPv6 grouped by /56). It runs before
  // authentication, so floods of bad tokens are throttled too.
  app.use(
    rateLimit({
      windowMs: limits.windowMs,
      limit: limits.limit,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (_req, _res, next) => next(new AppError(429, "rate_limited", "Too many requests")),
    }),
  );

  // Step 4: every route below this line requires a valid RS256/ES256 bearer token.
  app.use(authenticate(security));

  // Step 5: we parse JSON bodies (100 kb cap) for the project/artifact endpoints, after auth,
  // so unauthenticated callers cannot make us parse anything.
  app.use(express.json({ limit: "100kb" }));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // Step 6: the project endpoints from the master spec.
  app.use("/api/v1/projects", projectsRouter(db));

  // Step 7: manuscript file routes come FIRST, so ".../manuscripts/download" is matched here
  // and not by the generic "/:artifact_type/:artifact_id" route below.
  app.use("/api/v1/projects/:project_id/artifacts/manuscripts", manuscriptFilesRouter(db, security.encryptionKey));

  // Step 7b: the other artifact endpoints live under a project.
  app.use("/api/v1/projects/:project_id/artifacts", artifactsRouter(db));

  // Step 8: JSON 404 for unknown routes, then the shared error handler (must come last).
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

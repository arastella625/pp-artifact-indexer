// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: shared path-param helpers now feed the row-level authorization guard; PA2 original: file routes"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/artifacts.test.ts, tests/manuscript-files.test.ts, tests/security.test.ts
// Confidence: Medium

import type { Request, RequestHandler } from "express";
import { notFound } from "../authz.js";
import { invalidRequest } from "../errors.js";
import { UUID_RE } from "../validation.js";

// Step 1: a value that cannot be a UUID can never exist, so it is the same generic 404.
export function artifactIdOf(raw: unknown): string {
  if (typeof raw !== "string" || !UUID_RE.test(raw)) throw notFound();
  return raw.toLowerCase();
}

// Routers mounted with mergeParams see :project_id, but Express types do not know that.
export function projectParam(req: { params: unknown }): unknown {
  return (req.params as Record<string, unknown>).project_id;
}

// Step 2: DELETE endpoints take no body. Anything sent is rejected instead of being silently ignored
// (input validation covers every write verb, DELETE included).
export const noBody: RequestHandler = (req: Request, _res, next) => {
  const length = Number(req.headers["content-length"] ?? 0);
  const hasJson = req.body !== undefined && req.body !== null && Object.keys(req.body as object).length > 0;
  if (length > 0 || req.headers["transfer-encoding"] !== undefined || hasJson) {
    next(invalidRequest({ problem: "unexpected body on DELETE" }));
    return;
  }
  next();
};

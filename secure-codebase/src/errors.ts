// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: generic client-safe errors (CWE-209); PA2 original: project CRUD error handling"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/projects.test.ts, tests/security.test.ts ("generic errors")
// Confidence: Medium

import type { ErrorRequestHandler, RequestHandler } from "express";

// Step 1: one error class so every route can throw "status + code + message".
// logDetail is for the server log ONLY; it is never sent to the client.
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public logDetail?: unknown,
  ) {
    super(message);
  }
}

// Step 2: shared, deliberately vague errors. They never say which record or field failed.
export const invalidRequest = (logDetail?: unknown) =>
  new AppError(400, "validation_error", "Request validation failed", logDetail);
export const payloadTooLarge = () => new AppError(413, "payload_too_large", "Payload too large");

// Step 3: unknown routes return JSON instead of Express's default HTML page.
export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, "not_found", "Resource not found"));
};

// Step 4: the last middleware. Full detail goes to the server log; the client gets {error: {code, message}} only.
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  // if a download/zip already started sending, we cannot send JSON anymore: just cut the connection
  if (res.headersSent) {
    console.error("error after response started", { path: req.path, err });
    res.destroy();
    return;
  }
  if (err instanceof AppError) {
    if (err.logDetail !== undefined) console.warn("request rejected", { code: err.code, path: req.path, detail: err.logDetail });
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  // body-parser errors: malformed JSON, too large, bad charset. Map to generic 4xx answers.
  if (err?.type === "entity.parse.failed") {
    res.status(400).json({ error: { code: "validation_error", message: "Request validation failed" } });
    return;
  }
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: { code: "payload_too_large", message: "Payload too large" } });
    return;
  }
  if (typeof err?.status === "number" && err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: { code: "bad_request", message: "Bad request" } });
    return;
  }
  console.error("unhandled error", { path: req.path, err });
  res.status(500).json({ error: { code: "internal_error", message: "Internal server error" } });
};

// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: PA2 API tests now authenticate with minted RS256 tokens and expect generic errors; PA2 original: health route"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: read every test line by line, no changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: this file (npm test)
// Confidence: Medium

import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("GET /health", () => {
  it("returns status ok without a token (the only unauthenticated route)", async () => {
    // Step 1: we call the endpoint through supertest (no real port needed) and send NO Authorization header.
    const res = await request(createApp()).get("/health");

    // Step 2: we check the status code and the JSON body.
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});

// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: fail startup on missing security config; PA2 original: server entry point"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/security.test.ts ("startup configuration"); docker compose smoke run
// Confidence: Medium

import { createApp } from "./app.js";
import { ConfigError, loadSecurityConfig } from "./config.js";
import { getPool } from "./db.js";
import { runMigrations } from "./migrate.js";

// Step 1: we read the port from the environment, falling back to 3000.
const port = Number(process.env.PORT ?? 3000);

// Step 2: check the auth/crypto config first. If anything is missing we exit non-zero
// (the message names the setting, never its value).
let security;
try {
  security = loadSecurityConfig();
} catch (err) {
  console.error("Refusing to start:", err instanceof ConfigError ? err.message : "invalid configuration");
  process.exit(1);
}

// Step 3: we apply pending migrations before accepting traffic (skip with RUN_MIGRATIONS=false).
// This happens once at startup; no request path ever runs maintenance or migrations.
if (process.env.RUN_MIGRATIONS !== "false" && process.env.DATABASE_URL) {
  const applied = await runMigrations(getPool());
  console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Database is up to date");
}

// Step 4: we start listening.
createApp(getPool, { security }).listen(port, () => {
  console.log(`Artifact indexer listening on port ${port}`);
});

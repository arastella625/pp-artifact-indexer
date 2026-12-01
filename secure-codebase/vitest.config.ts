// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: load the test env setup file; PA2 original: vitest config"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed, no changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: npm test uses it
// Confidence: Medium

import { defineConfig } from "vitest/config";

// Step 1: we only run files in tests/ and measure coverage on src/.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Step 1b: auth/crypto env for the tests (local .env + harness defaults), loaded before each file.
    setupFiles: ["tests/setup-env.ts"],
    // Step 2: lcov.info is the format SonarQube reads (see sonar-project.properties); text prints the table.
    coverage: { provider: "v8", include: ["src/**/*.ts"], reporter: ["text", "html", "lcov"] },
  },
});

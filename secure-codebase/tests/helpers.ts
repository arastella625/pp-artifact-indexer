// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: no DB password in the hint text; PA2 original: per-file throwaway test schema"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: read every test line by line, no changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: used by every DB test file
// Confidence: Medium

import pg from "pg";
import { randomUUID } from "node:crypto";

// Step 1: every test file gets its own throwaway schema inside the real database,
// so tests never touch real data and can run side by side.
export async function createTestSchema(): Promise<{ pool: pg.Pool; drop: () => Promise<void> }> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Start the DB with `docker compose up -d db` and run: " +
        "DATABASE_URL=postgres://<user>:<password>@localhost:5432/pp_indexer npm test (or set it in .env)",
    );
  }
  const schema = `test_${randomUUID().replace(/-/g, "")}`;
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);
  // Step 2: search_path makes all unqualified table names land in our schema.
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  return {
    pool,
    drop: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}

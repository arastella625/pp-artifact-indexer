// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: audit rows for manuscript file upload/delete, hash + artifact id for decrypt/verify; PA2 original: file handling"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/manuscript-files.test.ts, tests/security.test.ts
// Confidence: Medium

import type pg from "pg";
import { appendAudit } from "./audit.js";

export interface ManuscriptFileRow {
  stored_file_path: string | null;
  original_file_name: string | null;
  file_sha256: string | null; // SHA-256 of the PLAINTEXT, checked again after every decrypt
}

// Step 1: reads the file columns of one manuscript; null when the manuscript is not in that project.
export async function getManuscriptFile(db: pg.Pool, projectId: string, artifactId: string) {
  const r = await db.query<ManuscriptFileRow>(
    `SELECT m.stored_file_path, m.original_file_name, m.file_sha256
     FROM manuscripts m JOIN artifacts a ON a.id = m.artifact_id
     WHERE a.id = $1 AND a.project_id = $2`,
    [artifactId, projectId],
  );
  return r.rows[0] ?? null;
}

// Step 2: every manuscript of the project that has a file, oldest first (this order is used in the zip).
export async function listManuscriptFiles(db: pg.Pool, projectId: string) {
  const r = await db.query<{ artifact_id: string; stored_file_path: string; original_file_name: string; file_sha256: string }>(
    `SELECT m.artifact_id, m.stored_file_path, m.original_file_name, m.file_sha256
     FROM manuscripts m JOIN artifacts a ON a.id = m.artifact_id
     WHERE a.project_id = $1 AND m.stored_file_path IS NOT NULL
     ORDER BY a.created_at, a.id`,
    [projectId],
  );
  return r.rows;
}

// Step 3: saves the file info. We lock the row first so two uploads at once cannot both
// think they replaced the same old file. Returns null if the manuscript does not exist,
// otherwise the path of the file that was replaced (or null if there was none).
export async function setManuscriptFile(
  db: pg.Pool,
  projectId: string,
  artifactId: string,
  file: { storedPath: string; originalName: string; size: number; sha256: string },
  actor: string,
): Promise<{ previous: string | null } | null> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const old = await client.query<ManuscriptFileRow>(
      `SELECT m.stored_file_path FROM manuscripts m JOIN artifacts a ON a.id = m.artifact_id
       WHERE a.id = $1 AND a.project_id = $2 FOR UPDATE OF m`,
      [artifactId, projectId],
    );
    if (old.rowCount === 0) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(
      `UPDATE manuscripts SET stored_file_path = $2, original_file_name = $3, file_size_bytes = $4, file_sha256 = $5
       WHERE artifact_id = $1`,
      [artifactId, file.storedPath, file.originalName, file.size, file.sha256],
    );
    await client.query("UPDATE artifacts SET updated_at = now() WHERE id = $1", [artifactId]);
    await appendAudit(client, {
      actor,
      action: "manuscript_file.upload",
      projectId,
      artifactId,
      details: { size_bytes: file.size, replaced: old.rows[0].stored_file_path !== null },
    });
    await client.query("COMMIT");
    return { previous: old.rows[0].stored_file_path };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Step 4: clears the four file columns. Same return shape: null = no such manuscript,
// previous = null means there was no file to remove.
export async function clearManuscriptFile(
  db: pg.Pool,
  projectId: string,
  artifactId: string,
  actor: string,
): Promise<{ previous: string | null } | null> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const old = await client.query<ManuscriptFileRow>(
      `SELECT m.stored_file_path FROM manuscripts m JOIN artifacts a ON a.id = m.artifact_id
       WHERE a.id = $1 AND a.project_id = $2 FOR UPDATE OF m`,
      [artifactId, projectId],
    );
    if (old.rowCount === 0) {
      await client.query("ROLLBACK");
      return null;
    }
    const previous = old.rows[0].stored_file_path;
    if (previous !== null) {
      await client.query(
        `UPDATE manuscripts SET stored_file_path = NULL, original_file_name = NULL, file_size_bytes = NULL, file_sha256 = NULL
         WHERE artifact_id = $1`,
        [artifactId],
      );
      await client.query("UPDATE artifacts SET updated_at = now() WHERE id = $1", [artifactId]);
      await appendAudit(client, { actor, action: "manuscript_file.delete", projectId, artifactId });
    }
    await client.query("COMMIT");
    return { previous };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

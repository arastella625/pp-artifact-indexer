// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: harden the Domain 1 indexer (JWT auth, row-level authz, manuscript encryption, audit, rate limit)"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/security.test.ts ("audit trail")
// Confidence: Medium

import type pg from "pg";

// Step 1: the fixed list of things we record. Every state change, plus every reveal of manuscript content.
export type AuditAction =
  | "project.create"
  | "project.update"
  | "project.delete"
  | "artifact.create"
  | "artifact.update"
  | "artifact.delete"
  | "manuscript_file.upload"
  | "manuscript_file.delete"
  | "manuscript_file.download"
  | "manuscript_zip.download";

export interface AuditEvent {
  actor: string; // always the verified token sub, never a body field
  action: AuditAction;
  projectId: string;
  artifactId?: string | null;
  details?: Record<string, string | number | boolean | null>; // metadata only: no file bytes, no tokens, no keys
}

// Step 2: INSERT is the only statement the service ever runs on audit_events (the table's triggers
// reject UPDATE/DELETE/TRUNCATE). State changes pass their transaction client so the audit row
// commits or rolls back together with the change it describes.
export async function appendAudit(db: pg.Pool | pg.PoolClient, e: AuditEvent): Promise<void> {
  await db.query(
    "INSERT INTO audit_events (actor_sub, action, project_id, artifact_id, details) VALUES ($1, $2, $3, $4, $5)",
    [e.actor, e.action, e.projectId, e.artifactId ?? null, JSON.stringify(e.details ?? {})],
  );
}

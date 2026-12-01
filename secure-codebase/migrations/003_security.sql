-- Tool: Claude Code (claude-opus-5-5), autonomous developer agent
-- Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
-- Prompt Summary: "PA3 peer measured run: harden the Domain 1 indexer (JWT auth, row-level authz, manuscript encryption, audit, rate limit)"
-- AI Contribution: 100% AI generated / 0% human refactored
-- Human Modifications: none yet
-- Human Verification Trail: <pending: reviewer, date, what was checked>
-- Verification: tests/migrations.test.ts, tests/security.test.ts
-- Confidence: Medium

-- Step 1: a member row can now be linked to a verified token identity (the JWT "sub").
-- Row-level authorization compares this column with the caller's sub, never with request-body data.
ALTER TABLE project_members ADD COLUMN user_sub TEXT;
-- The creator is added from the token, and a token carries no e-mail, so e-mail becomes optional.
ALTER TABLE project_members ALTER COLUMN email DROP NOT NULL;
ALTER TABLE project_members ADD CONSTRAINT project_members_one_row_per_sub UNIQUE (project_id, user_sub);
CREATE INDEX idx_project_members_sub ON project_members (user_sub);

-- Step 2: append-only audit trail. No foreign keys on purpose: audit rows must outlive the
-- project/artifact they describe (a deleted project keeps its history).
CREATE TABLE audit_events (
  id           BIGSERIAL PRIMARY KEY,
  occurred_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_sub    TEXT NOT NULL CHECK (length(actor_sub) > 0),
  action       TEXT NOT NULL,
  project_id   UUID,
  artifact_id  UUID,
  details      JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX idx_audit_events_project ON audit_events (project_id, occurred_at);

-- Step 3: the database itself refuses UPDATE, DELETE and TRUNCATE on audit rows,
-- so even a bug in the API (or a hand-written query) cannot rewrite history.
CREATE FUNCTION audit_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();

CREATE TRIGGER trg_audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_append_only();

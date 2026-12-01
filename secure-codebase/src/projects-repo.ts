// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: creator membership from token, explicit response allow-lists, audit rows; PA2 original: project CRUD + search"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/projects.test.ts, tests/security.test.ts
// Confidence: Medium

import type pg from "pg";
import { appendAudit } from "./audit.js";
import { type AuthUser, isAdmin, isFacultyInstructor } from "./auth.js";
import { directory, subForEmail } from "./directory.js";
import { invalidRequest } from "./errors.js";
import type { ProjectInput, SearchParams } from "./validation.js";

export interface ArtifactCounts {
  manuscripts: number;
  videos: number;
  repositories: number;
}

const COUNT_COLUMNS = `
  (SELECT count(*)::int FROM artifacts a WHERE a.project_id = p.id AND a.artifact_type = 'manuscripts') AS manuscripts,
  (SELECT count(*)::int FROM artifacts a WHERE a.project_id = p.id AND a.artifact_type = 'videos') AS videos,
  (SELECT count(*)::int FROM artifacts a WHERE a.project_id = p.id AND a.artifact_type = 'repositories') AS repositories`;

// Step 1: the columns we select and return are an explicit allow-list (no SELECT p.*, no object spreads),
// so a new column can never leak into a response by accident.
const PROJECT_COLUMNS = "p.id, p.title, p.description, p.created_at, p.updated_at, p.revision_version";

interface ProjectRow extends ArtifactCounts {
  id: string;
  title: string;
  description: string;
  created_at: Date;
  updated_at: Date;
  revision_version: number;
}
function shapeSummary(row: ProjectRow) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    created_at: row.created_at,
    updated_at: row.updated_at,
    revision_version: row.revision_version,
    artifact_counts: { manuscripts: row.manuscripts, videos: row.videos, repositories: row.repositories },
  };
}

// Step 1b: members. Callers who may not see other people's details get the display name only
// (no e-mail, role, or internal id). The linked token sub is never returned to anyone.
interface MemberRow {
  id: string;
  name: string;
  email: string | null;
  role: string;
}
function shapeMember(m: MemberRow, canSeePeople: boolean) {
  return canSeePeople ? { id: m.id, name: m.name, email: m.email, role: m.role } : { name: m.name };
}

export interface ProjectView {
  canSeePeople: boolean;
}

// Step 2: reads one project with members, units and counts; null if it does not exist.
export async function getProject(db: pg.Pool | pg.PoolClient, id: string, view: ProjectView) {
  const base = await db.query<ProjectRow>(`SELECT ${PROJECT_COLUMNS}, ${COUNT_COLUMNS} FROM projects p WHERE p.id = $1`, [id]);
  if (base.rowCount === 0) return null;
  const [members, units] = await Promise.all([
    db.query<MemberRow>(
      `SELECT id, member_name AS name, email, role FROM project_members
       WHERE project_id = $1 ORDER BY member_name, email`,
      [id],
    ),
    db.query(
      `SELECT u.id, u.unit_type, u.code, u.name, u.department, u.term, u.program_id
       FROM project_academic_units pu JOIN academic_units u ON u.id = pu.unit_id
       WHERE pu.project_id = $1 ORDER BY u.unit_type, u.id`,
      [id],
    ),
  ]);
  const u = (r: Record<string, unknown>) => ({
    id: r.id, unit_type: r.unit_type, code: r.code, name: r.name, department: r.department, term: r.term, program_id: r.program_id,
  });
  return {
    ...shapeSummary(base.rows[0]),
    members: members.rows.map((m) => shapeMember(m, view.canSeePeople)),
    academic_units: units.rows.map(u),
  };
}

// Step 3: makes sure every unit id exists, so we answer 400 instead of a raw foreign key error.
async function assertUnitsExist(client: pg.PoolClient, unitIds: string[]) {
  const found = await client.query<{ id: string }>("SELECT id FROM academic_units WHERE id = ANY($1)", [unitIds]);
  const known = new Set(found.rows.map((r) => r.id));
  const missing = unitIds.filter((u) => !known.has(u));
  if (missing.length) {
    throw invalidRequest({ field: "unit_ids", problem: "unknown_academic_unit", count: missing.length });
  }
}

async function writeMembersAndUnits(client: pg.PoolClient, projectId: string, input: ProjectInput) {
  await assertUnitsExist(client, input.unit_ids);
  for (const m of input.members) {
    // a listed e-mail that belongs to a directory user is linked to that user's sub (directory = local mock data)
    await client.query(
      "INSERT INTO project_members (project_id, member_name, email, role, user_sub) VALUES ($1, $2, $3, $4, $5)",
      [projectId, m.name, m.email, m.role, subForEmail(m.email)],
    );
  }
  for (const unitId of input.unit_ids) {
    await client.query("INSERT INTO project_academic_units (project_id, unit_id) VALUES ($1, $2)", [
      projectId,
      unitId,
    ]);
  }
}

// Step 3b: makes sure the verified caller is a member of the project (by sub). Used for the creator on
// create, and on update so a member's own full-replacement PUT cannot lock them out of their project.
async function ensureMember(client: pg.PoolClient, projectId: string, user: AuthUser) {
  const has = await client.query("SELECT 1 FROM project_members WHERE project_id = $1 AND user_sub = $2", [
    projectId,
    user.sub,
  ]);
  if (has.rowCount) return;
  const known = directory().userById.get(user.sub);
  const role = isFacultyInstructor(user) || isAdmin(user) ? "faculty" : "student";
  await client.query(
    "INSERT INTO project_members (project_id, member_name, email, role, user_sub) VALUES ($1, $2, $3, $4, $5)",
    [projectId, known?.displayName ?? user.sub, known?.email.toLowerCase() ?? null, role, user.sub],
  );
}

// Runs fn inside a transaction and rolls back if anything throws.
async function inTransaction<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Step 4: create. Project, members, links, the creator's membership and the audit row are saved
// together or not at all. The owner always comes from the verified token, never from the body.
export async function createProject(pool: pg.Pool, input: ProjectInput, creator: AuthUser) {
  const id = await inTransaction(pool, async (client) => {
    const created = await client.query<{ id: string }>(
      "INSERT INTO projects (title, description) VALUES ($1, $2) RETURNING id",
      [input.title, input.description],
    );
    const projectId = created.rows[0].id;
    await writeMembersAndUnits(client, projectId, input);
    await ensureMember(client, projectId, creator);
    await appendAudit(client, { actor: creator.sub, action: "project.create", projectId });
    return projectId;
  });
  return getProject(pool, id, { canSeePeople: true }); // the creator is a member
}

// Step 5: update replaces title/description/members/units. The UPDATE statement always runs,
// so the database trigger bumps revision_version and updated_at. Returns null if not found.
// keepCaller: the caller is a member, so they stay one after the replacement.
export async function updateProject(pool: pg.Pool, id: string, input: ProjectInput, caller: AuthUser, keepCaller: boolean) {
  const found = await inTransaction(pool, async (client) => {
    const updated = await client.query(
      "UPDATE projects SET title = $2, description = $3 WHERE id = $1",
      [id, input.title, input.description],
    );
    if (updated.rowCount === 0) return false;
    await client.query("DELETE FROM project_members WHERE project_id = $1", [id]);
    await client.query("DELETE FROM project_academic_units WHERE project_id = $1", [id]);
    await writeMembersAndUnits(client, id, input);
    if (keepCaller) await ensureMember(client, id, caller);
    await appendAudit(client, { actor: caller.sub, action: "project.update", projectId: id });
    return true;
  });
  return found ? getProject(pool, id, { canSeePeople: true }) : null;
}

// Step 6: delete. We collect the manuscript file paths first, because the rows
// (and their paths) are gone after the delete. Returns null if the project is unknown,
// otherwise the list of stored files the caller must remove from disk.
export async function deleteProject(pool: pg.Pool, id: string, actor: string): Promise<string[] | null> {
  return inTransaction(pool, async (client) => {
    const files = await client.query<{ stored_file_path: string }>(
      `SELECT m.stored_file_path FROM manuscripts m JOIN artifacts a ON a.id = m.artifact_id
       WHERE a.project_id = $1 AND m.stored_file_path IS NOT NULL`,
      [id],
    );
    const deleted = await client.query("DELETE FROM projects WHERE id = $1", [id]); // cascades to the rest
    if (deleted.rowCount === 0) return null;
    // audit_events has no foreign key, so this row survives the cascade it describes
    await appendAudit(client, { actor, action: "project.delete", projectId: id, details: { files_removed: files.rowCount ?? 0 } });
    return files.rows.map((r) => r.stored_file_path);
  });
}

// Step 7: LIKE patterns treat % and _ as wildcards, so we escape them to search for the literal text.
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Step 8: search (metadata only; read-only, no writes). Every authenticated caller may read every
// project profile, so the result is not filtered by membership; items carry no member data at all. We build the WHERE clause piece by piece; every value goes in as a
// $n parameter (never pasted into the SQL), so user input cannot inject SQL.
export async function searchProjects(pool: pg.Pool, s: SearchParams) {
  const params: unknown[] = [];
  const conds: string[] = [];
  const param = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (s.keyword) {
    const k = param(`%${escapeLike(s.keyword)}%`);
    conds.push(`(
      p.title ILIKE ${k} OR p.description ILIKE ${k}
      OR EXISTS (
        SELECT 1 FROM artifacts a JOIN manuscripts m ON m.artifact_id = a.id
        WHERE a.project_id = p.id AND (
          m.title ILIKE ${k} OR m.abstract ILIKE ${k}
          OR EXISTS (SELECT 1 FROM unnest(m.keywords) kw WHERE kw ILIKE ${k})
        )
      )
    )`);
  }
  if (s.createdFrom) conds.push(`p.created_at >= ${param(s.createdFrom.value)}::timestamptz`);
  if (s.createdTo) {
    // A plain date means "through the end of that day".
    conds.push(
      s.createdTo.dateOnly
        ? `p.created_at < ${param(s.createdTo.value)}::timestamptz + interval '1 day'`
        : `p.created_at <= ${param(s.createdTo.value)}::timestamptz`,
    );
  }
  // Each unit filter also checks unit_type, so lab_id=<a course id> matches nothing.
  const unitFilter = (id: string | undefined, type: "lab" | "program" | "course") => {
    if (!id) return;
    conds.push(`EXISTS (
      SELECT 1 FROM project_academic_units pu JOIN academic_units u ON u.id = pu.unit_id
      WHERE pu.project_id = p.id AND pu.unit_id = ${param(id)} AND u.unit_type = '${type}'
    )`);
  };
  unitFilter(s.labId, "lab");
  unitFilter(s.programId, "program");
  unitFilter(s.courseId, "course");

  // A project must have every requested artifact type.
  for (const type of s.hasArtifactTypes) {
    conds.push(`EXISTS (SELECT 1 FROM artifacts a WHERE a.project_id = p.id AND a.artifact_type = ${param(type)})`);
  }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const total = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM projects p ${where}`, params);

  // sort field and direction come from a fixed whitelist, never from raw input.
  const orderBy = s.sortField === "title" ? "lower(p.title)" : "p.created_at";
  const dir = s.sortDir === "asc" ? "ASC" : "DESC";
  const limit = param(s.pageSize);
  const offset = param((s.page - 1) * s.pageSize);
  const rows = await pool.query<ProjectRow>(
    `SELECT ${PROJECT_COLUMNS}, ${COUNT_COLUMNS} FROM projects p ${where}
     ORDER BY ${orderBy} ${dir}, p.id ${dir} LIMIT ${limit} OFFSET ${offset}`,
    params,
  );

  return {
    items: rows.rows.map(shapeSummary),
    page: s.page,
    page_size: s.pageSize,
    total: total.rows[0].n,
  };
}

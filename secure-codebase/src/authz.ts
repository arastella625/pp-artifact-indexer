// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: harden the Domain 1 indexer (JWT auth, row-level authz, manuscript encryption, audit, rate limit)"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/security.test.ts ("row-level authorization")
// Confidence: Medium

import type pg from "pg";
import { type AuthUser, isAdmin, isFacultyInstructor } from "./auth.js";
import { teachesOrDirectsAny } from "./directory.js";
import { AppError } from "./errors.js";
import { UUID_RE } from "./validation.js";

// Step 1: one generic 404 (record does not exist) and one generic 403 (exists, but not for you).
// Project profiles are readable by every authenticated caller, so existence is not secret and
// a denied write/download is reported as 403 consistently (see README "Authorization").
export const notFound = () => new AppError(404, "not_found", "Resource not found");
export const forbidden = () => new AppError(403, "forbidden", "You do not have access to this resource");

// read     = any authenticated caller (project profile, artifact metadata, search)
// write    = project member or admin (update/delete project, add/update/delete artifacts and files)
// download = project member, faculty_instructor of the project's course or lab, or admin
export type Access = "read" | "write" | "download";

export interface ProjectAccess {
  projectId: string;
  isMember: boolean;
  canWrite: boolean;
  canDownload: boolean;
  // members' e-mails/roles/ids are shown only to callers who may also download
  canSeePeople: boolean;
}

// Step 2: load what we need for the decision in ONE query: does the project exist, is the caller
// a member (by verified sub), and which courses/labs is it linked to.
export async function projectAccess(db: pg.Pool, rawId: unknown, user: AuthUser): Promise<ProjectAccess> {
  if (typeof rawId !== "string" || !UUID_RE.test(rawId)) throw notFound();
  const projectId = rawId.toLowerCase();
  const r = await db.query<{ is_member: boolean; unit_ids: string[] }>(
    `SELECT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_sub = $2) AS is_member,
            ARRAY(SELECT pu.unit_id FROM project_academic_units pu WHERE pu.project_id = p.id) AS unit_ids
     FROM projects p WHERE p.id = $1`,
    [projectId, user.sub],
  );
  if (r.rowCount === 0) throw notFound();
  const { is_member: isMember, unit_ids: unitIds } = r.rows[0];

  // Step 3: the role rules from the service context. Staff status comes from mock data, not from the token.
  const admin = isAdmin(user);
  const courseOrLabFaculty = isFacultyInstructor(user) && teachesOrDirectsAny(user.sub, unitIds);
  const canWrite = admin || isMember;
  const canDownload = canWrite || courseOrLabFaculty;
  return { projectId, isMember, canWrite, canDownload, canSeePeople: canDownload };
}

// Step 4: the guard every project-scoped route calls first. 404 if missing, 403 if not allowed.
export async function authorizeProject(db: pg.Pool, rawId: unknown, user: AuthUser, need: Access) {
  const access = await projectAccess(db, rawId, user);
  if (need === "write" && !access.canWrite) throw forbidden();
  if (need === "download" && !access.canDownload) throw forbidden();
  return access;
}

// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: project routes use the verified caller + row-level checks; PA2 original: project CRUD + search"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/projects.test.ts, tests/security.test.ts
// Confidence: Medium

import { Router } from "express";
import type pg from "pg";
import { currentUser } from "../auth.js";
import { authorizeProject, notFound } from "../authz.js";
import { createProject, deleteProject, getProject, searchProjects, updateProject } from "../projects-repo.js";
import { deleteStoredFiles } from "../storage.js";
import { parseOrThrow, parseSearchQuery, projectBodySchema } from "../validation.js";
import { noBody } from "./params.js";

// Step 1: the router gets a function that returns the pool, so tests can plug in a test-schema pool.
export function projectsRouter(db: () => pg.Pool): Router {
  const router = Router();

  // Step 2: search. Any authenticated caller may read every project profile, so results are not
  // filtered by membership; items carry metadata only (no members). Read-only: no writes on this path.
  router.get("/", async (req, res) => {
    const params = parseSearchQuery(req.query as Record<string, unknown>);
    res.json(await searchProjects(db(), params));
  });

  // Step 3: create -> 201. The creator (token sub) becomes a member; there is no owner field in the body.
  router.post("/", async (req, res) => {
    const user = currentUser(req);
    const input = parseOrThrow(projectBodySchema, req.body ?? {});
    const project = await createProject(db(), input, user);
    res.status(201).location(`/api/v1/projects/${project!.id}`).json(project);
  });

  // Step 4: read one. Everyone authenticated may read; member details only if the caller may see them.
  router.get("/:project_id", async (req, res) => {
    const access = await authorizeProject(db(), req.params.project_id, currentUser(req), "read");
    const project = await getProject(db(), access.projectId, access);
    if (!project) throw notFound();
    res.json(project);
  });

  // Step 5: update (full replacement). Members or admin only; a member stays a member after their own PUT.
  router.put("/:project_id", async (req, res) => {
    const user = currentUser(req);
    const access = await authorizeProject(db(), req.params.project_id, user, "write");
    const input = parseOrThrow(projectBodySchema, req.body ?? {});
    const project = await updateProject(db(), access.projectId, input, user, access.isMember);
    if (!project) throw notFound();
    res.json(project);
  });

  // Step 6: delete (members or admin), then remove its stored manuscript files from disk.
  router.delete("/:project_id", noBody, async (req, res) => {
    const user = currentUser(req);
    const access = await authorizeProject(db(), req.params.project_id, user, "write");
    const files = await deleteProject(db(), access.projectId, user.sub);
    if (files === null) throw notFound();
    await deleteStoredFiles(files);
    res.status(204).end();
  });

  return router;
}

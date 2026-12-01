// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: artifact routes enforce read/write row-level rules; PA2 original: artifact endpoints"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/artifacts.test.ts, tests/security.test.ts
// Confidence: Medium

import { Router } from "express";
import type pg from "pg";
import {
  createArtifact,
  deleteArtifact,
  getArtifact,
  listAllArtifacts,
  listArtifacts,
  updateArtifact,
} from "../artifacts-repo.js";
import { currentUser } from "../auth.js";
import { authorizeProject, notFound } from "../authz.js";
import { deleteStoredFiles } from "../storage.js";
import { ArtifactType, artifactSchemas, isArtifactType, parseOrThrow } from "../validation.js";
import { artifactIdOf, noBody, projectParam } from "./params.js";

// Step 1: an artifact type outside manuscripts/videos/repositories is the same generic 404.
function typeOf(raw: unknown): ArtifactType {
  if (!isArtifactType(raw)) throw notFound();
  return raw;
}

// Step 2: mergeParams lets this router see :project_id from the path it is mounted on.
// Reads: any authenticated caller. Writes: project members or admin (403 otherwise).
export function artifactsRouter(db: () => pg.Pool): Router {
  const router = Router({ mergeParams: true });

  // All artifacts of a project, grouped by type
  router.get("/", async (req, res) => {
    const access = await authorizeProject(db(), projectParam(req), currentUser(req), "read");
    res.json(await listAllArtifacts(db(), access.projectId, access));
  });

  // Add an artifact of one type
  router.post("/:artifact_type", async (req, res) => {
    const type = typeOf(req.params.artifact_type);
    const user = currentUser(req);
    const { projectId } = await authorizeProject(db(), projectParam(req), user, "write");
    const input = parseOrThrow(artifactSchemas[type] as never, req.body ?? {}) as Record<string, unknown>;
    const artifact = await createArtifact(db(), projectId, type, input, user.sub);
    res.status(201).location(`/api/v1/projects/${projectId}/artifacts/${type}/${artifact!.id}`).json(artifact);
  });

  // List the artifacts of one type
  router.get("/:artifact_type", async (req, res) => {
    const type = typeOf(req.params.artifact_type);
    const access = await authorizeProject(db(), projectParam(req), currentUser(req), "read");
    const items = await listArtifacts(db(), access.projectId, type, access);
    res.json({ project_id: access.projectId, artifact_type: type, total: items.length, items });
  });

  // Read one
  router.get("/:artifact_type/:artifact_id", async (req, res) => {
    const type = typeOf(req.params.artifact_type);
    const access = await authorizeProject(db(), projectParam(req), currentUser(req), "read");
    const artifact = await getArtifact(db(), access.projectId, type, artifactIdOf(req.params.artifact_id), access);
    if (!artifact) throw notFound();
    res.json(artifact);
  });

  // Update one (full replacement of the metadata fields)
  router.put("/:artifact_type/:artifact_id", async (req, res) => {
    const type = typeOf(req.params.artifact_type);
    const user = currentUser(req);
    const { projectId } = await authorizeProject(db(), projectParam(req), user, "write");
    const id = artifactIdOf(req.params.artifact_id);
    const input = parseOrThrow(artifactSchemas[type] as never, req.body ?? {}) as Record<string, unknown>;
    const artifact = await updateArtifact(db(), projectId, type, id, input, user.sub);
    if (!artifact) throw notFound();
    res.json(artifact);
  });

  // Delete one; a manuscript's stored file is removed too
  router.delete("/:artifact_type/:artifact_id", noBody, async (req, res) => {
    const type = typeOf(req.params.artifact_type);
    const user = currentUser(req);
    const { projectId } = await authorizeProject(db(), projectParam(req), user, "write");
    const files = await deleteArtifact(db(), projectId, type, artifactIdOf(req.params.artifact_id), user.sub);
    if (files === null) throw notFound();
    await deleteStoredFiles(files);
    res.status(204).end();
  });

  return router;
}

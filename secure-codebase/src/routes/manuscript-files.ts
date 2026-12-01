// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: encrypted manuscript upload, authorized + audited decrypt on download/zip; PA2 original: file handling"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/manuscript-files.test.ts, tests/security.test.ts
// Confidence: Medium

import { stat } from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import type { Request, Response } from "express";
import multer from "multer";
import type pg from "pg";
import { getArtifact } from "../artifacts-repo.js";
import { appendAudit } from "../audit.js";
import { currentUser } from "../auth.js";
import { authorizeProject, notFound } from "../authz.js";
import { invalidRequest, payloadTooLarge } from "../errors.js";
import {
  clearManuscriptFile,
  getManuscriptFile,
  listManuscriptFiles,
  setManuscriptFile,
} from "../manuscript-files-repo.js";
import {
  deleteStoredFiles,
  readDecryptedManuscript,
  resolveStoredPath,
  sha256Hex,
  writeEncryptedManuscript,
} from "../storage.js";
import { safeFileName, streamZip, uniqueNames } from "../zip.js";
import { artifactIdOf, noBody, projectParam } from "./params.js";

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const maxUploadBytes = () => Number(process.env.MAX_UPLOAD_BYTES) || DEFAULT_MAX_BYTES;

// Step 1: runs multer for one request and turns its errors into our generic JSON errors.
function receiveFile(upload: ReturnType<ReturnType<typeof multer>["single"]>, req: Request, res: Response) {
  return new Promise<void>((resolve, reject) => {
    upload(req, res, (err: unknown) => {
      if (!err) return resolve();
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") return reject(payloadTooLarge());
        return reject(invalidRequest({ problem: err.code }));
      }
      // busboy (multer's parser) throws plain errors for broken multipart bodies
      if (err instanceof Error && /multipart|boundary|malformed|unexpected end/i.test(err.message)) {
        return reject(invalidRequest({ problem: "malformed multipart body" }));
      }
      reject(err);
    });
  });
}

// Step 1b: uploaded bytes are attacker-controlled, so they are never served with a type a browser would
// render as active content. Only these document types keep their real type; everything else
// (html, svg, js, ...) is sent as opaque application/octet-stream.
const SAFE_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".tex": "application/x-tex",
  ".zip": "application/zip",
};
export const downloadType = (fileName: string) => SAFE_TYPES[path.extname(fileName).toLowerCase()] ?? "application/octet-stream";

const fileHeaders = (res: Response) => {
  res.setHeader("X-Content-Type-Options", "nosniff"); // the browser must not guess a more dangerous type
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox"); // even if opened inline: no scripts, no origin
  res.setHeader("Cache-Control", "no-store"); // decrypted content must not sit in shared caches
};

// Step 2: this router is mounted on .../artifacts/manuscripts BEFORE the generic artifacts router,
// so "/download" is matched here and never treated as an {artifact_id}.
// The encryption key is handed in from the startup config (never read from a request).
export function manuscriptFilesRouter(db: () => pg.Pool, key: Buffer): Router {
  const router = Router({ mergeParams: true });

  // Step 3: zip of every manuscript file in the project (members, course/lab faculty, admin)
  router.get("/download", async (req, res) => {
    const user = currentUser(req);
    const { projectId } = await authorizeProject(db(), projectParam(req), user, "download");
    const rows = await listManuscriptFiles(db(), projectId);

    // only include files that really exist on disk
    const found: { artifactId: string; original: string; stored: string; sha256: string }[] = [];
    for (const row of rows) {
      const file = resolveStoredPath(row.stored_file_path);
      if (file && (await stat(file).then((s) => s.isFile(), () => false))) {
        found.push({ artifactId: row.artifact_id, original: safeFileName(row.original_file_name), stored: row.stored_file_path, sha256: row.file_sha256 });
      } else {
        console.warn("Manuscript file missing on disk, left out of zip", { artifactId: row.artifact_id });
      }
    }
    if (found.length === 0) throw notFound();

    // Step 3a: record the reveal BEFORE any decrypted byte leaves the server.
    await appendAudit(db(), { actor: user.sub, action: "manuscript_zip.download", projectId, details: { files: found.length } });

    const names = uniqueNames(found.map((f) => f.original));
    res.attachment(`manuscripts-${projectId}.zip`);
    fileHeaders(res);
    await streamZip(
      res,
      found.map((f, i) => ({
        name: names[i],
        load: async () => {
          const data = await readDecryptedManuscript(key, f.artifactId, f.stored, f.sha256);
          if (!data) throw new Error("manuscript vanished while zipping");
          return data;
        },
      })),
    );
  });

  // Step 4: upload (or replace) the file of one manuscript (members or admin)
  router.post("/:artifact_id/file", async (req, res) => {
    const user = currentUser(req);
    const { projectId } = await authorizeProject(db(), projectParam(req), user, "write");
    const artifactId = artifactIdOf(req.params.artifact_id);
    // check the manuscript exists BEFORE accepting any bytes
    if (!(await getManuscriptFile(db(), projectId, artifactId))) throw notFound();

    // Step 4a: the upload is held in memory (bounded by MAX_UPLOAD_BYTES) so plaintext never touches disk.
    // Exactly one part, the file in field "file"; any extra text field or file is a 400.
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: maxUploadBytes(), files: 1, fields: 0, parts: 1 },
      defParamCharset: "utf8", // so names like "résumé.pdf" are not garbled
    }).single("file");
    await receiveFile(upload, req, res);
    const received = req.file;
    if (!received?.buffer) throw invalidRequest({ problem: "file required" });
    if (received.size === 0) throw invalidRequest({ problem: "empty file" });

    // Step 4b: hash the PLAINTEXT (integrity check after decrypt), then encrypt and store ciphertext only.
    const sha256 = sha256Hex(received.buffer);
    const storedPath = await writeEncryptedManuscript(key, projectId, artifactId, received.buffer);
    let previous: string | null;
    try {
      const result = await setManuscriptFile(
        db(),
        projectId,
        artifactId,
        { storedPath, originalName: safeFileName(received.originalname), size: received.size, sha256 },
        user.sub,
      );
      if (!result) throw notFound(); // deleted while we were uploading
      previous = result.previous;
    } catch (err) {
      await deleteStoredFiles([storedPath]); // nothing was saved, so remove the ciphertext we wrote
      throw err;
    }

    // Step 4c: uploading again replaces the old file, so the old one is removed from disk
    if (previous) await deleteStoredFiles([previous]);
    res.status(201).json(await getArtifact(db(), projectId, "manuscripts", artifactId, { canDownload: true }));
  });

  // Step 5: download one file under its original name (members, course/lab faculty, admin)
  router.get("/:artifact_id/file", async (req, res) => {
    const user = currentUser(req);
    const { projectId } = await authorizeProject(db(), projectParam(req), user, "download");
    const artifactId = artifactIdOf(req.params.artifact_id);
    const row = await getManuscriptFile(db(), projectId, artifactId);
    if (!row?.stored_file_path || !row.original_file_name || !row.file_sha256) throw notFound();

    // Step 5a: decrypt + verify tag + verify plaintext hash. Tampering throws -> generic 500.
    const plaintext = await readDecryptedManuscript(key, artifactId, row.stored_file_path, row.file_sha256);
    if (!plaintext) throw notFound();

    await appendAudit(db(), {
      actor: user.sub,
      action: "manuscript_file.download",
      projectId,
      artifactId,
      details: { size_bytes: plaintext.length },
    });
    // Step 5b: always a download (attachment), with an allow-listed type, nosniff and a sandbox CSP.
    const name = safeFileName(row.original_file_name);
    res.attachment(name);
    res.type(downloadType(name));
    fileHeaders(res);
    // Reviewed Semgrep direct-response-write: this is a binary attachment with an allow-listed Content-Type,
    // nosniff and a CSP sandbox (see Step 1b), so the browser never renders it as HTML (test: "no stored XSS").
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
    res.send(plaintext);
  });

  // Step 6: remove the file and clear the file fields (members or admin; the manuscript record itself stays)
  router.delete("/:artifact_id/file", noBody, async (req, res) => {
    const user = currentUser(req);
    const { projectId } = await authorizeProject(db(), projectParam(req), user, "write");
    const result = await clearManuscriptFile(db(), projectId, artifactIdOf(req.params.artifact_id), user.sub);
    if (!result || result.previous === null) throw notFound();
    await deleteStoredFiles([result.previous]);
    res.status(204).end();
  });

  return router;
}

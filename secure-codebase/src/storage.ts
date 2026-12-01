// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: manuscripts stored only as AES-256-GCM ciphertext; PA2 original: manuscript file storage"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/manuscript-files.test.ts, tests/projects.test.ts, tests/artifacts.test.ts, tests/security.test.ts
// Confidence: Medium

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptManuscript, encryptManuscript } from "./file-crypto.js";

// Step 1: all uploaded manuscripts live under FILE_STORAGE_DIR (a docker volume in compose).
// We read the env var on every call so tests can point it at a temp folder.
export function storageDir(): string {
  return path.resolve(process.env.FILE_STORAGE_DIR ?? "./uploads");
}

// Step 2: turns a stored path from the database into a full path, but only if it is inside the
// storage folder. A bad value in the database can therefore never make us touch other files.
export function resolveStoredPath(stored: string): string | null {
  const root = storageDir();
  const full = path.resolve(root, stored);
  const rel = path.relative(root, full);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return full;
}

// Step 3: after deleting a file we also remove its folders (<project>/<artifact>) if they are now empty.
export async function removeEmptyParents(file: string): Promise<void> {
  const root = storageDir();
  let dir = path.dirname(file);
  while (dir !== root && dir.startsWith(root + path.sep)) {
    try {
      await rmdir(dir); // fails if the folder is not empty, which is what we want
    } catch {
      return;
    }
    dir = path.dirname(dir);
  }
}

export async function deleteStoredFiles(storedPaths: string[]): Promise<void> {
  for (const stored of storedPaths) {
    const full = resolveStoredPath(stored);
    if (!full) {
      // constant log message; the value goes in a separate field (no user data in a format string)
      console.warn("Skipping file outside storage dir", { stored });
      continue;
    }
    try {
      await rm(full, { force: true }); // force: a file that is already gone is fine
      await removeEmptyParents(full);
    } catch (err) {
      console.error("Could not delete stored file", { file: full, err });
    }
  }
}

// Step 4: SHA-256 of the plaintext bytes (the stored hash is always of the plaintext, so integrity
// can be re-checked after decryption).
export function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// Step 5: encrypt in memory and write ONLY ciphertext to disk, so plaintext never touches the volume.
// Path = <storage>/<project>/<artifact>/<random id>; the user's file name is never used on disk.
// Returns the path relative to the storage folder (what we keep in the database).
export async function writeEncryptedManuscript(
  key: Buffer,
  projectId: string,
  artifactId: string,
  plaintext: Buffer,
): Promise<string> {
  const dir = path.join(storageDir(), projectId, artifactId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const full = path.join(dir, randomUUID());
  await writeFile(full, encryptManuscript(key, artifactId, plaintext), { mode: 0o600, flag: "wx" });
  return path.relative(storageDir(), full);
}

// Step 6: read + decrypt + verify. Returns null when the stored file is missing.
// Throws if the tag or the plaintext hash does not match (tampering, wrong key, or wrong record).
export async function readDecryptedManuscript(
  key: Buffer,
  artifactId: string,
  stored: string,
  expectedSha256: string,
): Promise<Buffer | null> {
  const full = resolveStoredPath(stored);
  if (!full) return null;
  let blob: Buffer;
  try {
    blob = await readFile(full);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "EISDIR") return null;
    throw err;
  }
  const plaintext = decryptManuscript(key, artifactId, blob);
  if (sha256Hex(plaintext) !== expectedSha256) throw new Error("manuscript integrity check failed");
  return plaintext;
}

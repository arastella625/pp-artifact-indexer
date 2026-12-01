// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: harden the Domain 1 indexer (JWT auth, row-level authz, manuscript encryption, audit, rate limit)"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/security.test.ts ("row-level authorization")
// Confidence: Medium

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Step 1: course and lab staff come from the service's local static mock data, never from token claims.
const here = path.dirname(fileURLToPath(import.meta.url));
const MOCK_DIR = path.resolve(here, "..", "mock-data");

interface MockUser { id: string; displayName: string; email: string }
interface MockCourse { id: string; instructorIds?: string[] }
interface MockLab { id: string; directorId?: string }

export interface Directory {
  userById: Map<string, MockUser>;
  userIdByEmail: Map<string, string>;
  // unit id -> set of subs who teach (course) or direct (lab) it
  staffByUnit: Map<string, Set<string>>;
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(path.join(MOCK_DIR, file), "utf8")) as T;

// Step 2: read the three files once (they are small and static) and keep lookup maps in memory.
let cached: Directory | undefined;
export function directory(): Directory {
  if (cached) return cached;
  const users = readJson<MockUser[]>("users.json");
  const courses = readJson<MockCourse[]>("courses.json");
  const labs = readJson<MockLab[]>("labs.json");

  const staffByUnit = new Map<string, Set<string>>();
  for (const c of courses) staffByUnit.set(c.id, new Set(c.instructorIds ?? []));
  for (const l of labs) staffByUnit.set(l.id, new Set(l.directorId ? [l.directorId] : []));

  cached = {
    userById: new Map(users.map((u) => [u.id, u])),
    userIdByEmail: new Map(users.map((u) => [u.email.toLowerCase(), u.id])),
    staffByUnit,
  };
  return cached;
}

// Step 3: a listed member whose e-mail belongs to a directory user is linked to that user's sub.
export function subForEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  return directory().userIdByEmail.get(email.toLowerCase()) ?? null;
}

// Step 4: is this sub the instructor of one of these courses or the director of one of these labs?
export function teachesOrDirectsAny(sub: string, unitIds: string[]): boolean {
  const staff = directory().staffByUnit;
  return unitIds.some((u) => staff.get(u)?.has(sub) ?? false);
}

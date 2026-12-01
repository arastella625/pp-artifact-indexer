// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: strict input validation (reject unknown fields) with generic 400s; PA2 original: project/artifact schemas"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet (PA2 version: reviewed line by line, no code changes)
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: tests/projects.test.ts, tests/artifacts.test.ts, tests/security.test.ts ("input validation")
// Confidence: Medium

import { z } from "zod";
import { invalidRequest } from "./errors.js";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MEMBER_ROLES = ["student", "faculty", "advisor", "teaching_assistant"] as const;
export const ARTIFACT_TYPES = ["manuscripts", "videos", "repositories"] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

// Step 1: body for POST and PUT. We lower-case emails so the unique (project, email) rule is not case-sensitive.
// Every schema is strict: unknown fields are a 400, so identity can never be smuggled in the body
// (there is no owner/actorId/requesterId field; the caller comes only from the verified token).
const memberSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "must be a valid email"),
  role: z.enum(MEMBER_ROLES),
});

export const projectBodySchema = z
  .strictObject({
    title: z.string().trim().min(1).max(300),
    description: z.string().max(10000).default(""),
    members: z.array(memberSchema).min(1).max(100),
    unit_ids: z
      .array(z.string().min(1).max(100))
      .min(1)
      .max(50)
      .transform((ids) => [...new Set(ids)]), // drop duplicates quietly
  })
  .refine((b) => new Set(b.members.map((m) => m.email)).size === b.members.length, {
    message: "members must have unique emails",
    path: ["members"],
  });
export type ProjectInput = z.infer<typeof projectBodySchema>;

// Step 2: turns a zod failure into our generic 400. The field-level problems go to the server log only.
export function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw invalidRequest(result.error.issues.map((i) => ({ field: i.path.join("."), problem: i.code })));
  }
  return result.data;
}

// Step 3: search query parameters, validated by hand (any problem is the same generic 400).
export interface SearchParams {
  keyword?: string;
  createdFrom?: { value: string };
  createdTo?: { value: string; dateOnly: boolean };
  labId?: string;
  programId?: string;
  courseId?: string;
  hasArtifactTypes: ArtifactType[];
  page: number;
  pageSize: number;
  sortField: "created_at" | "title";
  sortDir: "asc" | "desc";
}

export const MAX_PAGE_SIZE = 100;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// A date is "YYYY-MM-DD" (a real calendar day) or a full ISO timestamp with a time zone.
function parseDate(name: string, raw: string): { value: string; dateOnly: boolean } {
  if (DATE_ONLY.test(raw)) {
    const d = new Date(`${raw}T00:00:00Z`);
    if (!Number.isNaN(d.getTime()) && d.toISOString().startsWith(raw)) {
      return { value: `${raw}T00:00:00Z`, dateOnly: true };
    }
  } else if (DATE_TIME.test(raw) && !Number.isNaN(new Date(raw).getTime())) {
    return { value: raw, dateOnly: false };
  }
  throw invalidRequest({ field: name, message: "invalid date" });
}

function parseIntParam(name: string, raw: string | undefined, def: number, min: number, max: number): number {
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) {
    throw invalidRequest({ field: name, message: "out of range" });
  }
  return n;
}

export function parseSearchQuery(query: Record<string, unknown>): SearchParams {
  // Step 3a: every value must be a single string (so ?lab_id=a&lab_id=b is rejected, not guessed at).
  const q: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value !== "string") {
      throw invalidRequest({ field: key, message: "invalid value" });
    }
    q[key] = value.trim();
  }
  const emptyToUndef = (v: string | undefined) => (v === undefined || v === "" ? undefined : v);

  const params: SearchParams = {
    hasArtifactTypes: [],
    page: parseIntParam("page", q.page, 1, 1, 1_000_000),
    pageSize: parseIntParam("page_size", q.page_size, 20, 1, MAX_PAGE_SIZE),
    sortField: "created_at",
    sortDir: "desc",
  };

  params.keyword = emptyToUndef(q.keyword);
  if (params.keyword && params.keyword.length > 200) {
    throw invalidRequest({ field: "keyword", message: "too long" });
  }

  const from = emptyToUndef(q.created_from);
  const to = emptyToUndef(q.created_to);
  if (from) params.createdFrom = parseDate("created_from", from);
  if (to) params.createdTo = parseDate("created_to", to);
  if (params.createdFrom && params.createdTo) {
    const lo = new Date(params.createdFrom.value).getTime();
    const hi = new Date(params.createdTo.value).getTime();
    if (lo > hi) {
      throw invalidRequest({ field: "created_from", message: "after created_to" });
    }
  }

  // Step 3b: dept_id is an alias for program_id (a department program). Both given and different is ambiguous.
  params.labId = emptyToUndef(q.lab_id);
  params.courseId = emptyToUndef(q.course_id);
  const program = emptyToUndef(q.program_id);
  const dept = emptyToUndef(q.dept_id);
  if (program && dept && program !== dept) {
    throw invalidRequest({ field: "dept_id", message: "conflicts with program_id" });
  }
  params.programId = program ?? dept;

  // Step 3c: has_artifact_type may be "videos" or "manuscripts,repositories".
  const types = emptyToUndef(q.has_artifact_type);
  if (types) {
    const list = [...new Set(types.split(",").map((t) => t.trim()))];
    const bad = list.filter((t) => !(ARTIFACT_TYPES as readonly string[]).includes(t));
    if (bad.length) {
      throw invalidRequest({ field: "has_artifact_type", message: "invalid value" });
    }
    params.hasArtifactTypes = list as ArtifactType[];
  }

  // Step 3d: sort looks like "title", "title:asc" or "created_at:desc".
  const sort = emptyToUndef(q.sort);
  if (sort) {
    const [field, dir = "asc"] = sort.split(":");
    if ((field !== "created_at" && field !== "title") || (dir !== "asc" && dir !== "desc")) {
      throw invalidRequest({ field: "sort", message: "invalid sort" });
    }
    params.sortField = field;
    params.sortDir = dir;
  }
  return params;
}

// ---------------------------------------------------------------------------
// Artifact bodies (one schema per artifact type)
// ---------------------------------------------------------------------------

// Step 4: URLs must be http(s) so we never store things like javascript: links.
const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      return ["http:", "https:"].includes(new URL(v).protocol);
    } catch {
      return false;
    }
  }, "must be a valid http(s) URL");

// Optional fields accept a missing value or null, and both are stored as null.
const optional = <T extends z.ZodType>(schema: T) => schema.nullish().transform((v) => v ?? null);
const stringList = z.array(z.string().trim().min(1).max(200)).max(100).default([]);

export const manuscriptSchema = z.strictObject({
  title: z.string().trim().min(1).max(500),
  abstract: z.string().max(20000).default(""),
  authors: stringList,
  keywords: stringList,
  year: optional(z.number().int().min(1900).max(2100)),
  publisher: optional(z.string().trim().min(1).max(300)), // only for published manuscripts
});

export const videoSchema = z.strictObject({
  video_url: httpUrl,
  thumbnail_url: optional(httpUrl),
  duration_seconds: optional(z.number().int().min(0)),
  description: z.string().max(10000).default(""),
});

export const repositorySchema = z.strictObject({
  repo_url: httpUrl,
  target_branch: optional(z.string().trim().min(1).max(200)),
  primary_tech_stack: optional(z.string().trim().min(1).max(200)),
  total_commit_count: optional(z.number().int().min(0)),
  latest_commit_at: optional(z.iso.datetime({ offset: true })),
});

export const artifactSchemas = {
  manuscripts: manuscriptSchema,
  videos: videoSchema,
  repositories: repositorySchema,
} as const;

export function isArtifactType(value: unknown): value is ArtifactType {
  return typeof value === "string" && (ARTIFACT_TYPES as readonly string[]).includes(value);
}

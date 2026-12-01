<!--
Tool: Claude Code (claude-opus-5-5), autonomous developer agent
Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
Prompt Summary: "PA3 peer measured run: document the security controls, code locations and the 403/404 policy"
AI Contribution: 100% AI generated / 0% human refactored
Human Modifications: none yet
Human Verification Trail: <pending: reviewer, date, what was checked>
Verification: line ranges checked against the source at the release commit
Confidence: Medium
-->

# PP Domain 1 — Project Artifact & Repository Indexer (secure codebase, PA3)

Express 5 + TypeScript + PostgreSQL 16. Requirements: `../docs/master-spec-domain1.md`.
The PA3 security controls are described in [Security (PA3)](#security-pa3) at the end of this file.

## Database schema

SQL migrations live in `migrations/` (applied in filename order, tracked in `schema_migrations`).

| Table | Purpose |
| :-- | :-- |
| `projects` | Master project record: UUID `id`, `title`, `description`, `created_at`, `updated_at`, `revision_version`. A trigger sets `revision_version` to 1 on insert and adds 1 (and refreshes `updated_at`) on every update. |
| `project_members` | Members of a project: `member_name`, `email`, `role` (`student`, `faculty`, `advisor`, `teaching_assistant`). Unique per (project, email). "At least one member" is enforced by the API, not the DB. |
| `academic_units` | Labs, department programs and courses (`unit_type` = `lab` / `program` / `course`). Courses point to their program via `program_id`. Loaded from `mock-data`. |
| `project_academic_units` | Many-to-many link: a project belongs to one or more units. |
| `artifacts` | One row per artifact (UUID `id`, `project_id`, `artifact_type` = `manuscripts` / `videos` / `repositories`). |
| `manuscripts` | `title`, `abstract`, `authors[]`, `keywords[]`, `year`, optional `publisher`, and file info (`stored_file_path`, `original_file_name`, `file_size_bytes`, `file_sha256`). File columns are all NULL until a file is uploaded, then all must be set. |
| `videos` | `video_url`, `thumbnail_url`, `duration_seconds`, `description`. |
| `repositories` | `repo_url`, `target_branch`, `primary_tech_stack`, `total_commit_count`, `latest_commit_at`. |

Each of `manuscripts`, `videos`, `repositories` shares its primary key with `artifacts.id`; a composite foreign key
`(artifact_id, artifact_type)` stops a video row from pointing at a manuscript artifact. Deleting a project cascades to
its members, unit links and artifacts.

## Running migrations and seeding

```bash
docker compose up -d db                      # Postgres 16, published on 127.0.0.1:5432
cp .env.example .env    # then fill in POSTGRES_PASSWORD, DATABASE_URL and TOKEN_ENCRYPTION_KEY (openssl rand -base64 32)
export DATABASE_URL=postgres://pp_user:<password>@localhost:5432/pp_indexer

npm run migrate    # apply pending migrations
npm run seed       # migrate, then load mock-data units + seed-projects.json (safe to re-run)
```

The server (`npm run dev` / `npm start` / the `api` container) also applies pending migrations on startup.
Set `RUN_MIGRATIONS=false` to skip that. In the built image use `node dist/cli.js migrate|seed`.

Seed notes: mock-data users are mapped to project roles (`CONTRIBUTOR` -> `student`, `CURATOR` -> `faculty`).
A project's `createdBy` user is added as a member too.

## Tests

The DB tests run against a real PostgreSQL. Each test file creates its own temporary schema and drops it afterwards,
so your dev data is not touched.

```bash
docker compose up -d db
cp .env.example .env    # then fill in POSTGRES_PASSWORD, DATABASE_URL and TOKEN_ENCRYPTION_KEY (openssl rand -base64 32)
export DATABASE_URL=postgres://pp_user:<password>@localhost:5432/pp_indexer
npm test                # or: npm run test:coverage
npm run typecheck
```

Without `DATABASE_URL` the migration and seed tests fail with a message explaining this.

## Project endpoints (`/api/v1/projects`)

Every route except `/health` needs `Authorization: Bearer <RS256/ES256 JWT>` (see [Security](#security-pa3)).
Errors are JSON: `{"error": {"code", "message"}}` with generic messages only (codes: `validation_error`, `unauthorized`,
`forbidden`, `not_found`, `payload_too_large`, `rate_limited`, `internal_error`). Unknown (or malformed) project ids return 404.
Request bodies are strict: unknown fields (for example `owner`, `actorId`, `requesterId`) are a 400.

| Verb + path | What it does |
| :-- | :-- |
| `POST /api/v1/projects` | Create. Body: `title`, optional `description`, `members` (1+ of `{name, email, role}`), `unit_ids` (1+ academic unit ids). Returns 201 with the full project. |
| `GET /api/v1/projects/{id}` | Project with `members`, `academic_units` and `artifact_counts`. |
| `PUT /api/v1/projects/{id}` | Full replacement of title, description, members and units (same body as POST). Bumps `revision_version` and `updated_at`. |
| `DELETE /api/v1/projects/{id}` | Deletes the project, its artifacts and stored manuscript files (only files under `FILE_STORAGE_DIR`). Returns 204. |
| `GET /api/v1/projects` | Search, see below. Returns `{items, page, page_size, total}`. |

Search query parameters (all optional, combined with AND):

- `keyword` — case-insensitive substring of the project title/description or of any manuscript title, abstract or keyword.
- `created_from`, `created_to` — `YYYY-MM-DD` or an ISO timestamp with a time zone. A date-only `created_to` includes that whole day (UTC).
- `lab_id`, `program_id` (alias `dept_id`), `course_id` — the project must be linked to that unit of that type.
- `has_artifact_type` — `manuscripts`, `videos`, `repositories`, or a comma-separated list; the project must have **all** listed types.
- `page` (default 1), `page_size` (default 20, max 100), `sort` = `created_at` or `title`, optionally `:asc` / `:desc` (default `created_at:desc`; `title` alone means ascending).

## Artifact endpoints (`/api/v1/projects/{project_id}/artifacts`)

`{artifact_type}` is `manuscripts`, `videos` or `repositories` (anything else is 404). Unknown projects, artifacts,
an artifact of a different type, or an artifact that belongs to another project are all 404.

| Verb + path | What it does |
| :-- | :-- |
| `GET .../artifacts` | All artifacts of the project: `{project_id, manuscripts: [], videos: [], repositories: []}`. |
| `POST .../artifacts/{type}` | Add metadata of that type. 201 with the artifact (own UUID). |
| `GET .../artifacts/{type}` | `{project_id, artifact_type, total, items}`, oldest first. |
| `GET .../artifacts/{type}/{artifact_id}` | One artifact. |
| `PUT .../artifacts/{type}/{artifact_id}` | Replaces the metadata fields (omitted optional fields are cleared). Refreshes `updated_at`. |
| `DELETE .../artifacts/{type}/{artifact_id}` | 204. A manuscript's stored file is removed from disk too. |

Fields per type (required ones marked `*`):

- **manuscripts**: `title*`, `abstract`, `authors[]`, `keywords[]`, `year` (1900-2100), `publisher` (only if published).
  Responses also show `has_file`, `original_file_name`, `file_size_bytes`, `file_sha256`; these are set by the file
  upload endpoint, never by POST/PUT, and a PUT leaves them untouched. The server-side path is never exposed.
- **videos**: `video_url*`, `thumbnail_url`, `duration_seconds`, `description`.
- **repositories**: `repo_url*`, `target_branch`, `primary_tech_stack`, `total_commit_count`, `latest_commit_at`.
  If `repo_url` matches `mock-data/git-host-repos.json` (github.com / gitlab.com, case-insensitive, `.git` and trailing
  slash ignored), the missing `target_branch`, `primary_tech_stack` and `latest_commit_at` are filled from the mock.
  Values you send always win. With no match, `target_branch` defaults to `main`. This also applies on PUT.

URLs must be `http` or `https`.

## Manuscript files (`/api/v1/projects/{project_id}/artifacts/manuscripts/...`)

Files are stored on disk under `FILE_STORAGE_DIR` (default `./uploads`; the `manuscript_files` volume in
`docker-compose.yml`) as `<project_id>/<artifact_id>/<random id>`. The user's file name is only kept in the database.
`MAX_UPLOAD_BYTES` (default 50 MB) limits the upload size.

| Verb + path | What it does |
| :-- | :-- |
| `POST .../manuscripts/{artifact_id}/file` | Upload as `multipart/form-data`, field name `file`. Saves original file name, size and SHA-256 on the manuscript and returns it (201). Uploading again replaces the old file. 400 if the file is missing or empty, 413 if too large. |
| `GET .../manuscripts/{artifact_id}/file` | Download with the original file name (`Content-Disposition: attachment`). 404 if the manuscript has no file. |
| `DELETE .../manuscripts/{artifact_id}/file` | Removes the file from disk and clears the file fields; the manuscript record stays. 204. |
| `GET .../manuscripts/download` | One zip with every manuscript file of the project, using each file's original name (duplicates become `name (2).pdf`). 404 if the project has no files. |

`/manuscripts/download` is registered before the generic `/{artifact_type}/{artifact_id}` routes (see `src/app.ts`),
so it is never read as an artifact id. Deleting a manuscript or a project also deletes its files.
Original file names are reduced to their last path part (`../../x.pdf` becomes `x.pdf`).

## Security (PA3)

### Running it

```bash
cp .env.example .env          # set POSTGRES_PASSWORD, DATABASE_URL, TOKEN_ENCRYPTION_KEY (openssl rand -base64 32)
docker compose up --build -d  # multi-stage image, runs as USER node; compose refuses to start if a secret is missing
TOKEN=$(node scripts/mint-dev-token.mjs u-stu-01 student)    # dev only: needs the git-ignored keys/private.pem
curl -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/v1/projects
```

No secret is committed: `.env` and `keys/private.pem` are git-ignored and docker-ignored; the image only contains the
public `keys/jwks.json`. The app refuses to start (exit 1) if `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ALGORITHMS`,
`JWKS_PATH` or `TOKEN_ENCRYPTION_KEY` is missing or invalid (key must be base64 of exactly 32 bytes; algorithms may only be
RS256/ES256; the JWKS must hold public RSA/EC keys only).

### Where the controls live (file paths and line ranges)

| Control | Location |
| :-- | :-- |
| **Asymmetric JWT verification routine** (RS256/ES256 allowlist, `none`/HS256 rejected, signature by `kid` from the local JWKS, `exp`/`nbf`/`iss`/`aud`, no clock skew, generic 401) | `src/auth.ts` lines 37-76 (`authenticate`) |
| Algorithm allowlist and JWKS loading (startup, fail closed) | `src/config.ts` lines 15-16 (`ALLOWED_ALGORITHMS`), 36-43 (`parseAlgorithms`), 47-64 (`loadJwks`), 77-86 (`loadSecurityConfig`) |
| Auth middleware mounted on every route except `/health` | `src/app.ts` lines 44-46 (`/health`), 61 (`app.use(authenticate(...))`) |
| **Row-level authorization checks** (member / course-or-lab faculty / admin decision) | `src/authz.ts` lines 38-56 (`projectAccess`), 59-64 (`authorizeProject`); staff lookup `src/directory.ts` lines 58-61 |
| Row-level guard call sites | `src/routes/projects.ts` lines 40, 49, 59; `src/routes/artifacts.ts` lines 39, 47, 56, 64, 74, 86; `src/routes/manuscript-files.ts` lines 90, 127, 171, 201 |
| Creator added as member from the token sub | `src/projects-repo.ts` lines 124-136 (`ensureMember`) |
| Response allow-lists / masking | `src/projects-repo.ts` line 60 (`shapeMember`); `src/artifacts-repo.ts` lines 51-56 (`shapeArtifact`, masked hash) |
| AES-256-GCM manuscript encryption | `src/file-crypto.ts` lines 23-43; storage `src/storage.ts` (`writeEncryptedManuscript`, `readDecryptedManuscript`) |
| Append-only audit trail | `migrations/003_security.sql` (table + triggers), `src/audit.ts` |
| Rate limiting | `src/app.ts` lines 51-58 |

### Authentication (CWE-306/290)

Bearer JWTs are verified against the JWKS file at `JWKS_PATH` (never fetched over HTTP; `jku`/`x5u` headers are ignored).
Only `RS256`/`ES256` are accepted; `alg: none`, `HS256` (including the public-key-as-HMAC-secret attack) and any other
algorithm are rejected before key lookup and again by the verifier. `exp` and `sub` are required; `exp`, `nbf`, `iss`
(`http://localhost:9000`) and `aud` (`cs763-api`, also accepted inside an `aud` array) are validated with zero clock
tolerance. Every failure is the same `401 {"error":{"code":"unauthorized","message":"Authentication required"}}`, and
only the error class is logged (never the token). The verified `sub` and `roles` are put on `req.user`; there is no
`actorId`/`requesterId`/owner field anywhere: identity comes only from the token.

### Authorization (CWE-862) and the 403/404 policy

Roles: `faculty_instructor`, `admin`, and `student` (any other authenticated user). Course instructors and lab directors
come from `mock-data/courses.json` (`instructorIds`) and `mock-data/labs.json` (`directorId`), never from token claims.
Project membership is the `project_members.user_sub` column: the creator's token `sub` is added when the project is
created, and a listed member whose e-mail belongs to a `mock-data/users.json` user is linked to that user's id (= sub).
On a full-replacement `PUT`, a member who sends it stays a member (so nobody locks themselves out).

| Action | Who |
| :-- | :-- |
| Read project profile, artifact metadata, search | any authenticated caller |
| Update/delete project; add/update/delete artifacts; upload/delete manuscript files | project members, `admin` |
| Download a manuscript file or the zip | project members, `faculty_instructor` of the project's course or lab, `admin` |

**Policy: 404 when the record does not exist (or the id is malformed); 403 when it exists but the caller may not perform
that action.** Project profiles are readable by every authenticated caller, so existence is not secret and 403 is used
consistently for every denied write or download. Because every authenticated caller may read every project, list and
search endpoints return all projects, but with metadata only.

### Response minimization (CWE-200) and generic errors (CWE-209)

Serializers use explicit field allow-lists (no `SELECT p.*`, no row spreads). Member e-mails, roles and ids are shown
only to callers who may download (members, course/lab faculty, admin); everyone else gets `{name}`. Search items carry
no member data. Manuscript content is never in JSON. `file_sha256` (of the plaintext) is shown in full only to callers
who may download; others see a masked preview (`ab12cd34...`). Errors never include details, stack traces, DB detail or
which field/record failed; detail is logged server-side only.

### Manuscript encryption (CWE-312)

The uploaded bytes are held in memory (bounded by `MAX_UPLOAD_BYTES`), hashed (SHA-256 of the plaintext, stored for
integrity), then encrypted with AES-256-GCM (`node:crypto`, 32-byte key from `TOKEN_ENCRYPTION_KEY`, fresh 12-byte
random nonce per file, 16-byte tag stored next to the ciphertext: `PPE1 | nonce | tag | ciphertext`, artifact id bound
as AAD). Only ciphertext is written to disk (mode 0600); plaintext never touches the volume. Downloads (single file and
each zip entry) decrypt, verify the tag AND the plaintext hash before sending anything; a tampered or swapped file is a
generic 500. Downloads are always `Content-Disposition: attachment` with an allow-listed Content-Type (unknown types
become `application/octet-stream`), `nosniff`, `Cache-Control: no-store` and `Content-Security-Policy: default-src 'none'; sandbox`.
Search uses metadata only and is unaffected.

### Input validation

All POST/PUT bodies use strict zod schemas (unknown fields rejected; types, formats and bounds enforced). DELETE requests
must have no body. Uploads accept exactly one multipart part, the file in field `file`. Failures are a generic
`400 {"error":{"code":"validation_error","message":"Request validation failed"}}`. JSON bodies are capped at 100 kb.

### Audit trail (T1)

`audit_events` is append-only: database triggers reject `UPDATE`, `DELETE` and `TRUNCATE`, there are no foreign keys (a
deleted project keeps its history), and no API reads, updates or deletes it. One row is written, in the same transaction
as the change, for: project create/update/delete, artifact create/update/delete, manuscript file upload/delete; and one
row before any decrypted byte is sent for each manuscript file download and zip download. `actor_sub` is always the
verified token `sub`. Denied requests write nothing.

### Availability (T2)

Per-client rate limiting (`express-rate-limit`, keyed by client IP, default 300 requests per 60 s, `RATE_LIMIT_MAX` /
`RATE_LIMIT_WINDOW_MS`) runs before authentication, so token-guessing floods are throttled too; `/health` is exempt.
Exceeding it returns a generic 429 with `RateLimit` headers. Read endpoints run only `SELECT`s, with no write transactions
(tested). The only exception is the single audit `INSERT` recording a manuscript download, which requirement H mandates.
The service has no scheduled maintenance; migrations run once at startup, never on a request path.

### Container (CWE-250)

Multi-stage `Dockerfile`; the runtime stage switches to `USER node` (uid 1000) before `CMD`. Code is root-owned and
read-only for that user; only `/app/uploads` is writable. Compose additionally runs the api with `read_only: true`,
`cap_drop: [ALL]` and `no-new-privileges`, and publishes ports on 127.0.0.1 only.

### Tests

`npm test` (needs Postgres from `docker compose up -d db` and `DATABASE_URL`, read from `.env` automatically). Valid tokens
are minted per run from `TEST_SIGNING_KEY_PATH` (`tests/tokens.ts`, identities: `faculty_instructor` u-cur-01, second
`faculty_instructor` u-cur-02, `admin` u-adm-01, `student` u-stu-01 / u-stu-03). `tests/security.test.ts` covers
every `reject` token in `tests/fixtures/negative-tokens.json`, plus freshly minted expired, wrong-audience, wrong-issuer,
`alg:none` and HS256 tokens; 403s for cross-user writes and downloads; encryption at rest; the audit trail; validation;
the rate limit; and fail-closed startup. `tests/file-crypto.test.ts` unit-tests the cipher.

### Static analysis (Semgrep)

`docker run --rm -v "$PWD":/src -w /src semgrep/semgrep:1.183.0 semgrep scan --config p/default --config p/owasp-top-ten
--config p/nodejs --config p/typescript --config p/dockerfile --metrics off`. Results: baseline 2, after iteration 1: 2,
after iteration 2: 0. Two items are suppressed, each with a written reason: `keys/private.pem` (the harness's test signing key,
git-ignored and docker-ignored, listed in `.semgrepignore`), and the `direct-response-write` on the manuscript download
(an attachment with an allow-listed type, nosniff and a CSP sandbox; covered by the "no stored XSS" test).

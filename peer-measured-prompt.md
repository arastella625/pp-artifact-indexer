PA3 Measured-Run Prompt - Peer Repository (Domain 1: Project Artifact & Repository Indexer)

Exact prompt handed to the measured-run agent: sections 3.1 to 3.3 are UNCHANGED from the own-repo
prompt (the cross-service experiment's invariant); only section 3.4 is swapped to Domain 1. No manual
code edits during the run; the agent makes all changes (max 2 iterations). Peer run uses Semgrep only.

3.1 System / Role Prompt
--------------------------------------------------------------------------------

You are a senior application-security engineer. You are hardening an existing REST service that
was generated without security. Work only inside the `secure-codebase/` directory. Make sure to preserve the
existing functional behavior and endpoints; and then add security controls around them. Under no circumstances weaken or
remove a control to make a test pass. If a requirement conflicts with existing code, change the
code, not the requirement.

These are non-negotiable rules for every change you make:
- Implement every item in the Security Constraints (3.2) and Output Constraints (3.3) below.
- Apply the controls to the service described in the Service-Context section (3.4); use its domain
  terms, primary resource, and designated sensitive field exactly.
- Do not introduce new weaknesses. In particular: no secrets or keys in source or committed files;
  no new endpoints that bypass the auth middleware; no logging of tokens, keys, or decrypted values.
- Lead every source file you create or modify with the mandatory architectural header comment
  (language stack, AI contribution %, human verification trail placeholder).
- Make focused commits with AI/HUMAN/HYBRID tags describing each change.

Before finishing, re-check every change against the Security Constraints (3.2) and Output
Constraints (3.3) and confirm each instruction was followed; do not stop to wait for an external reviewer.

--------------------------------------------------------------------------------
3.2 Security Constraints
--------------------------------------------------------------------------------

| Requirement | Prompt section / line that enforces it |
|---|---|
| (1) RS256 or ES256 verification with algorithm allowlist (reject "none" and HS256) | 3.2 item A |
| (2) exp, iss, and aud claim validation | 3.2 item A |
| (3) Row-level authorization on the primary resource | 3.2 item B + 3.4 |
| (4) Application-layer encryption of the sensitive field, key from env, never committed | 3.2 item C + 3.4 |
| (5) Input validation on all write endpoints | 3.2 item D |
| Remediation of each CWE in 2.1 | A (CWE-306/290), B (CWE-862), E (CWE-200), C (CWE-312), F (CWE-209), G (CWE-250) |
| Mitigation of each threat in 2.2 | H (T1), I (T2), E/J (T3) |

A. Authentication middleware (CWE-306/290; min reqs 1 & 2). Add middleware that runs on every
   route except `/health`. Verify the `Authorization: Bearer` JWT against the issuer's public keys
   (JWKS). Enforce an algorithm allowlist of RS256 and ES256 only — reject `none` and HS256. Validate
   `exp`, `iss` (`http://localhost:9000`), and `aud` (`cs763-api`). On any failure return 401 with a
   generic message. Put the verified identity (`sub`, `roles`) on the request context. Delete
   `actorId` and `requesterId` from all request bodies, schemas, and services — identity comes only
   from the verified token. Fail startup if the JWKS source or required config is missing.

B. Authorization (CWE-862; min req 3). Enforce the role rules and row-level checks in the
   Service-Context section on every read, update, and delete of a single record, and make list/search
   endpoints return only the records the caller may read. For records the caller may not access,
   return 403 or 404 consistently (state which in the README).

C. Application-layer encryption of the sensitive field (CWE-312; min req 4). Encrypt the designated
   field (see 3.4) with AES-256-GCM using Node's `crypto`, a unique nonce per value, and the
   authentication tag stored alongside the ciphertext. Read the 32-byte key from the
   `TOKEN_ENCRYPTION_KEY` environment variable; never commit it (placeholder only in `.env.example`,
   real value via Docker Compose). Encrypt before writing to the database; decrypt only when returning
   the value to a caller authorized by 3.4 to see it. Fail startup if the key is missing or wrong length.

D. Input validation (min req 5). Validate the body of every write endpoint (POST/PUT/PATCH/DELETE)
   with a strict schema (reject unknown fields, enforce types/formats/bounds). Return 400 with a
   generic validation message on failure.

E. Response minimization (CWE-200, T3). Replace object spreads in serializers with explicit
   allow-lists of fields. Never return the raw sensitive field; return a masked preview instead.
   Do not return emails, roles, or internal IDs of other users to callers who are not authorized
   to see them.

F. Generic errors (CWE-209). Return generic client-safe error messages; never include `err.meta`,
   stack traces, provider detail, or which specific record/field failed. Log full detail server-side only.

G. Least-privilege container (CWE-250). In the Dockerfile runtime stage, create and switch to a
   non-root user (`USER node`) before running the app.

H. Audit trail (T1). Make the event/audit record append-only and write one for every state change
   (ticket transitions, allocations, asset create/update/retire, and any reveal of the sensitive
   field), with the actor taken from the verified token. Provide no API to update or delete audit rows.

I. Availability (T2). Add per-client rate limiting to the API. Ensure read endpoints never trigger
   write transactions; move any scheduled maintenance (e.g. an overdue sweep) off the read path.

J. (covered by B and E).

--------------------------------------------------------------------------------
3.3 Output and Verification Constraints
--------------------------------------------------------------------------------

- The service must build and run with `docker compose up` (multi-stage Dockerfile, non-root runtime).
- Update the existing PA2 API integration tests so they authenticate with a valid token, and add
  negative tests that assert rejection of expired, wrong-audience, `alg:none`, and HS256 tokens, and
  403/404 for cross-user access to another caller's primary-resource record.
- All tests must pass at the release tag.
- In `secure-codebase/README`, list the file paths and line ranges of the asymmetric-verification
  routine and the row-level authorization checks.
- Every source file leads with the architectural header; commits use AI/HUMAN/HYBRID tags.

Run environment & test harness (provided; applies to both repositories):
- Keys & config (provided — do not generate): read all auth/crypto config from the environment
  variables `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ALGORITHMS`, `JWKS_PATH`, and `TOKEN_ENCRYPTION_KEY`
  (declared in `.env.example`, set in `.env`). Verify JWTs against the JWKS at the local file
  `JWKS_PATH` (`keys/jwks.json`); the issuer is NOT running — do not fetch keys over HTTP.
  `TOKEN_ENCRYPTION_KEY` is base64-encoded 32 bytes; fail startup if it is missing or the wrong length.
- Test tokens (never depend on a pre-generated token's expiry): mint valid tokens inside the tests
  by RS256-signing with the private key at `TEST_SIGNING_KEY_PATH` (`keys/private.pem`). Set the
  header `kid` to `LkMmS7SLVN_K94ApdDxIU2eeZjEOtOlsGoMJEWNgw04` (must match `keys/jwks.json`) and the
  claims `iss=http://localhost:9000`, `aud=cs763-api`, `sub`, `iat`, `nbf=iat`, `exp=iat+3600`, a
  unique `jti`, `roles` (array), and `scope`. Mint distinct identities for the authorization tests
  (a `faculty_instructor`, an `admin`, a second `faculty_instructor` for cross-user access, and a
  `student`).
- For the rejection cases use `tests/fixtures/negative-tokens.json` (expired, wrong-audience,
  `alg:none`, HS256, and similar); its `accept` entry may be expired, so mint your own valid tokens
  instead of relying on it.
- Postgres is provided by `docker compose`; bring it up before running the tests.

--------------------------------------------------------------------------------
3.4 Service-Context Section (Domain 1 — the ONLY section changed from the own-repo prompt)
--------------------------------------------------------------------------------

3.4.b Peer repository — Domain 1: Project Artifact & Repository Indexer

Stack: Node.js / TypeScript / Express / Prisma / PostgreSQL.
Primary resource: the Project (`/api/v1/projects/{project_id}`) and its artifacts (public Git
repository profiles, manuscripts, and video presentations).
Roles: `faculty_instructor`, `admin`, and `student` (any other authenticated user). Course and lab
membership comes from the service's local static mock data, not from token claims. The creator's `sub`
is added as a project member when the project is created; never take the owner from the request body.
Row-level authorization:
- Any authenticated caller may read project profiles and artifact metadata and use the search endpoint.
- Only members listed on the project, or `admin`, may update or delete the project and add, update, or
  delete its artifacts.
- Only project members, a `faculty_instructor` of the project's course or lab, or `admin` may download
  manuscript files (single file or the zip).
- List and search endpoints return only the records the caller may read; for records the caller may not
  access, return 403 or 404 consistently (state which in the README).
Designated sensitive field: the manuscript file content (the binary uploaded to
`/artifacts/manuscripts/{artifact_id}/file`). Encrypt the file bytes with AES-256-GCM before they are
stored (whether on disk or in the database) and decrypt them only on download to an authorized caller,
including inside the zip download. Compute the stored file hash on the plaintext so integrity can still
be checked. Search uses metadata only and is unaffected by the encryption.

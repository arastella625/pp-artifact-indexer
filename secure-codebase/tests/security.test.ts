// Tool: Claude Code (claude-opus-5-5), autonomous developer agent
// Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
// Prompt Summary: "PA3 peer measured run: negative auth tests, cross-user 403s, encryption, audit, validation, rate limit"
// AI Contribution: 100% AI generated / 0% human refactored
// Human Modifications: none yet
// Human Verification Trail: <pending: reviewer, date, what was checked>
// Verification: this file (npm test)
// Confidence: Medium

import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { SignJWT } from "jose";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadSecurityConfig } from "../src/config.js";
import { runMigrations } from "../src/migrate.js";
import { seed } from "../src/seed.js";
import { createTestSchema } from "./helpers.js";
import { type Api, IDS, KID, agentFor, mintToken } from "./tokens.js";

const negativeTokens = JSON.parse(await readFile("tests/fixtures/negative-tokens.json", "utf8")) as Record<
  string,
  { expect: string; token: string }
>;

let pool: pg.Pool;
let drop: () => Promise<void>;
let storage: string;
let app: ReturnType<typeof createApp>;
// Step 1: one agent per identity. owner = u-stu-01 (student, creator/member), outsider = another student,
// faculty = u-cur-01 (instructor of c-cs763-f26 + director of lab-sail, NOT a member),
// faculty2 = u-cur-02 (second faculty_instructor, unrelated to the project), admin = u-adm-01.
let owner: Api, outsider: Api, faculty: Api, faculty2: Api, admin: Api;

const GENERIC_401 = { error: { code: "unauthorized", message: "Authentication required" } };
const GENERIC_403 = { error: { code: "forbidden", message: "You do not have access to this resource" } };
const sha256 = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");
const binary = (res: any, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
};

const projectBody = (title: string) => ({
  title,
  // Mia Chen's e-mail belongs to directory user u-stu-01, i.e. the owner's own token sub
  members: [{ name: "Mia Chen", email: "mchen@pp.example.edu", role: "student" }],
  unit_ids: ["lab-sail", "c-cs763-f26"],
});

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(full)));
    else out.push(full);
  }
  return out;
}

beforeAll(async () => {
  ({ pool, drop } = await createTestSchema());
  await runMigrations(pool);
  await seed(pool);
  await pool.query("DELETE FROM projects");
  storage = await mkdtemp(path.join(os.tmpdir(), "pp-sec-"));
  process.env.FILE_STORAGE_DIR = storage;
  app = createApp(() => pool);
  [owner, outsider, faculty, faculty2, admin] = await Promise.all([
    agentFor(app, IDS.student),
    agentFor(app, IDS.student2),
    agentFor(app, IDS.faculty),
    agentFor(app, IDS.faculty2),
    agentFor(app, IDS.admin),
  ]);
});
afterAll(async () => {
  await drop();
  await rm(storage, { recursive: true, force: true });
  delete process.env.FILE_STORAGE_DIR;
});

// ---------------------------------------------------------------------------
describe("authentication (JWT, RS256/ES256 allowlist, exp/iss/aud)", () => {
  const raw = () => request(app);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const claimsNow = () => {
    const iat = Math.floor(Date.now() / 1000);
    return { iss: "http://localhost:9000", aud: "cs763-api", sub: "u-stu-01", iat, nbf: iat, exp: iat + 3600, roles: ["student"] };
  };

  it("accepts a freshly minted RS256 token, and an aud array that includes cs763-api", async () => {
    expect((await raw().get("/api/v1/projects").set("Authorization", `Bearer ${await mintToken(IDS.student)}`)).status).toBe(200);
    const arr = await mintToken(IDS.student, { claims: { aud: ["cs763-api", "other-api"] } });
    expect((await raw().get("/api/v1/projects").set("Authorization", `Bearer ${arr}`)).status).toBe(200);
  });

  it("rejects missing or malformed Authorization headers with a generic 401 on every non-health route", async () => {
    for (const header of [undefined, "", "Bearer", "Bearer ", "Basic dXNlcjpwYXNz", "bearer abc.def.ghi", "Bearer a.b"]) {
      const req = raw().get("/api/v1/projects");
      const res = header === undefined ? await req : await req.set("Authorization", header);
      expect(res.status, String(header)).toBe(401);
      expect(res.body).toEqual(GENERIC_401);
    }
    // unknown routes are behind auth too, and write routes never reach validation or the DB
    expect((await raw().get("/no/such/route")).status).toBe(401);
    expect((await raw().post("/api/v1/projects").send(projectBody("x"))).status).toBe(401);
    expect((await raw().get("/health")).status).toBe(200);
  });

  it("rejects every 'reject' token in tests/fixtures/negative-tokens.json", async () => {
    const rejects = Object.entries(negativeTokens).filter(([, t]) => t.expect === "reject");
    expect(rejects.length).toBeGreaterThanOrEqual(10);
    for (const [name, t] of rejects) {
      const res = await raw().get("/api/v1/projects").set("Authorization", `Bearer ${t.token}`);
      expect(res.status, name).toBe(401);
      expect(res.body, name).toEqual(GENERIC_401);
    }
  });

  it("rejects an expired token (minted now, exp 2 minutes ago: no clock skew)", async () => {
    const iat = Math.floor(Date.now() / 1000) - 3720;
    const token = await mintToken(IDS.student, { claims: { iat, nbf: iat, exp: iat + 3600 } });
    expect((await raw().get("/api/v1/projects").set("Authorization", `Bearer ${token}`)).body).toEqual(GENERIC_401);
  });

  it("rejects a wrong audience and a wrong issuer", async () => {
    for (const claims of [{ aud: "some-other-api" }, { iss: "https://evil.example.com" }]) {
      const token = await mintToken(IDS.student, { claims });
      expect((await raw().get("/api/v1/projects").set("Authorization", `Bearer ${token}`)).status).toBe(401);
    }
  });

  it("rejects alg:none (unsigned) tokens", async () => {
    const token = `${b64({ alg: "none", typ: "JWT", kid: KID })}.${b64(claimsNow())}.`;
    const res = await raw().get("/api/v1/projects").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(GENERIC_401);
  });

  it("rejects HS256 tokens, including the public-key-as-HMAC-secret confusion attack", async () => {
    const publicPem = new TextEncoder().encode(await readFile("keys/public.pem", "utf8"));
    const token = await new SignJWT(claimsNow()).setProtectedHeader({ alg: "HS256", typ: "JWT", kid: KID }).sign(publicPem);
    const res = await raw().get("/api/v1/projects").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(GENERIC_401);
  });

  it("rejects missing exp, future nbf, unknown kid, and a non-array roles claim", async () => {
    const now = Math.floor(Date.now() / 1000);
    const cases = [
      await mintToken(IDS.student, { claims: { exp: undefined } }),
      await mintToken(IDS.student, { claims: { nbf: now + 600 } }),
      await mintToken(IDS.student, { header: { kid: "unknown-key-id" } }),
      await mintToken(IDS.student, { claims: { roles: "admin" } }),
    ];
    for (const token of cases) {
      expect((await raw().get("/api/v1/projects").set("Authorization", `Bearer ${token}`)).status).toBe(401);
    }
  });

  it("never writes the token to the logs", async () => {
    const warn = vi.spyOn(console, "warn");
    const token = negativeTokens.wrong_audience.token;
    await raw().get("/api/v1/projects").set("Authorization", `Bearer ${token}`);
    const logged = JSON.stringify(warn.mock.calls);
    warn.mockRestore();
    expect(logged).toContain("auth rejected");
    expect(logged).not.toContain(token.split(".")[2]);
    expect(logged).not.toContain(token.split(".")[1]);
  });
});

// ---------------------------------------------------------------------------
describe("startup configuration (fail closed)", () => {
  const good = () => ({ ...process.env });

  it("loads the harness configuration", () => {
    const cfg = loadSecurityConfig(good());
    expect(cfg.algorithms).toEqual(["RS256", "ES256"]);
    expect(cfg.encryptionKey.length).toBe(32);
  });

  it("refuses to start when a required setting is missing", () => {
    for (const name of ["JWT_ISSUER", "JWT_AUDIENCE", "JWT_ALGORITHMS", "JWKS_PATH", "TOKEN_ENCRYPTION_KEY"]) {
      const env = good();
      delete env[name];
      expect(() => loadSecurityConfig(env), name).toThrow(name);
      expect(() => createApp(() => pool, { security: loadSecurityConfig(env) }), name).toThrow();
    }
  });

  it("refuses a wrong-length or non-base64 encryption key, and never echoes it", () => {
    for (const key of [Buffer.alloc(16, 1).toString("base64"), Buffer.alloc(33, 1).toString("base64"), "not base64 at all!!"]) {
      let message = "";
      try {
        loadSecurityConfig({ ...good(), TOKEN_ENCRYPTION_KEY: key });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain("TOKEN_ENCRYPTION_KEY");
      expect(message).not.toContain(key);
    }
  });

  it("refuses algorithm lists that include none/HS256, and JWKS files that are missing or hold private/symmetric keys", async () => {
    for (const algs of ["RS256,HS256", "none", "HS256", ""]) {
      expect(() => loadSecurityConfig({ ...good(), JWT_ALGORITHMS: algs }), algs).toThrow();
    }
    expect(() => loadSecurityConfig({ ...good(), JWKS_PATH: "keys/does-not-exist.json" })).toThrow("JWKS_PATH");
    const dir = await mkdtemp(path.join(os.tmpdir(), "pp-jwks-"));
    const bad = [{ keys: [] }, { keys: [{ kty: "oct", k: "c2VjcmV0", kid: "x" }] }, { keys: [{ kty: "RSA", n: "x", e: "AQAB", d: "x", kid: "x" }] }];
    for (const [i, jwks] of bad.entries()) {
      const file = path.join(dir, `${i}.json`);
      await writeFile(file, JSON.stringify(jwks));
      expect(() => loadSecurityConfig({ ...good(), JWKS_PATH: file })).toThrow("JWKS_PATH");
    }
    await rm(dir, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
describe("row-level authorization (403 for existing records the caller may not touch)", () => {
  let pid: string;
  let manuscriptId: string;
  let videoId: string;
  const content = Buffer.from("%PDF-1.4 confidential manuscript body\n");
  const base = () => `/api/v1/projects/${pid}`;
  const dl = (agent: Api, url: string) => agent.get(url).buffer(true).parse(binary);

  beforeAll(async () => {
    const created = await owner.post("/api/v1/projects").send(projectBody("Owner's project"));
    expect(created.status).toBe(201);
    pid = created.body.id;
    manuscriptId = (await owner.post(`${base()}/artifacts/manuscripts`).send({ title: "Draft" })).body.id;
    videoId = (await owner.post(`${base()}/artifacts/videos`).send({ video_url: "https://v.example/a" })).body.id;
    expect((await owner.post(`${base()}/artifacts/manuscripts/${manuscriptId}/file`).attach("file", content, "draft.pdf")).status).toBe(201);
  });

  it("the creator comes from the token: owner is a member by sub, no duplicate row, and the DB links the sub", async () => {
    const members = await pool.query("SELECT user_sub FROM project_members WHERE project_id = $1", [pid]);
    expect(members.rows.map((r) => r.user_sub)).toEqual(["u-stu-01"]);
    // a creator not listed in the body is still added: from the directory (u-stu-03 = Sara Haddad) ...
    const other = await outsider.post("/api/v1/projects").send({ ...projectBody("Outsider's"), members: [{ name: "Z", email: "z@x.edu", role: "student" }] });
    expect(other.status).toBe(201);
    expect(other.body.members).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Sara Haddad", email: "shaddad@pp.example.edu" })]));
    // ... or, for a sub unknown to the directory, by sub with no e-mail
    const stranger = await agentFor(app, { sub: "ext-user-9", roles: [] });
    const third = await stranger.post("/api/v1/projects").send({ ...projectBody("Stranger's"), members: [{ name: "Z", email: "z@x.edu", role: "student" }] });
    expect(third.body.members).toEqual(expect.arrayContaining([{ id: expect.any(String), name: "ext-user-9", email: null, role: "student" }]));
  });

  it("any authenticated caller may read the profile, artifact metadata and search, but sees no member e-mails/roles/ids", async () => {
    const res = await outsider.get(base());
    expect(res.status).toBe(200);
    expect(res.body.members).toEqual([{ name: "Mia Chen" }]);
    expect(JSON.stringify(res.body)).not.toContain("@pp.example.edu");
    expect((await owner.get(base())).body.members[0]).toMatchObject({ email: "mchen@pp.example.edu", role: "student" });

    expect((await outsider.get(`${base()}/artifacts`)).status).toBe(200);
    expect((await outsider.get(`${base()}/artifacts/videos/${videoId}`)).status).toBe(200);
    const search = await outsider.get("/api/v1/projects?keyword=Owner");
    expect(search.body.items.map((i: any) => i.id)).toContain(pid);
    expect(search.body.items[0]).not.toHaveProperty("members");
  });

  it("manuscript metadata shows a masked hash to callers who may not download, the full hash to those who may", async () => {
    const masked = (await outsider.get(`${base()}/artifacts/manuscripts/${manuscriptId}`)).body;
    expect(masked.file_sha256).toBe(`${sha256(content).slice(0, 8)}...`);
    expect(masked).not.toHaveProperty("stored_file_path");
    expect((await owner.get(`${base()}/artifacts/manuscripts/${manuscriptId}`)).body.file_sha256).toBe(sha256(content));
    expect((await faculty.get(`${base()}/artifacts/manuscripts`)).body.items[0].file_sha256).toBe(sha256(content));
  });

  it("a non-member student gets 403 on every write and on downloads, and nothing changes", async () => {
    const before = (await owner.get(base())).body;
    const denied = [
      await outsider.put(base()).send(projectBody("Hijacked")),
      await outsider.delete(base()),
      await outsider.post(`${base()}/artifacts/videos`).send({ video_url: "https://v.example/x" }),
      await outsider.put(`${base()}/artifacts/videos/${videoId}`).send({ video_url: "https://v.example/x" }),
      await outsider.delete(`${base()}/artifacts/videos/${videoId}`),
      await outsider.post(`${base()}/artifacts/manuscripts/${manuscriptId}/file`).attach("file", Buffer.from("evil"), "e.pdf"),
      await outsider.delete(`${base()}/artifacts/manuscripts/${manuscriptId}/file`),
      await dl(outsider, `${base()}/artifacts/manuscripts/${manuscriptId}/file`),
      await dl(outsider, `${base()}/artifacts/manuscripts/download`),
    ];
    for (const res of denied) {
      expect(res.status).toBe(403);
      const body = Buffer.isBuffer(res.body) ? JSON.parse(res.body.toString()) : res.body;
      expect(body).toEqual(GENERIC_403);
    }
    const after = (await owner.get(base())).body;
    expect(after.revision_version).toBe(before.revision_version);
    expect((await owner.get(`${base()}/artifacts/videos/${videoId}`)).body.video_url).toBe("https://v.example/a");
  });

  it("a second faculty_instructor (not this course/lab's staff, not a member) gets 403 on writes and downloads", async () => {
    expect((await faculty2.put(base()).send(projectBody("Mine now"))).status).toBe(403);
    expect((await dl(faculty2, `${base()}/artifacts/manuscripts/${manuscriptId}/file`)).status).toBe(403);
    expect((await dl(faculty2, `${base()}/artifacts/manuscripts/download`)).status).toBe(403);
  });

  it("the faculty_instructor of the project's course/lab may download (file and zip) but not write", async () => {
    const one = await dl(faculty, `${base()}/artifacts/manuscripts/${manuscriptId}/file`);
    expect(one.status).toBe(200);
    expect(one.body.equals(content)).toBe(true);
    const zip = await dl(faculty, `${base()}/artifacts/manuscripts/download`);
    expect(zip.status).toBe(200);
    expect(Buffer.from(unzipSync(new Uint8Array(zip.body))["draft.pdf"]).equals(content)).toBe(true);
    expect((await faculty.put(base()).send(projectBody("x"))).status).toBe(403);
    expect((await faculty.post(`${base()}/artifacts/videos`).send({ video_url: "https://v.example/x" })).status).toBe(403);
  });

  it("the faculty role alone is not enough: same sub without faculty_instructor cannot download", async () => {
    const noRole = await agentFor(app, { sub: "u-cur-01", roles: ["student"] });
    expect((await dl(noRole, `${base()}/artifacts/manuscripts/${manuscriptId}/file`)).status).toBe(403);
  });

  it("a member added by e-mail (directory user) gains write access; an admin may do everything without becoming a member", async () => {
    const pid2 = (await owner.post("/api/v1/projects").send(projectBody("Shared"))).body.id;
    expect((await faculty2.put(`/api/v1/projects/${pid2}`).send(projectBody("Shared"))).status).toBe(403);
    const withKen = { ...projectBody("Shared"), members: [...projectBody("x").members, { name: "Ken", email: "KOKAFOR@pp.example.edu", role: "faculty" }] };
    expect((await owner.put(`/api/v1/projects/${pid2}`).send(withKen)).status).toBe(200);
    expect((await faculty2.put(`/api/v1/projects/${pid2}`).send(withKen)).status).toBe(200);

    const adminPut = await admin.put(`/api/v1/projects/${pid2}`).send(withKen);
    expect(adminPut.status).toBe(200);
    expect(adminPut.body.members).toHaveLength(2); // admin was not added as a member
    expect((await dl(admin, `${base()}/artifacts/manuscripts/${manuscriptId}/file`)).status).toBe(200);
    expect((await admin.delete(`/api/v1/projects/${pid2}`)).status).toBe(204);
  });

  it("unknown records are 404 for everyone (authorization never turns a missing record into 403)", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    for (const agent of [outsider, admin]) {
      expect((await agent.put(`/api/v1/projects/${missing}`).send(projectBody("x"))).status).toBe(404);
      expect((await agent.get(`/api/v1/projects/${missing}/artifacts/manuscripts/download`)).status).toBe(404);
    }
  });
});

// ---------------------------------------------------------------------------
describe("manuscript encryption at rest", () => {
  let pid: string;
  const content = Buffer.from("%PDF-1.4 TOP-SECRET-PLAINTEXT-MARKER\n".repeat(10));

  beforeAll(async () => {
    pid = (await owner.post("/api/v1/projects").send(projectBody("Crypto"))).body.id;
  });
  const up = async (title: string, data: Buffer) => {
    const id = (await owner.post(`/api/v1/projects/${pid}/artifacts/manuscripts`).send({ title })).body.id as string;
    const res = await owner.post(`/api/v1/projects/${pid}/artifacts/manuscripts/${id}/file`).attach("file", data, `${title}.pdf`);
    expect(res.status).toBe(201);
    return { id, res };
  };
  const storedFileOf = async (id: string) => path.join(storage, (await pool.query("SELECT stored_file_path FROM manuscripts WHERE artifact_id=$1", [id])).rows[0].stored_file_path);

  it("stores only ciphertext, keeps the SHA-256 of the plaintext, and decrypts on download", async () => {
    const { id, res } = await up("enc", content);
    expect(res.body.file_sha256).toBe(sha256(content));
    const onDisk = await readFile(await storedFileOf(id));
    expect(onDisk.includes(Buffer.from("TOP-SECRET-PLAINTEXT-MARKER"))).toBe(false);
    expect(onDisk.length).toBe(content.length + 32); // magic + nonce + tag
    const dl = await owner.get(`/api/v1/projects/${pid}/artifacts/manuscripts/${id}/file`).buffer(true).parse(binary);
    expect(dl.body.equals(content)).toBe(true);
    // plaintext never hit the disk, not even temporarily: every file under storage is encrypted
    for (const f of await filesUnder(storage)) expect((await readFile(f)).subarray(0, 4).toString()).toBe("PPE1");
  });

  it("serves uploads only as attachments with an allow-listed type, nosniff and a sandbox CSP (no stored XSS)", async () => {
    const html = Buffer.from("<script>alert(document.cookie)</script>");
    const { id } = await up("page", html);
    await owner.post(`/api/v1/projects/${pid}/artifacts/manuscripts/${id}/file`).attach("file", html, "evil.html");
    const res = await owner.get(`/api/v1/projects/${pid}/artifacts/manuscripts/${id}/file`).buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/octet-stream");
    expect(res.headers["content-disposition"]).toMatch(/^attachment;/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(res.body.equals(html)).toBe(true);
  });

  it("a tampered ciphertext is refused with a generic 500 and no bytes", async () => {
    const { id } = await up("tamper", content);
    const file = await storedFileOf(id);
    const blob = await readFile(file);
    blob[blob.length - 1] ^= 0xff;
    await writeFile(file, blob);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await owner.get(`/api/v1/projects/${pid}/artifacts/manuscripts/${id}/file`);
    error.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: "internal_error", message: "Internal server error" } });
  });

  it("ciphertext copied onto another manuscript record does not decrypt (bound to its artifact id)", async () => {
    const a = await up("a", content);
    const b = await up("b", Buffer.from("other"));
    await writeFile(await storedFileOf(b.id), await readFile(await storedFileOf(a.id)));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await owner.get(`/api/v1/projects/${pid}/artifacts/manuscripts/${b.id}/file`);
    error.mockRestore();
    expect(res.status).toBe(500);
  });
});

// ---------------------------------------------------------------------------
describe("audit trail (append-only, actor from the token)", () => {
  it("records every state change and every reveal of manuscript content, with the verified sub as actor", async () => {
    const pid = (await owner.post("/api/v1/projects").send(projectBody("Audited"))).body.id;
    const m = (await owner.post(`/api/v1/projects/${pid}/artifacts/manuscripts`).send({ title: "M" })).body.id;
    await owner.put(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}`).send({ title: "M2" });
    await owner.post(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}/file`).attach("file", Buffer.from("abc"), "a.pdf");
    await faculty.get(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}/file`);
    await admin.get(`/api/v1/projects/${pid}/artifacts/manuscripts/download`);
    await owner.put(`/api/v1/projects/${pid}`).send(projectBody("Audited 2"));
    await owner.delete(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}/file`);
    await owner.delete(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}`);
    await outsider.delete(`/api/v1/projects/${pid}`); // denied: must NOT be audited as a delete
    await owner.delete(`/api/v1/projects/${pid}`);

    const rows = (await pool.query("SELECT actor_sub, action FROM audit_events WHERE project_id = $1 ORDER BY id", [pid])).rows;
    expect(rows).toEqual([
      { actor_sub: "u-stu-01", action: "project.create" },
      { actor_sub: "u-stu-01", action: "artifact.create" },
      { actor_sub: "u-stu-01", action: "artifact.update" },
      { actor_sub: "u-stu-01", action: "manuscript_file.upload" },
      { actor_sub: "u-cur-01", action: "manuscript_file.download" },
      { actor_sub: "u-adm-01", action: "manuscript_zip.download" },
      { actor_sub: "u-stu-01", action: "project.update" },
      { actor_sub: "u-stu-01", action: "manuscript_file.delete" },
      { actor_sub: "u-stu-01", action: "artifact.delete" },
      { actor_sub: "u-stu-01", action: "project.delete" },
    ]);
  });

  it("read endpoints write nothing", async () => {
    const pid = (await owner.post("/api/v1/projects").send(projectBody("Read only"))).body.id;
    const count = async () => (await pool.query("SELECT count(*)::int n FROM audit_events")).rows[0].n;
    const rev = async () => (await pool.query("SELECT revision_version, updated_at FROM projects WHERE id=$1", [pid])).rows[0];
    const [n0, r0] = [await count(), await rev()];
    await outsider.get(`/api/v1/projects/${pid}`);
    await outsider.get("/api/v1/projects?keyword=Read");
    await outsider.get(`/api/v1/projects/${pid}/artifacts`);
    expect(await count()).toBe(n0);
    expect(await rev()).toEqual(r0);
  });

  it("the database refuses UPDATE, DELETE and TRUNCATE on audit rows, and no API exposes them", async () => {
    await expect(pool.query("UPDATE audit_events SET actor_sub = 'x'")).rejects.toThrow("append-only");
    await expect(pool.query("DELETE FROM audit_events")).rejects.toThrow("append-only");
    await expect(pool.query("TRUNCATE audit_events")).rejects.toThrow("append-only");
    for (const url of ["/api/v1/audit", "/api/v1/audit_events", "/api/v1/projects/audit"]) {
      expect([404]).toContain((await admin.get(url)).status);
      expect([404]).toContain((await admin.delete(url)).status);
    }
  });
});

// ---------------------------------------------------------------------------
describe("input validation and generic errors", () => {
  let pid: string;
  let m: string;
  beforeAll(async () => {
    pid = (await owner.post("/api/v1/projects").send(projectBody("Validation"))).body.id;
    m = (await owner.post(`/api/v1/projects/${pid}/artifacts/manuscripts`).send({ title: "M" })).body.id;
  });
  const GENERIC_400 = { error: { code: "validation_error", message: "Request validation failed" } };

  it("rejects identity fields and any unknown field in write bodies", async () => {
    for (const extra of [{ actorId: "u-adm-01" }, { requesterId: "u-adm-01" }, { owner: "u-adm-01" }, { created_by: "x" }]) {
      expect((await owner.post("/api/v1/projects").send({ ...projectBody("x"), ...extra })).body).toEqual(GENERIC_400);
      expect((await owner.put(`/api/v1/projects/${pid}`).send({ ...projectBody("x"), ...extra })).body).toEqual(GENERIC_400);
      expect((await owner.post(`/api/v1/projects/${pid}/artifacts/videos`).send({ video_url: "https://v.example/x", ...extra })).body).toEqual(GENERIC_400);
    }
    expect((await owner.post("/api/v1/projects").send({ ...projectBody("x"), members: [{ name: "A", email: "a@x.edu", role: "student", user_sub: "u-adm-01" }] })).status).toBe(400);
  });

  it("rejects a body on DELETE and extra multipart fields on upload", async () => {
    expect((await owner.delete(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}`).send({ force: true })).body).toEqual(GENERIC_400);
    const res = await owner.post(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}/file`).field("owner", "u-adm-01").attach("file", Buffer.from("x"), "x.pdf");
    expect(res.body).toEqual(GENERIC_400);
    expect((await owner.get(`/api/v1/projects/${pid}/artifacts/manuscripts/${m}`)).body.has_file).toBe(false);
  });

  it("error bodies never carry details, stack traces or which record failed", async () => {
    const bad = await owner.get("/api/v1/projects?created_from=2025-02-01&created_to=2025-01-01");
    expect(bad.body).toEqual(GENERIC_400);
    const missing = await owner.get(`/api/v1/projects/${pid}/artifacts/videos/00000000-0000-4000-8000-000000000000`);
    expect(missing.body).toEqual({ error: { code: "not_found", message: "Resource not found" } });
    expect((await owner.get("/health")).headers["x-powered-by"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
describe("rate limiting", () => {
  it("returns a generic 429 once a client exceeds its budget, authenticated or not; /health is exempt", async () => {
    const limited = createApp(() => pool, { rateLimit: { windowMs: 60_000, limit: 3 } });
    const token = await mintToken(IDS.student);
    for (let i = 0; i < 3; i++) {
      expect((await request(limited).get("/api/v1/projects").set("Authorization", `Bearer ${token}`)).status).toBe(200);
    }
    const res = await request(limited).get("/api/v1/projects").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: { code: "rate_limited", message: "Too many requests" } });
    expect((await request(limited).get("/api/v1/projects")).status).toBe(429); // no token: still throttled
    expect((await request(limited).get("/health")).status).toBe(200);
  });
});

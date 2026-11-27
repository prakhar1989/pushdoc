import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ArtifactDetail,
  ArtifactSummary,
  FolderSummary,
  TeamInvitePreview,
  TeamInviteSummary,
  TeamMemberSummary,
  TeamSummary,
  UserSummary,
} from "@artifacts/shared";
import { canAccessArtifact } from "./access.js";
import type { AppEnv, Env } from "./env.js";
import { artifactsRoutes } from "./routes/artifacts.js";
import { foldersRoutes } from "./routes/folders.js";
import { mcpRoutes } from "./routes/mcp.js";
import { sandboxRoutes } from "./routes/sandbox.js";
import { invitesRoutes, teamsRoutes } from "./routes/teams.js";

const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../migrations", import.meta.url)
);
const MIGRATION_FILES = [
  "0001_initial.sql",
  "0002_oauth_mcp.sql",
  "0003_folders.sql",
  "0004_fts_search.sql",
  "0005_versioning_and_comments.sql",
  "0006_teams.sql",
] as const;

function toSqlParam(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v as SQLInputValue;
}

function isQuerySql(sql: string): boolean {
  return (
    /^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql) ||
    /\bRETURNING\b/i.test(sql)
  );
}

interface InternalD1Stmt extends D1PreparedStatement {
  _execInBatch<T>(): D1Result<T>;
}

function createSqliteD1(sqlite: DatabaseSync): D1Database {
  function makeStmt(sql: string, bound: SQLInputValue[]): InternalD1Stmt {
    const execRead = <T>(): D1Result<T> => {
      const rows = sqlite
        .prepare(sql)
        .all(...bound)
        .map((r) => ({ ...(r as Record<string, unknown>) }) as T);
      return {
        success: true,
        results: rows,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: rows.length,
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    };

    const execWrite = <T>(): D1Result<T> => {
      const info = sqlite.prepare(sql).run(...bound);
      const changes = Number(info.changes);
      const lastRowId = Number(info.lastInsertRowid);
      return {
        success: true,
        results: [],
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: changes,
          last_row_id: lastRowId,
          changed_db: changes > 0,
          changes,
        },
      };
    };

    const stmtObj = {
      bind(...values: unknown[]) {
        return makeStmt(sql, values.map(toSqlParam));
      },
      async first<T = Record<string, unknown>>(
        colName?: string
      ): Promise<T | null> {
        const raw = sqlite.prepare(sql).get(...bound) as
          | Record<string, unknown>
          | undefined;
        if (!raw) return null;
        const plain = { ...raw };
        if (colName !== undefined) {
          return (plain[colName] ?? null) as unknown as T | null;
        }
        return plain as unknown as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return execWrite<T>();
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return execRead<T>();
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        return sqlite
          .prepare(sql)
          .all(...bound)
          .map((r) => Object.values(r as Record<string, unknown>) as T);
      },
      _execInBatch<T>(): D1Result<T> {
        return isQuerySql(sql) ? execRead<T>() : execWrite<T>();
      },
    };
    return stmtObj as unknown as InternalD1Stmt;
  }

  return {
    prepare(sql: string) {
      return makeStmt(sql, []);
    },
    async batch<T = unknown>(
      statements: D1PreparedStatement[]
    ): Promise<D1Result<T>[]> {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((s) =>
          (s as InternalD1Stmt)._execInBatch<T>()
        );
        sqlite.exec("COMMIT");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(sql: string): Promise<D1ExecResult> {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

function createMemoryR2() {
  const store = new Map<string, string>();
  const bucket = {
    async put(
      key: string,
      value: string | ArrayBuffer | ArrayBufferView | ReadableStream | Blob | null,
      options?: { onlyIf?: { etagDoesNotMatch?: string } }
    ) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && store.has(key)) {
        return null;
      }
      store.set(key, typeof value === "string" ? value : String(value ?? ""));
      return { key, etag: "mock" };
    },
    async get(key: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return {
        key,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(val));
            controller.close();
          },
        }),
        async text() {
          return val;
        },
      };
    },
    async delete(key: string | string[]) {
      if (Array.isArray(key)) {
        for (const k of key) store.delete(k);
      } else {
        store.delete(key);
      }
    },
  } as unknown as R2Bucket;

  return { bucket, store };
}

const openDbs: DatabaseSync[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

interface TestHarness {
  sqlite: DatabaseSync;
  env: Env;
  r2Store: Map<string, string>;
  app: Hono<AppEnv>;
  users: Record<"alice" | "bob" | "carol" | "dave", UserSummary>;
  req: (
    path: string,
    options?: {
      method?: string;
      user?: UserSummary | null;
      body?: unknown;
      authSource?: "session" | "token";
    }
  ) => Promise<Response>;
}

function createHarness(): TestHarness {
  const sqlite = new DatabaseSync(":memory:");
  openDbs.push(sqlite);
  sqlite.exec("PRAGMA foreign_keys = ON;");

  for (const file of MIGRATION_FILES) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), "utf8");
    sqlite.exec(sql);
  }

  const users: Record<"alice" | "bob" | "carol" | "dave", UserSummary> = {
    alice: { id: "u-alice", email: "alice@acme.dev", name: "Alice", image: null },
    bob: { id: "u-bob", email: "bob@acme.dev", name: "Bob", image: null },
    carol: { id: "u-carol", email: "carol@acme.dev", name: "Carol", image: null },
    dave: { id: "u-dave", email: "dave@external.dev", name: "Dave", image: null },
  };

  const nowIso = new Date().toISOString();
  for (const u of Object.values(users)) {
    sqlite
      .prepare(
        `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
         VALUES (?, ?, ?, 1, NULL, ?, ?)`
      )
      .run(u.id, u.name ?? "", u.email, nowIso, nowIso);
  }

  const db = createSqliteD1(sqlite);
  const { bucket, store } = createMemoryR2();
  const env: Env = {
    DB: db,
    BUCKET: bucket,
    ASSETS: { fetch: async () => new Response("ok") } as unknown as Fetcher,
    APP_ORIGIN: "https://pushdoc.dev",
    SANDBOX_ORIGIN: "https://view.pushdoc.dev",
    SIGNING_SECRET: "test-signing-secret-teams-phase1",
  };

  const userMap = new Map(Object.values(users).map((u) => [u.id, u]));

  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => {
    const uid = c.req.header("X-Test-User");
    const src = c.req.header("X-Test-Auth-Source") as
      | "session"
      | "token"
      | undefined;
    c.set("user", uid ? (userMap.get(uid) ?? null) : null);
    c.set("authSource", uid ? (src ?? "session") : null);
    return next();
  });
  app.use("/mcp", async (c, next) => {
    const uid = c.req.header("X-Test-User");
    c.set("user", uid ? (userMap.get(uid) ?? null) : null);
    c.set("authSource", uid ? "token" : null);
    return next();
  });
  app.route("/mcp", mcpRoutes);
  app.route("/api/teams", teamsRoutes);
  app.route("/api/invites", invitesRoutes);
  app.route("/api/folders", foldersRoutes);
  app.route("/api/artifacts", artifactsRoutes);
  app.route("/raw", sandboxRoutes);

  async function req(
    path: string,
    options: {
      method?: string;
      user?: UserSummary | null;
      body?: unknown;
      authSource?: "session" | "token";
    } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.user) {
      headers["X-Test-User"] = options.user.id;
      headers["X-Test-Auth-Source"] = options.authSource ?? "session";
    }
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    return app.fetch(
      new Request(`https://pushdoc.dev${path}`, {
        method: options.method ?? "GET",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      }),
      env
    );
  }

  return { sqlite, env, r2Store: store, app, users, req };
}

describe("Teams Phase 1 — Access Control Matrix", () => {
  it("enforces Personal vs Team permissions across all roles and visibilities", () => {
    const owner = { id: "u-owner" };
    const member = { id: "u-member" };
    const outsider = { id: "u-outsider" };

    // Team visibility = "team"
    const teamDoc = {
      user_id: "u-owner",
      team_id: "t-acme",
      visibility: "team" as const,
    };
    expect(canAccessArtifact(null, teamDoc, "read", null)).toBe(false);
    expect(canAccessArtifact(outsider, teamDoc, "read", null)).toBe(false);
    expect(canAccessArtifact(member, teamDoc, "read", "viewer")).toBe(true);
    expect(canAccessArtifact(member, teamDoc, "comment", "viewer")).toBe(true);
    expect(canAccessArtifact(member, teamDoc, "edit", "viewer")).toBe(false);
    expect(canAccessArtifact(member, teamDoc, "admin", "viewer")).toBe(false);
    expect(canAccessArtifact(member, teamDoc, "edit", "editor")).toBe(true);
    expect(canAccessArtifact(member, teamDoc, "admin", "editor")).toBe(false);
    expect(canAccessArtifact(owner, teamDoc, "admin", "editor")).toBe(true);
    expect(canAccessArtifact(member, teamDoc, "admin", "admin")).toBe(true);

    // Team visibility = "private" (creator-only draft)
    const teamDraft = {
      user_id: "u-owner",
      team_id: "t-acme",
      visibility: "private" as const,
    };
    expect(canAccessArtifact(owner, teamDraft, "read", "editor")).toBe(true);
    expect(canAccessArtifact(member, teamDraft, "read", "admin")).toBe(false);
    expect(canAccessArtifact(member, teamDraft, "comment", "admin")).toBe(false);

    // Team visibility = "public" (external read-only, internal comments)
    const teamPublic = {
      user_id: "u-owner",
      team_id: "t-acme",
      visibility: "public" as const,
    };
    expect(canAccessArtifact(null, teamPublic, "read", null)).toBe(true);
    expect(canAccessArtifact(null, teamPublic, "comment", null)).toBe(false);
    expect(canAccessArtifact(outsider, teamPublic, "comment", null)).toBe(false);
    expect(canAccessArtifact(member, teamPublic, "comment", "viewer")).toBe(true);
  });
});

describe("Teams Phase 1 — Migration 0006 Preservation", () => {
  it("preserves pre-existing personal artifacts, folders, revisions, and comments across 0006_teams.sql", () => {
    const sqlite = new DatabaseSync(":memory:");
    openDbs.push(sqlite);
    sqlite.exec("PRAGMA foreign_keys = ON;");

    for (const file of MIGRATION_FILES.slice(0, 5)) {
      sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    sqlite
      .prepare(
        `INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt)
         VALUES ('u1', 'Alice', 'alice@example.com', 1, NULL, ?, ?)`
      )
      .run(nowIso, nowIso);
    sqlite
      .prepare(
        `INSERT INTO folders (id, user_id, parent_id, name, slug, depth, color, created_at, updated_at)
         VALUES ('f1', 'u1', NULL, 'Specs', 'specs', 1, '#1d5fa7', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO artifacts (id, user_id, title, type, visibility, r2_key, size_bytes, folder_id, version, last_edit_source, created_at, updated_at)
         VALUES ('a1', 'u1', 'Legacy Doc', 'markdown', 'private', 'u1/a1/v1.md', 10, 'f1', 1, 'web', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO artifact_revisions (id, artifact_id, version, title, r2_key, size_bytes, author_id, source, message, created_at)
         VALUES ('r1', 'a1', 1, 'Legacy Doc', 'u1/a1/v1.md', 10, 'u1', 'web', 'init', ?)`
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO artifact_comments (id, artifact_id, parent_id, revision_version, author_id, source, body, status, created_at, updated_at)
         VALUES ('c1', 'a1', NULL, 1, 'u1', 'web', 'Keep me', 'open', ?, ?)`
      )
      .run(now, now);

    // Apply 0006_teams.sql on top of populated DB
    sqlite.exec(
      readFileSync(resolve(MIGRATIONS_DIR, "0006_teams.sql"), "utf8")
    );

    const art = sqlite
      .prepare(`SELECT id, team_id, last_edited_by, visibility FROM artifacts WHERE id = 'a1'`)
      .get() as Record<string, unknown>;
    expect(art.id).toBe("a1");
    expect(art.team_id).toBeNull();
    expect(art.last_edited_by).toBe("u1");
    expect(art.visibility).toBe("private");

    const revCount = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifact_revisions WHERE artifact_id = 'a1'`)
      .get() as { cnt: number };
    const commentCount = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM artifact_comments WHERE artifact_id = 'a1'`)
      .get() as { cnt: number };
    expect(revCount.cnt).toBe(1);
    expect(commentCount.cnt).toBe(1);
  });
});

describe("Teams Phase 1 — Team CRUD, Invites & Members", () => {
  it("supports team creation, slug validation, revocable & email invites, role updates, and last-admin protection", async () => {
    const h = createHarness();

    // Reserved slug rejected
    const reservedRes = await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Personal" },
    });
    expect(reservedRes.status).toBe(400);

    // Create team
    const createRes = await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Acme Eng", slug: "acme" },
    });
    expect(createRes.status).toBe(201);
    const acme = (await createRes.json()) as TeamSummary;
    expect(acme.slug).toBe("acme");
    expect(acme.role).toBe("admin");
    expect(acme.memberCount).toBe(1);

    // Duplicate slug rejected
    const dupRes = await h.req("/api/teams", {
      method: "POST",
      user: h.users.bob,
      body: { name: "Acme Copy", slug: "acme" },
    });
    expect(dupRes.status).toBe(409);

    // Create revocable shareable invite (editor, maxUses=1)
    const inviteRes = await h.req("/api/teams/acme/invites", {
      method: "POST",
      user: h.users.alice,
      body: { role: "editor", maxUses: 1 },
    });
    expect(inviteRes.status).toBe(201);
    const invite = (await inviteRes.json()) as TeamInviteSummary & {
      code: string;
      inviteUrl: string;
    };
    expect(invite.inviteUrl).toBe(`https://pushdoc.dev/invite/${invite.code}`);

    // Unauthenticated preview works
    const previewRes = await h.req(`/api/invites/${invite.code}`);
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as TeamInvitePreview;
    expect(preview.teamSlug).toBe("acme");
    expect(preview.role).toBe("editor");
    expect(preview.expired).toBe(false);
    expect(preview.revoked).toBe(false);
    expect(preview.exhausted).toBe(false);

    // Bob accepts invite
    const acceptBob = await h.req(`/api/invites/${invite.code}/accept`, {
      method: "POST",
      user: h.users.bob,
    });
    expect(acceptBob.status).toBe(200);
    const bobJoin = (await acceptBob.json()) as {
      team: TeamSummary;
      alreadyMember: boolean;
    };
    expect(bobJoin.alreadyMember).toBe(false);
    expect(bobJoin.team.role).toBe("editor");

    // Re-accepting is idempotent even though maxUses=1 is now exhausted
    const reAcceptBob = await h.req(`/api/invites/${invite.code}/accept`, {
      method: "POST",
      user: h.users.bob,
    });
    expect(reAcceptBob.status).toBe(200);
    expect(((await reAcceptBob.json()) as { alreadyMember: boolean }).alreadyMember).toBe(true);

    // Carol cannot use exhausted invite
    const exhaustedRes = await h.req(`/api/invites/${invite.code}/accept`, {
      method: "POST",
      user: h.users.carol,
    });
    expect(exhaustedRes.status).toBe(400);

    // Email-bound invite for Carol (viewer)
    const emailInvRes = await h.req("/api/teams/acme/invites", {
      method: "POST",
      user: h.users.alice,
      body: { role: "viewer", email: "carol@acme.dev" },
    });
    expect(emailInvRes.status).toBe(201);
    const emailInv = (await emailInvRes.json()) as { id: string; code: string };

    // Dave (wrong email) rejected
    const wrongEmailRes = await h.req(`/api/invites/${emailInv.code}/accept`, {
      method: "POST",
      user: h.users.dave,
    });
    expect(wrongEmailRes.status).toBe(403);

    // Carol accepts email-bound invite
    const acceptCarol = await h.req(`/api/invites/${emailInv.code}/accept`, {
      method: "POST",
      user: h.users.carol,
    });
    expect(acceptCarol.status).toBe(200);

    // Non-admin (Bob) cannot update team or revoke invites
    const bobPatch = await h.req("/api/teams/acme", {
      method: "PATCH",
      user: h.users.bob,
      body: { name: "Hacked" },
    });
    expect(bobPatch.status).toBe(403);

    // Last-admin protection: Alice cannot demote or remove herself while sole admin
    const demoteLast = await h.req(`/api/teams/acme/members/${h.users.alice.id}`, {
      method: "PATCH",
      user: h.users.alice,
      body: { role: "editor" },
    });
    expect(demoteLast.status).toBe(400);

    const removeLast = await h.req(`/api/teams/acme/members/${h.users.alice.id}`, {
      method: "DELETE",
      user: h.users.alice,
    });
    expect(removeLast.status).toBe(400);

    // List members shows Alice (admin), Bob (editor), Carol (viewer)
    const membersRes = await h.req("/api/teams/acme/members", {
      user: h.users.carol,
    });
    expect(membersRes.status).toBe(200);
    const { members } = (await membersRes.json()) as {
      members: TeamMemberSummary[];
    };
    expect(members.map((m) => `${m.name}:${m.role}`)).toEqual([
      "Alice:admin",
      "Bob:editor",
      "Carol:viewer",
    ]);
  });
});

describe("Teams Phase 1 — Folders, Artifacts, Comments, Sandbox & FTS5 Isolation", () => {
  async function setupAcmeTeam(h: TestHarness) {
    const teamRes = await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Acme Eng", slug: "acme" },
    });
    const team = (await teamRes.json()) as TeamSummary;

    const invEditor = (await (
      await h.req("/api/teams/acme/invites", {
        method: "POST",
        user: h.users.alice,
        body: { role: "editor" },
      })
    ).json()) as { code: string };
    await h.req(`/api/invites/${invEditor.code}/accept`, {
      method: "POST",
      user: h.users.bob,
    });

    const invViewer = (await (
      await h.req("/api/teams/acme/invites", {
        method: "POST",
        user: h.users.alice,
        body: { role: "viewer" },
      })
    ).json()) as { code: string };
    await h.req(`/api/invites/${invViewer.code}/accept`, {
      method: "POST",
      user: h.users.carol,
    });

    return team;
  }

  it("isolates team folders from personal folders and enforces viewer vs editor permissions", async () => {
    const h = createHarness();
    const acme = await setupAcmeTeam(h);

    // Alice creates "specs" in Personal AND "specs" in Acme (no slug collision!)
    const personalFolderRes = await h.req("/api/folders", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Specs" },
    });
    expect(personalFolderRes.status).toBe(201);

    const teamFolderRes = await h.req("/api/folders", {
      method: "POST",
      user: h.users.bob,
      body: { name: "Specs", teamId: acme.id },
    });
    expect(teamFolderRes.status).toBe(201);
    const teamFolder = (await teamFolderRes.json()) as FolderSummary;
    expect(teamFolder.teamId).toBe(acme.id);

    // Viewer (Carol) can list team folders, cannot create/rename/delete
    const listTeamFolders = await h.req("/api/folders?team=acme", {
      user: h.users.carol,
    });
    expect(listTeamFolders.status).toBe(200);
    const { folders } = (await listTeamFolders.json()) as {
      folders: FolderSummary[];
    };
    expect(folders).toHaveLength(1);
    expect(folders[0].slug).toBe("specs");

    const viewerCreate = await h.req("/api/folders", {
      method: "POST",
      user: h.users.carol,
      body: { name: "Blocked", teamId: acme.id },
    });
    expect(viewerCreate.status).toBe(403);

    const viewerRename = await h.req(`/api/folders/${teamFolder.id}`, {
      method: "PUT",
      user: h.users.carol,
      body: { name: "Nope" },
    });
    expect(viewerRename.status).toBe(403);

    // Outsider (Dave) cannot list Acme folders
    const daveList = await h.req("/api/folders?team=acme", {
      user: h.users.dave,
    });
    expect(daveList.status).toBe(403);
  });

  it("enforces team artifact roles, sandboxed HTML HMAC signing, FTS5 isolation, and move-to-team", async () => {
    const h = createHarness();
    const acme = await setupAcmeTeam(h);

    // Personal artifact cannot use visibility="team"
    const badPersonal = await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.alice,
      body: {
        title: "Invalid",
        type: "markdown",
        visibility: "team",
        content: "# Nope",
      },
    });
    expect(badPersonal.status).toBe(400);

    // Viewer cannot create a team artifact
    const viewerPost = await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.carol,
      body: {
        title: "Blocked",
        type: "markdown",
        teamId: acme.id,
        content: "# Blocked",
      },
    });
    expect(viewerPost.status).toBe(403);

    // Editor (Bob) creates a team HTML prototype (defaults to visibility="team")
    const createHtml = await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.bob,
      body: {
        title: "Payments Prototype",
        type: "html",
        teamId: acme.id,
        folderPath: "payments/mockups",
        content: "<html><body><h1>Quantum Checkout</h1></body></html>",
      },
    });
    expect(createHtml.status).toBe(201);
    const htmlDoc = (await createHtml.json()) as ArtifactSummary;
    expect(htmlDoc.visibility).toBe("team");
    expect(htmlDoc.teamId).toBe(acme.id);
    expect(htmlDoc.folderPath).toBe("payments/mockups");
    expect(h.r2Store.has(`t/${acme.id}/${htmlDoc.id}/v1.html`)).toBe(true);

    // Bob also creates a private draft inside Acme (invisible to Alice & Carol)
    const draftRes = await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.bob,
      body: {
        title: "Secret Salary Draft",
        type: "markdown",
        visibility: "private",
        teamId: acme.id,
        content: "Confidential quantum draft",
      },
    });
    expect(draftRes.status).toBe(201);
    const draftDoc = (await draftRes.json()) as ArtifactSummary;

    // Alice also has a Personal doc with "quantum" (must NOT leak into Acme search)
    await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.alice,
      body: {
        title: "Alice Personal Quantum Note",
        type: "markdown",
        visibility: "private",
        content: "Personal quantum note",
      },
    });

    // Carol (viewer) reads Bob's team HTML doc -> gets signed rawUrl
    const carolGet = await h.req(`/api/artifacts/${htmlDoc.id}`, {
      user: h.users.carol,
    });
    expect(carolGet.status).toBe(200);
    const carolDetail = (await carolGet.json()) as ArtifactDetail;
    expect(carolDetail.canComment).toBe(true);
    expect(carolDetail.canEdit).toBe(false);
    expect(carolDetail.rawUrl).toContain("sig=");

    // Sandbox /raw/:id rejects unsigned request for team doc, accepts signed URL with no-store
    const unsignedRaw = await h.req(`/raw/${htmlDoc.id}`);
    expect(unsignedRaw.status).toBe(401);
    const signedPath = new URL(carolDetail.rawUrl!).pathname + new URL(carolDetail.rawUrl!).search;
    const signedRaw = await h.req(signedPath);
    expect(signedRaw.status).toBe(200);
    expect(signedRaw.headers.get("Cache-Control")).toBe("private, no-store");

    // Carol (viewer) can comment, cannot edit or delete
    const carolComment = await h.req(`/api/artifacts/${htmlDoc.id}/comments`, {
      method: "POST",
      user: h.users.carol,
      body: { body: "Looks great!" },
    });
    expect(carolComment.status).toBe(201);

    const carolEdit = await h.req(`/api/artifacts/${htmlDoc.id}`, {
      method: "PUT",
      user: h.users.carol,
      body: { title: "Edited by Viewer" },
    });
    expect(carolEdit.status).toBe(403);

    // Outsider (Dave) cannot read team doc
    const daveGet = await h.req(`/api/artifacts/${htmlDoc.id}`, {
      user: h.users.dave,
    });
    expect(daveGet.status).toBe(403);

    // Team FTS5 search by Carol finds Bob's team doc, hides Bob's private draft and Alice's personal doc
    const searchRes = await h.req("/api/artifacts?team=acme&q=quantum", {
      user: h.users.carol,
    });
    expect(searchRes.status).toBe(200);
    const { artifacts: hits } = (await searchRes.json()) as {
      artifacts: ArtifactSummary[];
    };
    expect(hits.map((a) => a.id)).toEqual([htmlDoc.id]);

    // Alice (admin) cannot read Bob's private draft inside Acme
    const aliceDraftGet = await h.req(`/api/artifacts/${draftDoc.id}`, {
      user: h.users.alice,
    });
    expect(aliceDraftGet.status).toBe(403);

    // Move-to-team: Alice creates a Personal doc with a comment, then graduates it to Acme
    const personalDoc = (await (
      await h.req("/api/artifacts", {
        method: "POST",
        user: h.users.alice,
        body: {
          title: "Graduating RFC",
          type: "markdown",
          visibility: "private",
          folderPath: "personal-only",
          content: "# Graduating RFC",
        },
      })
    ).json()) as ArtifactSummary;

    await h.req(`/api/artifacts/${personalDoc.id}/comments`, {
      method: "POST",
      user: h.users.alice,
      body: { body: "Pre-move review note" },
    });

    const moveRes = await h.req(`/api/artifacts/${personalDoc.id}/move-to-team`, {
      method: "POST",
      user: h.users.alice,
      body: { teamId: "acme", folderPath: "rfcs/core" },
    });
    expect(moveRes.status).toBe(200);
    const moved = (await moveRes.json()) as ArtifactSummary;
    expect(moved.id).toBe(personalDoc.id);
    expect(moved.teamId).toBe(acme.id);
    expect(moved.visibility).toBe("team");
    expect(moved.folderPath).toBe("rfcs/core");

    // Carol (viewer) can now read the moved doc AND its preserved comment thread
    const carolMovedGet = await h.req(
      `/api/artifacts/${personalDoc.id}?includeComments=true`,
      { user: h.users.carol }
    );
    expect(carolMovedGet.status).toBe(200);
    const carolMovedDetail = (await carolMovedGet.json()) as ArtifactDetail;
    expect(carolMovedDetail.comments).toHaveLength(1);
    expect(carolMovedDetail.comments?.[0].body).toBe("Pre-move review note");

    // Personal list no longer contains the moved doc
    const alicePersonal = (await (
      await h.req("/api/artifacts", { user: h.users.alice })
    ).json()) as { artifacts: ArtifactSummary[] };
    expect(alicePersonal.artifacts.some((a) => a.id === personalDoc.id)).toBe(false);
  });

  it("exposes list_teams and team-scoped push_doc, list_docs, and list_folders via MCP", async () => {
    const h = createHarness();
    await setupAcmeTeam(h);

    async function callMcpTool(
      user: UserSummary,
      toolName: string,
      args: Record<string, unknown> = {}
    ) {
      const res = await h.req("/mcp", {
        method: "POST",
        user,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        },
      });
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as {
        result: { isError?: boolean; structuredContent?: Record<string, unknown> };
      };
      return rpc.result;
    }

    // 1. list_teams returns acme for Carol (viewer)
    const teamsResult = await callMcpTool(h.users.carol, "list_teams");
    expect(teamsResult.isError).toBeFalsy();
    const teamsList = teamsResult.structuredContent?.teams as TeamSummary[];
    expect(teamsList).toHaveLength(1);
    expect(teamsList[0].slug).toBe("acme");
    expect(teamsList[0].role).toBe("viewer");

    // 2. Bob (editor) pushes a team doc via MCP (defaults to visibility="team")
    const pushResult = await callMcpTool(h.users.bob, "push_doc", {
      title: "MCP Team Spec",
      type: "markdown",
      team: "acme",
      folderPath: "mcp/specs",
      content: "# MCP Team Spec\n\nShared agent knowledge base.",
    });
    expect(pushResult.isError).toBeFalsy();
    expect(pushResult.structuredContent?.visibility).toBe("team");
    expect(pushResult.structuredContent?.folderPath).toBe("mcp/specs");

    // 3. Carol (viewer) cannot push_doc to acme
    const viewerPush = await callMcpTool(h.users.carol, "push_doc", {
      title: "Blocked",
      type: "markdown",
      team: "acme",
      content: "# Blocked",
    });
    expect(viewerPush.isError).toBe(true);

    // 4. Carol (viewer) can list_docs & list_folders in acme via MCP
    const listDocs = await callMcpTool(h.users.carol, "list_docs", {
      team: "acme",
      q: "knowledge",
    });
    expect(listDocs.isError).toBeFalsy();
    const docs = listDocs.structuredContent?.artifacts as ArtifactSummary[];
    expect(docs).toHaveLength(1);
    expect(docs[0].title).toBe("MCP Team Spec");

    const listFolders = await callMcpTool(h.users.carol, "list_folders", {
      team: "acme",
    });
    expect(listFolders.isError).toBeFalsy();
    const folders = listFolders.structuredContent?.folders as FolderSummary[];
    expect(folders.map((f) => f.path)).toEqual(["mcp", "mcp/specs"]);
  });
});

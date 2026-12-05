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
  PendingTeamInvite,
  TeamInvitePreview,
  TeamInviteSummary,
  TeamMemberSummary,
  TeamSummary,
  TeamTokenSummary,
  UserSummary,
} from "@artifacts/shared";
import { canAccessArtifact } from "./access.js";
import { authMiddleware } from "./auth.js";
import type { AppEnv, Env } from "./env.js";
import { artifactsRoutes } from "./routes/artifacts.js";
import { foldersRoutes } from "./routes/folders.js";
import { mcpRoutes } from "./routes/mcp.js";
import { sandboxRoutes } from "./routes/sandbox.js";
import { invitesRoutes, teamsRoutes } from "./routes/teams.js";
import { tokensRoutes } from "./routes/tokens.js";
import { syncGitHubUserEmails } from "./user-emails.js";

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
  "0007_team_bot_tokens.sql",
  "0008_user_emails.sql",
  "0009_token_expiry.sql",
  "0010_token_workspace_scope.sql",
  "0011_user_username.sql",
  "0012_revision_agent.sql",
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
      bearerToken?: string;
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
    if (c.req.header("Authorization")) {
      return authMiddleware(c, next);
    }
    const uid = c.req.header("X-Test-User");
    const src = c.req.header("X-Test-Auth-Source") as
      | "session"
      | "token"
      | undefined;
    c.set("user", uid ? (userMap.get(uid) ?? null) : null);
    c.set("authSource", uid ? (src ?? "session") : null);
    c.set("teamTokenScope", null);
    return next();
  });
  app.use("/mcp", async (c, next) => {
    if (c.req.header("Authorization")) {
      return authMiddleware(c, next);
    }
    const uid = c.req.header("X-Test-User");
    c.set("user", uid ? (userMap.get(uid) ?? null) : null);
    c.set("authSource", uid ? "token" : null);
    c.set("teamTokenScope", null);
    return next();
  });
  app.route("/mcp", mcpRoutes);
  app.route("/api/tokens", tokensRoutes);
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
      bearerToken?: string;
    } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.bearerToken) {
      headers["Authorization"] = `Bearer ${options.bearerToken}`;
    } else if (options.user) {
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
    const emailInv = (await emailInvRes.json()) as {
      id: string;
      code: string;
      expiresAt: number | null;
    };
    expect(emailInv.expiresAt).toBeTypeOf("number");

    // Dave (wrong email) cannot accept Carol's pending invite by ID without the token
    const wrongEmailRes = await h.req(
      `/api/invites/pending/${emailInv.id}/accept`,
      {
        method: "POST",
        user: h.users.dave,
      }
    );
    expect(wrongEmailRes.status).toBe(403);

    // Carol sees and accepts her pending invite automatically
    const acceptCarol = await h.req(
      `/api/invites/pending/${emailInv.id}/accept`,
      {
        method: "POST",
        user: h.users.carol,
      }
    );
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

describe("Teams Phase 1 — Folders, Artifacts, Comments, Sandbox & FTS5 Isolation", () => {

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

describe("Teams Phase 4 — Team-Scoped CI / Bot Tokens", () => {
  it("supports admin CRUD for art_team_ tokens, editor CI publishing, viewer confinement, and strict single-team isolation", async () => {
    const h = createHarness();
    const team = await setupAcmeTeam(h);

    // Create a second team (Beta) and a Personal doc for Alice to verify isolation
    const betaRes = await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Beta Corp", slug: "beta" },
    });
    expect(betaRes.status).toBe(201);
    const betaTeam = (await betaRes.json()) as TeamSummary;

    const personalDocRes = await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.alice,
      body: {
        title: "Alice Personal Secret",
        type: "markdown",
        visibility: "private",
        content: "# Personal",
      },
    });
    expect(personalDocRes.status).toBe(201);
    const personalDoc = (await personalDocRes.json()) as ArtifactSummary;

    const betaDocRes = await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.alice,
      body: {
        title: "Beta Team Doc",
        type: "markdown",
        teamId: betaTeam.id,
        visibility: "team",
        content: "# Beta",
      },
    });
    expect(betaDocRes.status).toBe(201);
    const betaDoc = (await betaDocRes.json()) as ArtifactSummary;

    // A private draft inside Acme (created by Alice) — bot tokens must NOT see it
    const privateDraftRes = await h.req("/api/artifacts", {
      method: "POST",
      user: h.users.alice,
      body: {
        title: "Alice Private Team Draft",
        type: "markdown",
        teamId: team.id,
        visibility: "private",
        content: "# Secret Draft",
      },
    });
    expect(privateDraftRes.status).toBe(201);
    const privateDraft = (await privateDraftRes.json()) as ArtifactSummary;

    // 1. Non-admins (Bob editor, Carol viewer) cannot create or list team bot tokens
    const bobCreateTok = await h.req(`/api/teams/${team.slug}/tokens`, {
      method: "POST",
      user: h.users.bob,
      body: { name: "Sneaky Bot", role: "editor" },
    });
    expect(bobCreateTok.status).toBe(403);

    const carolListTok = await h.req(`/api/teams/${team.slug}/tokens`, {
      user: h.users.carol,
    });
    expect(carolListTok.status).toBe(403);

    // 2. Admin (Alice) creates Editor and Viewer team bot tokens
    const editorTokRes = await h.req(`/api/teams/${team.slug}/tokens`, {
      method: "POST",
      user: h.users.alice,
      body: { name: "GitHub Actions", role: "editor" },
    });
    expect(editorTokRes.status).toBe(201);
    const editorTok = (await editorTokRes.json()) as TeamTokenSummary & {
      token: string;
    };
    expect(editorTok.token.startsWith("art_team_")).toBe(true);
    expect(editorTok.role).toBe("editor");
    expect(editorTok.teamId).toBe(team.id);

    const viewerTokRes = await h.req(`/api/teams/${team.slug}/tokens`, {
      method: "POST",
      user: h.users.alice,
      body: { name: "Docs Reader Bot", role: "viewer" },
    });
    expect(viewerTokRes.status).toBe(201);
    const viewerTok = (await viewerTokRes.json()) as TeamTokenSummary & {
      token: string;
    };
    expect(viewerTok.token.startsWith("art_team_")).toBe(true);
    expect(viewerTok.role).toBe("viewer");

    // Personal /api/tokens listing does NOT include team bot tokens
    const personalTokensRes = await h.req("/api/tokens", {
      user: h.users.alice,
    });
    expect(personalTokensRes.status).toBe(200);
    const personalTokens = (await personalTokensRes.json()) as {
      tokens: unknown[];
    };
    expect(personalTokens.tokens).toHaveLength(0);

    // Team tokens listing returns both tokens
    const teamTokensRes = await h.req(`/api/teams/${team.slug}/tokens`, {
      user: h.users.alice,
    });
    expect(teamTokensRes.status).toBe(200);
    const teamTokens = (await teamTokensRes.json()) as {
      tokens: TeamTokenSummary[];
    };
    expect(teamTokens.tokens).toHaveLength(2);

    // 3. Editor bot token publishes & updates team docs (source="ci", bot_token_id recorded)
    const ciPushRes = await h.req("/api/artifacts", {
      method: "POST",
      bearerToken: editorTok.token,
      body: {
        title: "CI Release Notes",
        type: "markdown",
        folderPath: "ci/releases",
        content: "# Release v1.0",
        message: "Automated CI publish",
      },
    });
    expect(ciPushRes.status).toBe(201);
    const ciDoc = (await ciPushRes.json()) as ArtifactSummary;
    expect(ciDoc.teamId).toBe(team.id);
    expect(ciDoc.visibility).toBe("team");
    expect(ciDoc.lastEditSource).toBe("ci");
    expect(ciDoc.canEdit).toBe(true);
    expect(ciDoc.canAdmin).toBe(false);

    // Verify bot_token_id was recorded in artifact_revisions
    const revRow = h.sqlite
      .prepare(
        `SELECT bot_token_id, source FROM artifact_revisions WHERE artifact_id = ? AND version = 1`
      )
      .get(ciDoc.id) as { bot_token_id: string | null; source: string };
    expect(revRow.bot_token_id).toBe(editorTok.id);
    expect(revRow.source).toBe("ci");

    // Editor bot token can update the team doc (v2)
    const ciUpdateRes = await h.req(`/api/artifacts/${ciDoc.id}`, {
      method: "PUT",
      bearerToken: editorTok.token,
      body: {
        content: "# Release v1.1",
        expectedVersion: 1,
        message: "CI bump",
      },
    });
    expect(ciUpdateRes.status).toBe(200);
    const ciDocV2 = (await ciUpdateRes.json()) as ArtifactSummary;
    expect(ciDocV2.version).toBe(2);
    expect(ciDocV2.lastEditSource).toBe("ci");

    // Editor bot token CANNOT delete artifacts (admin-only), CANNOT create private drafts
    const botDeleteDoc = await h.req(`/api/artifacts/${ciDoc.id}`, {
      method: "DELETE",
      bearerToken: editorTok.token,
    });
    expect(botDeleteDoc.status).toBe(403);

    const botPrivateDraft = await h.req("/api/artifacts", {
      method: "POST",
      bearerToken: editorTok.token,
      body: {
        title: "No Private",
        type: "markdown",
        visibility: "private",
        content: "# Nope",
      },
    });
    expect(botPrivateDraft.status).toBe(400);

    // 4. Strict single-team confinement
    // GET /api/teams returns ONLY Acme with the bot's role
    const botTeamsRes = await h.req("/api/teams", {
      bearerToken: editorTok.token,
    });
    expect(botTeamsRes.status).toBe(200);
    const botTeams = (await botTeamsRes.json()) as { teams: TeamSummary[] };
    expect(botTeams.teams).toHaveLength(1);
    expect(botTeams.teams[0].id).toBe(team.id);
    expect(botTeams.teams[0].role).toBe("editor");

    // GET /api/artifacts (no ?team) auto-scopes to Acme and excludes Alice's private draft
    const botListRes = await h.req("/api/artifacts", {
      bearerToken: editorTok.token,
    });
    expect(botListRes.status).toBe(200);
    const botList = (await botListRes.json()) as { artifacts: ArtifactSummary[] };
    expect(botList.artifacts.map((a) => a.id)).toEqual([ciDoc.id]);

    // Blocked on Personal doc, Beta doc, Alice's private draft, other team query, /api/tokens, team admin endpoints
    expect(
      (
        await h.req(`/api/artifacts/${personalDoc.id}`, {
          bearerToken: editorTok.token,
        })
      ).status
    ).toBe(403);
    expect(
      (
        await h.req(`/api/artifacts/${betaDoc.id}`, {
          bearerToken: editorTok.token,
        })
      ).status
    ).toBe(403);
    expect(
      (
        await h.req(`/api/artifacts/${privateDraft.id}`, {
          bearerToken: editorTok.token,
        })
      ).status
    ).toBe(403);
    expect(
      (
        await h.req(`/api/artifacts?team=${betaTeam.slug}`, {
          bearerToken: editorTok.token,
        })
      ).status
    ).toBe(403);
    expect(
      (await h.req("/api/tokens", { bearerToken: editorTok.token })).status
    ).toBe(403);
    expect(
      (
        await h.req("/api/teams", {
          method: "POST",
          bearerToken: editorTok.token,
          body: { name: "Rogue" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await h.req(`/api/teams/${team.slug}`, {
          method: "PATCH",
          bearerToken: editorTok.token,
          body: { name: "Hijacked" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await h.req(`/api/artifacts/${personalDoc.id}/move-to-team`, {
          method: "POST",
          bearerToken: editorTok.token,
          body: { teamId: team.id },
        })
      ).status
    ).toBe(403);

    // 5. Viewer bot token can read & comment on Acme docs, but cannot create/edit docs or folders
    const viewerRead = await h.req(`/api/artifacts/${ciDoc.id}`, {
      bearerToken: viewerTok.token,
    });
    expect(viewerRead.status).toBe(200);
    const viewerDetail = (await viewerRead.json()) as ArtifactDetail;
    expect(viewerDetail.canComment).toBe(true);
    expect(viewerDetail.canEdit).toBe(false);

    const viewerComment = await h.req(`/api/artifacts/${ciDoc.id}/comments`, {
      method: "POST",
      bearerToken: viewerTok.token,
      body: { body: "CI lint check passed" },
    });
    expect(viewerComment.status).toBe(201);

    const viewerPush = await h.req("/api/artifacts", {
      method: "POST",
      bearerToken: viewerTok.token,
      body: { title: "Blocked", type: "markdown", content: "# No" },
    });
    expect(viewerPush.status).toBe(403);

    const viewerFolderCreate = await h.req("/api/folders", {
      method: "POST",
      bearerToken: viewerTok.token,
      body: { name: "Blocked Folder" },
    });
    expect(viewerFolderCreate.status).toBe(403);

    // 6. Revoking the editor bot token immediately invalidates it
    const revokeRes = await h.req(
      `/api/teams/${team.slug}/tokens/${editorTok.id}`,
      {
        method: "DELETE",
        user: h.users.alice,
      }
    );
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await h.req("/api/artifacts", {
      bearerToken: editorTok.token,
    });
    expect(afterRevoke.status).toBe(401);
  });
});

describe("Multi-Email GitHub Auth & Team Invites", () => {
  function mockGitHubEmailsFetch(
    emails: Array<{ email: string; primary: boolean; verified: boolean }>
  ): typeof fetch {
    return (async () =>
      new Response(JSON.stringify(emails), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
  }

  it("matches pending invites via verified secondary GitHub email and rejects unverified emails", async () => {
    const h = createHarness();

    const createTeam = await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Platform", slug: "platform" },
    });
    expect(createTeam.status).toBe(201);

    // Admin invites Bob's secondary Gmail and an unverified spoofed address
    const gmailInviteRes = await h.req("/api/teams/platform/invites", {
      method: "POST",
      user: h.users.alice,
      body: { role: "editor", email: "Bob.Personal@Gmail.com" },
    });
    expect(gmailInviteRes.status).toBe(201);
    const gmailInvite = (await gmailInviteRes.json()) as TeamInviteSummary & {
      code: string;
      inviteUrl: string;
    };
    expect(gmailInvite.email).toBe("bob.personal@gmail.com");
    expect(gmailInvite.maxUses).toBe(1);
    expect(gmailInvite.expiresAt).toBeTypeOf("number");

    const spoofInviteRes = await h.req("/api/teams/platform/invites", {
      method: "POST",
      user: h.users.alice,
      body: { role: "admin", email: "ceo@acme.dev" },
    });
    expect(spoofInviteRes.status).toBe(201);
    const spoofInvite = (await spoofInviteRes.json()) as { id: string };

    // Sync Bob's GitHub emails: primary (bob@acme.dev), verified secondary (bob.personal@gmail.com),
    // and unverified spoofed email (ceo@acme.dev)
    await syncGitHubUserEmails(h.env.DB, h.users.bob.id, "gho_test_token", {
      primaryEmail: h.users.bob.email,
      fetchImpl: mockGitHubEmailsFetch([
        { email: "bob@acme.dev", primary: true, verified: true },
        { email: "Bob.Personal@gmail.com", primary: false, verified: true },
        { email: "ceo@acme.dev", primary: false, verified: false },
      ]),
    });

    // Pending invite lookup matches ONLY the verified secondary email, NOT the unverified one
    const pendingRes = await h.req("/api/invites/pending", {
      user: h.users.bob,
    });
    expect(pendingRes.status).toBe(200);
    const pendingBody = (await pendingRes.json()) as {
      invites: PendingTeamInvite[];
      checkedEmails: string[];
    };
    expect(pendingBody.invites).toHaveLength(1);
    expect(pendingBody.invites[0].id).toBe(gmailInvite.id);
    expect(pendingBody.invites[0].teamSlug).toBe("platform");
    expect(pendingBody.checkedEmails).toContain("bob@acme.dev");
    expect(pendingBody.checkedEmails).toContain("bob.personal@gmail.com");
    expect(pendingBody.checkedEmails).not.toContain("ceo@acme.dev");

    // Attempting to accept the unverified-email invite by ID is strictly rejected (403)
    const spoofAccept = await h.req(
      `/api/invites/pending/${spoofInvite.id}/accept`,
      {
        method: "POST",
        user: h.users.bob,
      }
    );
    expect(spoofAccept.status).toBe(403);

    // Accepting the verified secondary-email invite succeeds
    const acceptRes = await h.req(
      `/api/invites/pending/${gmailInvite.id}/accept`,
      {
        method: "POST",
        user: h.users.bob,
      }
    );
    expect(acceptRes.status).toBe(200);
    const accepted = (await acceptRes.json()) as {
      team: TeamSummary;
      alreadyMember: boolean;
    };
    expect(accepted.alreadyMember).toBe(false);
    expect(accepted.team.slug).toBe("platform");
    expect(accepted.team.role).toBe("editor");

    // Once accepted, pending list is empty
    const pendingAfter = await h.req("/api/invites/pending", {
      user: h.users.bob,
    });
    const pendingAfterBody = (await pendingAfter.json()) as {
      invites: PendingTeamInvite[];
    };
    expect(pendingAfterBody.invites).toHaveLength(0);
  });

  it("stops matching a removed GitHub email after re-login sync", async () => {
    const h = createHarness();

    await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Design", slug: "design" },
    });

    const invRes = await h.req("/api/teams/design/invites", {
      method: "POST",
      user: h.users.alice,
      body: { role: "viewer", email: "carol.old@gmail.com" },
    });
    expect(invRes.status).toBe(201);
    const inv = (await invRes.json()) as { id: string };

    // First sign-in: carol.old@gmail.com is verified on GitHub
    await syncGitHubUserEmails(h.env.DB, h.users.carol.id, "gho_carol_1", {
      primaryEmail: h.users.carol.email,
      fetchImpl: mockGitHubEmailsFetch([
        { email: "carol@acme.dev", primary: true, verified: true },
        { email: "carol.old@gmail.com", primary: false, verified: true },
      ]),
    });

    const beforeRemove = await h.req("/api/invites/pending", {
      user: h.users.carol,
    });
    const beforeBody = (await beforeRemove.json()) as {
      invites: PendingTeamInvite[];
    };
    expect(beforeBody.invites.map((i) => i.id)).toContain(inv.id);

    // Re-login after Carol removes carol.old@gmail.com from GitHub
    await syncGitHubUserEmails(h.env.DB, h.users.carol.id, "gho_carol_2", {
      primaryEmail: h.users.carol.email,
      fetchImpl: mockGitHubEmailsFetch([
        { email: "carol@acme.dev", primary: true, verified: true },
      ]),
    });

    const afterRemove = await h.req("/api/invites/pending", {
      user: h.users.carol,
    });
    const afterBody = (await afterRemove.json()) as {
      invites: PendingTeamInvite[];
      checkedEmails: string[];
    };
    expect(afterBody.invites).toHaveLength(0);
    expect(afterBody.checkedEmails).toEqual(["carol@acme.dev"]);

    // Direct accept by ID now fails with 403
    const acceptRemoved = await h.req(
      `/api/invites/pending/${inv.id}/accept`,
      {
        method: "POST",
        user: h.users.carol,
      }
    );
    expect(acceptRemoved.status).toBe(403);
  });

  it("allows a single-use tokenized email invite to be accepted by a different account and prevents reuse", async () => {
    const h = createHarness();

    await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Infra", slug: "infra" },
    });

    // Admin invites alex@company.com, but Dave signs in with dave@external.dev
    const invRes = await h.req("/api/teams/infra/invites", {
      method: "POST",
      user: h.users.alice,
      body: { role: "editor", email: "alex@company.com" },
    });
    expect(invRes.status).toBe(201);
    const inv = (await invRes.json()) as TeamInviteSummary & {
      code: string;
      inviteUrl: string;
    };

    // Preview shows emailMatches: false so UI can display mismatch transparency banner
    const previewRes = await h.req(`/api/invites/${inv.code}`, {
      user: h.users.dave,
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as TeamInvitePreview;
    expect(preview.email).toBe("alex@company.com");
    expect(preview.emailMatches).toBe(false);
    expect(preview.checkedEmails).toContain("dave@external.dev");

    // Dave accepts using the high-entropy single-use token
    const acceptDave = await h.req(`/api/invites/${inv.code}/accept`, {
      method: "POST",
      user: h.users.dave,
    });
    expect(acceptDave.status).toBe(200);
    const joined = (await acceptDave.json()) as {
      team: TeamSummary;
      alreadyMember: boolean;
    };
    expect(joined.alreadyMember).toBe(false);
    expect(joined.team.slug).toBe("infra");
    expect(joined.team.role).toBe("editor");

    // Audit columns recorded
    const row = h.sqlite
      .prepare(
        `SELECT use_count, accepted_by_user_id, accepted_at FROM team_invites WHERE id = ?`
      )
      .get(inv.id) as {
      use_count: number;
      accepted_by_user_id: string | null;
      accepted_at: number | null;
    };
    expect(row.use_count).toBe(1);
    expect(row.accepted_by_user_id).toBe(h.users.dave.id);
    expect(row.accepted_at).toBeTypeOf("number");

    // Token cannot be reused by another user (Carol)
    const reuseCarol = await h.req(`/api/invites/${inv.code}/accept`, {
      method: "POST",
      user: h.users.carol,
    });
    expect(reuseCarol.status).toBe(400);
  });

  it("regenerates a pending invite link and invalidates the previous code", async () => {
    const h = createHarness();

    await h.req("/api/teams", {
      method: "POST",
      user: h.users.alice,
      body: { name: "Growth", slug: "growth" },
    });

    const invRes = await h.req("/api/teams/growth/invites", {
      method: "POST",
      user: h.users.alice,
      body: { role: "viewer", email: "newbie@growth.dev" },
    });
    expect(invRes.status).toBe(201);
    const inv = (await invRes.json()) as { id: string; code: string };

    const regenRes = await h.req(
      `/api/teams/growth/invites/${inv.id}/regenerate`,
      {
        method: "POST",
        user: h.users.alice,
      }
    );
    expect(regenRes.status).toBe(200);
    const regenerated = (await regenRes.json()) as {
      code: string;
      inviteUrl: string;
    };
    expect(regenerated.code).not.toBe(inv.code);
    expect(regenerated.inviteUrl).toBe(
      `https://pushdoc.dev/invite/${regenerated.code}`
    );

    // Old code is now invalid
    const oldPreview = await h.req(`/api/invites/${inv.code}`);
    expect(oldPreview.status).toBe(404);

    // New code works
    const newPreview = await h.req(`/api/invites/${regenerated.code}`);
    expect(newPreview.status).toBe(200);
  });
});

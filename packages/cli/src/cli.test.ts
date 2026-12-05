import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  ApiError,
  BOOLEAN_FLAGS,
  CLI_AGENT_ENV_KEYS,
  detectEnvAgent,
  extractArtifactId,
  formatVersionConflictMessage,
  isVersionConflictError,
  parseFlags,
  parseOptionalStringFlag,
  parsePositiveInt,
  resolveCliAgent,
  runCli,
} from "./cli.js";

interface RecordedRequest {
  method: string;
  url: string;
  pathname: string;
  searchParams: URLSearchParams;
  authorization?: string;
  agentHeader?: string;
  body: unknown;
}

type RouteHandler = (req: RecordedRequest) => {
  status: number;
  body?: unknown;
  rawText?: string;
  contentType?: string;
};

let server: Server;
let baseUrl: string;
let tmpDir: string;
let sampleMdPath: string;
let configDir: string;
let recordedRequests: RecordedRequest[] = [];
let currentHandler: RouteHandler = () => ({ status: 200, body: {} });

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "PUSHDOC_URL",
  "PUSHDOC_TOKEN",
  "PUSHDOC_USER",
  "PUSHDOC_BIN_DIR",
  "ARTIFACTS_URL",
  "ARTIFACTS_TOKEN",
  "XDG_CONFIG_HOME",
  ...CLI_AGENT_ENV_KEYS,
] as const;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function invokeCli(argv: string[]) {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutLines.push(args.map((a) => String(a)).join(" "));
    });
  const errSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: unknown[]) => {
      stderrLines.push(args.map((a) => String(a)).join(" "));
    });
  try {
    const exitCode = await runCli(argv);
    return {
      exitCode,
      stdout: stdoutLines.join("\n"),
      stderr: stderrLines.join("\n"),
    };
  } finally {
    logSpy.mockRestore();
    errSpy.mockRestore();
  }
}

beforeAll(async () => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }

  tmpDir = await mkdtemp(join(tmpdir(), "pushdoc-cli-test-"));
  configDir = join(tmpDir, "xdg");
  sampleMdPath = join(tmpDir, "spec.md");
  await writeFile(sampleMdPath, "# Architecture Spec\n\nInitial content.\n", "utf8");

  server = createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    const body = await readBody(req);
    const rawAgentHeader = req.headers["x-pushdoc-agent"];
    const recorded: RecordedRequest = {
      method: req.method || "GET",
      url: req.url || "/",
      pathname: urlObj.pathname,
      searchParams: urlObj.searchParams,
      authorization: req.headers.authorization,
      agentHeader:
        typeof rawAgentHeader === "string" ? rawAgentHeader : undefined,
      body,
    };
    recordedRequests.push(recorded);

    const outcome = currentHandler(recorded);
    if (outcome.rawText !== undefined) {
      res.writeHead(outcome.status, {
        "Content-Type": outcome.contentType ?? "text/plain; charset=utf-8",
      });
      res.end(outcome.rawText);
    } else {
      res.writeHead(outcome.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(outcome.body ?? {}));
    }
  });

  await new Promise<void>((resolveReady) => {
    server.listen(0, "127.0.0.1", () => resolveReady());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind local mock server");
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

beforeEach(() => {
  recordedRequests = [];
  currentHandler = () => ({ status: 200, body: {} });
  process.env.PUSHDOC_URL = baseUrl;
  process.env.PUSHDOC_TOKEN = "tok_test_123";
  delete process.env.PUSHDOC_USER;
  delete process.env.ARTIFACTS_URL;
  delete process.env.ARTIFACTS_TOKEN;
  for (const key of CLI_AGENT_ENV_KEYS) {
    delete process.env[key];
  }
  process.env.XDG_CONFIG_HOME = configDir;
});

afterAll(async () => {
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  await rm(tmpDir, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

describe("CLI unit helpers", () => {
  it("does not execute main or set exitCode on import", () => {
    expect(process.exitCode).toBeUndefined();
    expect(BOOLEAN_FLAGS.has("open")).toBe(true);
    expect(BOOLEAN_FLAGS.has("resolved")).toBe(true);
    expect(BOOLEAN_FLAGS.has("all")).toBe(true);
    expect(BOOLEAN_FLAGS.has("resolve")).toBe(true);
  });

  it("parses boolean flags without consuming following positionals and handles --flag=value", () => {
    const r1 = parseFlags(["--open", "art123"]);
    expect(r1.flags.open).toBe(true);
    expect(r1.positionals).toEqual(["art123"]);

    const r2 = parseFlags(["--resolve", "art1", "cmt1", "Fixed"]);
    expect(r2.flags.resolve).toBe(true);
    expect(r2.positionals).toEqual(["art1", "cmt1", "Fixed"]);

    const r3 = parseFlags(["--expected-version=3", "--message=hi there", "--open=false", "--json=1"]);
    expect(r3.flags["expected-version"]).toBe("3");
    expect(r3.flags.message).toBe("hi there");
    expect(r3.flags.open).toBe(false);
    expect(r3.flags.json).toBe(true);

    expect(() => parseFlags(["--open=bogus"])).toThrow(/boolean flag/);

    // Negative numbers remain flag values rather than leaking into positionals
    const r4 = parseFlags(["--expected-version", "-1", "spec.md"]);
    expect(r4.flags["expected-version"]).toBe("-1");
    expect(r4.positionals).toEqual(["spec.md"]);

    // `--` stops flag parsing so bodies starting with `--` work as positionals
    const r5 = parseFlags(["art1", "--", "--not-a-flag"]);
    expect(r5.positionals).toEqual(["art1", "--not-a-flag"]);
    expect(r5.flags).toEqual({});
  });

  it("validates positive integers strictly", () => {
    expect(parsePositiveInt("1", "--expected-version")).toBe(1);
    expect(parsePositiveInt("42", "--expected-version")).toBe(42);
    expect(parsePositiveInt(" 7 ", "<version>")).toBe(7);

    for (const bad of [
      "0",
      "-1",
      "1.5",
      "01",
      "abc",
      "",
      "   ",
      "1e3",
      "99999999999999999999",
      true,
      undefined,
    ]) {
      expect(() => parsePositiveInt(bad, "--expected-version")).toThrow(
        /positive integer/
      );
    }
  });

  it("validates optional string flags strictly", () => {
    expect(parseOptionalStringFlag(undefined, "--message", 500)).toBeUndefined();
    expect(parseOptionalStringFlag("  hello  ", "--message", 500)).toBe("hello");
    expect(() => parseOptionalStringFlag(true, "--message", 500)).toThrow(
      /requires a value/
    );
    expect(() => parseOptionalStringFlag("   ", "--message", 500)).toThrow(
      /cannot be empty/
    );
    expect(() => parseOptionalStringFlag("abcdef", "--message", 5)).toThrow(
      /cannot exceed 5/
    );
  });

  it("formats 409 VERSION_CONFLICT errors cleanly", () => {
    const err = new ApiError(
      409,
      "Version conflict: expected v2, but current version is v3",
      "VERSION_CONFLICT",
      {
        error: "Version conflict: expected v2, but current version is v3",
        code: "VERSION_CONFLICT",
        currentVersion: 3,
        latestTitle: "Spec",
        latestContent: "# Latest",
        latestUpdatedAt: Date.now() - 30_000,
        latestSource: "web",
      }
    );
    expect(isVersionConflictError(err)).toBe(true);
    const formatted = formatVersionConflictMessage(err, "art123");
    expect(formatted).toContain("Version conflict");
    expect(formatted).toContain("current: v3");
    expect(formatted).toContain("source: web");
    expect(formatted).toContain("pushdoc history art123");
    expect(formatted).toContain("--expected-version 3");
  });
});

describe("CLI integration commands", () => {
  it("supports push create with --message and update with --expected-version & --message", async () => {
    currentHandler = (req) => ({
      status: req.method === "POST" ? 201 : 200,
      body: {
        id: "art123456789",
        userId: "user_1",
        title: "Spec",
        type: "markdown",
        visibility: "public",
        folderId: null,
        folderPath: null,
        sizeBytes: 36,
        version: req.method === "POST" ? 1 : 3,
        lastEditSource: "cli",
        openCommentCount: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        url: "https://pushdoc.dev/a/art123456789",
        isOwner: true,
        authorName: "Dev",
      },
    });

    const createRes = await invokeCli([
      "push",
      sampleMdPath,
      "--title",
      "Spec",
      "--message",
      "Initial draft",
      "--json",
    ]);
    expect(createRes.exitCode).toBe(0);
    expect(recordedRequests).toHaveLength(1);
    expect(recordedRequests[0].method).toBe("POST");
    expect(recordedRequests[0].pathname).toBe("/api/artifacts");
    expect(recordedRequests[0].authorization).toBe("Bearer tok_test_123");
    expect(recordedRequests[0].body).toMatchObject({
      title: "Spec",
      type: "markdown",
      visibility: "public",
      message: "Initial draft",
    });
    expect(JSON.parse(createRes.stdout).version).toBe(1);

    const updateRes = await invokeCli([
      "push",
      sampleMdPath,
      "--id",
      "art123456789",
      "--expected-version",
      "2",
      "--message",
      "Refine API",
    ]);
    expect(updateRes.exitCode).toBe(0);
    expect(updateRes.stdout.trim()).toBe("https://pushdoc.dev/a/art123456789");
    expect(recordedRequests).toHaveLength(2);
    expect(recordedRequests[1].method).toBe("PUT");
    expect(recordedRequests[1].pathname).toBe("/api/artifacts/art123456789");
    expect(recordedRequests[1].body).toMatchObject({
      expectedVersion: 2,
      message: "Refine API",
      type: "markdown",
    });
  });

  it("rejects invalid push flags locally with zero HTTP requests", async () => {
    const cases: string[][] = [
      ["push", sampleMdPath, "--expected-version", "2"],
      ["push", sampleMdPath, "--id", "art1", "--expected-version", "0"],
      ["push", sampleMdPath, "--id", "art1", "--expected-version", "-1"],
      ["push", sampleMdPath, "--id", "art1", "--expected-version", "1.5"],
      ["push", sampleMdPath, "--id", "art1", "--expected-version", "abc"],
      ["push", sampleMdPath, "--id", "art1", "--expected-version"],
      ["push", sampleMdPath, "--message", ""],
      ["push", sampleMdPath, "--message"],
    ];

    for (const argv of cases) {
      const res = await invokeCli(argv);
      expect(res.exitCode, `Expected failure for ${argv.join(" ")}`).toBe(1);
      expect(res.stdout).toBe("");
      expect(res.stderr).toContain("Error:");
    }
    expect(recordedRequests).toHaveLength(0);
  });

  it("handles 409 VERSION_CONFLICT crisply in both human and --json modes", async () => {
    const conflictPayload = {
      error: "Version conflict: expected v2, but current version is v5",
      code: "VERSION_CONFLICT",
      currentVersion: 5,
      latestTitle: "Architecture Spec",
      latestContent: "# Remote v5 content",
      latestUpdatedAt: Date.now() - 60_000,
      latestSource: "web",
    };
    currentHandler = () => ({ status: 409, body: conflictPayload });

    // Human mode
    const humanRes = await invokeCli([
      "push",
      sampleMdPath,
      "--id",
      "art123",
      "--expected-version",
      "2",
    ]);
    expect(humanRes.exitCode).toBe(1);
    expect(humanRes.stdout).toBe("");
    expect(humanRes.stderr).toContain("Version conflict");
    expect(humanRes.stderr).toContain("v5");
    expect(humanRes.stderr).toContain("web");
    expect(humanRes.stderr).toContain("pushdoc history art123");
    expect(humanRes.stderr).toContain("--expected-version 5");

    // JSON mode: clean stdout, structured JSON on stderr
    const jsonRes = await invokeCli([
      "push",
      sampleMdPath,
      "--id",
      "art123",
      "--expected-version",
      "2",
      "--json",
    ]);
    expect(jsonRes.exitCode).toBe(1);
    expect(jsonRes.stdout).toBe("");
    const parsedErr = JSON.parse(jsonRes.stderr) as Record<string, unknown>;
    expect(parsedErr).toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      currentVersion: 5,
      latestSource: "web",
      latestTitle: "Architecture Spec",
      latestContent: "# Remote v5 content",
    });
  });

  it("runs history command in text and --json modes", async () => {
    const now = Date.now();
    currentHandler = () => ({
      status: 200,
      body: {
        currentVersion: 2,
        revisions: [
          {
            id: "rev_2",
            artifactId: "art123",
            version: 2,
            title: "Spec v2",
            sizeBytes: 512,
            authorId: "user_1",
            authorName: "Dev",
            source: "cli",
            message: "Tighten SLA",
            createdAt: now - 5_000,
          },
          {
            id: "rev_1",
            artifactId: "art123",
            version: 1,
            title: "Spec v1",
            sizeBytes: 256,
            authorId: "user_1",
            authorName: "Dev",
            source: "web",
            message: null,
            createdAt: now - 120_000,
          },
        ],
      },
    });

    const textRes = await invokeCli(["history", "art123"]);
    expect(textRes.exitCode).toBe(0);
    expect(recordedRequests[0].method).toBe("GET");
    expect(recordedRequests[0].pathname).toBe("/api/artifacts/art123/revisions");
    expect(recordedRequests[0].authorization).toBe("Bearer tok_test_123");
    expect(textRes.stdout).toContain("v2");
    expect(textRes.stdout).toContain("[CLI]");
    expect(textRes.stdout).toContain("Tighten SLA");
    expect(textRes.stdout).toContain("(current)");
    expect(textRes.stdout).toContain("v1");
    expect(textRes.stdout).toContain("[WEB]");

    const jsonRes = await invokeCli(["history", "art123", "--json"]);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout);
    expect(parsed.currentVersion).toBe(2);
    expect(parsed.revisions).toHaveLength(2);

    const missingId = await invokeCli(["history"]);
    expect(missingId.exitCode).toBe(1);
    expect(recordedRequests).toHaveLength(2);
  });

  it("runs restore command with and without --message and validates version", async () => {
    currentHandler = () => ({
      status: 200,
      body: {
        id: "art123",
        userId: "user_1",
        title: "Spec",
        type: "markdown",
        visibility: "public",
        folderId: null,
        folderPath: null,
        sizeBytes: 256,
        version: 4,
        lastEditSource: "cli",
        openCommentCount: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        url: "https://pushdoc.dev/a/art123",
        rawUrl: "https://view.pushdoc.dev/raw/art123",
        isOwner: true,
        authorName: "Dev",
      },
    });

    const plainRes = await invokeCli(["restore", "art123", "2"]);
    expect(plainRes.exitCode).toBe(0);
    expect(recordedRequests[0].method).toBe("POST");
    expect(recordedRequests[0].pathname).toBe("/api/artifacts/art123/revisions/2/restore");
    expect(recordedRequests[0].body).toBeUndefined();
    expect(plainRes.stdout).toContain("Restored art123 from v2 as v4");
    expect(plainRes.stdout).toContain("https://pushdoc.dev/a/art123");

    const msgRes = await invokeCli([
      "restore",
      "art123",
      "2",
      "--message",
      "Rollback bad edit",
      "--json",
    ]);
    expect(msgRes.exitCode).toBe(0);
    expect(recordedRequests[1].body).toEqual({ message: "Rollback bad edit" });
    expect(JSON.parse(msgRes.stdout).version).toBe(4);

    for (const badVer of ["0", "-2", "1.5", "abc", "v2"]) {
      const bad = await invokeCli(["restore", "art123", badVer]);
      expect(bad.exitCode).toBe(1);
    }
    expect(recordedRequests).toHaveLength(2);
  });

  it("runs comments command with filter flags, flag ordering, and mutual exclusion checks", async () => {
    const now = Date.now();
    currentHandler = () => ({
      status: 200,
      body: {
        openCount: 1,
        resolvedCount: 1,
        comments: [
          {
            id: "cmt_1",
            artifactId: "art123",
            parentId: null,
            revisionVersion: 2,
            authorId: "user_1",
            authorName: "Dev",
            source: "web",
            anchorHeading: "Auth",
            anchorQuote: "rate limit",
            body: "Please clarify burst limit.",
            status: "open",
            resolvedBy: null,
            resolvedAt: null,
            createdAt: now - 10_000,
            updatedAt: now - 10_000,
            replies: [
              {
                id: "cmt_2",
                artifactId: "art123",
                parentId: "cmt_1",
                revisionVersion: 2,
                authorId: "user_1",
                authorName: "Dev",
                source: "mcp",
                anchorHeading: null,
                anchorQuote: null,
                body: "Checking with infra.",
                status: "open",
                resolvedBy: null,
                resolvedAt: null,
                createdAt: now - 5_000,
                updatedAt: now - 5_000,
              },
            ],
          },
        ],
      },
    });

    const defRes = await invokeCli(["comments", "art123"]);
    expect(defRes.exitCode).toBe(0);
    expect(recordedRequests[0].pathname).toBe("/api/artifacts/art123/comments");
    expect(recordedRequests[0].searchParams.get("status")).toBe("all");
    expect(defRes.stdout).toContain("Comments (1 open, 1 resolved):");
    expect(defRes.stdout).toContain("#Auth");
    expect(defRes.stdout).toContain('"rate limit"');
    expect(defRes.stdout).toContain("↳ cmt_2");

    // Flag before <id>
    const openRes = await invokeCli(["comments", "--open", "art123", "--json"]);
    expect(openRes.exitCode).toBe(0);
    expect(recordedRequests[1].searchParams.get("status")).toBe("open");
    expect(JSON.parse(openRes.stdout).openCount).toBe(1);

    const resolvedRes = await invokeCli(["comments", "art123", "--resolved"]);
    expect(resolvedRes.exitCode).toBe(0);
    expect(recordedRequests[2].searchParams.get("status")).toBe("resolved");

    const allRes = await invokeCli(["comments", "art123", "--all"]);
    expect(allRes.exitCode).toBe(0);
    expect(recordedRequests[3].searchParams.get("status")).toBe("all");

    // Mutually exclusive flags rejected with 0 requests
    for (const bad of [
      ["comments", "art123", "--open", "--resolved"],
      ["comments", "art123", "--open", "--all"],
      ["comments", "art123", "--resolved", "--all"],
    ]) {
      const r = await invokeCli(bad);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain("Cannot combine");
    }
    expect(recordedRequests).toHaveLength(4);
  });

  it("runs comment add, reply (with & without --resolve), resolve, and reopen", async () => {
    const now = Date.now();
    currentHandler = (req) => {
      if (req.method === "POST") {
        const body = req.body as Record<string, unknown>;
        return {
          status: 201,
          body: {
            id: body.parentId ? "cmt_reply_1" : "cmt_new_1",
            artifactId: "art123",
            parentId: (body.parentId as string) ?? null,
            revisionVersion: 3,
            authorId: "user_1",
            authorName: "Dev",
            source: "cli",
            anchorHeading: (body.anchorHeading as string) ?? null,
            anchorQuote: (body.anchorQuote as string) ?? null,
            body: body.body,
            status: "open",
            resolvedBy: null,
            resolvedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        };
      }
      const body = req.body as { status: "open" | "resolved" };
      return {
        status: 200,
        body: {
          id: "cmt1",
          artifactId: "art123",
          parentId: null,
          revisionVersion: 3,
          authorId: "user_1",
          authorName: "Dev",
          source: "cli",
          anchorHeading: null,
          anchorQuote: null,
          body: "Original comment",
          status: body.status,
          resolvedBy: body.status === "resolved" ? "user_1" : null,
          resolvedAt: body.status === "resolved" ? now : null,
          createdAt: now - 1000,
          updatedAt: now,
        },
      };
    };

    // 1. comment add
    const addRes = await invokeCli([
      "comment",
      "add",
      "art123",
      "Please clarify",
      "--quote",
      "rate limit",
      "--heading",
      "Auth",
      "--json",
    ]);
    expect(addRes.exitCode).toBe(0);
    expect(recordedRequests[0].method).toBe("POST");
    expect(recordedRequests[0].pathname).toBe("/api/artifacts/art123/comments");
    expect(recordedRequests[0].body).toEqual({
      body: "Please clarify",
      anchorQuote: "rate limit",
      anchorHeading: "Auth",
    });
    expect(JSON.parse(addRes.stdout).id).toBe("cmt_new_1");

    // Empty body or bare flags rejected with 0 extra requests
    expect((await invokeCli(["comment", "add", "art123", ""])).exitCode).toBe(1);
    expect(
      (await invokeCli(["comment", "add", "art123", "ok", "--quote"])).exitCode
    ).toBe(1);
    expect(
      (await invokeCli(["comment", "add", "art123", "ok", "--heading"])).exitCode
    ).toBe(1);
    expect(recordedRequests).toHaveLength(1);

    // 2. comment reply without --resolve
    const replyOnly = await invokeCli([
      "comment",
      "reply",
      "art123",
      "cmt1",
      "Done",
      "--json",
    ]);
    expect(replyOnly.exitCode).toBe(0);
    expect(recordedRequests).toHaveLength(2);
    expect(recordedRequests[1].method).toBe("POST");
    expect(recordedRequests[1].body).toEqual({ body: "Done", parentId: "cmt1" });
    expect(JSON.parse(replyOnly.stdout).id).toBe("cmt_reply_1");

    // 3. comment reply WITH --resolve (2-step POST then PATCH)
    const replyResolveJson = await invokeCli([
      "comment",
      "reply",
      "--resolve",
      "art123",
      "cmt1",
      "Fixed",
      "--json",
    ]);
    expect(replyResolveJson.exitCode).toBe(0);
    expect(recordedRequests).toHaveLength(4);
    expect(recordedRequests[2].method).toBe("POST");
    expect(recordedRequests[2].pathname).toBe("/api/artifacts/art123/comments");
    expect(recordedRequests[2].body).toEqual({ body: "Fixed", parentId: "cmt1" });
    expect(recordedRequests[3].method).toBe("PATCH");
    expect(recordedRequests[3].pathname).toBe("/api/artifacts/art123/comments/cmt1");
    expect(recordedRequests[3].body).toEqual({ status: "resolved" });
    const parsedRR = JSON.parse(replyResolveJson.stdout);
    expect(parsedRR.reply.id).toBe("cmt_reply_1");
    expect(parsedRR.comment.status).toBe("resolved");

    const replyResolveText = await invokeCli([
      "comment",
      "reply",
      "art123",
      "cmt1",
      "Fixed text",
      "--resolve",
    ]);
    expect(replyResolveText.exitCode).toBe(0);
    expect(replyResolveText.stdout).toContain("and resolved thread");

    // 4. comment resolve & reopen
    const resCmd = await invokeCli(["comment", "resolve", "art123", "cmt1"]);
    expect(resCmd.exitCode).toBe(0);
    expect(resCmd.stdout).toContain("Resolved comment cmt1");
    expect(recordedRequests[recordedRequests.length - 1].method).toBe("PATCH");
    expect(recordedRequests[recordedRequests.length - 1].body).toEqual({
      status: "resolved",
    });

    const reopenCmd = await invokeCli([
      "comment",
      "reopen",
      "art123",
      "cmt1",
      "--json",
    ]);
    expect(reopenCmd.exitCode).toBe(0);
    expect(JSON.parse(reopenCmd.stdout).status).toBe("open");
    expect(recordedRequests[recordedRequests.length - 1].body).toEqual({
      status: "open",
    });

    // 5. Unknown subcommand / missing args fail with 0 extra requests
    const reqCountBefore = recordedRequests.length;
    expect((await invokeCli(["comment", "nope"])).exitCode).toBe(1);
    expect((await invokeCli(["comment", "resolve", "art123"])).exitCode).toBe(1);
    expect(recordedRequests).toHaveLength(reqCountBefore);
  });

  it("documents all new commands and flags in --help", async () => {
    const res = await invokeCli(["--help"]);
    expect(res.exitCode).toBe(0);
    for (const token of [
      "--expected-version",
      "--message",
      "pushdoc history",
      "pushdoc restore",
      "pushdoc comments",
      "pushdoc comment add",
      "pushdoc comment reply",
      "pushdoc comment resolve",
      "pushdoc comment reopen",
    ]) {
      expect(res.stdout).toContain(token);
    }
  });

  it("supports pushdoc teams, --team, --visibility team, and .pushdoc.json defaults", async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import(
      "node:fs"
    );
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const dir = mkdtempSync(join(tmpdir(), "pushdoc-repo-cfg-"));
    const subDir = join(dir, "docs", "rfcs");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(
      join(dir, ".pushdoc.json"),
      JSON.stringify({
        team: "acme",
        folder: "payments/rfcs",
        visibility: "team",
      }),
      "utf8"
    );
    const docFile = join(subDir, "checkout.md");
    writeFileSync(docFile, "# Checkout RFC\n", "utf8");

    try {
      currentHandler = (req) => {
        if (req.method === "GET" && req.pathname === "/api/teams") {
          return {
            status: 200,
            body: {
              teams: [
                {
                  id: "t-acme",
                  slug: "acme",
                  name: "Acme Engineering",
                  color: "#1d5fa7",
                  role: "admin",
                  memberCount: 3,
                  artifactCount: 4,
                  createdBy: "u1",
                  createdAt: 1700000000000,
                  updatedAt: 1700000000000,
                },
              ],
            },
          };
        }
        if (req.method === "POST" && req.pathname === "/api/artifacts") {
          return {
            status: 201,
            body: {
              id: "teamdoc12345",
              userId: "u1",
              teamId: "t-acme",
              title: "checkout",
              type: "markdown",
              visibility: "team",
              folderId: "f1",
              folderPath: "payments/rfcs",
              sizeBytes: 15,
              version: 1,
              createdAt: 1700000000000,
              updatedAt: 1700000000000,
              url: "https://pushdoc.dev/a/teamdoc12345",
            },
          };
        }
        return { status: 404, body: { error: "Not found" } };
      };

      // 1. pushdoc teams
      const teamsRes = await invokeCli(["teams"]);
      expect(teamsRes.exitCode).toBe(0);
      expect(teamsRes.stdout).toContain("acme");
      expect(teamsRes.stdout).toContain("Acme Engineering");

      // 2. pushdoc push inherits team, folder, and visibility from parent .pushdoc.json
      const pushRes = await invokeCli(["push", docFile]);
      expect(pushRes.exitCode).toBe(0);
      expect(pushRes.stdout.trim()).toBe("https://pushdoc.dev/a/teamdoc12345");
      const lastPush = recordedRequests[recordedRequests.length - 1];
      expect(lastPush.body).toMatchObject({
        teamId: "acme",
        folderPath: "payments/rfcs",
        visibility: "team",
      });

      // 3. --personal overrides .pushdoc.json team
      const personalRes = await invokeCli([
        "push",
        docFile,
        "--personal",
        "--visibility",
        "private",
      ]);
      expect(personalRes.exitCode).toBe(0);
      const lastPersonal = recordedRequests[recordedRequests.length - 1];
      expect((lastPersonal.body as Record<string, unknown>).teamId).toBeUndefined();
      expect((lastPersonal.body as Record<string, unknown>).visibility).toBe(
        "private"
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports pushdoc --update and pushdoc update with atomic writes, skill refresh, and HTML validation", async () => {
    const { existsSync, mkdtempSync, readFileSync, rmSync } = await import(
      "node:fs"
    );
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const binDir = mkdtempSync(join(tmpdir(), "pushdoc-bin-"));
    const skillDir = mkdtempSync(join(tmpdir(), "pushdoc-skill-"));
    const fakeBundle = `#!/usr/bin/env node\n// pushdoc cli bundle\n${"console.log('ok');\n".repeat(40)}`;
    const fakeSkill = `---\nname: pushdoc\n---\n# Updated Skill\n`;

    const prevBinDir = process.env.PUSHDOC_BIN_DIR;
    process.env.PUSHDOC_BIN_DIR = binDir;

    try {
      currentHandler = (req) => {
        if (req.method === "GET" && req.pathname === "/cli.mjs") {
          return {
            status: 200,
            rawText: fakeBundle,
            contentType: "application/javascript; charset=utf-8",
          };
        }
        if (req.method === "GET" && req.pathname === "/skill.md") {
          return {
            status: 200,
            rawText: fakeSkill,
            contentType: "text/markdown; charset=utf-8",
          };
        }
        return { status: 404, body: { error: "Not found" } };
      };

      // 1. First --update downloads CLI + wrapper + skill
      const first = await invokeCli([
        "--update",
        "--skill-dir",
        skillDir,
        "--json",
      ]);
      expect(first.exitCode).toBe(0);
      const firstJson = JSON.parse(first.stdout);
      expect(firstJson.ok).toBe(true);
      expect(firstJson.updated).toBe(true);
      expect(firstJson.binaryPath).toBe(join(binDir, "pushdoc.mjs"));
      expect(readFileSync(join(binDir, "pushdoc.mjs"), "utf8")).toBe(fakeBundle);
      expect(existsSync(join(binDir, "pushdoc"))).toBe(true);
      expect(readFileSync(join(skillDir, "SKILL.md"), "utf8")).toBe(fakeSkill);

      // 2. Second `pushdoc update` detects identical hash (already up to date)
      const second = await invokeCli([
        "update",
        "--no-skill",
        "--json",
      ]);
      expect(second.exitCode).toBe(0);
      const secondJson = JSON.parse(second.stdout);
      expect(secondJson.updated).toBe(false);
      expect(secondJson.skillsUpdated).toEqual([]);

      // 3. Rejects HTML error page without overwriting existing binary
      currentHandler = (req) => {
        if (req.pathname === "/cli.mjs") {
          return {
            status: 200,
            rawText: `<!doctype html><html><body>${"error ".repeat(120)}</body></html>`,
            contentType: "text/html",
          };
        }
        return { status: 404, body: { error: "Not found" } };
      };
      const bad = await invokeCli(["--update", "--no-skill"]);
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr).toContain("does not look like a valid pushdoc CLI bundle");
      expect(readFileSync(join(binDir, "pushdoc.mjs"), "utf8")).toBe(fakeBundle);
    } finally {
      if (prevBinDir === undefined) delete process.env.PUSHDOC_BIN_DIR;
      else process.env.PUSHDOC_BIN_DIR = prevBinDir;
      rmSync(binDir, { recursive: true, force: true });
      rmSync(skillDir, { recursive: true, force: true });
    }
  });

  it("installs both pushdoc and pushdoc-diagrams skills with references via install-skill", async () => {
    const { existsSync, mkdtempSync, readFileSync, rmSync } = await import(
      "node:fs"
    );
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const fakeHome = mkdtempSync(join(tmpdir(), "pushdoc-home-"));
    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;

    try {
      const res = await invokeCli(["install-skill"]);
      expect(res.exitCode).toBe(0);

      for (const root of [
        join(fakeHome, ".claude", "skills"),
        join(fakeHome, ".gemini", "antigravity", "skills"),
        join(fakeHome, ".codex", "skills"),
        join(fakeHome, ".cursor", "skills"),
        join(fakeHome, ".agents", "skills"),
      ]) {
        expect(existsSync(join(root, "pushdoc", "SKILL.md"))).toBe(true);
        expect(existsSync(join(root, "pushdoc-diagrams", "SKILL.md"))).toBe(true);
        expect(
          existsSync(
            join(root, "pushdoc-diagrams", "references", "architecture-and-systems.md")
          )
        ).toBe(true);
        expect(
          existsSync(
            join(root, "pushdoc-diagrams", "references", "data-and-strategy.md")
          )
        ).toBe(true);
        expect(
          existsSync(
            join(root, "pushdoc-diagrams", "references", "planning-and-workflows.md")
          )
        ).toBe(true);
      }

      const diagramsMd = readFileSync(
        join(fakeHome, ".claude", "skills", "pushdoc-diagrams", "SKILL.md"),
        "utf8"
      );
      expect(diagramsMd).toContain("name: pushdoc-diagrams");
      expect(diagramsMd).toContain("architecture-beta");
      expect(diagramsMd).toContain("agentflow-beta");
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("pulls document content to stdout or file via pushdoc pull (with URL extraction & --version)", async () => {
    const { readFileSync } = await import("node:fs");

    expect(extractArtifactId("P0h1eqrTSISn")).toBe("P0h1eqrTSISn");
    expect(extractArtifactId("https://pushdoc.dev/a/P0h1eqrTSISn")).toBe(
      "P0h1eqrTSISn"
    );
    expect(
      extractArtifactId("https://pushdoc.dev/a/P0h1eqrTSISn?foo=bar#sec")
    ).toBe("P0h1eqrTSISn");

    currentHandler = (req) => {
      if (req.pathname === "/api/artifacts/P0h1eqrTSISn") {
        return {
          status: 200,
          body: {
            id: "P0h1eqrTSISn",
            title: "Deva Doc",
            type: "html",
            visibility: "team",
            version: 4,
            sizeBytes: 24,
            url: `${baseUrl}/a/P0h1eqrTSISn`,
            content: "<!doctype html><p>hi</p>",
          },
        };
      }
      if (req.pathname === "/api/artifacts/P0h1eqrTSISn/revisions/2") {
        return {
          status: 200,
          body: {
            id: "P0h1eqrTSISn",
            title: "Deva Doc",
            type: "html",
            visibility: "team",
            version: 2,
            sizeBytes: 18,
            url: `${baseUrl}/a/P0h1eqrTSISn`,
            content: "<h1>v2 content</h1>",
          },
        };
      }
      return { status: 404, body: { error: "Not found" } };
    };

    // 1. Pull to stdout
    const toStdout = await invokeCli(["pull", "P0h1eqrTSISn"]);
    expect(toStdout.exitCode).toBe(0);
    expect(toStdout.stdout).toBe("<!doctype html><p>hi</p>");
    expect(recordedRequests[0].searchParams.get("includeContent")).toBe("1");

    // 2. Pull via full URL to file with -o
    const outPath = join(tmpDir, "pulled", "deva.html");
    const toFile = await invokeCli([
      "pull",
      "https://pushdoc.dev/a/P0h1eqrTSISn",
      "-o",
      outPath,
    ]);
    expect(toFile.exitCode).toBe(0);
    expect(toFile.stdout).toContain("Pulled P0h1eqrTSISn (v4,");
    expect(readFileSync(outPath, "utf8")).toBe("<!doctype html><p>hi</p>");

    // 3. Pull historical version with --out and --json (omits raw content from stdout JSON)
    const revOutPath = join(tmpDir, "pulled", "deva-v2.html");
    const revPull = await invokeCli([
      "pull",
      "P0h1eqrTSISn",
      "--version",
      "2",
      "--out",
      revOutPath,
      "--json",
    ]);
    expect(revPull.exitCode).toBe(0);
    expect(readFileSync(revOutPath, "utf8")).toBe("<h1>v2 content</h1>");
    const revJson = JSON.parse(revPull.stdout);
    expect(revJson.version).toBe(2);
    expect(revJson.outPath).toBe(revOutPath);
    expect(revJson.content).toBeUndefined();
  });
});

describe("Multi-account auth CLI (login, switch, status, logout, --user, PUSHDOC_USER)", () => {
  async function freshConfigDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpDir, "multi-auth-"));
    process.env.XDG_CONFIG_HOME = dir;
    delete process.env.PUSHDOC_TOKEN;
    delete process.env.PUSHDOC_USER;
    return dir;
  }

  function setupMockUsers() {
    const byToken: Record<
      string,
      {
        user: {
          id: string;
          email: string;
          name: string;
          image: null;
          username: string | null;
        };
        tokenScope?: null;
      }
    > = {
      "Bearer tok_prakhar": {
        user: {
          id: "u_prakhar",
          email: "prakhar@example.com",
          name: "Prakhar",
          image: null,
          username: "prakhar1989",
        },
        tokenScope: null,
      },
      "Bearer tok_prakhar_new": {
        user: {
          id: "u_prakhar",
          email: "prakhar@example.com",
          name: "Prakhar",
          image: null,
          username: "prakhar1989",
        },
        tokenScope: null,
      },
      "Bearer tok_partner": {
        user: {
          id: "u_partner",
          email: "partner@example.com",
          name: "Partner",
          image: null,
          username: "partner_gh",
        },
        tokenScope: null,
      },
      "Bearer tok_google_only": {
        user: {
          id: "u_google",
          email: "alex@example.com",
          name: "Alex",
          image: null,
          username: null,
        },
        tokenScope: null,
      },
    };

    currentHandler = (req) => {
      if (req.pathname === "/api/me") {
        const entry = req.authorization ? byToken[req.authorization] : undefined;
        return {
          status: 200,
          body: entry ?? { user: null },
        };
      }
      if (req.pathname === "/api/artifacts" && req.method === "POST") {
        const entry = req.authorization ? byToken[req.authorization] : undefined;
        return {
          status: 201,
          body: {
            id: "doc123456789",
            userId: entry?.user.id ?? "unknown",
            title: "Test",
            type: "markdown",
            visibility: "public",
            url: `${baseUrl}/a/doc123456789`,
          },
        };
      }
      if (req.pathname === "/api/auth/device/start" && req.method === "POST") {
        return {
          status: 201,
          body: {
            deviceCode: "dev_code_1234567890abcdef",
            userCode: "ABCD-EFGH",
            verificationUrl: `${baseUrl}/cli-auth?code=ABCD-EFGH`,
            expiresIn: 600,
            interval: 2,
          },
        };
      }
      if (req.pathname === "/api/auth/device/poll" && req.method === "POST") {
        return {
          status: 200,
          body: {
            status: "approved",
            token: "tok_partner",
            user: byToken["Bearer tok_partner"].user,
          },
        };
      }
      return { status: 404, body: { error: "Not found" } };
    };
  }

  it("parses -u / --user and --no-switch flags cleanly", () => {
    const r1 = parseFlags(["-u", "partner_gh", "spec.md"]);
    expect(r1.flags.user).toBe("partner_gh");
    expect(r1.positionals).toEqual(["spec.md"]);

    const r2 = parseFlags(["--no-switch", "--user=prakhar1989"]);
    expect(r2.flags["no-switch"]).toBe(true);
    expect(r2.flags.user).toBe("prakhar1989");
    expect(BOOLEAN_FLAGS.has("no-switch")).toBe(true);
  });

  it("stores multiple users, switches with positional/-u/2-account toggle, and never leaks tokens in status", async () => {
    const dir = await freshConfigDir();
    setupMockUsers();

    // 1. First user signs in
    const l1 = await invokeCli(["auth", "login", "--token", "tok_prakhar"]);
    expect(l1.exitCode).toBe(0);
    expect(l1.stdout).toContain("@prakhar1989");

    // 2. Second user signs in with --no-switch (keeps prakhar1989 active)
    const l2 = await invokeCli([
      "auth",
      "login",
      "--token",
      "tok_partner",
      "--no-switch",
    ]);
    expect(l2.exitCode).toBe(0);
    expect(l2.stdout).toContain("@partner_gh");
    expect(l2.stdout).toContain("active account remains @prakhar1989");

    // 3. auth status --json lists both accounts and never includes raw tokens
    const statusJsonRes = await invokeCli(["auth", "status", "--json"]);
    expect(statusJsonRes.exitCode).toBe(0);
    expect(statusJsonRes.stdout).not.toContain("tok_prakhar");
    expect(statusJsonRes.stdout).not.toContain("tok_partner");
    const statusJson = JSON.parse(statusJsonRes.stdout);
    expect(statusJson.endpoints).toHaveLength(1);
    expect(statusJson.endpoints[0].active).toBe("prakhar1989");
    expect(statusJson.endpoints[0].accounts.map((a: { key: string }) => a.key)).toEqual([
      "prakhar1989",
      "partner_gh",
    ]);

    // 4. Bare `pushdoc auth switch` toggles between the 2 accounts
    const toggle1 = await invokeCli(["auth", "switch"]);
    expect(toggle1.exitCode).toBe(0);
    expect(toggle1.stdout).toContain("Switched active account to @partner_gh");

    // whoami now uses partner_gh
    recordedRequests = [];
    const who1 = await invokeCli(["whoami"]);
    expect(who1.exitCode).toBe(0);
    expect(who1.stdout).toContain("@partner_gh");
    expect(recordedRequests[0].authorization).toBe("Bearer tok_partner");

    // 5. Switch back via `-u @prakhar1989` (leading @ & case-insensitive)
    const sw2 = await invokeCli(["auth", "switch", "-u", "@PRAKHAR1989"]);
    expect(sw2.exitCode).toBe(0);
    expect(sw2.stdout).toContain("Switched active account to @prakhar1989");

    // 6. Switch via email also works
    const sw3 = await invokeCli(["auth", "switch", "partner@example.com"]);
    expect(sw3.exitCode).toBe(0);
    expect(sw3.stdout).toContain("Switched active account to @partner_gh");

    // 7. Re-logging in as prakhar1989 replaces token in place (still 1 token per user)
    const l3 = await invokeCli(["auth", "login", "--token", "tok_prakhar_new"]);
    expect(l3.exitCode).toBe(0);
    const { readFileSync } = await import("node:fs");
    const saved = JSON.parse(
      readFileSync(join(dir, "pushdoc", "config.json"), "utf8")
    );
    expect(Object.keys(saved.endpoints[baseUrl].accounts)).toEqual([
      "prakhar1989",
      "partner_gh",
    ]);
    expect(saved.endpoints[baseUrl].accounts.prakhar1989.token).toBe(
      "tok_prakhar_new"
    );
  });

  it("enforces resolution precedence: --user > PUSHDOC_TOKEN > PUSHDOC_USER > active", async () => {
    await freshConfigDir();
    setupMockUsers();

    await invokeCli(["auth", "login", "--token", "tok_prakhar"]);
    await invokeCli(["auth", "login", "--token", "tok_partner", "--no-switch"]);

    // Active is prakhar1989
    recordedRequests = [];
    const rActive = await invokeCli(["push", sampleMdPath]);
    expect(rActive.exitCode).toBe(0);
    expect(recordedRequests[0].authorization).toBe("Bearer tok_prakhar");

    // PUSHDOC_USER overrides active without mutating config.json
    process.env.PUSHDOC_USER = "partner_gh";
    recordedRequests = [];
    const rEnvUser = await invokeCli(["push", sampleMdPath]);
    expect(rEnvUser.exitCode).toBe(0);
    expect(recordedRequests[0].authorization).toBe("Bearer tok_partner");

    // PUSHDOC_TOKEN overrides PUSHDOC_USER
    process.env.PUSHDOC_TOKEN = "tok_google_only";
    recordedRequests = [];
    const rEnvToken = await invokeCli(["whoami", "--json"]);
    expect(rEnvToken.exitCode).toBe(0);
    expect(recordedRequests[0].authorization).toBe("Bearer tok_google_only");
    expect(JSON.parse(rEnvToken.stdout).source).toBe("env_token");

    // Explicit --user / -u flag wins over PUSHDOC_TOKEN and PUSHDOC_USER
    recordedRequests = [];
    const rFlag = await invokeCli(["whoami", "-u", "prakhar1989", "--json"]);
    expect(rFlag.exitCode).toBe(0);
    expect(recordedRequests[0].authorization).toBe("Bearer tok_prakhar");
    expect(JSON.parse(rFlag.stdout).source).toBe("flag");

    // Unknown --user errors clearly instead of falling back
    const rMissing = await invokeCli(["push", sampleMdPath, "--user", "nobody"]);
    expect(rMissing.exitCode).toBe(1);
    expect(rMissing.stderr).toContain('Account "nobody" not found');
    expect(rMissing.stderr).toContain("@prakhar1989");
    expect(rMissing.stderr).toContain("@partner_gh");
  });

  it("leaves active account unset when logging out the active user (no auto-switch)", async () => {
    await freshConfigDir();
    setupMockUsers();

    await invokeCli(["auth", "login", "--token", "tok_prakhar"]);
    await invokeCli(["auth", "login", "--token", "tok_partner"]);
    // Active is now partner_gh

    // Log out active user (no argument)
    const out = await invokeCli(["auth", "logout"]);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("Logged out @partner_gh");
    expect(out.stdout).toContain("No active account is set");
    expect(out.stdout).toContain("@prakhar1989");

    // Running push or whoami now fails cleanly rather than silently using prakhar1989
    const blocked = await invokeCli(["whoami"]);
    expect(blocked.exitCode).toBe(1);
    expect(blocked.stderr).toContain("No active account");
    expect(blocked.stderr).toContain("pushdoc auth switch");

    // Explicit --user still works even with no active account
    recordedRequests = [];
    const explicit = await invokeCli(["whoami", "--user", "prakhar1989"]);
    expect(explicit.exitCode).toBe(0);
    expect(recordedRequests[0].authorization).toBe("Bearer tok_prakhar");

    // Running `pushdoc auth switch` with 1 remaining account activates it
    const reactivate = await invokeCli(["auth", "switch"]);
    expect(reactivate.exitCode).toBe(0);
    expect(reactivate.stdout).toContain("Switched active account to @prakhar1989");
  });

  it("falls back to email for non-GitHub users and errors on ambiguous non-TTY switch with 3+ accounts", async () => {
    await freshConfigDir();
    setupMockUsers();

    await invokeCli(["auth", "login", "--token", "tok_prakhar"]);
    await invokeCli(["auth", "login", "--token", "tok_partner"]);
    const lGoogle = await invokeCli(["auth", "login", "--token", "tok_google_only"]);
    expect(lGoogle.exitCode).toBe(0);
    expect(lGoogle.stdout).toContain("alex@example.com");

    // 3 accounts + no argument in non-TTY errors cleanly with saved handles
    const ambig = await invokeCli(["auth", "switch"]);
    expect(ambig.exitCode).toBe(1);
    expect(ambig.stderr).toContain("Multiple accounts found");
    expect(ambig.stderr).toContain("alex@example.com");

    // Logging out a non-active user preserves current active user (alex@example.com)
    const logoutOther = await invokeCli(["auth", "logout", "partner_gh"]);
    expect(logoutOther.exitCode).toBe(0);
    const statusAfter = JSON.parse(
      (await invokeCli(["auth", "status", "--json"])).stdout
    );
    expect(statusAfter.endpoints[0].active).toBe("alex@example.com");

    // --all clears all accounts
    const logoutAll = await invokeCli(["auth", "logout", "--all"]);
    expect(logoutAll.exitCode).toBe(0);
    expect(logoutAll.stdout).toContain("Logged out 2 accounts");
  });

  it("migrates a legacy v1 config.json seamlessly without losing the existing login", async () => {
    const dir = await freshConfigDir();
    setupMockUsers();

    // Seed a legacy v1 config.json for prakhar1989
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "pushdoc"), { recursive: true });
    writeFileSync(
      join(dir, "pushdoc", "config.json"),
      JSON.stringify({ url: baseUrl, token: "tok_prakhar" }),
      "utf8"
    );

    // Partner runs device login (--no-wait then --wait)
    const startRes = await invokeCli([
      "auth",
      "login",
      "--no-wait",
      "--no-browser",
      "--json",
    ]);
    expect(startRes.exitCode).toBe(0);

    const waitRes = await invokeCli(["auth", "login", "--wait", "--no-browser"]);
    expect(waitRes.exitCode).toBe(0);
    expect(waitRes.stdout).toContain("@partner_gh");

    // Both prakhar1989 (migrated from v1) and partner_gh are now saved
    const statusRes = await invokeCli(["auth", "status", "--json"]);
    expect(statusRes.exitCode).toBe(0);
    const parsed = JSON.parse(statusRes.stdout);
    expect(parsed.endpoints[0].active).toBe("partner_gh");
    expect(
      parsed.endpoints[0].accounts.map((a: { key: string }) => a.key).sort()
    ).toEqual(["partner_gh", "prakhar1989"]);
  });

  it("drops a revoked legacy v1 token on migration instead of leaving a stale 'default' account", async () => {
    const dir = await freshConfigDir();
    setupMockUsers();

    // Seed a legacy v1 config.json whose token has been revoked
    const { mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "pushdoc"), { recursive: true });
    writeFileSync(
      join(dir, "pushdoc", "config.json"),
      JSON.stringify({ url: baseUrl, token: "tok_revoked_old" }),
      "utf8"
    );

    // Log in with a valid token
    const loginRes = await invokeCli(["auth", "login", "--token", "tok_prakhar"]);
    expect(loginRes.exitCode).toBe(0);

    // No stale `default` account should exist in config.json or auth status
    const saved = JSON.parse(
      readFileSync(join(dir, "pushdoc", "config.json"), "utf8")
    );
    expect(Object.keys(saved.endpoints[baseUrl].accounts)).toEqual([
      "prakhar1989",
    ]);

    const statusRes = await invokeCli(["auth", "status", "--json"]);
    expect(statusRes.exitCode).toBe(0);
    const statusJson = JSON.parse(statusRes.stdout);
    expect(statusJson.endpoints[0].accounts.map((a: { key: string }) => a.key)).toEqual([
      "prakhar1989",
    ]);
    expect(statusJson.endpoints[0].accounts[0].valid).toBe(true);
  });

  it("prunes pre-existing stale 'default' entries, flags revoked named accounts in status, and excludes invalid accounts from no-arg switch", async () => {
    const dir = await freshConfigDir();
    setupMockUsers();

    // Seed a v2 config containing:
    // - a stale unnamed `default` with a revoked token
    // - a named account whose token was revoked
    // - two valid named accounts (prakhar1989 active, partner_gh inactive)
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "pushdoc"), { recursive: true });
    writeFileSync(
      join(dir, "pushdoc", "config.json"),
      JSON.stringify({
        version: 2,
        defaultUrl: baseUrl,
        endpoints: {
          [baseUrl]: {
            active: "prakhar1989",
            accounts: {
              default: { token: "tok_revoked_legacy", addedAt: 0 },
              revoked_user: {
                token: "tok_revoked_named",
                userId: "u_revoked",
                username: "revoked_user",
                email: "revoked@example.com",
                name: "Revoked",
                tokenScope: null,
                addedAt: 1000,
              },
              prakhar1989: {
                token: "tok_prakhar",
                userId: "u_prakhar",
                username: "prakhar1989",
                email: "prakhar@example.com",
                name: "Prakhar",
                tokenScope: null,
                addedAt: 2000,
              },
              partner_gh: {
                token: "tok_partner",
                userId: "u_partner",
                username: "partner_gh",
                email: "partner@example.com",
                name: "Partner",
                tokenScope: null,
                addedAt: 3000,
              },
            },
          },
        },
      }),
      "utf8"
    );

    // 1. auth status prunes stale `default` and flags `revoked_user` as invalid
    const statusText = await invokeCli(["auth", "status"]);
    expect(statusText.exitCode).toBe(0);
    expect(statusText.stdout).not.toContain("default");
    expect(statusText.stdout).toContain("@revoked_user");
    expect(statusText.stdout).toContain("[invalid / revoked]");

    const statusJson = JSON.parse(
      (await invokeCli(["auth", "status", "--json"])).stdout
    );
    const byKey = Object.fromEntries(
      statusJson.endpoints[0].accounts.map((a: { key: string; valid: boolean }) => [
        a.key,
        a.valid,
      ])
    );
    expect(byKey).toEqual({
      revoked_user: false,
      prakhar1989: true,
      partner_gh: true,
    });

    // 2. Bare `pushdoc auth switch` ignores `revoked_user` and toggles cleanly
    //    between the 2 valid named accounts (prakhar1989 -> partner_gh -> prakhar1989)
    const sw1 = await invokeCli(["auth", "switch"]);
    expect(sw1.exitCode).toBe(0);
    expect(sw1.stdout).toContain("Switched active account to @partner_gh");

    const sw2 = await invokeCli(["auth", "switch"]);
    expect(sw2.exitCode).toBe(0);
    expect(sw2.stdout).toContain("Switched active account to @prakhar1989");
  });

  it("auto-upgrades email-keyed accounts when GitHub username becomes available on /api/me", async () => {
    const dir = await freshConfigDir();
    setupMockUsers();

    // Seed v2 config where accounts were previously saved with username: null (keyed by email)
    const { mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "pushdoc"), { recursive: true });
    writeFileSync(
      join(dir, "pushdoc", "config.json"),
      JSON.stringify({
        version: 2,
        defaultUrl: baseUrl,
        endpoints: {
          [baseUrl]: {
            active: "prakhar@example.com",
            accounts: {
              "prakhar@example.com": {
                token: "tok_prakhar",
                userId: "u_prakhar",
                username: null,
                email: "prakhar@example.com",
                name: "Prakhar",
                tokenScope: null,
                addedAt: 1000,
              },
              "partner@example.com": {
                token: "tok_partner",
                userId: "u_partner",
                username: null,
                email: "partner@example.com",
                name: "Partner",
                tokenScope: null,
                addedAt: 2000,
              },
            },
          },
        },
      }),
      "utf8"
    );

    // Passing `--user partner_gh` directly refreshes missing usernames and resolves immediately
    recordedRequests = [];
    const whoRes = await invokeCli(["whoami", "--user", "partner_gh", "--json"]);
    expect(whoRes.exitCode).toBe(0);
    const whoJson = JSON.parse(whoRes.stdout);
    expect(whoJson.account).toBe("partner_gh");
    expect(whoJson.user.username).toBe("partner_gh");

    // Config on disk is now upgraded to GitHub username keys, keeping prakhar1989 active
    const saved = JSON.parse(
      readFileSync(join(dir, "pushdoc", "config.json"), "utf8")
    );
    expect(saved.endpoints[baseUrl].active).toBe("prakhar1989");
    expect(Object.keys(saved.endpoints[baseUrl].accounts).sort()).toEqual([
      "partner_gh",
      "prakhar1989",
    ]);
  });

  it("records agent via --agent, PUSHDOC_AGENT, and auto-detected env vars on push and restore", async () => {
    expect(detectEnvAgent({})).toBeNull();
    expect(detectEnvAgent({ CLAUDECODE: "1" })).toBe("claude");
    expect(detectEnvAgent({ ANTIGRAVITY_APP_DATA_DIR: "/tmp/ag" })).toBe(
      "antigravity"
    );
    expect(detectEnvAgent({ CODEX_THREAD_ID: "thr_1" })).toBe("codex");
    expect(detectEnvAgent({ PI_CODING_AGENT: "1" })).toBe("pi");
    expect(
      detectEnvAgent({
        ANTIGRAVITY_APP_DATA_DIR: "/tmp/ag",
        CLAUDECODE: "1",
      })
    ).toBe("claude");
    expect(
      detectEnvAgent({
        CLAUDECODE: "1",
        PUSHDOC_AGENT: "OpenAI Codex",
      })
    ).toBe("codex");
    expect(resolveCliAgent({ agent: "Claude Code" }, {})).toBe("claude");
    expect(() => resolveCliAgent({ agent: "unknown" }, {})).toThrow(
      /Invalid --agent/
    );

    currentHandler = () => ({
      status: 201,
      body: {
        id: "art_ag1",
        url: `${baseUrl}/a/art_ag1`,
        version: 1,
        lastEditSource: "cli",
        lastEditAgent: "claude",
      },
    });

    // 1. Explicit --agent flag on push
    const pushRes = await invokeCli([
      "push",
      sampleMdPath,
      "--agent",
      "Claude Code",
      "--json",
    ]);
    expect(pushRes.exitCode).toBe(0);
    expect(recordedRequests[0].agentHeader).toBe("claude");
    expect(recordedRequests[0].body).toMatchObject({ agent: "claude" });

    // 2. Auto-detected env var on update push
    process.env.PI_CODING_AGENT = "1";
    const updateRes = await invokeCli([
      "push",
      sampleMdPath,
      "--id",
      "art_ag1",
      "--expected-version",
      "1",
    ]);
    expect(updateRes.exitCode).toBe(0);
    expect(recordedRequests[1].agentHeader).toBe("pi");
    expect(recordedRequests[1].body).toMatchObject({ agent: "pi" });

    // 3. PUSHDOC_AGENT overrides env auto-detection on restore
    process.env.PUSHDOC_AGENT = "codex";
    currentHandler = () => ({
      status: 200,
      body: {
        id: "art_ag1",
        version: 3,
        url: `${baseUrl}/a/art_ag1`,
        lastEditSource: "cli",
        lastEditAgent: "codex",
      },
    });
    const restoreRes = await invokeCli(["restore", "art_ag1", "1"]);
    expect(restoreRes.exitCode).toBe(0);
    expect(recordedRequests[2].agentHeader).toBe("codex");
    expect(recordedRequests[2].body).toEqual({ agent: "codex" });
  });

  it("displays agent in history and runs stats command across workspace and global scopes", async () => {
    const now = Date.now();
    currentHandler = (req) => {
      if (req.pathname.endsWith("/revisions")) {
        return {
          status: 200,
          body: {
            currentVersion: 2,
            revisions: [
              {
                id: "rev_2",
                artifactId: "art123",
                version: 2,
                title: "Spec v2",
                sizeBytes: 512,
                authorId: "u1",
                authorName: "Dev",
                source: "mcp",
                agent: "antigravity",
                message: "Polish flow",
                createdAt: now - 10_000,
              },
            ],
          },
        };
      }
      return {
        status: 200,
        body: {
          scope: req.searchParams.get("scope") === "global" ? "global" : "workspace",
          teamId: req.searchParams.get("team") ? "team_1" : null,
          totalRevisions: 10,
          totalAttributedRevisions: 7,
          agents: [
            {
              agent: "claude",
              revisions: 4,
              artifacts: 2,
              lastUsedAt: now - 5_000,
            },
            {
              agent: "pi",
              revisions: 3,
              artifacts: 1,
              lastUsedAt: now - 60_000,
            },
          ],
        },
      };
    };

    const histRes = await invokeCli(["history", "art123"]);
    expect(histRes.exitCode).toBe(0);
    expect(histRes.stdout).toContain("[MCP] (antigravity)");

    const statsRes = await invokeCli(["stats", "--team", "acme"]);
    expect(statsRes.exitCode).toBe(0);
    expect(recordedRequests[1].pathname).toBe("/api/artifacts/stats/agents");
    expect(recordedRequests[1].searchParams.get("team")).toBe("acme");
    expect(statsRes.stdout).toContain("team: acme");
    expect(statsRes.stdout).toContain("7/10 attributed revisions");
    expect(statsRes.stdout).toContain("claude");
    expect(statsRes.stdout).toContain("4 revisions");
    expect(statsRes.stdout).toContain("pi");

    const globalJsonRes = await invokeCli(["stats", "--global", "--json"]);
    expect(globalJsonRes.exitCode).toBe(0);
    expect(recordedRequests[2].searchParams.get("scope")).toBe("global");
    expect(JSON.parse(globalJsonRes.stdout).scope).toBe("global");

    const conflictFlagsRes = await invokeCli([
      "stats",
      "--global",
      "--team",
      "acme",
    ]);
    expect(conflictFlagsRes.exitCode).toBe(1);
    expect(conflictFlagsRes.stderr).toContain("Cannot combine --global");
  });
});

describe("Device login background polling & 401 recovery hints", () => {
  async function freshConfigDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpDir, "login-poll-"));
    process.env.XDG_CONFIG_HOME = dir;
    delete process.env.PUSHDOC_TOKEN;
    delete process.env.PUSHDOC_USER;
    return dir;
  }

  it("prints background-polling guidance on --no-wait and rejects --wait + --no-wait", async () => {
    await freshConfigDir();
    currentHandler = (req) => {
      if (req.pathname === "/api/auth/device/start" && req.method === "POST") {
        return {
          status: 201,
          body: {
            deviceCode: "dev_code_poll_1",
            userCode: "LHHN-U2R2",
            verificationUrl: `${baseUrl}/cli-auth?code=LHHN-U2R2`,
            expiresIn: 600,
            interval: 2,
          },
        };
      }
      return { status: 404, body: { error: "Not found" } };
    };

    const textRes = await invokeCli(["login", "--no-wait", "--no-browser"]);
    expect(textRes.exitCode).toBe(0);
    expect(textRes.stdout).toContain(`${baseUrl}/cli-auth?code=LHHN-U2R2`);
    expect(textRes.stdout).toContain("LHHN-U2R2");
    expect(textRes.stdout).toContain("pushdoc login --wait");
    expect(textRes.stdout).toContain("in the background");

    const jsonRes = await invokeCli([
      "login",
      "--no-wait",
      "--no-browser",
      "--json",
    ]);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout);
    expect(parsed.userCode).toBe("LHHN-U2R2");
    expect(parsed.next).toBe("pushdoc login --wait");
    expect(parsed.expiresIn).toBeGreaterThan(0);
    expect(parsed.hint).toContain("in the background");

    const conflict = await invokeCli([
      "login",
      "--wait",
      "--no-wait",
      "--no-browser",
    ]);
    expect(conflict.exitCode).toBe(1);
    expect(conflict.stderr).toContain("Cannot combine --wait and --no-wait");
  });

  it("polls through pending and transient 503/429 responses until approved", async () => {
    const dir = await freshConfigDir();
    const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "pushdoc"), { recursive: true });
    writeFileSync(
      join(dir, "pushdoc", "pending-login.json"),
      JSON.stringify({
        url: baseUrl,
        deviceCode: "dev_code_retry",
        userCode: "RETRY-1234",
        verificationUrl: `${baseUrl}/cli-auth?code=RETRY-1234`,
        expiresAt: Date.now() + 30_000,
        interval: 0.02,
      }),
      "utf8"
    );

    let pollAttempt = 0;
    currentHandler = (req) => {
      if (req.pathname === "/api/auth/device/poll") {
        pollAttempt++;
        if (pollAttempt === 1) {
          return { status: 503, body: { error: "Temporary outage" } };
        }
        if (pollAttempt === 2) {
          return { status: 429, body: { error: "Slow down" } };
        }
        if (pollAttempt === 3) {
          return { status: 200, body: { status: "pending" } };
        }
        return {
          status: 200,
          body: {
            status: "approved",
            token: "tok_approved_after_retry",
            user: {
              id: "u_retry",
              email: "retry@example.com",
              name: "Retry User",
              image: null,
              username: "retryuser",
            },
          },
        };
      }
      if (req.pathname === "/api/me") {
        return {
          status: 200,
          body: {
            user: {
              id: "u_retry",
              email: "retry@example.com",
              name: "Retry User",
              image: null,
              username: "retryuser",
            },
            tokenScope: null,
          },
        };
      }
      return { status: 404, body: { error: "Not found" } };
    };

    const waitRes = await invokeCli(["login", "--wait", "--no-browser"]);
    expect(waitRes.exitCode).toBe(0);
    expect(pollAttempt).toBe(4);
    expect(waitRes.stdout).toContain("@retryuser");
    expect(existsSync(join(dir, "pushdoc", "pending-login.json"))).toBe(false);
  });

  it("returns exit code 2 on --timeout when still pending, and expires cleanly without --timeout", async () => {
    const dir = await freshConfigDir();
    const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "pushdoc"), { recursive: true });
    const pendingPath = join(dir, "pushdoc", "pending-login.json");

    currentHandler = (req) => {
      if (req.pathname === "/api/auth/device/poll") {
        return { status: 200, body: { status: "pending" } };
      }
      return { status: 404, body: { error: "Not found" } };
    };

    // 1. With finite --timeout while code still valid -> exit code 2 (EXIT_PENDING)
    writeFileSync(
      pendingPath,
      JSON.stringify({
        url: baseUrl,
        deviceCode: "dev_code_timeout",
        userCode: "TIME-0001",
        verificationUrl: `${baseUrl}/cli-auth?code=TIME-0001`,
        expiresAt: Date.now() + 60_000,
        interval: 0.02,
      }),
      "utf8"
    );
    const timeoutRes = await invokeCli([
      "login",
      "--wait",
      "--timeout",
      "0.05",
      "--no-browser",
    ]);
    expect(timeoutRes.exitCode).toBe(2);
    expect(timeoutRes.stderr).toContain("Still waiting for approval");
    expect(existsSync(pendingPath)).toBe(true);

    // 2. Without --timeout -> polls until expiresAt and exits 1 with expired message
    writeFileSync(
      pendingPath,
      JSON.stringify({
        url: baseUrl,
        deviceCode: "dev_code_expire",
        userCode: "EXP-0002",
        verificationUrl: `${baseUrl}/cli-auth?code=EXP-0002`,
        expiresAt: Date.now() + 60,
        interval: 0.02,
      }),
      "utf8"
    );
    const expireRes = await invokeCli(["login", "--wait", "--no-browser"]);
    expect(expireRes.exitCode).toBe(1);
    expect(expireRes.stderr).toContain("Device login expired");
    expect(existsSync(pendingPath)).toBe(false);
  });

  it("fails fast on permanent 4xx poll errors and emits re-auth background-poll hints on 401", async () => {
    const dir = await freshConfigDir();
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "pushdoc"), { recursive: true });
    writeFileSync(
      join(dir, "pushdoc", "pending-login.json"),
      JSON.stringify({
        url: baseUrl,
        deviceCode: "dev_code_400",
        userCode: "BAD-0003",
        verificationUrl: `${baseUrl}/cli-auth?code=BAD-0003`,
        expiresAt: Date.now() + 60_000,
        interval: 0.02,
      }),
      "utf8"
    );

    let pollCount = 0;
    currentHandler = (req) => {
      if (req.pathname === "/api/auth/device/poll") {
        pollCount++;
        return { status: 400, body: { error: "Invalid deviceCode" } };
      }
      if (req.pathname === "/api/artifacts/Hg48jsl4vjgW/comments") {
        return { status: 401, body: { error: "Authentication required" } };
      }
      return { status: 404, body: { error: "Not found" } };
    };

    const badPoll = await invokeCli(["login", "--wait", "--no-browser"]);
    expect(badPoll.exitCode).toBe(1);
    expect(pollCount).toBe(1);
    expect(badPoll.stderr).toContain("Invalid deviceCode");

    process.env.PUSHDOC_TOKEN = "tok_expired";
    const text401 = await invokeCli([
      "comment",
      "add",
      "Hg48jsl4vjgW",
      "Looks good",
    ]);
    expect(text401.exitCode).toBe(1);
    expect(text401.stderr).toContain("Authentication required");
    expect(text401.stderr).toContain("pushdoc login --no-wait");
    expect(text401.stderr).toContain("in the background");

    const json401 = await invokeCli([
      "comment",
      "add",
      "Hg48jsl4vjgW",
      "Looks good",
      "--json",
    ]);
    expect(json401.exitCode).toBe(1);
    const parsed401 = JSON.parse(json401.stderr);
    expect(parsed401.status).toBe(401);
    expect(parsed401.hint).toContain("pushdoc login --wait");
    expect(parsed401.hint).toContain("in the background");
  });
});


import {
  formatRelativeTime,
  type ArtifactComment,
  type ArtifactType,
  type ArtifactVisibility,
} from "@artifacts/shared";
import { parseOptionalStringFlag, type FlagMap } from "../flags.js";
import { ApiError, apiRequest } from "../http.js";
import { requireSession } from "../session.js";

export async function cmdComments(positionals: string[], flags: FlagMap) {
  const id = positionals[0]?.trim();
  if (!id) {
    throw new Error(
      "Usage: pushdoc comments <id> [--open|--resolved|--all] [--json]"
    );
  }

  const selectedFilters: Array<"open" | "resolved" | "all"> = [];
  if (flags.open === true) selectedFilters.push("open");
  if (flags.resolved === true) selectedFilters.push("resolved");
  if (flags.all === true) selectedFilters.push("all");
  if (selectedFilters.length > 1) {
    throw new Error(
      `Cannot combine ${selectedFilters.map((f) => `--${f}`).join(" and ")}. Specify at most one of --open, --resolved, or --all.`
    );
  }
  const status = selectedFilters[0] ?? "all";

  const { url, token } = await requireSession(flags);
  const res = await apiRequest<{
    comments: ArtifactComment[];
    openCount: number;
    resolvedCount: number;
    documentVersion?: number;
    documentType?: ArtifactType;
    visibility?: ArtifactVisibility;
  }>(url, `/api/artifacts/${encodeURIComponent(id)}/comments?status=${status}`, {
    token,
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const verSuffix =
    res.documentVersion !== undefined ? ` · v${res.documentVersion}` : "";

  if (res.comments.length === 0) {
    const label = status === "all" ? "" : `${status} `;
    console.log(
      `No ${label}comments. (${res.openCount} open, ${res.resolvedCount} resolved${verSuffix})`
    );
    return;
  }

  console.log(
    `Comments (${res.openCount} open, ${res.resolvedCount} resolved${verSuffix}):`
  );
  for (const c of res.comments) {
    const badge = c.status === "open" ? "[OPEN]    " : "[RESOLVED]";
    const who = c.authorName || "Owner";
    const anchorParts = [
      c.anchorHeading ? `#${c.anchorHeading}` : null,
      c.anchorQuote ? `"${c.anchorQuote}"` : null,
    ].filter(Boolean);
    console.log(
      `${c.id}  ${badge}  v${c.revisionVersion}  [${c.source.toUpperCase()}]  ${who}  ${formatRelativeTime(c.createdAt)}`
    );
    if (anchorParts.length > 0) {
      console.log(`  Anchor: ${anchorParts.join(" · ")}`);
    }
    console.log(`  ${c.body}`);
    for (const r of c.replies ?? []) {
      const rWho = r.authorName || "Owner";
      console.log(
        `    ↳ ${r.id}  [${r.source.toUpperCase()}]  ${rWho}  ${formatRelativeTime(r.createdAt)}: ${r.body}`
      );
    }
  }
}

async function cmdCommentAdd(positionals: string[], flags: FlagMap) {
  const id = positionals[0]?.trim();
  const rawBody = positionals[1];
  if (!id || rawBody === undefined) {
    throw new Error(
      'Usage: pushdoc comment add <id> "<body>" [--quote "..."] [--heading "..."] [--json]'
    );
  }
  const body = rawBody.trim();
  if (!body) {
    throw new Error("Comment body cannot be empty.");
  }
  if (body.length > 10000) {
    throw new Error("Comment body cannot exceed 10000 characters.");
  }
  const anchorQuote = parseOptionalStringFlag(flags.quote, "--quote", 1000);
  const anchorHeading = parseOptionalStringFlag(flags.heading, "--heading", 200);

  const { url, token } = await requireSession(flags);
  const comment = await apiRequest<ArtifactComment>(
    url,
    `/api/artifacts/${encodeURIComponent(id)}/comments`,
    {
      method: "POST",
      token,
      body: {
        body,
        ...(anchorQuote !== undefined ? { anchorQuote } : {}),
        ...(anchorHeading !== undefined ? { anchorHeading } : {}),
      },
    }
  );

  if (flags.json) {
    console.log(JSON.stringify(comment, null, 2));
    return;
  }
  console.log(
    `Added comment ${comment.id} on ${id} (v${comment.revisionVersion})`
  );
}

async function cmdCommentReply(positionals: string[], flags: FlagMap) {
  const artifactId = positionals[0]?.trim();
  const commentId = positionals[1]?.trim();
  const rawBody = positionals[2];
  if (!artifactId || !commentId || rawBody === undefined) {
    throw new Error(
      'Usage: pushdoc comment reply <artifact-id> <comment-id> "<body>" [--resolve] [--json]'
    );
  }
  const body = rawBody.trim();
  if (!body) {
    throw new Error("Reply body cannot be empty.");
  }
  if (body.length > 10000) {
    throw new Error("Reply body cannot exceed 10000 characters.");
  }

  const { url, token } = await requireSession(flags);
  const reply = await apiRequest<ArtifactComment>(
    url,
    `/api/artifacts/${encodeURIComponent(artifactId)}/comments`,
    {
      method: "POST",
      token,
      body: { body, parentId: commentId },
    }
  );

  if (flags.resolve === true) {
    let resolvedComment: ArtifactComment;
    try {
      resolvedComment = await apiRequest<ArtifactComment>(
        url,
        `/api/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: "PATCH",
          token,
          body: { status: "resolved" },
        }
      );
    } catch (err) {
      if (err instanceof ApiError) {
        throw new ApiError(
          err.status,
          `Reply ${reply.id} posted, but failed to resolve comment ${commentId}: ${err.message}`,
          err.code,
          { ...(err.data ?? {}), reply }
        );
      }
      throw err;
    }

    if (flags.json) {
      console.log(
        JSON.stringify({ reply, comment: resolvedComment }, null, 2)
      );
      return;
    }
    console.log(`Replied to ${commentId} (${reply.id}) and resolved thread`);
    return;
  }

  if (flags.json) {
    console.log(JSON.stringify(reply, null, 2));
    return;
  }
  console.log(`Replied to ${commentId} (${reply.id})`);
}

async function cmdCommentSetStatus(
  positionals: string[],
  flags: FlagMap,
  status: "resolved" | "open"
) {
  const artifactId = positionals[0]?.trim();
  const commentId = positionals[1]?.trim();
  const verb = status === "resolved" ? "resolve" : "reopen";
  if (!artifactId || !commentId) {
    throw new Error(
      `Usage: pushdoc comment ${verb} <artifact-id> <comment-id> [--json]`
    );
  }

  const { url, token } = await requireSession(flags);
  const updated = await apiRequest<ArtifactComment>(
    url,
    `/api/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: "PATCH",
      token,
      body: { status },
    }
  );

  if (flags.json) {
    console.log(JSON.stringify(updated, null, 2));
    return;
  }
  console.log(
    `${status === "resolved" ? "Resolved" : "Reopened"} comment ${updated.id} on ${artifactId}`
  );
}

export async function cmdComment(positionals: string[], flags: FlagMap) {
  const [sub, ...rest] = positionals;
  if (sub === "add") {
    await cmdCommentAdd(rest, flags);
    return;
  }
  if (sub === "reply") {
    await cmdCommentReply(rest, flags);
    return;
  }
  if (sub === "resolve") {
    await cmdCommentSetStatus(rest, flags, "resolved");
    return;
  }
  if (sub === "reopen") {
    await cmdCommentSetStatus(rest, flags, "open");
    return;
  }
  throw new Error(
    `Unknown comment subcommand: ${sub ?? "(none)"}. Use add, reply, resolve, or reopen.`
  );
}

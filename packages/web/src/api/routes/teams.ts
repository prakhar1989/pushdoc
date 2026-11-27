import { Hono, type Context } from "hono";
import {
  CreateTeamInviteSchema,
  CreateTeamSchema,
  UpdateTeamMemberSchema,
  UpdateTeamSchema,
} from "@artifacts/shared";
import { requireAuth } from "../auth.js";
import { getAppOrigin, type AppEnv } from "../env.js";
import { ServiceError } from "../errors.js";
import {
  acceptTeamInviteService,
  createTeamInviteService,
  createTeamService,
  deleteTeamService,
  getTeamService,
  listTeamInvitesService,
  listTeamMembersService,
  listTeamsService,
  previewTeamInviteService,
  removeTeamMemberService,
  revokeTeamInviteService,
  updateTeamMemberRoleService,
  updateTeamService,
} from "../teams-service.js";

function handleTeamError(c: Context<AppEnv>, err: unknown) {
  if (err instanceof ServiceError) {
    if (err.code === "AUTH_REQUIRED") {
      return c.json({ error: err.message, code: "AUTH_REQUIRED" }, 401);
    }
    return c.json({ error: err.message, ...(err.data ?? {}) }, err.status);
  }
  throw err;
}

export const teamsRoutes = new Hono<AppEnv>();

// GET /api/teams — list teams the signed-in user belongs to
teamsRoutes.get("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  try {
    const teams = await listTeamsService(c.env.DB, user);
    return c.json({ teams });
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// POST /api/teams — create a new team workspace (creator becomes admin)
teamsRoutes.post("/", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = CreateTeamSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  try {
    const team = await createTeamService(c.env.DB, user, parsed.data);
    return c.json(team, 201);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// GET /api/teams/:team — get team summary by id or slug
teamsRoutes.get("/:team", requireAuth, async (c) => {
  const user = c.get("user")!;
  try {
    const team = await getTeamService(c.env.DB, user, c.req.param("team"));
    return c.json(team);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// PATCH /api/teams/:team — update team name, slug, or color (admin only)
teamsRoutes.patch("/:team", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateTeamSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  try {
    const team = await updateTeamService(
      c.env.DB,
      user,
      c.req.param("team"),
      parsed.data
    );
    return c.json(team);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// DELETE /api/teams/:team — delete team and all team-scoped resources (admin only)
teamsRoutes.delete("/:team", requireAuth, async (c) => {
  const user = c.get("user")!;
  try {
    const result = await deleteTeamService(
      c.env.DB,
      c.env.BUCKET,
      user,
      c.req.param("team")
    );
    return c.json(result);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// GET /api/teams/:team/members — list team members (any member)
teamsRoutes.get("/:team/members", requireAuth, async (c) => {
  const user = c.get("user")!;
  try {
    const members = await listTeamMembersService(
      c.env.DB,
      user,
      c.req.param("team")
    );
    return c.json({ members });
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// PATCH /api/teams/:team/members/:userId — update a member's role (admin only)
teamsRoutes.patch("/:team/members/:userId", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateTeamMemberSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  try {
    const member = await updateTeamMemberRoleService(
      c.env.DB,
      user,
      c.req.param("team"),
      c.req.param("userId"),
      parsed.data.role
    );
    return c.json(member);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// DELETE /api/teams/:team/members/:userId — remove member or leave team
teamsRoutes.delete("/:team/members/:userId", requireAuth, async (c) => {
  const user = c.get("user")!;
  try {
    const result = await removeTeamMemberService(
      c.env.DB,
      user,
      c.req.param("team"),
      c.req.param("userId")
    );
    return c.json(result);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// GET /api/teams/:team/invites — list active invites (admin only)
teamsRoutes.get("/:team/invites", requireAuth, async (c) => {
  const user = c.get("user")!;
  try {
    const invites = await listTeamInvitesService(
      c.env.DB,
      user,
      c.req.param("team")
    );
    return c.json({ invites });
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// POST /api/teams/:team/invites — create a revocable link or email-bound invite (admin only)
teamsRoutes.post("/:team/invites", requireAuth, async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => ({}));
  const parsed = CreateTeamInviteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      400
    );
  }

  const appOrigin = getAppOrigin(c.env, c.req.raw);
  try {
    const invite = await createTeamInviteService(
      c.env.DB,
      appOrigin,
      user,
      c.req.param("team"),
      parsed.data
    );
    return c.json(invite, 201);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// DELETE /api/teams/:team/invites/:inviteId — revoke an invite (admin only)
teamsRoutes.delete("/:team/invites/:inviteId", requireAuth, async (c) => {
  const user = c.get("user")!;
  try {
    const result = await revokeTeamInviteService(
      c.env.DB,
      user,
      c.req.param("team"),
      c.req.param("inviteId")
    );
    return c.json(result);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

export const invitesRoutes = new Hono<AppEnv>();

// GET /api/invites/:code — preview invite metadata (works before or after sign-in)
invitesRoutes.get("/:code", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  const user = c.get("user");
  try {
    const preview = await previewTeamInviteService(
      c.env.DB,
      c.req.param("code"),
      user
    );
    return c.json(preview);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

// POST /api/invites/:code/accept — join team using an invite code
invitesRoutes.post("/:code/accept", requireAuth, async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  const user = c.get("user")!;
  try {
    const result = await acceptTeamInviteService(
      c.env.DB,
      user,
      c.req.param("code")
    );
    return c.json(result);
  } catch (err) {
    return handleTeamError(c, err);
  }
});

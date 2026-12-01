import {
  FOLDER_COLORS,
  RESERVED_TEAM_SLUGS,
  generateArtifactId,
  generateTeamId,
  generateTeamInviteId,
  normalizeTeamSlug,
  type CreateTeamInput,
  type CreateTeamInviteInput,
  type CreateTeamTokenInput,
  type PendingTeamInvite,
  type TeamBotRole,
  type TeamInvitePreview,
  type TeamInviteSummary,
  type TeamMemberSummary,
  type TeamRole,
  type TeamSummary,
  type TeamTokenSummary,
  type UpdateTeamInput,
  type UserSummary,
} from "@artifacts/shared";
import { canManageTeam } from "./access.js";
import {
  generateInviteToken,
  generateTeamBearerToken,
  sha256Hex,
} from "./crypto.js";
import type { TeamTokenScope } from "./env.js";
import { ServiceError } from "./errors.js";
import {
  ensurePrimaryUserEmail,
  listUserEmails,
  maybeRefreshGitHubEmailsForUser,
  normalizeEmail,
} from "./user-emails.js";

const DEFAULT_EMAIL_INVITE_EXPIRY_DAYS = 7;

export interface TeamRow {
  id: string;
  slug: string;
  name: string;
  color: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface ResolvedTeamContext {
  team: TeamRow;
  role: TeamRole;
}

interface TeamListRow extends TeamRow {
  role: TeamRole;
  member_count: number;
  artifact_count: number;
}

interface TeamMemberRow {
  team_id: string;
  user_id: string;
  email: string;
  name: string | null;
  image: string | null;
  role: TeamRole;
  joined_at: number;
}

interface TeamInviteRow {
  id: string;
  team_id: string;
  token_hash: string | null;
  email: string | null;
  role: TeamRole;
  created_by: string;
  max_uses: number | null;
  use_count: number;
  expires_at: number | null;
  revoked_at: number | null;
  created_at: number;
}

interface TeamInviteWithTeamRow extends TeamInviteRow {
  team_slug: string;
  team_name: string;
  team_color: string | null;
}

function validateTeamSlug(raw: string): string {
  const slug = normalizeTeamSlug(raw);
  if (slug.length < 2) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "Team slug must be at least 2 alphanumeric characters"
    );
  }
  if (RESERVED_TEAM_SLUGS.has(slug)) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      `Team slug "${slug}" is reserved`
    );
  }
  return slug;
}

function serializeTeamSummary(row: TeamListRow): TeamSummary {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    color: row.color,
    role: row.role,
    memberCount: Number(row.member_count ?? 0),
    artifactCount: Number(row.artifact_count ?? 0),
    createdBy: row.created_by,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function serializeTeamInvite(
  row: TeamInviteRow,
  inviteUrl?: string
): TeamInviteSummary {
  return {
    id: row.id,
    teamId: row.team_id,
    role: row.role,
    email: row.email ?? null,
    maxUses: row.max_uses === null || row.max_uses === undefined ? null : Number(row.max_uses),
    useCount: Number(row.use_count ?? 0),
    expiresAt:
      row.expires_at === null || row.expires_at === undefined
        ? null
        : Number(row.expires_at),
    revokedAt:
      row.revoked_at === null || row.revoked_at === undefined
        ? null
        : Number(row.revoked_at),
    createdBy: row.created_by,
    createdAt: Number(row.created_at),
    ...(inviteUrl ? { inviteUrl } : {}),
  };
}

/**
 * Returns the user's role in a team, or null if not a member (or if teamId/userId is null).
 */
export async function getUserTeamRole(
  db: D1Database,
  teamId: string | null | undefined,
  userId: string | null | undefined
): Promise<TeamRole | null> {
  if (!teamId || !userId) return null;
  const row = await db
    .prepare(
      `SELECT role FROM team_members WHERE team_id = ? AND user_id = ?`
    )
    .bind(teamId, userId)
    .first<{ role: TeamRole }>();
  return row?.role ?? null;
}

/**
 * Resolves a team by either its `id` or `slug` and verifies the user is an active member.
 * Throws 404 if the team doesn't exist or 403 if the user is not a member.
 */
export async function resolveTeamForUser(
  db: D1Database,
  teamIdOrSlug: string,
  userId: string,
  teamTokenScope?: TeamTokenScope | null
): Promise<ResolvedTeamContext> {
  const key = teamIdOrSlug.trim();
  if (!key) {
    throw new ServiceError(400, "VALIDATION_ERROR", "Team identifier is required");
  }

  const team = await db
    .prepare(`SELECT * FROM teams WHERE id = ? OR LOWER(slug) = LOWER(?) LIMIT 1`)
    .bind(key, key)
    .first<TeamRow>();

  if (!team) {
    throw new ServiceError(404, "NOT_FOUND", "Team not found");
  }

  if (teamTokenScope) {
    if (teamTokenScope.kind === "personal") {
      throw new ServiceError(
        403,
        "FORBIDDEN",
        "This API token is scoped to your Personal workspace"
      );
    }
    if (teamTokenScope.kind === "team_bot") {
      if (team.id !== teamTokenScope.teamId) {
        throw new ServiceError(
          403,
          "FORBIDDEN",
          "Team bot token is confined to its assigned team"
        );
      }
      return { team, role: teamTokenScope.role };
    }
    if (team.id !== teamTokenScope.teamId) {
      throw new ServiceError(
        403,
        "FORBIDDEN",
        `This API token is scoped to team "${teamTokenScope.teamSlug}"`
      );
    }
  }

  const role = await getUserTeamRole(db, team.id, userId);
  if (!role) {
    throw new ServiceError(403, "FORBIDDEN", "You are not a member of this team");
  }

  return { team, role };
}

export async function listTeamsService(
  db: D1Database,
  actor: UserSummary,
  teamTokenScope?: TeamTokenScope | null
): Promise<TeamSummary[]> {
  if (teamTokenScope) {
    if (teamTokenScope.kind === "personal") {
      return [];
    }
    if (teamTokenScope.kind === "team_bot") {
      const team = await db
        .prepare(
          `SELECT t.*,
                  (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count,
                  (SELECT COUNT(*) FROM artifacts a
                   WHERE a.team_id = t.id AND a.visibility != 'private') AS artifact_count
           FROM teams t
           WHERE t.id = ?`
        )
        .bind(teamTokenScope.teamId)
        .first<Omit<TeamListRow, "role">>();
      if (!team) return [];
      return [serializeTeamSummary({ ...team, role: teamTokenScope.role })];
    }

    const team = await db
      .prepare(
        `SELECT t.*,
                tm.role AS role,
                (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count,
                (SELECT COUNT(*) FROM artifacts a
                 WHERE a.team_id = t.id AND (a.visibility != 'private' OR a.user_id = ?)) AS artifact_count
         FROM teams t
         INNER JOIN team_members tm ON tm.team_id = t.id AND tm.user_id = ?
         WHERE t.id = ?`
      )
      .bind(actor.id, actor.id, teamTokenScope.teamId)
      .first<TeamListRow>();
    if (!team) return [];
    return [serializeTeamSummary(team)];
  }

  const res = await db
    .prepare(
      `SELECT t.*,
              tm.role AS role,
              (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count,
              (SELECT COUNT(*) FROM artifacts a
               WHERE a.team_id = t.id AND (a.visibility != 'private' OR a.user_id = ?)) AS artifact_count
       FROM teams t
       INNER JOIN team_members tm ON tm.team_id = t.id AND tm.user_id = ?
       ORDER BY LOWER(t.name) ASC`
    )
    .bind(actor.id, actor.id)
    .all<TeamListRow>();

  return (res.results ?? []).map(serializeTeamSummary);
}

export async function getTeamService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string
): Promise<TeamSummary> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);

  const counts = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM team_members m WHERE m.team_id = ?) AS member_count,
         (SELECT COUNT(*) FROM artifacts a
          WHERE a.team_id = ? AND (a.visibility != 'private' OR a.user_id = ?)) AS artifact_count`
    )
    .bind(team.id, team.id, actor.id)
    .first<{ member_count: number; artifact_count: number }>();

  return serializeTeamSummary({
    ...team,
    role,
    member_count: Number(counts?.member_count ?? 1),
    artifact_count: Number(counts?.artifact_count ?? 0),
  });
}

export async function createTeamService(
  db: D1Database,
  actor: UserSummary,
  input: CreateTeamInput
): Promise<TeamSummary> {
  const name = input.name.trim();
  const slug = validateTeamSlug(input.slug ?? name);

  const existing = await db
    .prepare(`SELECT id FROM teams WHERE LOWER(slug) = LOWER(?)`)
    .bind(slug)
    .first<{ id: string }>();

  if (existing) {
    throw new ServiceError(
      409,
      "CONFLICT",
      `A team with slug "${slug}" already exists`
    );
  }

  let color: string | null = input.color ?? null;
  if (!color) {
    const countRow = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM team_members WHERE user_id = ?`)
      .bind(actor.id)
      .first<{ cnt: number }>();
    color = FOLDER_COLORS[Number(countRow?.cnt ?? 0) % FOLDER_COLORS.length];
  }

  const id = generateTeamId();
  const now = Date.now();

  await db.batch([
    db
      .prepare(
        `INSERT INTO teams (id, slug, name, color, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(id, slug, name, color, actor.id, now, now),
    db
      .prepare(
        `INSERT INTO team_members (team_id, user_id, role, joined_at)
         VALUES (?, ?, 'admin', ?)`
      )
      .bind(id, actor.id, now),
  ]);

  return {
    id,
    slug,
    name,
    color,
    role: "admin",
    memberCount: 1,
    artifactCount: 0,
    createdBy: actor.id,
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateTeamService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string,
  input: UpdateTeamInput
): Promise<TeamSummary> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can update team settings"
    );
  }

  const nextName = input.name !== undefined ? input.name.trim() : team.name;
  const nextSlug =
    input.slug !== undefined ? validateTeamSlug(input.slug) : team.slug;
  const nextColor = input.color !== undefined ? input.color : team.color;

  if (nextSlug.toLowerCase() !== team.slug.toLowerCase()) {
    const dup = await db
      .prepare(`SELECT id FROM teams WHERE LOWER(slug) = LOWER(?) AND id != ?`)
      .bind(nextSlug, team.id)
      .first<{ id: string }>();
    if (dup) {
      throw new ServiceError(
        409,
        "CONFLICT",
        `A team with slug "${nextSlug}" already exists`
      );
    }
  }

  const now = Date.now();
  await db
    .prepare(
      `UPDATE teams SET name = ?, slug = ?, color = ?, updated_at = ? WHERE id = ?`
    )
    .bind(nextName, nextSlug, nextColor, now, team.id)
    .run();

  return getTeamService(db, actor, team.id);
}

export async function deleteTeamService(
  db: D1Database,
  bucket: R2Bucket,
  actor: UserSummary,
  teamIdOrSlug: string
): Promise<{ ok: true; id: string }> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  if (!canManageTeam(role)) {
    throw new ServiceError(403, "FORBIDDEN", "Only team admins can delete a team");
  }

  // Collect R2 keys and artifact IDs before cascade delete
  const artifactRows = await db
    .prepare(`SELECT id, r2_key FROM artifacts WHERE team_id = ?`)
    .bind(team.id)
    .all<{ id: string; r2_key: string }>();

  const revisionRows = await db
    .prepare(
      `SELECT r.r2_key
       FROM artifact_revisions r
       INNER JOIN artifacts a ON a.id = r.artifact_id
       WHERE a.team_id = ?`
    )
    .bind(team.id)
    .all<{ r2_key: string }>();

  const keysToDelete = new Set<string>();
  const artifactIds: string[] = [];
  for (const row of artifactRows.results ?? []) {
    artifactIds.push(row.id);
    if (row.r2_key) keysToDelete.add(row.r2_key);
  }
  for (const row of revisionRows.results ?? []) {
    if (row.r2_key) keysToDelete.add(row.r2_key);
  }

  // Remove FTS entries for team artifacts and delete the team (cascades folders, artifacts, revisions, comments, members, invites)
  const stmts: D1PreparedStatement[] = artifactIds.map((aid) =>
    db.prepare(`DELETE FROM artifacts_fts WHERE artifact_id = ?`).bind(aid)
  );
  stmts.push(db.prepare(`DELETE FROM teams WHERE id = ?`).bind(team.id));
  await db.batch(stmts);

  // Best-effort R2 cleanup
  await Promise.allSettled(
    Array.from(keysToDelete).map((key) => bucket.delete(key))
  );

  return { ok: true, id: team.id };
}

export async function listTeamMembersService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string
): Promise<TeamMemberSummary[]> {
  const { team } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);

  const res = await db
    .prepare(
      `SELECT tm.team_id, tm.user_id, tm.role, tm.joined_at,
              u.email, u.name, u.image
       FROM team_members tm
       INNER JOIN user u ON u.id = tm.user_id
       WHERE tm.team_id = ?
       ORDER BY
         CASE tm.role WHEN 'admin' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END ASC,
         tm.joined_at ASC`
    )
    .bind(team.id)
    .all<TeamMemberRow>();

  return (res.results ?? []).map((r) => ({
    teamId: r.team_id,
    userId: r.user_id,
    email: r.email,
    name: r.name ?? null,
    image: r.image ?? null,
    role: r.role,
    joinedAt: Number(r.joined_at),
  }));
}

async function countTeamAdmins(db: D1Database, teamId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM team_members WHERE team_id = ? AND role = 'admin'`
    )
    .bind(teamId)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function updateTeamMemberRoleService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string,
  targetUserId: string,
  nextRole: TeamRole
): Promise<TeamMemberSummary> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can change member roles"
    );
  }

  const target = await db
    .prepare(
      `SELECT tm.team_id, tm.user_id, tm.role, tm.joined_at,
              u.email, u.name, u.image
       FROM team_members tm
       INNER JOIN user u ON u.id = tm.user_id
       WHERE tm.team_id = ? AND tm.user_id = ?`
    )
    .bind(team.id, targetUserId)
    .first<TeamMemberRow>();

  if (!target) {
    throw new ServiceError(404, "NOT_FOUND", "Team member not found");
  }

  if (target.role === "admin" && nextRole !== "admin") {
    const adminCount = await countTeamAdmins(db, team.id);
    if (adminCount <= 1) {
      throw new ServiceError(
        400,
        "VALIDATION_ERROR",
        "Cannot demote the last admin of a team"
      );
    }
  }

  await db
    .prepare(`UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?`)
    .bind(nextRole, team.id, targetUserId)
    .run();

  return {
    teamId: target.team_id,
    userId: target.user_id,
    email: target.email,
    name: target.name ?? null,
    image: target.image ?? null,
    role: nextRole,
    joinedAt: Number(target.joined_at),
  };
}

export async function removeTeamMemberService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string,
  targetUserId: string
): Promise<{ ok: true; userId: string }> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  const isSelf = actor.id === targetUserId;

  if (!isSelf && !canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can remove other members"
    );
  }

  const target = await db
    .prepare(
      `SELECT role FROM team_members WHERE team_id = ? AND user_id = ?`
    )
    .bind(team.id, targetUserId)
    .first<{ role: TeamRole }>();

  if (!target) {
    throw new ServiceError(404, "NOT_FOUND", "Team member not found");
  }

  if (target.role === "admin") {
    const adminCount = await countTeamAdmins(db, team.id);
    if (adminCount <= 1) {
      throw new ServiceError(
        400,
        "VALIDATION_ERROR",
        "Cannot remove the last admin of a team"
      );
    }
  }

  await db
    .prepare(`DELETE FROM team_members WHERE team_id = ? AND user_id = ?`)
    .bind(team.id, targetUserId)
    .run();

  return { ok: true, userId: targetUserId };
}

export async function listTeamInvitesService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string
): Promise<TeamInviteSummary[]> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can view team invites"
    );
  }

  const res = await db
    .prepare(
      `SELECT * FROM team_invites
       WHERE team_id = ? AND revoked_at IS NULL
       ORDER BY created_at DESC`
    )
    .bind(team.id)
    .all<TeamInviteRow>();

  return (res.results ?? []).map((row) => serializeTeamInvite(row));
}

export async function createTeamInviteService(
  db: D1Database,
  appOrigin: string,
  actor: UserSummary,
  teamIdOrSlug: string,
  input: CreateTeamInviteInput
): Promise<TeamInviteSummary & { code: string; inviteUrl: string }> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can create invites"
    );
  }

  const id = generateTeamInviteId();
  const code = generateInviteToken();
  const tokenHash = await sha256Hex(code);
  const email = input.email ? normalizeEmail(input.email) : null;
  const maxUses =
    input.maxUses !== undefined ? input.maxUses : email ? 1 : null;
  const now = Date.now();
  const effectiveExpiryDays =
    input.expiresInDays !== undefined
      ? input.expiresInDays
      : email
        ? DEFAULT_EMAIL_INVITE_EXPIRY_DAYS
        : null;
  const expiresAt =
    effectiveExpiryDays !== null
      ? now + effectiveExpiryDays * 24 * 60 * 60 * 1000
      : null;

  await db
    .prepare(
      `INSERT INTO team_invites
         (id, team_id, token_hash, email, role, created_by, max_uses, use_count, expires_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?)`
    )
    .bind(
      id,
      team.id,
      tokenHash,
      email,
      input.role,
      actor.id,
      maxUses,
      expiresAt,
      now
    )
    .run();

  const inviteUrl = `${appOrigin}/invite/${code}`;

  return {
    id,
    teamId: team.id,
    role: input.role,
    email,
    maxUses,
    useCount: 0,
    expiresAt,
    revokedAt: null,
    createdBy: actor.id,
    createdAt: now,
    code,
    inviteUrl,
  };
}

export async function regenerateTeamInviteService(
  db: D1Database,
  appOrigin: string,
  actor: UserSummary,
  teamIdOrSlug: string,
  inviteId: string
): Promise<TeamInviteSummary & { code: string; inviteUrl: string }> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can regenerate invite links"
    );
  }

  const existing = await db
    .prepare(
      `SELECT * FROM team_invites
       WHERE id = ? AND team_id = ? AND revoked_at IS NULL`
    )
    .bind(inviteId, team.id)
    .first<TeamInviteRow>();

  if (!existing) {
    throw new ServiceError(404, "NOT_FOUND", "Invite not found");
  }
  if (
    existing.max_uses !== null &&
    existing.max_uses !== undefined &&
    Number(existing.use_count ?? 0) >= Number(existing.max_uses)
  ) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite has already been used"
    );
  }

  const now = Date.now();
  const code = generateInviteToken();
  const tokenHash = await sha256Hex(code);
  const minExpiry = now + DEFAULT_EMAIL_INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
  const nextExpiresAt =
    existing.email || existing.expires_at !== null
      ? Math.max(Number(existing.expires_at ?? 0), minExpiry)
      : null;

  await db
    .prepare(
      `UPDATE team_invites
       SET token_hash = ?, expires_at = ?
       WHERE id = ? AND team_id = ? AND revoked_at IS NULL`
    )
    .bind(tokenHash, nextExpiresAt, inviteId, team.id)
    .run();

  const inviteUrl = `${appOrigin}/invite/${code}`;
  return {
    ...serializeTeamInvite(
      { ...existing, token_hash: tokenHash, expires_at: nextExpiresAt },
      inviteUrl
    ),
    code,
    inviteUrl,
  };
}

export async function revokeTeamInviteService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string,
  inviteId: string
): Promise<{ ok: true; id: string }> {
  const { team, role } = await resolveTeamForUser(db, teamIdOrSlug, actor.id);
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can revoke invites"
    );
  }

  const now = Date.now();
  const res = await db
    .prepare(
      `UPDATE team_invites SET revoked_at = ?
       WHERE id = ? AND team_id = ? AND revoked_at IS NULL`
    )
    .bind(now, inviteId, team.id)
    .run();

  if ((res.meta?.changes ?? 0) === 0) {
    throw new ServiceError(404, "NOT_FOUND", "Invite not found");
  }

  return { ok: true, id: inviteId };
}

export async function listPendingTeamInvitesService(
  db: D1Database,
  actor: UserSummary,
  options?: { fetchImpl?: typeof fetch }
): Promise<{ invites: PendingTeamInvite[]; checkedEmails: string[] }> {
  await ensurePrimaryUserEmail(db, actor.id, actor.email);
  await maybeRefreshGitHubEmailsForUser(
    db,
    actor.id,
    actor.email,
    options?.fetchImpl
  );

  const now = Date.now();
  const [rows, checkedEmails] = await Promise.all([
    db
      .prepare(
        `SELECT ti.*, t.slug AS team_slug, t.name AS team_name, t.color AS team_color
         FROM team_invites ti
         INNER JOIN teams t ON t.id = ti.team_id
         WHERE ti.revoked_at IS NULL
           AND ti.email IS NOT NULL
           AND (ti.expires_at IS NULL OR ti.expires_at > ?)
           AND (ti.max_uses IS NULL OR ti.use_count < ti.max_uses)
           AND LOWER(ti.email) IN (
             SELECT email FROM user_emails WHERE user_id = ?
           )
           AND NOT EXISTS (
             SELECT 1 FROM team_members tm
             WHERE tm.team_id = ti.team_id AND tm.user_id = ?
           )
         ORDER BY ti.created_at DESC`
      )
      .bind(now, actor.id, actor.id)
      .all<TeamInviteWithTeamRow>(),
    listUserEmails(db, actor.id, actor.email),
  ]);

  const invites: PendingTeamInvite[] = (rows.results ?? []).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    teamSlug: row.team_slug,
    teamName: row.team_name,
    teamColor: row.team_color ?? null,
    role: row.role,
    email: row.email!,
    expiresAt:
      row.expires_at === null || row.expires_at === undefined
        ? null
        : Number(row.expires_at),
    createdAt: Number(row.created_at),
  }));

  return { invites, checkedEmails };
}

export async function acceptPendingTeamInviteService(
  db: D1Database,
  actor: UserSummary,
  inviteId: string
): Promise<{ team: TeamSummary; alreadyMember: boolean }> {
  const invite = await db
    .prepare(
      `SELECT i.*, t.slug AS team_slug, t.name AS team_name, t.color AS team_color
       FROM team_invites i
       INNER JOIN teams t ON t.id = i.team_id
       WHERE i.id = ?`
    )
    .bind(inviteId)
    .first<TeamInviteWithTeamRow>();

  if (!invite || !invite.email) {
    throw new ServiceError(404, "NOT_FOUND", "Pending invite not found");
  }

  const existingRole = await getUserTeamRole(db, invite.team_id, actor.id);
  if (existingRole) {
    const team = await getTeamService(db, actor, invite.team_id);
    return { team, alreadyMember: true };
  }

  const now = Date.now();
  if (invite.revoked_at !== null && invite.revoked_at !== undefined) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite has been revoked"
    );
  }
  if (
    invite.expires_at !== null &&
    invite.expires_at !== undefined &&
    Number(invite.expires_at) <= now
  ) {
    throw new ServiceError(400, "VALIDATION_ERROR", "This invite has expired");
  }
  if (
    invite.max_uses !== null &&
    invite.max_uses !== undefined &&
    Number(invite.use_count ?? 0) >= Number(invite.max_uses)
  ) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite has already been used"
    );
  }

  await ensurePrimaryUserEmail(db, actor.id, actor.email);
  const checkedEmails = await listUserEmails(db, actor.id, actor.email);
  const targetEmail = normalizeEmail(invite.email);
  if (!checkedEmails.includes(targetEmail)) {
    const extraCount = Math.max(0, checkedEmails.length - 1);
    const extraNote =
      extraCount > 0
        ? ` (+${extraCount} verified email${extraCount === 1 ? "" : "s"} checked)`
        : "";
    throw new ServiceError(
      403,
      "FORBIDDEN",
      `Signed in as ${actor.email}${extraNote}. No verified email matches this invite for ${invite.email}. Ask your team admin for the direct invite link.`
    );
  }

  const updateRes = await db
    .prepare(
      `UPDATE team_invites
       SET use_count = use_count + 1,
           accepted_by_user_id = ?,
           accepted_at = ?
       WHERE id = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
         AND (max_uses IS NULL OR use_count < max_uses)`
    )
    .bind(actor.id, now, invite.id, now)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite is no longer valid"
    );
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO team_members (team_id, user_id, role, joined_at)
       VALUES (?, ?, ?, ?)`
    )
    .bind(invite.team_id, actor.id, invite.role, now)
    .run();

  const team = await getTeamService(db, actor, invite.team_id);
  return { team, alreadyMember: false };
}

async function lookupInviteByCode(
  db: D1Database,
  code: string
): Promise<TeamInviteWithTeamRow | null> {
  const trimmed = code.trim();
  if (!trimmed) return null;
  const tokenHash = await sha256Hex(trimmed);
  return db
    .prepare(
      `SELECT i.*, t.slug AS team_slug, t.name AS team_name, t.color AS team_color
       FROM team_invites i
       INNER JOIN teams t ON t.id = i.team_id
       WHERE i.token_hash = ?`
    )
    .bind(tokenHash)
    .first<TeamInviteWithTeamRow>();
}

export async function previewTeamInviteService(
  db: D1Database,
  code: string,
  actor?: UserSummary | null
): Promise<TeamInvitePreview> {
  const invite = await lookupInviteByCode(db, code);
  if (!invite) {
    throw new ServiceError(404, "NOT_FOUND", "Invite link is invalid");
  }

  const now = Date.now();
  const expired =
    invite.expires_at !== null &&
    invite.expires_at !== undefined &&
    Number(invite.expires_at) <= now;
  const revoked = invite.revoked_at !== null && invite.revoked_at !== undefined;
  const exhausted =
    invite.max_uses !== null &&
    invite.max_uses !== undefined &&
    Number(invite.use_count ?? 0) >= Number(invite.max_uses);

  let alreadyMember: boolean | undefined;
  let emailMatches: boolean | undefined;
  let checkedEmails: string[] | undefined;

  if (actor) {
    const [existingRole, emails] = await Promise.all([
      getUserTeamRole(db, invite.team_id, actor.id),
      listUserEmails(db, actor.id, actor.email),
    ]);
    alreadyMember = Boolean(existingRole);
    checkedEmails = emails;
    emailMatches = invite.email
      ? emails.includes(normalizeEmail(invite.email))
      : true;
  }

  return {
    teamId: invite.team_id,
    teamSlug: invite.team_slug,
    teamName: invite.team_name,
    teamColor: invite.team_color ?? null,
    role: invite.role,
    email: invite.email ?? null,
    expiresAt:
      invite.expires_at === null || invite.expires_at === undefined
        ? null
        : Number(invite.expires_at),
    expired,
    revoked,
    exhausted,
    ...(alreadyMember !== undefined ? { alreadyMember } : {}),
    ...(emailMatches !== undefined ? { emailMatches } : {}),
    ...(checkedEmails !== undefined ? { checkedEmails } : {}),
  };
}

export async function acceptTeamInviteService(
  db: D1Database,
  actor: UserSummary,
  code: string
): Promise<{ team: TeamSummary; alreadyMember: boolean }> {
  const invite = await lookupInviteByCode(db, code);
  if (!invite) {
    throw new ServiceError(404, "NOT_FOUND", "Invite link is invalid");
  }

  const existingRole = await getUserTeamRole(db, invite.team_id, actor.id);
  if (existingRole) {
    const team = await getTeamService(db, actor, invite.team_id);
    return { team, alreadyMember: true };
  }

  const now = Date.now();
  if (invite.revoked_at !== null && invite.revoked_at !== undefined) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite link has been revoked"
    );
  }
  if (
    invite.expires_at !== null &&
    invite.expires_at !== undefined &&
    Number(invite.expires_at) <= now
  ) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite link has expired"
    );
  }
  if (
    invite.max_uses !== null &&
    invite.max_uses !== undefined &&
    Number(invite.use_count ?? 0) >= Number(invite.max_uses)
  ) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite link has reached its maximum uses"
    );
  }

  // Possession of the high-entropy, single-use, expiring token authorizes
  // joining even if the signed-in account's email differs from invite.email.
  const updateRes = await db
    .prepare(
      `UPDATE team_invites
       SET use_count = use_count + 1,
           accepted_by_user_id = ?,
           accepted_at = ?
       WHERE id = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
         AND (max_uses IS NULL OR use_count < max_uses)`
    )
    .bind(actor.id, now, invite.id, now)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      "This invite link is no longer valid"
    );
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO team_members (team_id, user_id, role, joined_at)
       VALUES (?, ?, ?, ?)`
    )
    .bind(invite.team_id, actor.id, invite.role, now)
    .run();

  const team = await getTeamService(db, actor, invite.team_id);
  return { team, alreadyMember: false };
}

interface TeamTokenRow {
  id: string;
  team_id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  team_role: TeamBotRole;
  last_used_at: number | null;
  created_at: number;
}

export async function listTeamTokensService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string,
  teamTokenScope?: TeamTokenScope | null
): Promise<TeamTokenSummary[]> {
  const { team, role } = await resolveTeamForUser(
    db,
    teamIdOrSlug,
    actor.id,
    teamTokenScope
  );
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can view CI / bot tokens"
    );
  }

  const res = await db
    .prepare(
      `SELECT id, team_id, user_id, name, token_prefix, team_role, last_used_at, created_at
       FROM api_tokens
       WHERE team_id = ?
       ORDER BY created_at DESC`
    )
    .bind(team.id)
    .all<TeamTokenRow>();

  return (res.results ?? []).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    role: row.team_role,
    createdBy: row.user_id,
    lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    createdAt: Number(row.created_at),
  }));
}

export async function createTeamTokenService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string,
  input: CreateTeamTokenInput,
  teamTokenScope?: TeamTokenScope | null
): Promise<TeamTokenSummary & { token: string }> {
  const { team, role } = await resolveTeamForUser(
    db,
    teamIdOrSlug,
    actor.id,
    teamTokenScope
  );
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can create CI / bot tokens"
    );
  }

  const id = generateArtifactId();
  const rawToken = generateTeamBearerToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 16);
  const now = Date.now();

  await db
    .prepare(
      `INSERT INTO api_tokens (id, user_id, team_id, team_role, token_hash, token_prefix, name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      actor.id,
      team.id,
      input.role,
      tokenHash,
      tokenPrefix,
      input.name,
      now
    )
    .run();

  return {
    token: rawToken,
    id,
    teamId: team.id,
    name: input.name,
    tokenPrefix,
    role: input.role,
    createdBy: actor.id,
    lastUsedAt: null,
    createdAt: now,
  };
}

export async function revokeTeamTokenService(
  db: D1Database,
  actor: UserSummary,
  teamIdOrSlug: string,
  tokenId: string,
  teamTokenScope?: TeamTokenScope | null
): Promise<{ ok: true; id: string }> {
  const { team, role } = await resolveTeamForUser(
    db,
    teamIdOrSlug,
    actor.id,
    teamTokenScope
  );
  if (!canManageTeam(role)) {
    throw new ServiceError(
      403,
      "FORBIDDEN",
      "Only team admins can revoke CI / bot tokens"
    );
  }

  const res = await db
    .prepare(`DELETE FROM api_tokens WHERE id = ? AND team_id = ?`)
    .bind(tokenId, team.id)
    .run();

  if ((res.meta?.changes ?? 0) === 0) {
    throw new ServiceError(404, "NOT_FOUND", "Team token not found");
  }

  return { ok: true, id: tokenId };
}

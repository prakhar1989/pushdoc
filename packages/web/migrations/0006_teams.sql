-- Team workspaces, memberships, revocable/email invites, and team-scoped folders & artifacts
-- Custom D1 tables (no Better Auth organization plugin dependency)

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  color TEXT,
  created_by TEXT NOT NULL REFERENCES user(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);

CREATE TABLE IF NOT EXISTS team_invites (
  id TEXT PRIMARY KEY NOT NULL,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE,
  email TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  created_by TEXT NOT NULL REFERENCES user(id),
  max_uses INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_team_invites_team ON team_invites(team_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_team_invites_email ON team_invites(LOWER(email)) WHERE email IS NOT NULL;

-- Extend folders with optional team_id (NULL = Personal workspace)
ALTER TABLE folders ADD COLUMN team_id TEXT REFERENCES teams(id) ON DELETE CASCADE;

DROP INDEX IF EXISTS idx_folders_user_root_slug;
DROP INDEX IF EXISTS idx_folders_user_parent_slug;

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_personal_root_slug
  ON folders(user_id, slug)
  WHERE team_id IS NULL AND parent_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_personal_parent_slug
  ON folders(user_id, parent_id, slug)
  WHERE team_id IS NULL AND parent_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_team_root_slug
  ON folders(team_id, slug)
  WHERE team_id IS NOT NULL AND parent_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_team_parent_slug
  ON folders(team_id, parent_id, slug)
  WHERE team_id IS NOT NULL AND parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_folders_team_depth
  ON folders(team_id, depth, name)
  WHERE team_id IS NOT NULL;

-- Rebuild artifacts table to expand visibility CHECK to ('public', 'team', 'private')
-- and add team_id + last_edited_by while preserving all existing rows and child FKs.
PRAGMA foreign_keys = OFF;

CREATE TABLE artifacts_new (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  team_id TEXT REFERENCES teams(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('html', 'markdown')),
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'team', 'private')),
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  last_edit_source TEXT NOT NULL DEFAULT 'web',
  last_edited_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO artifacts_new (
  id, user_id, team_id, title, type, visibility, r2_key, size_bytes,
  folder_id, version, last_edit_source, last_edited_by, created_at, updated_at
)
SELECT
  id, user_id, NULL, title, type, visibility, r2_key, size_bytes,
  folder_id, version, last_edit_source, user_id, created_at, updated_at
FROM artifacts;

DROP TABLE artifacts;
ALTER TABLE artifacts_new RENAME TO artifacts;

CREATE INDEX IF NOT EXISTS idx_artifacts_user_updated
  ON artifacts(user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_artifacts_user_folder_updated
  ON artifacts(user_id, folder_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_artifacts_team_updated
  ON artifacts(team_id, updated_at DESC)
  WHERE team_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_artifacts_team_folder_updated
  ON artifacts(team_id, folder_id, updated_at DESC)
  WHERE team_id IS NOT NULL;

PRAGMA foreign_keys = ON;

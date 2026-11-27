-- Team-scoped CI / Bot API tokens (art_team_...) and 'ci' revision source

ALTER TABLE api_tokens ADD COLUMN team_id TEXT REFERENCES teams(id) ON DELETE CASCADE;
ALTER TABLE api_tokens ADD COLUMN team_role TEXT CHECK (team_role IN ('editor', 'viewer'));

CREATE INDEX IF NOT EXISTS idx_api_tokens_team
  ON api_tokens(team_id, created_at DESC)
  WHERE team_id IS NOT NULL;

-- Rebuild artifact_revisions to allow source = 'ci' and optional bot_token_id
PRAGMA foreign_keys = OFF;

CREATE TABLE artifact_revisions_new (
  id TEXT PRIMARY KEY NOT NULL,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  author_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  bot_token_id TEXT REFERENCES api_tokens(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'cli', 'mcp', 'ci')),
  message TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (artifact_id, version)
);

INSERT INTO artifact_revisions_new (
  id, artifact_id, version, title, r2_key, size_bytes, author_id, bot_token_id, source, message, created_at
)
SELECT
  id, artifact_id, version, title, r2_key, size_bytes, author_id, NULL, source, message, created_at
FROM artifact_revisions;

DROP TABLE artifact_revisions;
ALTER TABLE artifact_revisions_new RENAME TO artifact_revisions;

CREATE INDEX IF NOT EXISTS idx_revisions_artifact
  ON artifact_revisions(artifact_id, version DESC);

-- Rebuild artifact_comments to allow source = 'ci'
CREATE TABLE artifact_comments_new (
  id TEXT PRIMARY KEY NOT NULL,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES artifact_comments_new(id) ON DELETE CASCADE,
  revision_version INTEGER NOT NULL DEFAULT 1,
  author_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'cli', 'mcp', 'ci')),
  anchor_heading TEXT,
  anchor_quote TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO artifact_comments_new (
  id, artifact_id, parent_id, revision_version, author_id, source,
  anchor_heading, anchor_quote, body, status, resolved_by, resolved_at,
  created_at, updated_at
)
SELECT
  id, artifact_id, parent_id, revision_version, author_id, source,
  anchor_heading, anchor_quote, body, status, resolved_by, resolved_at,
  created_at, updated_at
FROM artifact_comments;

DROP TABLE artifact_comments;
ALTER TABLE artifact_comments_new RENAME TO artifact_comments;

CREATE INDEX IF NOT EXISTS idx_comments_artifact_status
  ON artifact_comments(artifact_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_comments_parent
  ON artifact_comments(parent_id);

PRAGMA foreign_keys = ON;

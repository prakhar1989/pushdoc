-- Versioning (immutable revision history) and owner-only threaded comments
ALTER TABLE artifacts ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE artifacts ADD COLUMN last_edit_source TEXT NOT NULL DEFAULT 'web';

CREATE TABLE IF NOT EXISTS artifact_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  author_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'cli', 'mcp')),
  message TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (artifact_id, version)
);

CREATE INDEX IF NOT EXISTS idx_revisions_artifact
  ON artifact_revisions(artifact_id, version DESC);

CREATE TABLE IF NOT EXISTS artifact_comments (
  id TEXT PRIMARY KEY NOT NULL,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES artifact_comments(id) ON DELETE CASCADE,
  revision_version INTEGER NOT NULL DEFAULT 1,
  author_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'cli', 'mcp')),
  anchor_heading TEXT,
  anchor_quote TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_artifact_status
  ON artifact_comments(artifact_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_comments_parent
  ON artifact_comments(parent_id);

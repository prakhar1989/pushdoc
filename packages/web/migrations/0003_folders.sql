-- Two-level nested folders (n = 2 max depth: project -> subfolder)
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth IN (1, 2)),
  color TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_user_root_slug
  ON folders(user_id, slug)
  WHERE parent_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_user_parent_slug
  ON folders(user_id, parent_id, slug)
  WHERE parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_folders_user_depth
  ON folders(user_id, depth, name);

ALTER TABLE artifacts ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_artifacts_user_folder_updated
  ON artifacts(user_id, folder_id, updated_at DESC);

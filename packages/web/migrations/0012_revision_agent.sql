-- Record which coding agent (e.g. claude, antigravity, codex, pi) created or edited a revision
ALTER TABLE artifacts ADD COLUMN last_edit_agent TEXT;
ALTER TABLE artifact_revisions ADD COLUMN agent TEXT;

CREATE INDEX IF NOT EXISTS idx_revisions_agent
  ON artifact_revisions(agent)
  WHERE agent IS NOT NULL;

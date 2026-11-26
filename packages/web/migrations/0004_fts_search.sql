-- Full-text search index (SQLite FTS5) for artifact titles and plain-text bodies
CREATE VIRTUAL TABLE IF NOT EXISTS artifacts_fts USING fts5(
  artifact_id UNINDEXED,
  user_id UNINDEXED,
  title,
  body,
  tokenize = 'porter unicode61'
);

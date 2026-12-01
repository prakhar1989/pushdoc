-- Workspace-scoped personal API tokens ('all' | 'personal' | 'team')
-- Personal tokens can be locked to the user's Personal workspace or a single Team workspace.
-- Team Bot Tokens continue to use `team_id` + `team_role` (and remain distinct from personal tokens).

ALTER TABLE api_tokens
  ADD COLUMN workspace_scope TEXT NOT NULL DEFAULT 'all'
  CHECK (workspace_scope IN ('all', 'personal', 'team'));

ALTER TABLE api_tokens
  ADD COLUMN scope_team_id TEXT REFERENCES teams(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_api_tokens_scope_team
  ON api_tokens(scope_team_id)
  WHERE scope_team_id IS NOT NULL;

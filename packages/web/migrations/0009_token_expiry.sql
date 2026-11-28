-- Optional auto-expiry for ephemeral personal API tokens (e.g., 1-click onboarding prompts)

ALTER TABLE api_tokens ADD COLUMN expires_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_api_tokens_expires
  ON api_tokens(expires_at)
  WHERE expires_at IS NOT NULL;

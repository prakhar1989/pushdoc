-- Verified user emails (primary + OAuth secondary emails) for multi-email invite matching
CREATE TABLE IF NOT EXISTS user_emails (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('primary', 'github', 'google')),
  is_primary INTEGER NOT NULL DEFAULT 0,
  verified_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, email)
);

CREATE INDEX IF NOT EXISTS idx_user_emails_email ON user_emails(email);

-- Backfill existing users so queries only need to consult user_emails
INSERT OR IGNORE INTO user_emails (user_id, email, source, is_primary, verified_at)
SELECT id, LOWER(TRIM(email)), 'primary', 1, CAST(unixepoch() AS INTEGER) * 1000
FROM user
WHERE email IS NOT NULL AND TRIM(email) != '';

-- Optional audit columns on team_invites for single-use invite acceptance
ALTER TABLE team_invites ADD COLUMN accepted_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL;
ALTER TABLE team_invites ADD COLUMN accepted_at INTEGER;

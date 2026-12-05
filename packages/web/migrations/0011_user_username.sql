-- Optional provider username (e.g. GitHub login) used as a short account handle in the CLI
ALTER TABLE user ADD COLUMN username TEXT;

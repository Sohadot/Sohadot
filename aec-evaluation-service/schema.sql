-- Dedicated private D1 database; never use the Hoax.ai survey database.
-- No names, emails, IP addresses, user agents, raw Turnstile tokens or credentials stored.
CREATE TABLE IF NOT EXISTS aec_engineering_evaluations (
  id TEXT PRIMARY KEY NOT NULL,
  consent_version TEXT NOT NULL CHECK(consent_version = '2026-12-10'),
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS aec_evaluations_created_at ON aec_engineering_evaluations(created_at);

-- Invitation-only participation: one row per issued code. Only the SHA-256 hash of the code is
-- stored; used_by is the receipt it was consumed for. Codes are issued with issue-invitations.mjs.
CREATE TABLE IF NOT EXISTS aec_invitations (
  code_hash TEXT PRIMARY KEY NOT NULL CHECK(length(code_hash) = 64),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by TEXT UNIQUE,
  CHECK((used_at IS NULL) = (used_by IS NULL))
) STRICT;

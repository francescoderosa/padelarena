CREATE TABLE IF NOT EXISTS avatar_skins (
  skin_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  prompt TEXT NOT NULL,
  generation_version INTEGER NOT NULL CHECK (generation_version > 0),
  event_start_at INTEGER,
  event_end_at INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (event_end_at IS NULL OR event_start_at IS NULL OR event_end_at > event_start_at)
);

INSERT INTO avatar_skins (
  skin_id, label, prompt, generation_version, event_start_at, event_end_at,
  enabled, created_at, updated_at
)
SELECT
  'santa',
  'Santa',
  'Preserve the exact identity, facial features, body proportions, full-body pose and centered composition of the person in the reference image. Dress the person in a tasteful Santa Claus outfit with seasonal details. Keep the entire body visible, preserve a clean transparent or neutral background, and add no text, logos, props covering the face, other people or additional characters.',
  1, NULL, 1799280000000, 1, 1796601600000, 1796601600000
WHERE NOT EXISTS (SELECT 1 FROM avatar_skins WHERE skin_id = 'santa');

INSERT INTO avatar_skins (
  skin_id, label, prompt, generation_version, event_start_at, event_end_at,
  enabled, created_at, updated_at
)
SELECT
  'elf',
  'Elf',
  'Preserve the exact identity, facial features, body proportions, full-body pose and centered composition of the person in the reference image. Dress the person in a tasteful Christmas elf outfit with seasonal details. Keep the entire body visible, preserve a clean transparent or neutral background, and add no text, logos, props covering the face, other people or additional characters.',
  1, NULL, 1799280000000, 1, 1796601600000, 1796601600000
WHERE NOT EXISTS (SELECT 1 FROM avatar_skins WHERE skin_id = 'elf');

CREATE TABLE IF NOT EXISTS avatar_source_assets (
  club_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  eligibility_status TEXT NOT NULL CHECK (eligibility_status IN ('eligible', 'ineligible')),
  reason_code TEXT,
  asset_path TEXT,
  sha256 TEXT,
  byte_size INTEGER,
  mime_type TEXT,
  manifest_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (club_id, player_id),
  CHECK (
    (eligibility_status = 'eligible'
      AND reason_code IS NULL
      AND asset_path IS NOT NULL
      AND length(sha256) = 64
      AND byte_size > 0
       AND mime_type = 'image/webp')
    OR
    (eligibility_status = 'ineligible' AND reason_code IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS avatar_generations (
  generation_id TEXT PRIMARY KEY,
  club_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  skin_id TEXT NOT NULL REFERENCES avatar_skins(skin_id),
  generation_version INTEGER NOT NULL CHECK (generation_version > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
  r2_key TEXT,
  output_mime TEXT CHECK (output_mime IS NULL OR output_mime IN ('image/png', 'image/jpeg')),
  output_bytes INTEGER,
  output_sha256 TEXT,
  provider TEXT,
  provider_model TEXT,
  provider_request_id TEXT,
  provider_status_url TEXT,
  active_attempt_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  retry_authorized INTEGER NOT NULL DEFAULT 0 CHECK (retry_authorized IN (0, 1)),
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at INTEGER,
  fencing_token INTEGER NOT NULL DEFAULT 0,
  next_poll_at INTEGER,
  last_poll_at INTEGER,
  error_code TEXT,
  error_detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  failed_at INTEGER,
  UNIQUE (club_id, player_id, skin_id, generation_version),
  CHECK (status <> 'completed' OR (r2_key IS NOT NULL AND output_mime IS NOT NULL AND output_bytes > 0))
);

CREATE INDEX IF NOT EXISTS idx_avatar_generations_club_player
  ON avatar_generations(club_id, player_id, skin_id, generation_version);
CREATE INDEX IF NOT EXISTS idx_avatar_generations_recovery
  ON avatar_generations(status, lease_expires_at, next_poll_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_avatar_generations_provider_request
  ON avatar_generations(provider, provider_request_id)
  WHERE provider_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS avatar_attempts (
  attempt_id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES avatar_generations(generation_id),
  attempt_no INTEGER NOT NULL CHECK (attempt_no > 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'submitted', 'completed', 'failed', 'released')),
  billing_status TEXT NOT NULL CHECK (billing_status IN ('reserved', 'released', 'charged', 'unknown')),
  reserved_gems INTEGER NOT NULL CHECK (reserved_gems >= 0),
  provider_gems_charged INTEGER,
  estimated_cost_micros INTEGER NOT NULL,
  actual_cost_micros INTEGER,
  provider_request_id TEXT,
  request_payload_json TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  submitted_at INTEGER,
  completed_at INTEGER,
  UNIQUE (generation_id, attempt_no)
);

CREATE INDEX IF NOT EXISTS idx_avatar_attempts_generation
  ON avatar_attempts(generation_id, attempt_no);

CREATE TABLE IF NOT EXISTS avatar_budget_accounts (
  budget_id TEXT PRIMARY KEY,
  limit_gems INTEGER NOT NULL CHECK (limit_gems >= 0),
  reserved_gems INTEGER NOT NULL DEFAULT 0 CHECK (reserved_gems >= 0),
  spent_gems INTEGER NOT NULL DEFAULT 0 CHECK (spent_gems >= 0),
  released_gems INTEGER NOT NULL DEFAULT 0 CHECK (released_gems >= 0),
  updated_at INTEGER NOT NULL
);

INSERT INTO avatar_budget_accounts (
  budget_id, limit_gems, reserved_gems, spent_gems, released_gems, updated_at
)
SELECT 'global', 1080, 0, 0, 0, 1796601600000
WHERE NOT EXISTS (SELECT 1 FROM avatar_budget_accounts WHERE budget_id = 'global');

CREATE TABLE IF NOT EXISTS avatar_rate_windows (
  bucket_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE TABLE IF NOT EXISTS avatar_usage_events (
  event_id TEXT PRIMARY KEY,
  generation_id TEXT,
  attempt_id TEXT,
  club_id TEXT,
  player_id TEXT,
  skin_id TEXT,
  event_type TEXT NOT NULL,
  provider TEXT,
  duration_ms INTEGER,
  gems_charged INTEGER,
  estimated_cost_micros INTEGER,
  actual_cost_micros INTEGER,
  error_code TEXT,
  metadata_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_avatar_usage_events_club_created
  ON avatar_usage_events(club_id, created_at);
CREATE INDEX IF NOT EXISTS idx_avatar_usage_events_generation
  ON avatar_usage_events(generation_id, created_at);

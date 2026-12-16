ALTER TABLE avatar_source_assets RENAME TO avatar_source_assets_legacy;

CREATE TABLE avatar_source_assets (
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

INSERT INTO avatar_source_assets (
  club_id, player_id, eligibility_status, reason_code, asset_path, sha256,
  byte_size, mime_type, manifest_version, created_at, updated_at
)
WITH normalized AS (
  SELECT
    *,
    (
      eligibility_status = 'eligible'
      AND asset_path IS NOT NULL
      AND length(sha256) = 64
      AND byte_size > 0
      AND mime_type = 'image/webp'
    ) AS is_valid_webp
  FROM avatar_source_assets_legacy
)
SELECT
  club_id,
  player_id,
  CASE WHEN is_valid_webp THEN 'eligible' ELSE 'ineligible' END,
  CASE
    WHEN is_valid_webp THEN NULL
    ELSE COALESCE(reason_code, 'SOURCE_MIME_UNSUPPORTED')
  END,
  CASE WHEN is_valid_webp THEN asset_path ELSE NULL END,
  CASE WHEN is_valid_webp THEN sha256 ELSE NULL END,
  CASE WHEN is_valid_webp THEN byte_size ELSE NULL END,
  CASE WHEN is_valid_webp THEN mime_type ELSE NULL END,
  manifest_version,
  created_at,
  updated_at
FROM normalized;

DROP TABLE avatar_source_assets_legacy;

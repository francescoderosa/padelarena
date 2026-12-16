ALTER TABLE avatar_generations ADD COLUMN complete_r2_key TEXT;
ALTER TABLE avatar_generations ADD COLUMN complete_output_mime TEXT
  CHECK (complete_output_mime IS NULL OR complete_output_mime IN ('image/png', 'image/jpeg'));
ALTER TABLE avatar_generations ADD COLUMN complete_output_bytes INTEGER;
ALTER TABLE avatar_generations ADD COLUMN complete_output_sha256 TEXT;

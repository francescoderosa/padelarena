ALTER TABLE avatar_budget_accounts ADD COLUMN period_start INTEGER;
ALTER TABLE avatar_budget_accounts ADD COLUMN period_end INTEGER;
ALTER TABLE avatar_budget_accounts ADD COLUMN lifetime_spent_gems INTEGER NOT NULL DEFAULT 0;
ALTER TABLE avatar_budget_accounts ADD COLUMN lifetime_limit_gems INTEGER;

CREATE TABLE IF NOT EXISTS avatar_provider_pricing (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  pricing_json TEXT NOT NULL,
  credit_usd_micros INTEGER NOT NULL DEFAULT 1000,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, model)
);

INSERT INTO avatar_provider_pricing (provider, model, pricing_json, credit_usd_micros, updated_at)
SELECT 'mage', 'mango-v3-turbo', '{"usdPerGemMicros":1000}', 1000, 1796601600000
WHERE NOT EXISTS (
  SELECT 1 FROM avatar_provider_pricing WHERE provider = 'mage' AND model = 'mango-v3-turbo'
);

INSERT INTO avatar_provider_pricing (provider, model, pricing_json, credit_usd_micros, updated_at)
SELECT 'cloudflare', '@cf/black-forest-labs/flux-2-klein-4b',
       '{"neuronsPerInputTile":5.37,"neuronsPerOutputTile":26.05,"usdPerNeuronMicros":11,"width":768,"height":960}',
       1000, 1796601600000
WHERE NOT EXISTS (
  SELECT 1 FROM avatar_provider_pricing
  WHERE provider = 'cloudflare' AND model = '@cf/black-forest-labs/flux-2-klein-4b'
);

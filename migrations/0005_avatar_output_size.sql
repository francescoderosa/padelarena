UPDATE avatar_provider_pricing
SET pricing_json = json_set(pricing_json, '$.width', 768, '$.height', 960),
    updated_at = 1796601600000
WHERE provider = 'cloudflare'
  AND model = '@cf/black-forest-labs/flux-2-klein-4b';

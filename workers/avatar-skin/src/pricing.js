export const DEFAULT_AVATAR_OUTPUT_DIMENSIONS = Object.freeze({ width: 768, height: 960 });

const DEFAULT_PRICING = {
  mage: { usdPerGemMicros: 1000, ...DEFAULT_AVATAR_OUTPUT_DIMENSIONS },
  cloudflare: {
    neuronsPerInputTile: 5.37,
    neuronsPerOutputTile: 26.05,
    usdPerNeuronMicros: 11,
    ...DEFAULT_AVATAR_OUTPUT_DIMENSIONS,
  },
};

export function defaultPricing(provider) {
  return DEFAULT_PRICING[provider] || null;
}

export async function loadPricing(env, provider, model) {
  const fallback = defaultPricing(provider);
  if (!env?.PUSH_DB) return fallback;
  try {
    const row = await env.PUSH_DB.prepare(
      'SELECT pricing_json FROM avatar_provider_pricing WHERE provider = ? AND model = ?',
    ).bind(provider, model).first();
    if (!row?.pricing_json) return fallback;
    return { ...fallback, ...JSON.parse(row.pricing_json) };
  } catch {
    return fallback;
  }
}

export function gemsToCredits(gems, usdPerGemMicros, creditUnitMicros) {
  if (!Number.isFinite(gems) || gems <= 0) return 0;
  return Math.max(0, Math.round((gems * usdPerGemMicros) / creditUnitMicros));
}

export function neuronsToCredits(neurons, usdPerNeuronMicros, creditUnitMicros) {
  if (!Number.isFinite(neurons) || neurons <= 0) return 0;
  return Math.max(1, Math.ceil((neurons * usdPerNeuronMicros) / creditUnitMicros));
}

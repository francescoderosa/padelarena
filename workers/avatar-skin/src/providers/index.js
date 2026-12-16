import { AvatarError } from '../http.js';
import { createCloudflareProvider } from './cloudflare.js';
import { createMageProvider } from './mage.js';
import { createMockProvider } from './mock.js';

export const PROVIDER_ADAPTERS = {
  mock: createMockProvider,
  mage: createMageProvider,
  cloudflare: createCloudflareProvider,
};

export function getProvider(env) {
  const name = env.AVATAR_PROVIDER || 'mock';
  const factory = PROVIDER_ADAPTERS[name];
  if (!factory) throw new AvatarError('SERVICE_NOT_CONFIGURED');
  if (env.ENVIRONMENT === 'production' && name === 'mock') throw new AvatarError('SERVICE_NOT_CONFIGURED');
  if (name === 'mage') {
    const configured = env.ALLOW_AVATAR_PROVIDER_LIVE === 'true'
      && typeof env.MAGE_API_KEY === 'string' && env.MAGE_API_KEY.length > 0
      && typeof env.MAGE_API_BASE_URL === 'string' && env.MAGE_API_BASE_URL.startsWith('https://')
      && env.MAGE_MODEL_ID === 'mango-v3-turbo'
      && String(env.MAGE_OUTPUT_HOSTS || '').trim();
    if (!configured) throw new AvatarError('SERVICE_NOT_CONFIGURED');
  }
  if (name === 'cloudflare') {
    const configured = env.ALLOW_AVATAR_PROVIDER_LIVE === 'true'
      && typeof env.AI?.run === 'function'
      && typeof env.IMAGES?.input === 'function';
    if (!configured) throw new AvatarError('SERVICE_NOT_CONFIGURED');
  }
  if (env.ENVIRONMENT === 'test' && name === 'mock' && env.AVATAR_TEST_PROVIDER) {
    return env.AVATAR_TEST_PROVIDER;
  }
  try {
    return factory(env);
  } catch {
    throw new AvatarError('SERVICE_NOT_CONFIGURED');
  }
}

import { sha256Hex } from '../images.js';
import { ProviderError } from './errors.js';

const VALID_PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), character => character.charCodeAt(0));
const requests = new Map();

export function createMockProvider(env) {
  const scenario = env.AVATAR_MOCK_SCENARIO || 'success_after_poll';
  const supported = new Set([
    'success_after_poll', 'pending', 'failed', 'cancelled', 'invalid_output',
    'oversized_output', 'timeout', 'submission_unknown',
  ]);
  if (!supported.has(scenario)) throw new Error('AVATAR_MOCK_SCENARIO non valido');

  return {
    name: 'mock',
    model: 'mock-v1',
    async submit({ idempotencyKey }) {
      const digest = await sha256Hex(new TextEncoder().encode(idempotencyKey));
      const providerRequestId = `mock-${digest.slice(0, 32)}`;
      const existing = requests.get(providerRequestId);
      if (existing) {
        return { kind: 'accepted', providerRequestId, providerStatusUrl: `mock://status/${providerRequestId}`, gemsCharged: null };
      }
      requests.set(providerRequestId, { scenario, idempotencyKey });
      if (scenario === 'timeout' || scenario === 'submission_unknown') {
        throw new ProviderError('ambiguous_submission', 'PROVIDER_TIMEOUT', { providerRequestId: null });
      }
      return { kind: 'accepted', providerRequestId, providerStatusUrl: `mock://status/${providerRequestId}`, gemsCharged: null };
    },
    async getStatus({ providerRequestId }) {
      const request = requests.get(providerRequestId);
      if (!request) throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { chargeCertain: false });
      if (request.scenario === 'pending') return { kind: 'pending' };
      if (request.scenario === 'failed' || request.scenario === 'cancelled') {
        return {
          kind: 'failed',
          providerErrorCode: request.scenario === 'cancelled' ? 'PROVIDER_CANCELLED' : 'PROVIDER_FAILED',
          gemsCharged: 27,
          gemsRefunded: request.scenario === 'cancelled' ? 0 : 27,
          chargeCertain: true,
        };
      }
      return {
        kind: 'succeeded',
        outputRef: { scenario: request.scenario },
        gemsCharged: 27,
        gemsRefunded: 0,
        chargeCertain: true,
      };
    },
    async downloadOutput({ outputRef }) {
      if (outputRef.scenario === 'invalid_output') {
        return new Response('<html>not an image</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      if (outputRef.scenario === 'oversized_output') {
        return new Response(new Uint8Array(5 * 1024 * 1024 + 1), { status: 200 });
      }
      return new Response(VALID_PNG.slice(), { status: 200, headers: { 'Content-Type': 'image/png' } });
    },
  };
}

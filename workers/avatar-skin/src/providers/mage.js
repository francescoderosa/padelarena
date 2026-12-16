import { creditUnitMicros } from '../config.js';
import { gemsToCredits, loadPricing } from '../pricing.js';
import { AvatarProvider } from './base.js';
import { ProviderError } from './errors.js';

const EXPECTED_GEMS = 27;

function requireRequestObject(payload, baseUrl) {
  const request = payload?.request && typeof payload.request === 'object' ? payload.request : payload;
  if (!request || typeof request.request_id !== 'string' || typeof request.status_url !== 'string') {
    throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { chargeCertain: false });
  }
  const statusUrl = new URL(request.status_url);
  const base = new URL(baseUrl);
  if (statusUrl.origin !== base.origin
    || statusUrl.protocol !== 'https:'
    || statusUrl.pathname !== `/v1/requests/${encodeURIComponent(request.request_id)}/status`) {
    throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { chargeCertain: false });
  }
  if (!Number.isSafeInteger(request.billing?.gems_charged) || request.billing.gems_charged < 0) {
    throw new ProviderError('ambiguous_submission', 'PROVIDER_UNAVAILABLE', { providerRequestId: request.request_id });
  }
  return request;
}

function providerErrorFromResponse(response, payload, submitting) {
  const error = payload?.error || {};
  const requestId = typeof error.request_id === 'string' ? error.request_id : null;
  const code = typeof error.code === 'string' ? error.code.slice(0, 64) : 'PROVIDER_UNAVAILABLE';
  const ambiguous = response.status === 408 || response.status === 429 || response.status >= 500;
  if (submitting && ambiguous) {
    return new ProviderError('ambiguous_submission', response.status === 408 ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNAVAILABLE', {
      providerRequestId: requestId,
    });
  }
  return new ProviderError('definite_failure', code.toUpperCase().replace(/[^A-Z0-9_]/g, '_'), {
    providerRequestId: requestId,
    gemsCharged: Number.isSafeInteger(payload?.billing?.gems_charged) ? payload.billing.gems_charged : 0,
    gemsRefunded: Number.isSafeInteger(payload?.billing?.gems_refunded) ? payload.billing.gems_refunded : 0,
    chargeCertain: !ambiguous,
  });
}

async function parseJson(response) {
  try {
    return await response.json();
  } catch (error) {
    throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { cause: error });
  }
}

async function mageFetch(url, options, submitting) {
  let response;
  try {
    response = await fetch(url, { ...options, redirect: 'manual' });
  } catch (error) {
    throw new ProviderError(submitting ? 'ambiguous_submission' : 'pending', 'PROVIDER_TIMEOUT', { cause: error });
  }
  const payload = await parseJson(response);
  if (!response.ok) throw providerErrorFromResponse(response, payload, submitting);
  return payload;
}

function outputReference(request) {
  const result = request.result;
  if (!result || result.type !== 'image' || typeof result.url !== 'string') {
    throw new ProviderError('invalid_output', 'PROVIDER_OUTPUT_INVALID', {
      gemsCharged: request.billing.gems_charged,
      gemsRefunded: request.billing.gems_refunded || 0,
      chargeCertain: true,
    });
  }
  const expiresAt = result.expires_at ? Date.parse(result.expires_at) : null;
  if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
    throw new ProviderError('invalid_output', 'OUTPUT_RETENTION_EXPIRED', {
      gemsCharged: request.billing.gems_charged,
      gemsRefunded: request.billing.gems_refunded || 0,
      chargeCertain: true,
    });
  }
  return { url: result.url, expiresAt };
}

export class MageProvider extends AvatarProvider {
  constructor(env) {
    super(env);
    this.name = 'mage';
    this.model = env.MAGE_MODEL_ID;
    this.isAsynchronous = true;
    this.baseUrl = env.MAGE_API_BASE_URL.replace(/\/$/, '');
    this.apiKey = env.MAGE_API_KEY;
    this.outputHosts = String(env.MAGE_OUTPUT_HOSTS || '').split(',').map(value => value.trim()).filter(Boolean);
    this.authHeaders = { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' };
  }

  async pricing() {
    if (!this._pricing) this._pricing = await loadPricing(this.env, 'mage', this.model);
    return this._pricing;
  }

  async toCredits(gems) {
    const pricing = await this.pricing();
    return gemsToCredits(gems, pricing.usdPerGemMicros, creditUnitMicros(this.env));
  }

  async convertError(error) {
    if (error instanceof ProviderError) {
      if (Number.isSafeInteger(error.gemsCharged)) error.gemsCharged = await this.toCredits(error.gemsCharged);
      if (Number.isSafeInteger(error.gemsRefunded)) error.gemsRefunded = await this.toCredits(error.gemsRefunded);
    }
    return error;
  }

  reserveCredits() {
    return this.toCredits(EXPECTED_GEMS);
  }

  assertStatusUrl(value) {
    const url = new URL(value);
    const base = new URL(this.baseUrl);
    if (url.protocol !== 'https:' || url.origin !== base.origin) {
      throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE');
    }
    return url.href;
  }

  async submit({ sourceUrl, prompt, generationVersion, idempotencyKey, signal }) {
    try {
      const payload = await mageFetch(`${this.baseUrl}/v1/mango/generate`, {
        method: 'POST',
        headers: { ...this.authHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          model_id: this.model,
          prompt,
          image: sourceUrl,
          resolution: '1K',
          aspect_ratio: '4:5',
        }),
        signal: signal || AbortSignal.timeout(15000),
      }, true);
      const request = requireRequestObject(payload, this.baseUrl);
      return {
        kind: 'accepted',
        providerRequestId: request.request_id,
        providerStatusUrl: request.status_url,
        gemsCharged: await this.toCredits(request.billing.gems_charged),
      };
    } catch (error) {
      throw await this.convertError(error);
    }
  }

  async getStatus({ providerRequestId, providerStatusUrl, signal }) {
    try {
      const statusUrl = new URL(this.assertStatusUrl(providerStatusUrl));
      if (statusUrl.pathname !== `/v1/requests/${encodeURIComponent(providerRequestId)}/status`) {
        throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE');
      }
      const payload = await mageFetch(statusUrl.href, {
        method: 'GET', headers: this.authHeaders, signal: signal || AbortSignal.timeout(15000),
      }, false);
      const request = requireRequestObject(payload, this.baseUrl);
      if (request.request_id !== providerRequestId) throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE');
      const gemsCharged = await this.toCredits(request.billing.gems_charged);
      const gemsRefunded = await this.toCredits(
        Number.isSafeInteger(request.billing.gems_refunded) ? request.billing.gems_refunded : 0,
      );
      if (request.status === 'queued' || request.status === 'in_progress') return { kind: 'pending', gemsCharged };
      if (request.status === 'completed') {
        return {
          kind: 'succeeded',
          outputRef: outputReference(request),
          gemsCharged,
          gemsRefunded,
          chargeCertain: true,
        };
      }
      if (request.status === 'failed' || request.status === 'cancelled') {
        return {
          kind: 'failed',
          providerErrorCode: request.status === 'cancelled'
            ? 'PROVIDER_CANCELLED'
            : String(request.error?.code || 'PROVIDER_FAILED').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64),
          gemsCharged,
          gemsRefunded,
          chargeCertain: true,
        };
      }
      throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { gemsCharged, gemsRefunded, chargeCertain: true });
    } catch (error) {
      throw await this.convertError(error);
    }
  }

  async downloadOutput({ outputRef, signal }) {
    let url;
    try { url = new URL(outputRef.url); } catch (error) {
      throw new ProviderError('invalid_output', 'PROVIDER_OUTPUT_INVALID', { cause: error });
    }
    if (url.protocol !== 'https:' || !this.outputHosts.includes(url.hostname)) {
      throw new ProviderError('invalid_output', 'OUTPUT_DOWNLOAD_FAILED');
    }
    if (outputRef.expiresAt && outputRef.expiresAt <= Date.now()) {
      throw new ProviderError('invalid_output', 'OUTPUT_RETENTION_EXPIRED');
    }
    let response;
    try {
      response = await fetch(url.href, { redirect: 'manual', signal: signal || AbortSignal.timeout(20000) });
    } catch (error) {
      throw new ProviderError('invalid_output', 'OUTPUT_DOWNLOAD_FAILED', { cause: error });
    }
    if (response.status === 404 || response.status === 410) {
      throw new ProviderError('invalid_output', 'OUTPUT_RETENTION_EXPIRED');
    }
    if (!response.ok) throw new ProviderError('invalid_output', 'OUTPUT_DOWNLOAD_FAILED');
    return response;
  }
}

export function createMageProvider(env) {
  return new MageProvider(env);
}

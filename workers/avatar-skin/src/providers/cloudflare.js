import { creditUnitMicros } from '../config.js';
import { detectOutputMime, ensureStorableOutput } from '../images.js';
import { loadPricing, neuronsToCredits } from '../pricing.js';
import { AvatarProvider } from './base.js';
import { ProviderError } from './errors.js';

const DEFAULT_MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const MAX_INPUT_DIMENSION = 511;

function tilesFor(size) {
  return Math.max(1, Math.ceil(size / 512));
}

function decodeBase64(value) {
  const normalized = String(value).replace(/^data:[^;]+;base64,/i, '');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function isSafetyFilterError(error) {
  return [error?.message, error?.code, error?.internalCode, error?.cause?.message]
    .filter(value => typeof value === 'string')
    .some(value => /(?:output|prompt)\s+has\s+been\s+flagged/i.test(value));
}

export class CloudflareProvider extends AvatarProvider {
  constructor(env) {
    super(env);
    this.name = 'cloudflare';
    this.model = env.CLOUDFLARE_MODEL_ID || DEFAULT_MODEL;
    this.isAsynchronous = false;
  }

  async pricing() {
    if (!this._pricing) this._pricing = await loadPricing(this.env, 'cloudflare', this.model);
    return this._pricing;
  }

  creditsFor(pricing, inputWidth = MAX_INPUT_DIMENSION, inputHeight = MAX_INPUT_DIMENSION) {
    const inputTiles = tilesFor(inputWidth) * tilesFor(inputHeight);
    const outputTiles = tilesFor(pricing.width) * tilesFor(pricing.height);
    const neurons = inputTiles * pricing.neuronsPerInputTile + outputTiles * pricing.neuronsPerOutputTile;
    return neuronsToCredits(neurons, pricing.usdPerNeuronMicros, creditUnitMicros(this.env));
  }

  async reserveCredits() {
    return this.creditsFor(await this.pricing());
  }

  async resize(bytes) {
    const images = this.env.IMAGES;
    if (!images?.input) return bytes;
    const inputMime = detectOutputMime(bytes) || 'image/png';
    const response = (await images
      .input(new Blob([bytes], { type: inputMime }).stream())
      .transform({ width: MAX_INPUT_DIMENSION, height: MAX_INPUT_DIMENSION, fit: 'scale-down' })
      .output({ format: 'image/png' })).response();
    return new Uint8Array(await response.arrayBuffer());
  }

  async submit({ sourceUrl, prompt, signal }) {
    const pricing = await this.pricing();
    let sourceResponse;
    try {
      if (sourceUrl.startsWith('r2://')) {
        const key = sourceUrl.slice('r2://'.length);
        const object = await this.env.AVATAR_SOURCE_BUCKET?.get(key);
        if (!object) throw new Error('R2 source object missing');
        sourceResponse = new Response(object.body, {
          headers: { 'Content-Type': object.httpMetadata?.contentType || 'image/webp' },
        });
      } else {
        sourceResponse = await fetch(sourceUrl, { redirect: 'manual', signal });
      }
    } catch (error) {
      throw new ProviderError('definite_failure', 'SOURCE_UNAVAILABLE', { cause: error, chargeCertain: false });
    }
    if (!sourceResponse.ok) {
      throw new ProviderError('definite_failure', 'SOURCE_UNAVAILABLE', { chargeCertain: false });
    }
    const sourceBytes = new Uint8Array(await sourceResponse.arrayBuffer());
    let inputBytes;
    try {
      inputBytes = await this.resize(sourceBytes);
    } catch (error) {
      throw new ProviderError('definite_failure', 'PROVIDER_INPUT_INVALID', { cause: error, chargeCertain: false });
    }
    const form = new FormData();
    form.append('prompt', prompt);
    form.append('width', String(pricing.width));
    form.append('height', String(pricing.height));
    form.append('input_image_0', new Blob([inputBytes], { type: 'image/png' }), 'source.png');
    const serialized = new Response(form);
    let response;
    try {
      response = await this.env.AI.run(this.model, {
        multipart: {
          body: serialized.body,
          contentType: serialized.headers.get('content-type'),
        },
      });
    } catch (error) {
      console.error('cloudflare-ai-run-failed', error instanceof Error ? error.message : String(error));
      if (isSafetyFilterError(error)) {
        throw new ProviderError('definite_failure', 'PROVIDER_CONTENT_FILTERED', {
          cause: error,
          chargeCertain: false,
          detail: 'ai_safety_filter',
        });
      }
      throw new ProviderError('ambiguous_submission', 'PROVIDER_UNAVAILABLE', { cause: error, detail: 'ai_run_failed' });
    }
    const providerErrors = Array.isArray(response?.errors) ? response.errors : [];
    if (response?.success === false || providerErrors.length > 0) {
      const providerError = providerErrors[0] || {};
      const providerCode = String(providerError.code ?? 'unknown').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32);
      const providerMessage = String(providerError.message ?? '').replace(/\s+/g, ' ').slice(0, 96);
      const detail = `ai_error:${providerCode}${providerMessage ? `:${providerMessage}` : ''}`.slice(0, 160);
      throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { chargeCertain: false, detail });
    }
    const responseKeys = response && typeof response === 'object' ? Object.keys(response).join(',') : typeof response;
    const encoded = response?.result?.image ?? response?.image;
    if (typeof encoded !== 'string' || encoded.length === 0) {
      throw new ProviderError('definite_failure', 'PROVIDER_OUTPUT_INVALID', { chargeCertain: false, detail: `empty_image:keys=${responseKeys}` });
    }
    let bytes;
    try {
      bytes = decodeBase64(encoded);
    } catch (error) {
      throw new ProviderError('definite_failure', 'PROVIDER_OUTPUT_INVALID', { cause: error, chargeCertain: false, detail: 'decode_failed' });
    }
    let mimeType = detectOutputMime(bytes);
    if (!mimeType) {
      throw new ProviderError('definite_failure', 'PROVIDER_OUTPUT_INVALID', { chargeCertain: false, detail: 'mime_unknown' });
    }
    try {
      const output = await ensureStorableOutput(this.env, {
        bytes,
        mimeType,
        byteSize: bytes.length,
        sha256: null,
      });
      bytes = output.bytes;
      mimeType = output.mimeType;
    } catch (error) {
      throw new ProviderError('definite_failure', 'PROVIDER_OUTPUT_INVALID', { cause: error, chargeCertain: false, detail: 'output_normalization_failed' });
    }
    return {
      kind: 'completed',
      output: new Response(bytes, { headers: { 'Content-Type': mimeType } }),
      gemsCharged: this.creditsFor(pricing),
    };
  }
}

export function createCloudflareProvider(env) {
  return new CloudflareProvider(env);
}

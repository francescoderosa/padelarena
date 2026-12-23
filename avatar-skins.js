(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AvatarSkins = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const API_BASE = '/api/avatar-skins';
  const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
  const MAX_ID_LENGTH = 128;
  const PERSISTED_STATUSES = new Set(['pending', 'completed', 'failed']);
  const EFFECTIVE_STATUSES = new Set([
    'scheduled', 'expired', 'unavailable', 'version_changed', 'ineligible',
    'pending', 'completed', 'failed',
  ]);
  const SKIN_AVAILABILITIES = new Set(['disabled', 'scheduled', 'active', 'expired']);
  const POLL_DELAYS_MS = Object.freeze([2000, 4000, 8000, 15000, 30000]);
  const FALLBACK_SKIN_CONTROLS = Object.freeze([
    { skinId: 'santa', label: 'Santa', missing: true },
    { skinId: 'elf', label: 'Elf', missing: true },
  ]);

  const AVATAR_CONTEXT_POLICIES = Object.freeze({
    profile: { type: 'complete', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-bottom' },
    fullscreen: { type: 'full', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-center' },
    ranking: { type: 'full', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-bottom' },
    'match-players': { type: 'closeup', allowSkin: true, fitClass: 'avatar-fit-cover', objectPositionClass: 'avatar-position-top' },
    'match-winner': { type: 'full', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-bottom' },
    'match-detail': { type: 'closeup', allowSkin: true, fitClass: 'avatar-fit-cover', objectPositionClass: 'avatar-position-top' },
    'team-preview': { type: 'full', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-bottom' },
    'tournament-matchup-preview': { type: 'full', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-bottom' },
    'tournament-winner': { type: 'full', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-bottom' },
    'player-selection': { type: 'closeup', allowSkin: true, fitClass: 'avatar-fit-cover', objectPositionClass: 'avatar-position-top' },
    roster: { type: 'closeup', allowSkin: false, fitClass: '', objectPositionClass: '' },
    'best-mates': { type: 'closeup', allowSkin: false, fitClass: '', objectPositionClass: '' },
    default: { type: 'full', allowSkin: true, fitClass: 'avatar-fit-contain', objectPositionClass: 'avatar-position-center' },
  });

  const AVATAR_ERROR_COPY = Object.freeze({
    CATALOG_UNAVAILABLE: 'Catalogo skin non disponibile. Riprova aprendo di nuovo il profilo; resta attivo l’avatar originale.',
    INVALID_RESPONSE: 'Il server ha restituito dati skin non validi. Nessuna modifica è stata salvata.',
    NETWORK_ERROR: 'Connessione non riuscita. Controlla la rete e riprova senza avviare altre generazioni.',
    INVALID_PAYLOAD: 'Richiesta skin non valida. Ricarica il catalogo e riprova.',
    INVALID_PLAYER_ID: 'Identificativo giocatore non valido.',
    INVALID_SKIN_ID: 'Skin non riconosciuta. Ricarica il catalogo.',
    INVALID_GENERATION_ID: 'Generazione skin non riconosciuta. Riapri il profilo per riconciliare lo stato.',
    GENERATION_VERSION_REQUIRED: 'Versione skin mancante. Ricarica il catalogo prima di generare.',
    PLAYER_NOT_FOUND: 'Giocatore non presente nel club. La generazione non è disponibile.',
    GENERATION_NOT_FOUND: 'Generazione non più disponibile. Viene mostrato l’avatar originale.',
    IMAGE_NOT_FOUND: 'Immagine skin non disponibile. Viene mostrato l’avatar originale.',
    GENERATION_VERSION_CHANGED: 'La skin è cambiata nel catalogo. Puoi richiedere la nuova versione; intanto resta l’originale.',
    GENERATION_FAILED: 'La generazione è fallita e non può essere ritentata automaticamente. Serve un reset autorizzato.',
    ATTEMPT_LIMIT_REACHED: 'Numero massimo di tentativi raggiunto. Non verranno avviate altre generazioni.',
    GENERATION_NOT_RESETTABLE: 'Questa generazione non può essere reimpostata.',
    LEASE_ACTIVE: 'La generazione è già in lavorazione. Nessun nuovo tentativo è stato avviato.',
    SKIN_SCHEDULED: 'Questa skin non è ancora disponibile. Il controllo resterà disabilitato fino all’inizio dell’evento.',
    SKIN_EXPIRED: 'Questa skin è scaduta. Resta visibile l’avatar originale.',
    SKIN_DISABLED: 'Questa skin è stata disattivata. Resta visibile l’avatar originale.',
    SOURCE_NOT_REGISTERED: 'Questo giocatore non ha un’immagine full-body registrata e idonea.',
    SOURCE_MISSING: 'Manca l’immagine full-body reale del giocatore. La generazione è disabilitata.',
    SOURCE_PLACEHOLDER: 'L’immagine full-body è un placeholder. Serve una foto reale prima di generare una skin.',
    SOURCE_DISABLED: 'L’immagine sorgente di questo giocatore è disabilitata.',
    SOURCE_METADATA_INVALID: 'I metadati dell’immagine sorgente non sono validi. La generazione è bloccata.',
    SOURCE_INTEGRITY_MISMATCH: 'L’immagine sorgente non coincide con quella verificata. La generazione è bloccata.',
    SOURCE_UNAVAILABLE: 'L’immagine sorgente non è raggiungibile. Nessuna generazione è stata avviata.',
    RATE_LIMITED: 'Troppe richieste in questa finestra. Attendi il tempo indicato prima di riprovare manualmente.',
    BUDGET_EXHAUSTED: 'Budget generazioni esaurito. Non sono stati avviati nuovi tentativi.',
    PROVIDER_UNAVAILABLE: 'Il servizio di generazione non è disponibile. Nessun retry automatico è stato avviato.',
    PROVIDER_CONTENT_FILTERED: 'Il provider ha rifiutato questa immagine o richiesta per il filtro di sicurezza. Non ritentare automaticamente.',
    PROVIDER_OUTPUT_INVALID: 'Il risultato generato non è valido. Resta visibile l’avatar originale.',
    PROVIDER_OUTPUT_TOO_LARGE: 'Il risultato generato supera il limite consentito. Resta visibile l’avatar originale.',
    OUTPUT_DOWNLOAD_FAILED: 'Download del risultato non riuscito. Resta visibile l’avatar originale.',
    OUTPUT_RETENTION_EXPIRED: 'Il risultato non è più recuperabile presso il servizio. Serve una generazione autorizzata.',
    ASSET_UNAVAILABLE: 'Asset skin non disponibile. Resta visibile l’avatar originale.',
    SERVICE_NOT_CONFIGURED: 'Le avatar skin non sono configurate in questo ambiente.',
    SOURCE_TIMEOUT: 'Tempo scaduto durante la verifica dell’immagine sorgente. Nessun retry automatico.',
    PROVIDER_TIMEOUT: 'Il servizio di generazione ha impiegato troppo tempo. Nessun nuovo tentativo automatico.',
    INTERNAL_ERROR: 'Errore interno durante l’operazione. Nessuna modifica skin è stata applicata.',
    CONTEXT_FORBIDDEN: 'Non hai accesso a questa funzione per il club corrente.',
    pending: 'Generazione in corso. L’avatar originale resta visibile fino al completamento verificato.',
    completed: 'Skin completata e verificata. La stessa immagine è usata nelle viste compatibili.',
    failed: 'Generazione non riuscita. Resta visibile l’avatar originale.',
    scheduled: 'Skin non ancora disponibile. Resta visibile l’avatar originale.',
    expired: 'Skin scaduta. Resta visibile l’avatar originale.',
    unavailable: 'Skin non disponibile. Resta visibile l’avatar originale.',
    version_changed: 'È disponibile una nuova versione della skin. L’originale resta attivo fino al nuovo completamento.',
    ineligible: 'Il giocatore non è idoneo alla generazione. Resta visibile l’avatar originale.',
  });

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function isValidId(value) {
    return typeof value === 'string'
      && value.length > 0
      && value.length <= MAX_ID_LENGTH
      && ID_PATTERN.test(value);
  }

  function isValidDateString(value) {
    return typeof value === 'string' && Number.isFinite(Date.parse(value));
  }

  function isNullableDateString(value) {
    return value === null || isValidDateString(value);
  }

  function isPositiveInteger(value) {
    return Number.isInteger(value) && value > 0;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function errorMessage(code) {
    return AVATAR_ERROR_COPY[code] || AVATAR_ERROR_COPY.INTERNAL_ERROR;
  }

  function normalizeAvatarSkin(value) {
    if (value === undefined || value === null || value === 'default') return null;
    if (!isRecord(value)
      || !isValidId(value.skinId)
      || !isValidId(value.generationId)
      || !isPositiveInteger(value.generationVersion)
      || !PERSISTED_STATUSES.has(value.status)
      || !isValidDateString(value.selectedAt)
      || !(value.errorCode === null || typeof value.errorCode === 'string')) {
      return null;
    }
    return {
      skinId: value.skinId,
      generationId: value.generationId,
      generationVersion: value.generationVersion,
      status: value.status,
      selectedAt: value.selectedAt,
      errorCode: value.errorCode,
    };
  }

  function normalizePlayers(players) {
    if (!Array.isArray(players)) return players;
    players.forEach(player => {
      if (!isRecord(player) || !Object.prototype.hasOwnProperty.call(player, 'avatarSkin')) return;
      const normalized = normalizeAvatarSkin(player.avatarSkin);
      if (normalized) player.avatarSkin = normalized;
      else delete player.avatarSkin;
    });
    return players;
  }

  function imageUrlFor(generationId, variant = 'full') {
    if (!isValidId(generationId)) return null;
    if (variant !== 'full' && variant !== 'complete') return null;
    const suffix = variant === 'complete' ? '&variant=complete' : '';
    return `${API_BASE}/image?generationId=${encodeURIComponent(generationId)}${suffix}`;
  }

  function normalizeImageUrl(value, generationId, variant = 'full') {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || value !== imageUrlFor(generationId, variant)) return undefined;
    return value;
  }

  function normalizeGeneration(value) {
    if (!isRecord(value)
      || !isValidId(value.generationId)
      || !isValidId(value.playerId)
      || !isValidId(value.skinId)
      || !isPositiveInteger(value.generationVersion)
      || !PERSISTED_STATUSES.has(value.status)
      || !EFFECTIVE_STATUSES.has(value.effectiveStatus)
      || !isNullableDateString(value.nextPollAt)
      || !isValidDateString(value.updatedAt)
      || !(value.errorCode === null || typeof value.errorCode === 'string')) {
      return null;
    }
    const imageUrl = normalizeImageUrl(value.imageUrl, value.generationId);
    const completeImageUrl = normalizeImageUrl(value.completeImageUrl, value.generationId, 'complete');
    if (imageUrl === undefined || completeImageUrl === undefined || (value.status === 'completed' && !imageUrl)) return null;
    return {
      generationId: value.generationId,
      playerId: value.playerId,
      skinId: value.skinId,
      generationVersion: value.generationVersion,
      status: value.status,
      effectiveStatus: value.effectiveStatus,
      imageUrl,
      completeImageUrl,
      nextPollAt: value.nextPollAt,
      errorCode: value.errorCode,
      updatedAt: value.updatedAt,
    };
  }

  function normalizeCatalog(value) {
    if (!isRecord(value)
      || value.apiVersion !== 1
      || !isValidDateString(value.serverTime)
      || !Array.isArray(value.skins)
      || !Array.isArray(value.players)
      || !Array.isArray(value.generations)) {
      return null;
    }

    const skins = [];
    const players = [];
    const generations = [];
    const skinIds = new Set();
    const playerIds = new Set();
    const generationIds = new Set();

    for (const skin of value.skins) {
      if (!isRecord(skin)
        || !isValidId(skin.skinId)
        || skinIds.has(skin.skinId)
        || typeof skin.label !== 'string'
        || !skin.label.trim()
        || !isPositiveInteger(skin.generationVersion)
        || typeof skin.enabled !== 'boolean'
        || !isNullableDateString(skin.startAt)
        || !isNullableDateString(skin.endAt)
        || !SKIN_AVAILABILITIES.has(skin.availability)) {
        return null;
      }
      skinIds.add(skin.skinId);
      skins.push({
        skinId: skin.skinId,
        label: skin.label,
        generationVersion: skin.generationVersion,
        enabled: skin.enabled,
        startAt: skin.startAt,
        endAt: skin.endAt,
        availability: skin.availability,
      });
    }

    for (const player of value.players) {
      if (!isRecord(player)
        || !isValidId(player.playerId)
        || playerIds.has(player.playerId)
        || typeof player.eligible !== 'boolean'
        || !(player.reasonCode === null || typeof player.reasonCode === 'string')) {
        return null;
      }
      playerIds.add(player.playerId);
      players.push({ playerId: player.playerId, eligible: player.eligible, reasonCode: player.reasonCode });
    }

    for (const rawGeneration of value.generations) {
      const generation = normalizeGeneration(rawGeneration);
      if (!generation || generationIds.has(generation.generationId)) return null;
      generationIds.add(generation.generationId);
      generations.push(generation);
    }

    return { apiVersion: 1, serverTime: value.serverTime, skins, players, generations };
  }

  function catalogSkin(catalog, skinId) {
    return catalog?.skins.find(skin => skin.skinId === skinId) || null;
  }

  function catalogEligibility(catalog, playerId) {
    const entry = catalog?.players.find(player => player.playerId === playerId);
    return entry || { playerId, eligible: false, reasonCode: 'SOURCE_NOT_REGISTERED' };
  }

  function skinAvailability(skin, catalog) {
    if (!skin || !skin.enabled || skin.availability === 'disabled') return 'unavailable';
    const now = Date.parse(catalog.serverTime);
    if (skin.availability === 'scheduled' || (skin.startAt && now < Date.parse(skin.startAt))) return 'scheduled';
    if (skin.availability === 'expired' || (skin.endAt && now >= Date.parse(skin.endAt))) return 'expired';
    return skin.availability === 'active' ? 'active' : 'unavailable';
  }

  function findGenerationForPlayer(player, catalog) {
    const selection = normalizeAvatarSkin(player?.avatarSkin);
    if (!selection || !catalog) return null;
    const generation = catalog.generations.find(item => item.generationId === selection.generationId);
    if (!generation
      || generation.playerId !== player.id
      || generation.skinId !== selection.skinId
      || generation.generationVersion !== selection.generationVersion) {
      return null;
    }
    return generation;
  }

  function deriveEffectiveStatus(player, catalog) {
    const selection = normalizeAvatarSkin(player?.avatarSkin);
    if (!selection) return 'default';
    if (!catalog) return 'unavailable';

    const skin = catalogSkin(catalog, selection.skinId);
    const availability = skinAvailability(skin, catalog);
    if (availability === 'unavailable') return 'unavailable';
    if (availability === 'scheduled') return 'scheduled';
    if (availability === 'expired') return 'expired';
    if (skin.generationVersion !== selection.generationVersion) return 'version_changed';
    if (!catalogEligibility(catalog, player.id).eligible) return 'ineligible';

    const generation = findGenerationForPlayer(player, catalog);
    if (!generation) {
      if (selection.status === 'pending') return 'pending';
      if (selection.status === 'failed') return 'failed';
      return 'unavailable';
    }
    if (['scheduled', 'expired', 'unavailable', 'version_changed', 'ineligible'].includes(generation.effectiveStatus)) {
      return generation.effectiveStatus;
    }
    if (generation.status === 'pending') return 'pending';
    if (generation.status === 'failed') return 'failed';
    if (generation.status === 'completed' && generation.effectiveStatus === 'completed') return 'completed';
    return 'unavailable';
  }

  let activeCatalog = null;

  function setCatalog(catalog) {
    activeCatalog = catalog || null;
  }

  function resolvePlayerImage(player, context = 'default', catalog = activeCatalog) {
    const policy = AVATAR_CONTEXT_POLICIES[context] || AVATAR_CONTEXT_POLICIES.default;
    const placeholderSrc = `assets/players/placeholder_${policy.type}.png`;
    const originalSrc = player
      ? `assets/players/${encodeURIComponent(String(player.id || ''))}_${policy.type}.webp`
      : placeholderSrc;
    const result = {
      src: originalSrc,
      originalSrc,
      placeholderSrc,
      fitClass: policy.fitClass,
      objectPositionClass: policy.objectPositionClass,
      usesGeneratedImage: false,
      effectiveStatus: player ? deriveEffectiveStatus(player, catalog) : 'unavailable',
      generationId: null,
    };
    if (!player || !policy.allowSkin || result.effectiveStatus !== 'completed') return result;

    const generation = findGenerationForPlayer(player, catalog);
    if (!generation || generation.status !== 'completed' || !generation.imageUrl) return result;
    const generatedImage = context === 'profile'
      ? (generation.completeImageUrl || generation.imageUrl)
      : generation.imageUrl;
    result.src = generatedImage;
    result.generationId = generation.generationId;
    result.usesGeneratedImage = true;
    return result;
  }

  function handleImageLoad(image) {
    const placeholder = image.nextElementSibling;
    if (!placeholder) return;
    placeholder.hidden = true;
    placeholder.style.display = 'none';
  }

  function handleImageError(image) {
    const placeholder = image.nextElementSibling;
    const originalSrc = image.dataset?.avatarOriginalSrc;
    const fallbackApplied = image.dataset?.avatarFallbackApplied === 'true';
    if (originalSrc && !fallbackApplied) {
      image.dataset.avatarFallbackApplied = 'true';
      image.classList.remove('skin-generated');
      image.hidden = false;
      if (placeholder) {
        placeholder.hidden = true;
        placeholder.style.display = 'none';
      }
      image.src = originalSrc;
      return;
    }
    image.hidden = true;
    if (placeholder) {
      placeholder.hidden = false;
      placeholder.style.display = 'inline-block';
    }
  }

  function playerImageMarkup(player, context = 'default', className = '', catalog = activeCatalog) {
    const image = resolvePlayerImage(player, context, catalog);
    if (!player) {
      return `<img class="${escapeHtml(className)}" src="${escapeHtml(image.placeholderSrc)}" alt="" aria-hidden="true">`;
    }
    const classes = [
      className,
      image.fitClass,
      image.objectPositionClass,
      image.usesGeneratedImage ? 'skin-generated' : '',
    ].filter(Boolean).join(' ');
    const fallbackData = image.usesGeneratedImage
      ? ` data-avatar-original-src="${escapeHtml(image.originalSrc)}"`
      : '';
    return `<img class="${escapeHtml(classes)}" src="${escapeHtml(image.src)}"${fallbackData} alt="" aria-hidden="true" onload="AvatarSkins.handleImageLoad(this)" onerror="AvatarSkins.handleImageError(this)"><img class="${escapeHtml(className)} player-image-placeholder" src="${escapeHtml(image.placeholderSrc)}" alt="" aria-hidden="true" hidden style="display:none">`;
  }

  class AvatarSkinApiError extends Error {
    constructor(message, options = {}) {
      super(message);
      this.name = 'AvatarSkinApiError';
      this.status = options.status || 0;
      this.code = options.code || 'INVALID_RESPONSE';
      this.retryable = options.retryable === true;
      this.details = isRecord(options.details) ? options.details : {};
      this.retryAfterMs = Number.isFinite(options.retryAfterMs) ? options.retryAfterMs : 0;
    }
  }

  function retryAfterMilliseconds(response, payload) {
    const header = Number(response.headers?.get?.('Retry-After'));
    if (Number.isFinite(header) && header >= 0) return Math.round(header * 1000);
    const bodyValue = Number(payload?.generation?.pollAfterMs ?? payload?.pollAfterMs ?? payload?.details?.retryAfterSeconds * 1000);
    return Number.isFinite(bodyValue) && bodyValue >= 0 ? bodyValue : 0;
  }

  function createClient(options = {}) {
    const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);

    async function request(path, init = {}) {
      if (!fetchImpl) throw new AvatarSkinApiError('Fetch non disponibile', { code: 'NETWORK_ERROR' });
      let response;
      try {
        response = await fetchImpl(path, {
          ...init,
          cache: 'no-store',
          headers: { Accept: 'application/json', ...(init.headers || {}) },
        });
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        throw new AvatarSkinApiError('Richiesta non riuscita', { code: 'NETWORK_ERROR' });
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new AvatarSkinApiError(payload?.error || `HTTP ${response.status}`, {
          status: response.status,
          code: payload?.code || 'INVALID_RESPONSE',
          retryable: payload?.retryable,
          details: payload?.details,
          retryAfterMs: retryAfterMilliseconds(response, payload),
        });
      }
      if (!isRecord(payload) || payload.apiVersion !== 1) {
        throw new AvatarSkinApiError('Risposta JSON non valida');
      }
      return { response, payload };
    }

    return {
      async catalog(requestOptions = {}) {
        const { payload } = await request(`${API_BASE}/catalog`, { method: 'GET', signal: requestOptions.signal });
        const catalog = normalizeCatalog(payload);
        if (!catalog) throw new AvatarSkinApiError('Catalogo non valido');
        return catalog;
      },

      async apply(playerId, skinId, expectedGenerationVersion, requestOptions = {}) {
        if (!isValidId(playerId) || !isValidId(skinId) || !isPositiveInteger(expectedGenerationVersion)) {
          throw new AvatarSkinApiError('Payload apply non valido', { code: 'INVALID_PAYLOAD' });
        }
        const { response, payload } = await request(`${API_BASE}/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ playerId, skinId, expectedGenerationVersion }),
          signal: requestOptions.signal,
        });
        if (![200, 202].includes(response.status)) throw new AvatarSkinApiError('Status apply non valido');
        const generation = normalizeGeneration(payload.generation);
        if (!generation
          || generation.playerId !== playerId
          || generation.skinId !== skinId
          || generation.generationVersion !== expectedGenerationVersion
          || (response.status === 200 && (generation.status !== 'completed' || generation.effectiveStatus !== 'completed'))
          || (response.status === 202 && generation.status !== 'pending')) {
          throw new AvatarSkinApiError('Generazione apply non coerente');
        }
        return { generation, httpStatus: response.status, pollAfterMs: retryAfterMilliseconds(response, payload) };
      },

      async status(generationId, requestOptions = {}) {
        if (!isValidId(generationId)) {
          throw new AvatarSkinApiError('Generation ID non valido', { code: 'INVALID_GENERATION_ID' });
        }
        const { response, payload } = await request(`${API_BASE}/status?generationId=${encodeURIComponent(generationId)}`, {
          method: 'GET',
          signal: requestOptions.signal,
        });
        if (!isValidDateString(payload.serverTime) || !isPositiveInteger(payload.currentGenerationVersion)) {
          throw new AvatarSkinApiError('Risposta status non valida');
        }
        const generation = normalizeGeneration(payload.generation);
        if (!generation || generation.generationId !== generationId) {
          throw new AvatarSkinApiError('Generazione status non coerente');
        }
        return {
          generation,
          serverTime: payload.serverTime,
          currentGenerationVersion: payload.currentGenerationVersion,
          pollAfterMs: retryAfterMilliseconds(response, payload),
        };
      },

      imageUrl: imageUrlFor,
    };
  }

  function publicErrorCode(error) {
    if (error?.name === 'AbortError') return null;
    return error?.code || 'NETWORK_ERROR';
  }

  class AvatarSkinController {
    constructor(options = {}) {
      this.client = options.client || createClient(options);
      this.getPlayer = options.getPlayer || (() => null);
      this.persist = options.persist || (() => false);
      this.onChange = options.onChange || (() => {});
      this.isProfileOpen = options.isProfileOpen || (playerId => this.activeProfileId === playerId);
      this.document = options.document ?? (typeof document !== 'undefined' ? document : null);
      this.navigator = options.navigator ?? (typeof navigator !== 'undefined' ? navigator : null);
      this.setTimeoutFn = options.setTimeoutFn || globalThis.setTimeout.bind(globalThis);
      this.clearTimeoutFn = options.clearTimeoutFn || globalThis.clearTimeout.bind(globalThis);
      this.now = options.now || Date.now;
      this.catalog = null;
      this.catalogError = null;
      this.intents = new Map();
      this.applying = new Map();
      this.errors = new Map();
      this.activeProfileId = null;
      this.pollTimer = null;
      this.pollSession = 0;
      this.pollStep = 0;
      this.pollInFlight = false;
      this.pollAbortController = null;
      this.pollAfterMs = 0;
      this.pollNotBefore = null;
    }

    nextIntent(playerId) {
      const intent = (this.intents.get(playerId) || 0) + 1;
      this.intents.set(playerId, intent);
      return intent;
    }

    isCurrentIntent(playerId, intent) {
      return this.intents.get(playerId) === intent;
    }

    setCatalog(catalog) {
      this.catalog = catalog;
      setCatalog(catalog);
    }

    async loadCatalog() {
      try {
        const catalog = await this.client.catalog();
        this.catalogError = null;
        this.setCatalog(catalog);
        this.onChange();
        return catalog;
      } catch (error) {
        this.catalogError = publicErrorCode(error) || 'CATALOG_UNAVAILABLE';
        this.setCatalog(null);
        this.onChange();
        return null;
      }
    }

    upsertGeneration(generation) {
      if (!this.catalog) return;
      const index = this.catalog.generations.findIndex(item => item.generationId === generation.generationId);
      if (index >= 0) this.catalog.generations[index] = generation;
      else this.catalog.generations.push(generation);
      setCatalog(this.catalog);
    }

    commitGeneration(playerId, generation, intent, requireSelectedGeneration = false) {
      if (!this.isCurrentIntent(playerId, intent)) return false;
      const player = this.getPlayer(playerId);
      const currentSelection = normalizeAvatarSkin(player?.avatarSkin);
      if (!player) return false;
      if (requireSelectedGeneration && currentSelection?.generationId !== generation.generationId) return false;
      const selection = normalizeAvatarSkin({
        skinId: generation.skinId,
        generationId: generation.generationId,
        generationVersion: generation.generationVersion,
        status: generation.status,
        selectedAt: currentSelection?.generationId === generation.generationId
          ? currentSelection.selectedAt
          : new Date(this.now()).toISOString(),
        errorCode: generation.errorCode,
      });
      if (!selection) return false;
      const persisted = this.persist(playerId, selection, { intent, generationId: generation.generationId });
      if (persisted === false) return false;
      this.errors.delete(playerId);
      this.onChange();
      return true;
    }

    skinControl(playerId, skin) {
      const player = this.getPlayer(playerId);
      if (!player) return { disabled: true, reason: errorMessage('PLAYER_NOT_FOUND'), code: 'PLAYER_NOT_FOUND' };
      if (!this.catalog) return { disabled: true, reason: errorMessage('CATALOG_UNAVAILABLE'), code: 'CATALOG_UNAVAILABLE' };
      if (skin.missing) return { disabled: true, reason: errorMessage('INVALID_SKIN_ID'), code: 'INVALID_SKIN_ID' };
      const eligibility = catalogEligibility(this.catalog, playerId);
      if (!eligibility.eligible) {
        return { disabled: true, reason: errorMessage(eligibility.reasonCode), code: eligibility.reasonCode };
      }
      const availability = skinAvailability(skin, this.catalog);
      if (availability !== 'active') {
        const code = availability === 'scheduled' ? 'SKIN_SCHEDULED' : availability === 'expired' ? 'SKIN_EXPIRED' : 'SKIN_DISABLED';
        return { disabled: true, reason: errorMessage(code), code };
      }
      const selection = normalizeAvatarSkin(player.avatarSkin);
      const applying = this.applying.get(playerId);
      if (applying?.skinId === skin.skinId) {
        return { disabled: true, reason: 'Richiesta in corso; attendi la risposta del server.', code: 'applying' };
      }
      if (selection?.skinId === skin.skinId && selection.generationVersion === skin.generationVersion) {
        if (selection.status === 'pending') return { disabled: true, reason: errorMessage('pending'), code: 'pending' };
        if (selection.status === 'failed') return { disabled: true, reason: errorMessage(selection.errorCode || 'GENERATION_FAILED'), code: selection.errorCode || 'GENERATION_FAILED' };
        if (selection.status === 'completed' && deriveEffectiveStatus(player, this.catalog) === 'completed') {
          return { disabled: true, reason: errorMessage('completed'), code: 'completed' };
        }
      }
      return { disabled: false, reason: '', code: null };
    }

    async apply(playerId, skinId) {
      if (!this.catalog) {
        this.errors.set(playerId, 'CATALOG_UNAVAILABLE');
        this.onChange();
        return { applied: false, code: 'CATALOG_UNAVAILABLE' };
      }
      const skin = catalogSkin(this.catalog, skinId);
      if (!skin) {
        this.errors.set(playerId, 'INVALID_SKIN_ID');
        this.onChange();
        return { applied: false, code: 'INVALID_SKIN_ID' };
      }
      const control = this.skinControl(playerId, skin);
      if (control.disabled) return { applied: false, code: control.code };

      const expectedGenerationVersion = skin.generationVersion;
      const intent = this.nextIntent(playerId);
      this.applying.set(playerId, { intent, skinId });
      this.errors.delete(playerId);
      this.stopPolling();
      this.onChange();

      try {
        const result = await this.client.apply(playerId, skinId, expectedGenerationVersion);
        if (!this.isCurrentIntent(playerId, intent)) return { applied: false, stale: true };
        this.upsertGeneration(result.generation);
        const saved = this.commitGeneration(playerId, result.generation, intent);
        this.applying.delete(playerId);
        if (saved && result.httpStatus === 202) {
          this.pollStep = 0;
          this.pollAfterMs = result.pollAfterMs;
          this.pollNotBefore = result.generation.nextPollAt;
          this.scheduleNextPoll();
        }
        return { applied: saved, ...result };
      } catch (error) {
        if (this.isCurrentIntent(playerId, intent)) {
          const code = publicErrorCode(error);
          if (code) {
            this.errors.set(playerId, code);
            this.handlePublicError(playerId, code, error);
            this.applying.delete(playerId);
            this.onChange();
          }
        }
        return { applied: false, code: publicErrorCode(error) };
      }
    }

    selectDefault(playerId) {
      const intent = this.nextIntent(playerId);
      this.applying.delete(playerId);
      this.errors.delete(playerId);
      this.stopPolling();
      const persisted = this.persist(playerId, null, { intent, generationId: null });
      this.onChange();
      return persisted !== false;
    }

    reconcileFromCatalog(playerId) {
      const player = this.getPlayer(playerId);
      const selection = normalizeAvatarSkin(player?.avatarSkin);
      if (!selection) return false;
      const generation = findGenerationForPlayer(player, this.catalog);
      if (!generation) return false;
      if (generation.status === selection.status && generation.errorCode === selection.errorCode) return false;
      const intent = this.intents.get(playerId) || this.nextIntent(playerId);
      return this.commitGeneration(playerId, generation, intent, true);
    }

    canPoll(playerId) {
      if (this.activeProfileId !== playerId || !this.isProfileOpen(playerId) || this.pollInFlight) return false;
      if (this.document && (this.document.hidden === true || this.document.visibilityState === 'hidden')) return false;
      if (this.navigator && this.navigator.onLine === false) return false;
      const selection = normalizeAvatarSkin(this.getPlayer(playerId)?.avatarSkin);
      return selection?.status === 'pending';
    }

    clearPollTimer() {
      if (this.pollTimer !== null) this.clearTimeoutFn(this.pollTimer);
      this.pollTimer = null;
    }

    stopPolling() {
      this.pollSession += 1;
      this.clearPollTimer();
      if (this.pollAbortController) this.pollAbortController.abort();
      this.pollAbortController = null;
      this.pollInFlight = false;
    }

    scheduleNextPoll() {
      this.clearPollTimer();
      const playerId = this.activeProfileId;
      if (!playerId || !this.canPoll(playerId)) return;
      const progressiveDelay = POLL_DELAYS_MS[Math.min(this.pollStep, POLL_DELAYS_MS.length - 1)];
      const serverDelay = Math.max(this.pollAfterMs, this.pollNotBefore ? Date.parse(this.pollNotBefore) - this.now() : 0);
      const delay = Math.max(progressiveDelay, serverDelay, 0);
      this.pollStep = Math.min(this.pollStep + 1, POLL_DELAYS_MS.length - 1);
      this.pollAfterMs = 0;
      this.pollTimer = this.setTimeoutFn(() => {
        this.pollTimer = null;
        this.pollOnce();
      }, delay);
      return delay;
    }

    async pollOnce() {
      const playerId = this.activeProfileId;
      if (!playerId || !this.canPoll(playerId)) return false;
      const player = this.getPlayer(playerId);
      const selection = normalizeAvatarSkin(player?.avatarSkin);
      if (!selection) return false;
      const generationId = selection.generationId;
      const intent = this.intents.get(playerId) || this.nextIntent(playerId);
      const session = this.pollSession;
      this.pollInFlight = true;
      this.pollAbortController = typeof AbortController === 'function' ? new AbortController() : null;

      try {
        const result = await this.client.status(generationId, { signal: this.pollAbortController?.signal });
        if (session !== this.pollSession || !this.isCurrentIntent(playerId, intent)) return false;
        const currentSelection = normalizeAvatarSkin(this.getPlayer(playerId)?.avatarSkin);
        if (currentSelection?.generationId !== generationId) return false;
        if (this.catalog) {
          this.catalog.serverTime = result.serverTime;
          const skin = catalogSkin(this.catalog, result.generation.skinId);
          if (skin) skin.generationVersion = result.currentGenerationVersion;
        }
        this.upsertGeneration(result.generation);
        const saved = this.commitGeneration(playerId, result.generation, intent, true);
        if (!saved) return false;
        this.pollAfterMs = result.pollAfterMs;
        this.pollNotBefore = result.generation.nextPollAt;
        if (result.generation.status !== 'pending'
          || deriveEffectiveStatus(this.getPlayer(playerId), this.catalog) !== 'pending') {
          this.stopPolling();
        } else {
          this.pollInFlight = false;
          this.scheduleNextPoll();
        }
        return true;
      } catch (error) {
        const code = publicErrorCode(error);
        if (code && session === this.pollSession && this.isCurrentIntent(playerId, intent)) {
          this.errors.set(playerId, code);
          this.handlePublicError(playerId, code, error, generationId);
          this.stopPolling();
          this.onChange();
        }
        return false;
      } finally {
        if (session === this.pollSession) {
          this.pollInFlight = false;
          this.pollAbortController = null;
        }
      }
    }

    async openProfile(playerId, options = {}) {
      this.activeProfileId = playerId;
      this.stopPolling();
      this.pollStep = 0;
      if (options.reloadCatalog !== false) await this.loadCatalog();
      if (this.activeProfileId !== playerId) return;
      this.reconcileFromCatalog(playerId);
      await this.pollOnce();
    }

    closeProfile(playerId) {
      if (playerId && this.activeProfileId !== playerId) return;
      this.activeProfileId = null;
      this.stopPolling();
    }

    handleVisibilityChange() {
      if (this.document && (this.document.hidden === true || this.document.visibilityState === 'hidden')) {
        this.stopPolling();
      } else if (this.activeProfileId) {
        this.pollOnce();
      }
    }

    handleOffline() {
      this.stopPolling();
    }

    handleOnline() {
      if (this.activeProfileId) this.pollOnce();
    }

    handlePublicError(playerId, code, error, generationId) {
      if (!this.catalog) return;
      if (code === 'GENERATION_VERSION_CHANGED') {
        const currentVersion = error?.details?.currentGenerationVersion;
        const selection = normalizeAvatarSkin(this.getPlayer(playerId)?.avatarSkin);
        const skin = catalogSkin(this.catalog, selection?.skinId);
        if (skin && isPositiveInteger(currentVersion)) skin.generationVersion = currentVersion;
      }
      const availabilityByCode = {
        SKIN_SCHEDULED: 'scheduled',
        SKIN_EXPIRED: 'expired',
        SKIN_DISABLED: 'disabled',
      };
      if (availabilityByCode[code]) {
        const selection = normalizeAvatarSkin(this.getPlayer(playerId)?.avatarSkin);
        const skin = catalogSkin(this.catalog, selection?.skinId);
        if (skin) skin.availability = availabilityByCode[code];
      }
      if (code.startsWith('SOURCE_') || code === 'PLAYER_NOT_FOUND') {
        const eligibility = this.catalog.players.find(player => player.playerId === playerId);
        if (eligibility) {
          eligibility.eligible = false;
          eligibility.reasonCode = code;
        } else {
          this.catalog.players.push({ playerId, eligible: false, reasonCode: code });
        }
      }
      if (code === 'GENERATION_NOT_FOUND' && generationId) {
        this.catalog.generations = this.catalog.generations.filter(item => item.generationId !== generationId);
      }
      setCatalog(this.catalog);
    }

    getProfileView(playerId) {
      const player = this.getPlayer(playerId);
      const selection = normalizeAvatarSkin(player?.avatarSkin);
      const effectiveStatus = player ? deriveEffectiveStatus(player, this.catalog) : 'unavailable';
      const errorCode = this.errors.get(playerId) || selection?.errorCode || null;
      const applying = this.applying.get(playerId);
      let statusMessage = 'Default: viene usato l’avatar originale.';
      if (errorCode) statusMessage = errorMessage(errorCode);
      else if (applying) statusMessage = 'Richiesta in corso. La selezione sarà salvata solo dopo una risposta valida del server.';
      else if (selection) statusMessage = errorMessage(effectiveStatus === 'default' ? 'unavailable' : effectiveStatus);
      if (!this.catalog && !errorCode) statusMessage = errorMessage('CATALOG_UNAVAILABLE');

      const skinControls = [...(this.catalog?.skins || [])];
      FALLBACK_SKIN_CONTROLS.forEach(fallback => {
        if (!skinControls.some(skin => skin.skinId === fallback.skinId)) skinControls.push(fallback);
      });
      const skins = skinControls.map(skin => {
        const control = this.skinControl(playerId, skin);
        return {
          ...skin,
          selected: selection?.skinId === skin.skinId,
          applying: applying?.skinId === skin.skinId,
          ...control,
        };
      });
      return {
        playerId,
        selection,
        effectiveStatus,
        catalogAvailable: Boolean(this.catalog),
        errorCode,
        statusMessage,
        defaultSelected: !selection,
        skins,
      };
    }

    getProfileMarkup(playerId) {
      const view = this.getProfileView(playerId);
      const statusId = `avatar-skin-status-${playerId}`;
      const explanations = view.skins.filter(skin => skin.disabled
        && skin.reason
        && !['applying', 'pending', 'completed'].includes(skin.code));
      return `<section class="avatar-skin-selector" aria-labelledby="avatar-skin-title-${escapeHtml(playerId)}">
        <h4 class="avatar-skin-title" id="avatar-skin-title-${escapeHtml(playerId)}">Avatar skin</h4>
        <div class="avatar-skin-options" role="group" aria-label="Seleziona avatar skin" aria-describedby="${escapeHtml(statusId)}">
          <button type="button" class="avatar-skin-option ${view.defaultSelected ? 'is-selected' : ''}" data-avatar-skin-default aria-pressed="${view.defaultSelected}">Default</button>
          ${view.skins.map(skin => {
            const reasonId = `avatar-skin-reason-${playerId}-${skin.skinId}`;
            const describedBy = explanations.includes(skin) ? `${statusId} ${reasonId}` : statusId;
            return `<button type="button" class="avatar-skin-option ${skin.selected ? 'is-selected' : ''}" data-avatar-skin-apply="${escapeHtml(skin.skinId)}" aria-pressed="${skin.selected}" aria-describedby="${escapeHtml(describedBy)}" ${skin.disabled ? 'disabled' : ''} ${skin.reason ? `title="${escapeHtml(skin.reason)}"` : ''}>${escapeHtml(skin.label)}${skin.applying ? '…' : ''}</button>`;
          }).join('')}
        </div>
        <p class="avatar-skin-status ${view.errorCode ? 'is-error' : ''}" id="${escapeHtml(statusId)}" role="status" aria-live="polite">${escapeHtml(view.statusMessage)}</p>
        ${explanations.length ? `<div class="avatar-skin-reasons">${explanations.map(skin => `<p id="avatar-skin-reason-${escapeHtml(playerId)}-${escapeHtml(skin.skinId)}"><strong>${escapeHtml(skin.label)}:</strong> ${escapeHtml(skin.reason)}</p>`).join('')}</div>` : ''}
      </section>`;
    }
  }

  function createController(options) {
    return new AvatarSkinController(options);
  }

  return {
    API_BASE,
    AVATAR_CONTEXT_POLICIES,
    AVATAR_ERROR_COPY,
    POLL_DELAYS_MS,
    AvatarSkinApiError,
    AvatarSkinController,
    createClient,
    createController,
    deriveEffectiveStatus,
    errorMessage,
    handleImageError,
    handleImageLoad,
    imageUrlFor,
    isValidId,
    normalizeAvatarSkin,
    normalizeCatalog,
    normalizeGeneration,
    normalizePlayers,
    playerImageMarkup,
    resolvePlayerImage,
    setCatalog,
  };
});

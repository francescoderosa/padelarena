'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import '../../avatar-skins.js';

const AvatarSkins = globalThis.AvatarSkins;

const NOW = '2026-12-07T10:00:00.000Z';
const PLAYER_ID = 'player_1';

function generationDto(overrides = {}) {
  const generationId = overrides.generationId || 'generation_1';
  const status = overrides.status || 'completed';
  const defaults = {
    generationId,
    playerId: PLAYER_ID,
    skinId: 'santa',
    generationVersion: 1,
    status,
    effectiveStatus: status,
    statusUrl: `/api/avatar-skins/status?generationId=${generationId}`,
    imageUrl: status === 'completed' ? `/api/avatar-skins/image?generationId=${generationId}` : null,
    completeImageUrl: status === 'completed'
      ? `/api/avatar-skins/image?generationId=${generationId}&variant=complete`
      : null,
    nextPollAt: null,
    errorCode: null,
    updatedAt: NOW,
  };
  return { ...defaults, ...overrides };
}

function catalogDto(overrides = {}) {
  return {
    apiVersion: 1,
    serverTime: NOW,
    clubId: 'controvetro-dev',
    skins: [
      {
        skinId: 'santa',
        label: 'Santa',
        generationVersion: 1,
        enabled: true,
        startAt: null,
        endAt: '2027-01-07T00:00:00.000Z',
        availability: 'active',
      },
      {
        skinId: 'elf',
        label: 'Elf',
        generationVersion: 1,
        enabled: true,
        startAt: null,
        endAt: '2027-01-07T00:00:00.000Z',
        availability: 'active',
      },
    ],
    players: [{ playerId: PLAYER_ID, eligible: true, reasonCode: null }],
    generations: [],
    ...overrides,
  };
}

function makeCatalog(overrides = {}) {
  const catalog = AvatarSkins.normalizeCatalog(catalogDto(overrides));
  assert.ok(catalog, 'fixture catalog must be valid');
  return catalog;
}

function playerWithSelection(generation, status = generation.status) {
  return {
    id: PLAYER_ID,
    name: 'Player One',
    avatarSkin: {
      skinId: generation.skinId,
      generationId: generation.generationId,
      generationVersion: generation.generationVersion,
      status,
      selectedAt: NOW,
      errorCode: generation.errorCode,
    },
  };
}

function controllerHarness(options = {}) {
  let currentPlayer = options.player || { id: PLAYER_ID, name: 'Player One' };
  const persisted = [];
  const timers = [];
  const document = { hidden: false, visibilityState: 'visible' };
  const navigator = { onLine: true };
  const controller = AvatarSkins.createController({
    client: options.client || {},
    getPlayer: () => currentPlayer,
    persist: (playerId, selection, metadata) => {
      persisted.push({ playerId, selection, metadata, player: currentPlayer });
      if (selection) currentPlayer.avatarSkin = selection;
      else delete currentPlayer.avatarSkin;
      return true;
    },
    document,
    navigator,
    now: () => Date.parse(NOW),
    setTimeoutFn: (callback, delay) => {
      const timer = { callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: timer => { timer.cleared = true; },
  });
  if (options.catalog) controller.setCatalog(options.catalog);
  return {
    controller,
    persisted,
    timers,
    document,
    navigator,
    getPlayer: () => currentPlayer,
    replacePlayer: player => { currentPlayer = player; },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('normalization preserves player fields and fails safe to the original avatar', () => {
  const valid = {
    skinId: 'santa',
    generationId: 'generation_1',
    generationVersion: 1,
    status: 'pending',
    selectedAt: NOW,
    errorCode: null,
    imageUrl: 'https://provider.invalid/secret',
  };
  const players = [
    { id: 'valid', name: 'Valid', avatarSkin: valid },
    { id: 'null', avatarSkin: null },
    { id: 'legacy', avatarSkin: 'default' },
    { id: 'bad-status', avatarSkin: { ...valid, status: 'expired' } },
    { id: 'bad-id', avatarSkin: { ...valid, generationId: '../private' } },
    { id: 'bad-version', avatarSkin: { ...valid, generationVersion: 0 } },
    { id: 'bad-date', avatarSkin: { ...valid, selectedAt: 'not-a-date' } },
    { id: 'untouched', name: 'No selection' },
  ];

  assert.equal(AvatarSkins.normalizePlayers(players), players);
  assert.deepEqual(players[0].avatarSkin, {
    skinId: 'santa',
    generationId: 'generation_1',
    generationVersion: 1,
    status: 'pending',
    selectedAt: NOW,
    errorCode: null,
  });
  assert.equal(players[0].name, 'Valid');
  for (const player of players.slice(1, 7)) {
    assert.equal(Object.hasOwn(player, 'avatarSkin'), false, player.id);
  }
  assert.equal(players[7].name, 'No selection');
});

test('catalog validation is fail-closed and missing eligibility means not registered', () => {
  assert.equal(AvatarSkins.normalizeCatalog(null), null);
  assert.equal(AvatarSkins.normalizeCatalog(catalogDto({ apiVersion: 2 })), null);
  assert.equal(AvatarSkins.normalizeCatalog(catalogDto({ players: [{ playerId: PLAYER_ID, eligible: true }] })), null);
  assert.equal(AvatarSkins.normalizeCatalog(catalogDto({ generations: [generationDto({ imageUrl: 'https://provider.invalid/output' })] })), null);

  const catalog = makeCatalog({ players: [] });
  const generation = generationDto();
  catalog.generations.push(AvatarSkins.normalizeGeneration(generation));
  const player = playerWithSelection(generation);
  assert.equal(AvatarSkins.deriveEffectiveStatus(player, catalog), 'ineligible');
  assert.equal(AvatarSkins.resolvePlayerImage(player, 'ranking', catalog).usesGeneratedImage, false);
});

test('profile usa complete, gli altri contesti usano full, eccetto Roster e Best Mates', () => {
  const generation = AvatarSkins.normalizeGeneration(generationDto());
  const catalog = makeCatalog({ generations: [generation] });
  const player = playerWithSelection(generation);
  const contexts = [
    'profile',
    'fullscreen',
    'ranking',
    'match-players',
    'match-winner',
    'match-detail',
    'team-preview',
    'tournament-matchup-preview',
    'tournament-winner',
    'player-selection',
    'future-player-context',
  ];
  const expectedFits = {
    profile: 'avatar-fit-contain',
    fullscreen: 'avatar-fit-contain',
    ranking: 'avatar-fit-contain',
    'match-players': 'avatar-fit-cover',
    'match-winner': 'avatar-fit-contain',
    'match-detail': 'avatar-fit-cover',
    'team-preview': 'avatar-fit-contain',
    'tournament-matchup-preview': 'avatar-fit-contain',
    'tournament-winner': 'avatar-fit-contain',
    'player-selection': 'avatar-fit-cover',
    'future-player-context': 'avatar-fit-contain',
  };

  for (const context of contexts) {
    const image = AvatarSkins.resolvePlayerImage(player, context, catalog);
    assert.equal(image.usesGeneratedImage, true, context);
    const expectedUrl = context === 'profile'
      ? '/api/avatar-skins/image?generationId=generation_1&variant=complete'
      : '/api/avatar-skins/image?generationId=generation_1';
    assert.equal(image.src, expectedUrl, context);
    assert.equal(image.generationId, 'generation_1', context);
    assert.equal(image.fitClass, expectedFits[context], context);
  }

  const legacyGeneration = AvatarSkins.normalizeGeneration(generationDto({ completeImageUrl: undefined }));
  const legacyCatalog = makeCatalog({ generations: [legacyGeneration] });
  const legacyImage = AvatarSkins.resolvePlayerImage(playerWithSelection(legacyGeneration), 'profile', legacyCatalog);
  assert.equal(legacyImage.src, '/api/avatar-skins/image?generationId=generation_1');

  for (const context of ['roster', 'best-mates']) {
    const image = AvatarSkins.resolvePlayerImage(player, context, catalog);
    assert.equal(image.effectiveStatus, 'completed', context);
    assert.equal(image.usesGeneratedImage, false, context);
    assert.equal(image.src, `assets/players/${PLAYER_ID}_closeup.webp`, context);
    const markup = AvatarSkins.playerImageMarkup(player, context, 'avatar', catalog);
    assert.equal(markup.includes('/api/avatar-skins/image'), false, context);
    assert.equal(markup.includes('skin-generated'), false, context);
  }

  const generatedMarkup = AvatarSkins.playerImageMarkup(player, 'profile', 'avatar', catalog);
  assert.match(generatedMarkup, /skin-generated/);
  assert.match(generatedMarkup, /data-avatar-original-src="assets\/players\/player_1_complete.webp"/);
  assert.match(generatedMarkup, /onload="AvatarSkins.handleImageLoad\(this\)"/);
  assert.match(generatedMarkup, /onerror="AvatarSkins.handleImageError\(this\)"/);
  assert.match(generatedMarkup, /nextElementSibling|player-image-placeholder/);
});

test('pending, failed, expired, version changed, ineligible and invalid DTOs render the original', () => {
  for (const status of ['pending', 'failed']) {
    const generation = AvatarSkins.normalizeGeneration(generationDto({ status }));
    const catalog = makeCatalog({ generations: [generation] });
    const player = playerWithSelection(generation);
    assert.equal(AvatarSkins.deriveEffectiveStatus(player, catalog), status);
    assert.equal(AvatarSkins.resolvePlayerImage(player, 'profile', catalog).src, `assets/players/${PLAYER_ID}_complete.webp`);
  }

  const completed = AvatarSkins.normalizeGeneration(generationDto());
  const player = playerWithSelection(completed);
  const expiredCatalog = makeCatalog({
    serverTime: '2027-01-07T00:00:00.000Z',
    generations: [completed],
  });
  assert.equal(AvatarSkins.deriveEffectiveStatus(player, expiredCatalog), 'expired');
  assert.equal(AvatarSkins.resolvePlayerImage(player, 'ranking', expiredCatalog).usesGeneratedImage, false);

  const lastActiveCatalog = makeCatalog({
    serverTime: '2027-01-06T23:59:59.999Z',
    generations: [completed],
  });
  assert.equal(AvatarSkins.deriveEffectiveStatus(player, lastActiveCatalog), 'completed');

  const changedCatalog = makeCatalog({ generations: [completed] });
  changedCatalog.skins[0].generationVersion = 2;
  assert.equal(AvatarSkins.deriveEffectiveStatus(player, changedCatalog), 'version_changed');
  assert.equal(AvatarSkins.resolvePlayerImage(player, 'profile', changedCatalog).usesGeneratedImage, false);

  const derivedIneligible = AvatarSkins.normalizeGeneration(generationDto({ status: 'pending', effectiveStatus: 'ineligible' }));
  const derivedCatalog = makeCatalog({ generations: [derivedIneligible] });
  const derivedPlayer = playerWithSelection(derivedIneligible);
  assert.equal(AvatarSkins.deriveEffectiveStatus(derivedPlayer, derivedCatalog), 'ineligible');
  assert.equal(AvatarSkins.resolvePlayerImage(derivedPlayer, 'profile', derivedCatalog).usesGeneratedImage, false);

  const ineligibleCatalog = makeCatalog({
    players: [{ playerId: PLAYER_ID, eligible: false, reasonCode: 'SOURCE_PLACEHOLDER' }],
    generations: [completed],
  });
  assert.equal(AvatarSkins.deriveEffectiveStatus(player, ineligibleCatalog), 'ineligible');
  assert.equal(AvatarSkins.resolvePlayerImage(player, 'profile', ineligibleCatalog).usesGeneratedImage, false);
  assert.equal(AvatarSkins.resolvePlayerImage(player, 'profile', null).usesGeneratedImage, false);
  assert.equal(AvatarSkins.resolvePlayerImage({ id: PLAYER_ID }, 'profile', makeCatalog()).usesGeneratedImage, false);
});

test('image error handling falls back generated -> original -> placeholder without loops', () => {
  const placeholder = { hidden: true, style: { display: 'none' } };
  const removedClasses = [];
  const image = {
    src: '/api/avatar-skins/image?generationId=generation_1',
    hidden: false,
    dataset: { avatarOriginalSrc: `assets/players/${PLAYER_ID}_complete.webp` },
    classList: { remove: name => removedClasses.push(name) },
    nextElementSibling: placeholder,
  };

  AvatarSkins.handleImageError(image);
  assert.equal(image.src, `assets/players/${PLAYER_ID}_complete.webp`);
  assert.equal(image.hidden, false);
  assert.equal(placeholder.hidden, true);
  assert.deepEqual(removedClasses, ['skin-generated']);

  AvatarSkins.handleImageError(image);
  assert.equal(image.hidden, true);
  assert.equal(placeholder.hidden, false);
  assert.equal(placeholder.style.display, 'inline-block');

  placeholder.hidden = false;
  AvatarSkins.handleImageLoad(image);
  assert.equal(placeholder.hidden, true);
  assert.equal(placeholder.style.display, 'none');
});

test('202 persists pending and only a validated completed status enables the generated image', async () => {
  const pending = AvatarSkins.normalizeGeneration(generationDto({ status: 'pending', nextPollAt: '2026-12-07T10:00:02.000Z' }));
  const completed = AvatarSkins.normalizeGeneration(generationDto({ status: 'completed', updatedAt: '2026-12-07T10:00:02.000Z' }));
  const catalog = makeCatalog();
  const harness = controllerHarness({
    catalog,
    client: {
      apply: async () => ({ generation: pending, httpStatus: 202, pollAfterMs: 2000 }),
      status: async () => ({ generation: completed, serverTime: '2026-12-07T10:00:02.000Z', currentGenerationVersion: 1, pollAfterMs: 0 }),
    },
  });
  harness.controller.activeProfileId = null;

  const applied = await harness.controller.apply(PLAYER_ID, 'santa');
  assert.equal(applied.httpStatus, 202);
  assert.equal(harness.getPlayer().avatarSkin.status, 'pending');
  assert.equal(harness.persisted.length, 1);
  assert.equal(AvatarSkins.resolvePlayerImage(harness.getPlayer(), 'ranking', catalog).usesGeneratedImage, false);
  assert.equal(harness.timers.length, 0, 'closed profile must not poll');

  harness.controller.activeProfileId = PLAYER_ID;
  await harness.controller.pollOnce();
  assert.equal(harness.getPlayer().avatarSkin.status, 'completed');
  assert.equal(harness.persisted.length, 2);
  assert.equal(AvatarSkins.resolvePlayerImage(harness.getPlayer(), 'ranking', catalog).usesGeneratedImage, true);
  assert.equal(harness.timers.length, 0, 'completed generation must stop polling');
});

test('200 completed saves immediately without scheduling polling', async () => {
  const completed = AvatarSkins.normalizeGeneration(generationDto());
  const harness = controllerHarness({
    catalog: makeCatalog(),
    client: { apply: async () => ({ generation: completed, httpStatus: 200, pollAfterMs: 0 }) },
  });
  const result = await harness.controller.apply(PLAYER_ID, 'santa');
  assert.equal(result.httpStatus, 200);
  assert.equal(harness.getPlayer().avatarSkin.status, 'completed');
  assert.equal(AvatarSkins.resolvePlayerImage(harness.getPlayer(), 'fullscreen', harness.controller.catalog).usesGeneratedImage, true);
  assert.equal(harness.timers.length, 0);
});

test('ineligible, placeholder and unknown skins never call apply', async () => {
  let calls = 0;
  const client = { apply: async () => { calls += 1; throw new Error('must not be called'); } };
  const catalog = makeCatalog({
    players: [{ playerId: PLAYER_ID, eligible: false, reasonCode: 'SOURCE_PLACEHOLDER' }],
  });
  const harness = controllerHarness({ catalog, client });

  const result = await harness.controller.apply(PLAYER_ID, 'santa');
  assert.equal(result.applied, false);
  assert.equal(result.code, 'SOURCE_PLACEHOLDER');
  assert.equal(calls, 0);
  assert.equal(harness.getPlayer().avatarSkin, undefined);
  const disabledMarkup = harness.controller.getProfileMarkup(PLAYER_ID);
  assert.match(disabledMarkup, /data-avatar-skin-apply="santa"[^>]*disabled/);
  assert.match(disabledMarkup, /L’immagine full-body è un placeholder/);

  const unknown = await harness.controller.apply(PLAYER_ID, 'unknown');
  assert.equal(unknown.applied, false);
  assert.equal(calls, 0);

  harness.controller.setCatalog(null);
  const noCatalog = await harness.controller.apply(PLAYER_ID, 'elf');
  assert.equal(noCatalog.applied, false);
  assert.equal(calls, 0);
  const unavailableMarkup = harness.controller.getProfileMarkup(PLAYER_ID);
  assert.match(unavailableMarkup, /data-avatar-skin-apply="santa"[^>]*disabled/);
  assert.match(unavailableMarkup, /data-avatar-skin-apply="elf"[^>]*disabled/);
  assert.match(unavailableMarkup, /Catalogo skin non disponibile/);
});

test('Santa -> Elf -> Default invalidates stale responses and never restores a skin', async () => {
  const requests = new Map();
  const client = {
    apply: (playerId, skinId) => {
      const request = deferred();
      requests.set(skinId, request);
      return request.promise;
    },
  };
  const harness = controllerHarness({ catalog: makeCatalog(), client });
  const santaApply = harness.controller.apply(PLAYER_ID, 'santa');
  const elfApply = harness.controller.apply(PLAYER_ID, 'elf');
  harness.controller.selectDefault(PLAYER_ID);

  const elf = AvatarSkins.normalizeGeneration(generationDto({ generationId: 'generation_elf', skinId: 'elf' }));
  const santa = AvatarSkins.normalizeGeneration(generationDto({ generationId: 'generation_santa', skinId: 'santa' }));
  requests.get('elf').resolve({ generation: elf, httpStatus: 200, pollAfterMs: 0 });
  requests.get('santa').resolve({ generation: santa, httpStatus: 200, pollAfterMs: 0 });

  assert.equal((await elfApply).stale, true);
  assert.equal((await santaApply).stale, true);
  assert.equal(harness.getPlayer().avatarSkin, undefined);
  assert.equal(harness.persisted.length, 1);
  assert.equal(harness.persisted[0].selection, null);
  assert.equal(harness.controller.catalog.generations.length, 0);
});

test('a stale status response cannot override Default or a newer generation', async () => {
  const pending = AvatarSkins.normalizeGeneration(generationDto({ status: 'pending' }));
  const player = playerWithSelection(pending);
  const catalog = makeCatalog({ generations: [pending] });
  const request = deferred();
  const harness = controllerHarness({
    player,
    catalog,
    client: { status: () => request.promise },
  });
  harness.controller.activeProfileId = PLAYER_ID;
  const polling = harness.controller.pollOnce();
  harness.controller.selectDefault(PLAYER_ID);
  request.resolve({
    generation: AvatarSkins.normalizeGeneration(generationDto({ status: 'completed' })),
    serverTime: NOW,
    currentGenerationVersion: 1,
    pollAfterMs: 0,
  });

  assert.equal(await polling, false);
  assert.equal(harness.getPlayer().avatarSkin, undefined);
  assert.equal(catalog.generations[0].status, 'pending');
  assert.equal(harness.persisted.length, 1);
  assert.equal(harness.persisted[0].selection, null);
});

test('a late apply response is saved on the player reacquired after a cloud pull', async () => {
  const request = deferred();
  const harness = controllerHarness({
    catalog: makeCatalog(),
    client: { apply: () => request.promise },
  });
  const oldPlayer = harness.getPlayer();
  const applying = harness.controller.apply(PLAYER_ID, 'santa');
  const replacement = { id: PLAYER_ID, name: 'Cloud replacement' };
  harness.replacePlayer(replacement);
  request.resolve({ generation: AvatarSkins.normalizeGeneration(generationDto()), httpStatus: 200, pollAfterMs: 0 });

  const result = await applying;
  assert.equal(result.applied, true);
  assert.equal(replacement.avatarSkin.status, 'completed');
  assert.equal(oldPlayer.avatarSkin, undefined);
  assert.equal(harness.persisted[0].player, replacement);
});

test('progressive polling honors server delay and cancels on close and hidden', async () => {
  const pending = AvatarSkins.normalizeGeneration(generationDto({ status: 'pending' }));
  const player = playerWithSelection(pending);
  const catalog = makeCatalog({ generations: [pending] });
  const harness = controllerHarness({
    player,
    catalog,
    client: {
      status: async () => ({
        generation: pending,
        serverTime: NOW,
        currentGenerationVersion: 1,
        pollAfterMs: 5000,
      }),
    },
  });

  await harness.controller.openProfile(PLAYER_ID, { reloadCatalog: false });
  assert.equal(harness.timers.length, 1);
  assert.equal(harness.timers[0].delay, 5000);
  harness.controller.closeProfile();
  assert.equal(harness.timers[0].cleared, true);
  assert.equal(await harness.controller.pollOnce(), false);

  harness.document.hidden = true;
  harness.document.visibilityState = 'hidden';
  harness.controller.activeProfileId = PLAYER_ID;
  assert.equal(await harness.controller.pollOnce(), false);
});

test('polling errors such as 503 stop without a retry loop', async () => {
  const pending = AvatarSkins.normalizeGeneration(generationDto({ status: 'pending' }));
  const player = playerWithSelection(pending);
  const catalog = makeCatalog({ generations: [pending] });
  const harness = controllerHarness({
    player,
    catalog,
    client: {
      status: async () => {
        throw new AvatarSkins.AvatarSkinApiError('not configured', { status: 503, code: 'SERVICE_NOT_CONFIGURED' });
      },
    },
  });

  await harness.controller.openProfile(PLAYER_ID, { reloadCatalog: false });
  assert.equal(harness.controller.errors.get(PLAYER_ID), 'SERVICE_NOT_CONFIGURED');
  assert.equal(harness.timers.length, 0);
  assert.equal(harness.getPlayer().avatarSkin.status, 'pending');
  assert.equal(AvatarSkins.resolvePlayerImage(harness.getPlayer(), 'profile', catalog).usesGeneratedImage, false);
});

test('409, 410, 429, 503 and 502 apply errors do not persist or retry', async () => {
  const scenarios = [
    [409, 'GENERATION_VERSION_CHANGED'],
    [410, 'SKIN_EXPIRED'],
    [429, 'RATE_LIMITED'],
    [503, 'SERVICE_NOT_CONFIGURED'],
    [502, 'PROVIDER_UNAVAILABLE'],
  ];
  for (const [status, code] of scenarios) {
    let calls = 0;
    const harness = controllerHarness({
      catalog: makeCatalog(),
      client: {
        apply: async () => {
          calls += 1;
          throw new AvatarSkins.AvatarSkinApiError(code, { status, code });
        },
      },
    });
    const result = await harness.controller.apply(PLAYER_ID, 'santa');
    assert.equal(result.applied, false, code);
    assert.equal(result.code, code);
    assert.equal(calls, 1, code);
    assert.equal(harness.persisted.length, 0, code);
    assert.equal(harness.timers.length, 0, code);
    assert.equal(harness.getPlayer().avatarSkin, undefined, code);
  }
});

test('API client uses no-store JSON and handles 429 without retrying', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/catalog')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => catalogDto(),
      };
    }
    return {
      ok: false,
      status: 429,
      headers: { get: name => name === 'Retry-After' ? '7' : null },
      json: async () => ({ error: 'rate', code: 'RATE_LIMITED', retryable: true, details: { retryAfterSeconds: 7 } }),
    };
  };
  const client = AvatarSkins.createClient({ fetchImpl });
  const catalog = await client.catalog();
  assert.equal(catalog.apiVersion, 1);
  assert.equal(calls[0].init.cache, 'no-store');

  await assert.rejects(
    client.apply(PLAYER_ID, 'santa', 1),
    error => error.code === 'RATE_LIMITED' && error.status === 429 && error.retryAfterMs === 7000,
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.cache, 'no-store');
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    playerId: PLAYER_ID,
    skinId: 'santa',
    expectedGenerationVersion: 1,
  });
  assert.equal(calls[1].init.body.includes('provider'), false);
});

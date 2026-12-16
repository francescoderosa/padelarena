import { nextIso } from './config.js';

export function skinAvailability(skin, timestamp) {
  if (!skin || !skin.enabled) return 'disabled';
  if (Number.isSafeInteger(skin.event_start_at) && timestamp < skin.event_start_at) return 'scheduled';
  if (Number.isSafeInteger(skin.event_end_at) && timestamp >= skin.event_end_at) return 'expired';
  return 'active';
}

export function skinDto(skin, timestamp) {
  return {
    skinId: skin.skin_id,
    label: skin.label,
    generationVersion: skin.generation_version,
    enabled: Boolean(skin.enabled),
    startAt: nextIso(skin.event_start_at),
    endAt: nextIso(skin.event_end_at),
    availability: skinAvailability(skin, timestamp),
  };
}

export function effectiveGenerationStatus(generation, skin, eligible, timestamp) {
  const availability = skinAvailability(skin, timestamp);
  if (availability === 'disabled') return 'unavailable';
  if (availability === 'scheduled') return 'scheduled';
  if (availability === 'expired') return 'expired';
  if (!skin || generation.generation_version !== skin.generation_version) return 'version_changed';
  if (!eligible) return 'ineligible';
  if (['pending', 'completed', 'failed'].includes(generation.status)) return generation.status;
  return 'unavailable';
}

export function generationDto(generation, skin, eligible, timestamp) {
  const generationId = generation.generation_id;
  const persistedStatus = generation.status;
  return {
    generationId,
    playerId: generation.player_id,
    skinId: generation.skin_id,
    generationVersion: generation.generation_version,
    status: persistedStatus,
    effectiveStatus: effectiveGenerationStatus(generation, skin, eligible, timestamp),
    statusUrl: `/api/avatar-skins/status?generationId=${encodeURIComponent(generationId)}`,
    imageUrl: persistedStatus === 'completed'
      ? `/api/avatar-skins/image?generationId=${encodeURIComponent(generationId)}`
      : null,
    completeImageUrl: persistedStatus === 'completed' && generation.complete_r2_key
      && generation.complete_output_sha256
      ? `/api/avatar-skins/image?generationId=${encodeURIComponent(generationId)}&variant=complete`
      : null,
    nextPollAt: persistedStatus === 'pending' ? nextIso(generation.next_poll_at) : null,
    errorCode: typeof generation.error_code === 'string' ? generation.error_code.slice(0, 64) : null,
    updatedAt: nextIso(generation.updated_at),
  };
}

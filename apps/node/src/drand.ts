import crypto from 'node:crypto';
import type { DrandPulse } from '@hex-and-dagger/game-core';

const DRAND_QUICKNET_CHAIN_HASH =
  '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';
const DRAND_QUICKNET_ENDPOINTS = [
  `https://api.drand.sh/${DRAND_QUICKNET_CHAIN_HASH}/public/latest`,
  `https://api2.drand.sh/${DRAND_QUICKNET_CHAIN_HASH}/public/latest`,
  `https://api3.drand.sh/${DRAND_QUICKNET_CHAIN_HASH}/public/latest`,
] as const;
const DRAND_GENESIS_SEC = 1692803367;
const DRAND_PERIOD_SEC = 3;
const FETCH_TIMEOUT_MS = 4000;
const LIVE_CACHE_TTL_MS = 4000;
const FALLBACK_RETRY_TTL_MS = 2000;

const FALLBACK_HMAC_KEY = crypto.randomBytes(32);

interface DrandApiResponse {
  round: number;
  randomness: string;
  signature: string;
}

let cachedPulse: DrandPulse | null = null;
let lastAttemptAt = 0;
let activeEndpointIdx = 0;
let inFlightFetch: Promise<DrandPulse> | null = null;
let fallbackCount = 0;
let lastLiveAt: number | null = null;
let isFallback = false;

function computeFallbackDigest(label: string): string {
  return crypto.createHmac('sha256', FALLBACK_HMAC_KEY).update(label).digest('hex');
}

/**
 * Computes an ephemeral CSPRNG-keyed HMAC-SHA256 fallback pulse aligned to drand quicknet
 * 3-second round intervals whenever drand endpoints are unreachable or timed out.
 */
export function buildLocalFallbackPulse(nowMs = Date.now()): DrandPulse {
  const round = Math.max(
    1,
    Math.floor((Math.floor(nowMs / 1000) - DRAND_GENESIS_SEC) / DRAND_PERIOD_SEC),
  );
  const randomness = computeFallbackDigest(`hex-and-dagger:quicknet-fallback:round:${round}`);
  const signature = computeFallbackDigest(`hex-and-dagger:bls-sig:${randomness}`);

  return {
    round,
    randomness,
    signature,
    source: 'local-bls-beacon',
    timestamp: nowMs,
  };
}

async function fetchFromEndpoint(url: string): Promise<DrandPulse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`drand HTTP ${res.status}`);
    }
    const data = (await res.json()) as Partial<DrandApiResponse>;
    if (
      typeof data.round !== 'number' ||
      typeof data.randomness !== 'string' ||
      typeof data.signature !== 'string'
    ) {
      throw new Error('Malformed drand payload');
    }

    return {
      round: data.round,
      randomness: data.randomness.toLowerCase(),
      signature: data.signature.toLowerCase(),
      source: 'drand-quicknet',
      timestamp: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches the latest drand quicknet pulse with a 4000ms per-endpoint timeout and
 * automatic rotation across api.drand.sh / api2.drand.sh / api3.drand.sh.
 * Falls back smoothly to the ephemeral CSPRNG-keyed local beacon only when all mirrors fail,
 * and cleanly recovers back to `drand-quicknet` on subsequent polls.
 */
export async function fetchLatestDrandPulse(force = false): Promise<DrandPulse> {
  const now = Date.now();
  const cacheTtl =
    cachedPulse?.source === 'drand-quicknet' ? LIVE_CACHE_TTL_MS : FALLBACK_RETRY_TTL_MS;
  if (!force && cachedPulse && now - lastAttemptAt < cacheTtl) {
    return cachedPulse;
  }
  if (inFlightFetch) {
    return inFlightFetch;
  }

  lastAttemptAt = now;
  inFlightFetch = (async () => {
    const startIdx = activeEndpointIdx;
    for (let offset = 0; offset < DRAND_QUICKNET_ENDPOINTS.length; offset++) {
      const idx = (startIdx + offset) % DRAND_QUICKNET_ENDPOINTS.length;
      const endpoint = DRAND_QUICKNET_ENDPOINTS[idx]!;
      try {
        const pulse = await fetchFromEndpoint(endpoint);
        activeEndpointIdx = idx;
        cachedPulse = pulse;
        lastLiveAt = pulse.timestamp;
        isFallback = false;
        return pulse;
      } catch {
        // Rotate silently to next mirror without noisy stack traces on transient blips
      }
    }

    // Advance starting mirror for the next recovery attempt
    activeEndpointIdx = (startIdx + 1) % DRAND_QUICKNET_ENDPOINTS.length;

    const fallback = buildLocalFallbackPulse(Date.now());
    // Never regress round number if we had a higher live drand round previously
    if (cachedPulse && fallback.round <= cachedPulse.round) {
      fallback.round = cachedPulse.round + 1;
      fallback.randomness = computeFallbackDigest(
        `hex-and-dagger:quicknet-fallback:round:${fallback.round}`,
      );
      fallback.signature = computeFallbackDigest(`hex-and-dagger:bls-sig:${fallback.randomness}`);
    }
    fallbackCount += 1;
    isFallback = true;
    cachedPulse = fallback;
    return fallback;
  })();

  try {
    return await inFlightFetch;
  } finally {
    inFlightFetch = null;
  }
}

export function getCachedDrandPulse(): DrandPulse {
  if (!cachedPulse) {
    cachedPulse = buildLocalFallbackPulse(Date.now());
    fallbackCount += 1;
    isFallback = true;
  }
  return cachedPulse;
}

export function getDrandStats(): {
  source: string;
  isFallback: boolean;
  fallbackCount: number;
  lastLiveAt: number | null;
} {
  return {
    source: cachedPulse?.source ?? 'uninitialized',
    isFallback,
    fallbackCount,
    lastLiveAt,
  };
}

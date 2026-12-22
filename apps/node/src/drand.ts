import crypto from 'node:crypto';
import type { DrandPulse } from '@hex-and-dagger/game-core';

const DRAND_QUICKNET_URL =
  'https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971/public/latest';
const DRAND_GENESIS_SEC = 1692803367;
const DRAND_PERIOD_SEC = 3;
const FETCH_TIMEOUT_MS = 2500;

interface DrandApiResponse {
  round: number;
  randomness: string;
  signature: string;
}

let cachedPulse: DrandPulse | null = null;
let lastAttemptAt = 0;

/**
 * Computes a deterministic local SHA-256 fallback pulse aligned to drand quicknet
 * 3-second round intervals whenever api.drand.sh is unreachable or timed out.
 */
export function buildLocalFallbackPulse(nowMs = Date.now()): DrandPulse {
  const round = Math.max(
    1,
    Math.floor((Math.floor(nowMs / 1000) - DRAND_GENESIS_SEC) / DRAND_PERIOD_SEC),
  );
  const randomness = crypto
    .createHash('sha256')
    .update(`hex-and-dagger:quicknet-fallback:round:${round}`)
    .digest('hex');
  const signature = crypto
    .createHash('sha256')
    .update(`hex-and-dagger:bls-sig:${randomness}`)
    .digest('hex');

  return {
    round,
    randomness,
    signature,
    source: 'local-bls-beacon',
    timestamp: nowMs,
  };
}

/**
 * Fetches the latest drand quicknet pulse with a strict 2.5s timeout,
 * falling back cleanly to the deterministic local beacon if offline/blocked.
 */
export async function fetchLatestDrandPulse(force = false): Promise<DrandPulse> {
  const now = Date.now();
  if (!force && cachedPulse && now - lastAttemptAt < 4000) {
    return cachedPulse;
  }
  lastAttemptAt = now;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(DRAND_QUICKNET_URL, {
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

    const pulse: DrandPulse = {
      round: data.round,
      randomness: data.randomness.toLowerCase(),
      signature: data.signature.toLowerCase(),
      source: 'drand-quicknet',
      timestamp: Date.now(),
    };
    cachedPulse = pulse;
    return pulse;
  } catch {
    const fallback = buildLocalFallbackPulse(Date.now());
    // Never regress round number if we had a higher live drand round previously
    if (cachedPulse && fallback.round <= cachedPulse.round) {
      fallback.round = cachedPulse.round + 1;
      fallback.randomness = crypto
        .createHash('sha256')
        .update(`hex-and-dagger:quicknet-fallback:round:${fallback.round}`)
        .digest('hex');
      fallback.signature = crypto
        .createHash('sha256')
        .update(`hex-and-dagger:bls-sig:${fallback.randomness}`)
        .digest('hex');
    }
    cachedPulse = fallback;
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export function getCachedDrandPulse(): DrandPulse {
  if (!cachedPulse) {
    cachedPulse = buildLocalFallbackPulse(Date.now());
  }
  return cachedPulse;
}

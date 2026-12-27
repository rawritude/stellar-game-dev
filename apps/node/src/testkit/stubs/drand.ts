// Test-only stand-in for ../../drand.ts: deterministic offline pulses driven by Date.now().
import { createHash } from 'node:crypto';
import type { DrandPulse } from '@hex-and-dagger/game-core';

let seed = 'testkit';

export function setDrandSeed(next: string): void {
  seed = next;
}

function pulseAt(nowMs: number): DrandPulse {
  const round = Math.floor(nowMs / 3000);
  const randomness = createHash('sha256').update(`${seed}:${round}`).digest('hex');
  return { round, randomness, signature: randomness, source: 'local-bls-beacon', timestamp: nowMs };
}

export async function fetchLatestDrandPulse(): Promise<DrandPulse> {
  return pulseAt(Date.now());
}

export function getCachedDrandPulse(): DrandPulse {
  return pulseAt(Date.now());
}

// Test-only stand-in for ../../zk.ts: accepts any proof and echoes the public signals.
// Yields to the event loop exactly like the real verifier so async race bugs stay reproducible.
const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve));

export function preloadAllVkeys(): void {}

export async function verifyGroth16Proof(_circuit: string, _proof: unknown, publicSignals: unknown) {
  await yieldTick();
  return { verified: true, signals: (publicSignals as unknown[]).map(String) };
}

export async function verifyGarrisonPoseidon() {
  await yieldTick();
  return { ok: true };
}

export async function verifyMarchPoseidon() {
  await yieldTick();
  return { ok: true };
}

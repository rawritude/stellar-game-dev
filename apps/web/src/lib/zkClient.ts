import type { ScoutQueryType, Squad, TrapType } from '@hex-and-dagger/game-core';
import { fetchCircuitArtifactViaWs, isRealmSocketOpen } from './api';

// Browser BN254 Groth16 Prover + Local Secret Witness Vault
// Executes proving off the main thread in /zk-worker.js when available so the
// 60fps hex atlas animation stays smooth, with seamless fallback to window.snarkjs.

export type ZkCircuitName = 'garrison_commit' | 'scout_response' | 'stealth_march';

interface SnarkJsBrowser {
  groth16: {
    fullProve: (
      input: Record<string, string | number | bigint>,
      wasmPath: string,
      zkeyPath: string,
    ) => Promise<{ proof: Record<string, unknown>; publicSignals: string[] }>;
    verify: (
      vkey: Record<string, unknown>,
      publicSignals: string[],
      proof: Record<string, unknown>,
    ) => Promise<boolean>;
  };
}

export interface GarrisonWitness {
  q: number;
  r: number;
  squad: Squad;
  trap: TrapType;
  salt: string;
  commitment: string;
  threatTier: number;
  updatedAt: number;
}

export interface MarchWitness {
  marchId?: string;
  fromQ: number;
  fromR: number;
  targetQ: number;
  targetR: number;
  squad: Squad;
  salt: string;
  marchCommitment: string;
  squadSize: number;
  createdAt: number;
}

interface WitnessVault {
  garrisons: Record<string, GarrisonWitness>;
  marches: Record<string, MarchWitness>; // keyed by marchCommitment AND/OR marchId
}

interface WorkerProveResponse {
  proof: Record<string, unknown>;
  publicSignals: string[];
  provingMs: number;
}

interface WorkerPendingProve {
  resolve: (value: WorkerProveResponse) => void;
  reject: (err: Error) => void;
}

interface WorkerPendingPrewarm {
  resolve: () => void;
}

function getSnarkJs(): SnarkJsBrowser {
  const w = window as unknown as { snarkjs?: SnarkJsBrowser };
  if (!w.snarkjs?.groth16) {
    throw new Error('snarkjs browser runtime not loaded! Check /snarkjs.min.js.');
  }
  return w.snarkjs;
}

export function randomFieldSalt(): string {
  const bytes = new Uint8Array(31);
  crypto.getRandomValues(bytes);
  let acc = 0n;
  for (const b of bytes) {
    acc = (acc << 8n) | BigInt(b);
  }
  return acc.toString(10);
}

function vaultKey(address: string): string {
  return `hex_dagger_zk_vault_${address}`;
}

export function tileCoordKey(q: number, r: number): string {
  return `${q},${r}`;
}

export function loadVault(address: string): WitnessVault {
  try {
    const raw = localStorage.getItem(vaultKey(address));
    if (!raw) return { garrisons: {}, marches: {} };
    const parsed = JSON.parse(raw) as Partial<WitnessVault>;
    return {
      garrisons: parsed.garrisons ?? {},
      marches: parsed.marches ?? {},
    };
  } catch {
    return { garrisons: {}, marches: {} };
  }
}

function saveVault(address: string, vault: WitnessVault): void {
  try {
    localStorage.setItem(vaultKey(address), JSON.stringify(vault));
  } catch {
    // ignore storage quota issues
  }
}

export function saveGarrisonWitness(address: string, witness: GarrisonWitness): void {
  const vault = loadVault(address);
  vault.garrisons[tileCoordKey(witness.q, witness.r)] = witness;
  saveVault(address, vault);
}

export function getGarrisonWitness(address: string, q: number, r: number): GarrisonWitness | null {
  const vault = loadVault(address);
  return vault.garrisons[tileCoordKey(q, r)] ?? null;
}

export function saveMarchWitness(address: string, witness: MarchWitness): void {
  const vault = loadVault(address);
  vault.marches[witness.marchCommitment] = witness;
  if (witness.marchId) {
    vault.marches[witness.marchId] = witness;
  }
  saveVault(address, vault);
}

export function getMarchWitness(
  address: string,
  marchId: string,
  marchCommitment?: string,
): MarchWitness | null {
  const vault = loadVault(address);
  return (
    vault.marches[marchId] ??
    (marchCommitment ? vault.marches[marchCommitment] : undefined) ??
    null
  );
}

const circuitBytesCache = new Map<string, Uint8Array>();

async function loadCircuitBytes(filename: string): Promise<Uint8Array> {
  const cached = circuitBytesCache.get(filename);
  if (cached) return cached;

  let bytes: Uint8Array | null = null;

  // Prefer live WebSocket tunnel when open (zero HTTP proxy 403 noise), fall back to HTTP fetch
  if (isRealmSocketOpen()) {
    try {
      bytes = await fetchCircuitArtifactViaWs(filename);
    } catch {
      // Fall back to HTTP below
    }
  }

  if (!bytes) {
    const res = await fetch(`/circuits/${filename}`);
    if (!res.ok) {
      throw new Error(`Failed to fetch circuit artifact ${filename} (${res.status})`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    const validWasm =
      !filename.endsWith('.wasm') ||
      (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d);
    if (!validWasm || buf.length <= 1024) {
      throw new Error(`Invalid circuit artifact received for ${filename}`);
    }
    bytes = buf;
  }

  circuitBytesCache.set(filename, bytes);
  return bytes;
}

async function loadCircuitPair(circuitName: ZkCircuitName) {
  const [wasm, zkey] = await Promise.all([
    loadCircuitBytes(`${circuitName}.wasm`),
    loadCircuitBytes(`${circuitName}_final.zkey`),
  ]);
  return { wasm, zkey };
}

// ============================================================================
// Off-Main-Thread Dedicated ZK Proving Worker (with main-thread fallback)
// ============================================================================

let zkWorker: Worker | null = null;
let zkWorkerDisabled = false;
let nextWorkerReqId = 1;
const pendingProves = new Map<number, WorkerPendingProve>();
const pendingPrewarms = new Map<number, WorkerPendingPrewarm>();
const workerWarmCircuits = new Set<ZkCircuitName>();

function rejectAllPendingWorkerRequests(reason: Error): void {
  for (const [, pending] of pendingProves) {
    pending.reject(reason);
  }
  pendingProves.clear();
  for (const [, pending] of pendingPrewarms) {
    pending.resolve();
  }
  pendingPrewarms.clear();
}

function getOrCreateZkWorker(): Worker | null {
  if (zkWorkerDisabled || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (zkWorker) return zkWorker;

  try {
    const worker = new Worker('/zk-worker.js');
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'prove-result' && typeof data.id === 'number') {
        const pending = pendingProves.get(data.id);
        if (!pending) return;
        pendingProves.delete(data.id);
        if (data.ok) {
          pending.resolve({
            proof: data.proof as Record<string, unknown>,
            publicSignals: data.publicSignals as string[],
            provingMs: Number(data.provingMs) || 1,
          });
        } else {
          pending.reject(new Error(String(data.error ?? 'ZK worker proving failed')));
        }
        return;
      }

      if (data.type === 'prewarm-result' && typeof data.id === 'number') {
        const results = Array.isArray(data.results) ? data.results : [];
        for (const r of results) {
          if (r && typeof r === 'object' && (r as { ok?: boolean }).ok) {
            const c = (r as { circuit?: string }).circuit as ZkCircuitName | undefined;
            if (c) workerWarmCircuits.add(c);
          }
        }
        const pending = pendingPrewarms.get(data.id);
        if (pending) {
          pendingPrewarms.delete(data.id);
          pending.resolve();
        }
      }
    };
    worker.onerror = () => {
      zkWorkerDisabled = true;
      zkWorker = null;
      workerWarmCircuits.clear();
      rejectAllPendingWorkerRequests(new Error('ZK worker encountered a runtime error'));
    };
    zkWorker = worker;
    return worker;
  } catch {
    zkWorkerDisabled = true;
    return null;
  }
}

async function runFullProve(
  circuit: ZkCircuitName,
  signals: Record<string, string>,
): Promise<WorkerProveResponse> {
  const worker = getOrCreateZkWorker();
  if (worker) {
    try {
      let wasmTransfer: ArrayBuffer | undefined;
      let zkeyTransfer: ArrayBuffer | undefined;
      const transferables: Transferable[] = [];

      // If WS tunnel is open and this circuit isn't warm in the worker yet,
      // fetch via WS on main thread (avoids HTTP proxy 403 noise) and transfer copies.
      if (!workerWarmCircuits.has(circuit) && isRealmSocketOpen()) {
        try {
          const { wasm, zkey } = await loadCircuitPair(circuit);
          wasmTransfer = wasm.slice().buffer;
          zkeyTransfer = zkey.slice().buffer;
          transferables.push(wasmTransfer, zkeyTransfer);
        } catch {
          // Worker will fall back to HTTP fetch internally
        }
      }

      const id = nextWorkerReqId++;
      const res = await new Promise<WorkerProveResponse>((resolve, reject) => {
        pendingProves.set(id, { resolve, reject });
        const payload: Record<string, unknown> = {
          type: 'prove',
          id,
          circuit,
          input: signals,
        };
        if (wasmTransfer && zkeyTransfer) {
          payload.wasm = wasmTransfer;
          payload.zkey = zkeyTransfer;
        }
        worker.postMessage(payload, transferables);
      });
      workerWarmCircuits.add(circuit);
      return res;
    } catch {
      // Seamless fallback to main-thread snarkjs if worker fails or cannot fetch
    }
  }

  const snarkjs = getSnarkJs();
  const { wasm, zkey } = await loadCircuitPair(circuit);
  const t0 = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    signals,
    wasm as unknown as string,
    zkey as unknown as string,
  );
  const provingMs = Math.max(1, Math.round(performance.now() - t0));
  return { proof, publicSignals, provingMs };
}

let prewarmPromise: Promise<void> | null = null;

/**
 * Lazily pre-warms circuit `.wasm` & `.zkey` buffers inside the ZK Web Worker
 * (or main-thread cache fallback) so the first Keep drop or Stealth March starts
 * proving instantaneously without blocking the 60fps canvas animation.
 */
export function prewarmZkCircuits(
  circuits: ZkCircuitName[] = ['garrison_commit', 'stealth_march'],
): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (prewarmPromise) return prewarmPromise;

  prewarmPromise = (async () => {
    const worker = getOrCreateZkWorker();
    if (worker) {
      const missing = circuits.filter((c) => !workerWarmCircuits.has(c));
      if (missing.length === 0) return;
      const id = nextWorkerReqId++;
      await new Promise<void>((resolve) => {
        pendingPrewarms.set(id, { resolve });
        worker.postMessage({ type: 'prewarm', id, circuits: missing });
      });
      return;
    }

    await Promise.allSettled(circuits.map((c) => loadCircuitPair(c)));
  })().finally(() => {
    // Allow subsequent calls to warm any newly requested circuits if needed
    prewarmPromise = null;
  });

  return prewarmPromise;
}

// Schedule automatic idle-time pre-warming once in browser environments
if (typeof window !== 'undefined') {
  const schedulePrewarm = () => {
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(
        () => {
          void prewarmZkCircuits(['garrison_commit', 'stealth_march']);
        },
        { timeout: 4000 },
      );
    } else {
      window.setTimeout(() => {
        void prewarmZkCircuits(['garrison_commit', 'stealth_march']);
      }, 2500);
    }
  };

  if (document.readyState === 'complete') {
    schedulePrewarm();
  } else {
    window.addEventListener('load', schedulePrewarm, { once: true });
  }
}

const vkeyCache = new Map<string, Record<string, unknown>>();

async function loadVkeyJson(circuitName: ZkCircuitName): Promise<Record<string, unknown>> {
  const cached = vkeyCache.get(circuitName);
  if (cached) return cached;

  const filename = `${circuitName}_vk.json`;
  let vkey: Record<string, unknown> | null = null;

  if (isRealmSocketOpen()) {
    try {
      const bytes = await fetchCircuitArtifactViaWs(filename);
      const text = new TextDecoder().decode(bytes);
      vkey = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Fall back to HTTP fetch below
    }
  }

  if (!vkey) {
    const res = await fetch(`/circuits/${filename}`);
    if (!res.ok) {
      throw new Error(`Failed to fetch verification key ${filename} (${res.status})`);
    }
    vkey = (await res.json()) as Record<string, unknown>;
  }

  vkeyCache.set(circuitName, vkey);
  return vkey;
}

export async function verifyProofLiveBrowser(
  circuitName: ZkCircuitName,
  publicSignals: string[],
  proof: Record<string, unknown>,
): Promise<{ valid: boolean; verifyMs: number }> {
  const snarkjs = getSnarkJs();
  const vkey = await loadVkeyJson(circuitName);
  const t0 = performance.now();
  const valid = await snarkjs.groth16.verify(vkey, publicSignals, proof);
  const verifyMs = Math.max(1, Math.round(performance.now() - t0));
  return { valid: Boolean(valid), verifyMs };
}

export async function proveGarrisonCommitBrowser(params: {
  squad: Squad;
  trap: TrapType;
  maxTotalUnits: number;
  salt?: string;
}) {
  const salt = params.salt ?? randomFieldSalt();
  const signals = {
    vanguard: String(Math.max(0, Math.floor(params.squad.vanguard))),
    ranger: String(Math.max(0, Math.floor(params.squad.ranger))),
    arcanist: String(Math.max(0, Math.floor(params.squad.arcanist))),
    raider: String(Math.max(0, Math.floor(params.squad.raider))),
    trap: String(params.trap),
    salt,
    maxTotalUnits: String(Math.max(0, Math.floor(params.maxTotalUnits))),
  };

  const { proof, publicSignals, provingMs } = await runFullProve('garrison_commit', signals);

  return {
    proof,
    publicSignals,
    commitment: publicSignals[0],
    threatTier: Number(publicSignals[1]),
    maxTotalUnits: Number(publicSignals[2]),
    salt,
    provingMs,
  };
}

export async function proveScoutResponseBrowser(params: {
  witness: GarrisonWitness;
  queryType: ScoutQueryType;
  threshold: number;
}) {
  const signals = {
    vanguard: String(params.witness.squad.vanguard),
    ranger: String(params.witness.squad.ranger),
    arcanist: String(params.witness.squad.arcanist),
    raider: String(params.witness.squad.raider),
    trap: String(params.witness.trap),
    salt: params.witness.salt,
    commitment: params.witness.commitment,
    queryType: String(params.queryType),
    threshold: String(Math.max(0, Math.floor(params.threshold))),
  };

  const { proof, publicSignals, provingMs } = await runFullProve('scout_response', signals);

  return {
    proof,
    publicSignals,
    meetsThreshold: publicSignals[0] === '1',
    commitment: publicSignals[1],
    queryType: Number(publicSignals[2]),
    threshold: Number(publicSignals[3]),
    provingMs,
  };
}

export async function proveStealthMarchBrowser(params: {
  originQ: number;
  originR: number;
  targetQ: number;
  targetR: number;
  squad: Squad;
  maxRange: number;
  maxSquadUnits: number;
  salt?: string;
}) {
  const salt = params.salt ?? randomFieldSalt();
  const signals = {
    targetQ: String(params.targetQ),
    targetR: String(params.targetR),
    vanguard: String(Math.max(0, Math.floor(params.squad.vanguard))),
    ranger: String(Math.max(0, Math.floor(params.squad.ranger))),
    arcanist: String(Math.max(0, Math.floor(params.squad.arcanist))),
    raider: String(Math.max(0, Math.floor(params.squad.raider))),
    salt,
    originQ: String(params.originQ),
    originR: String(params.originR),
    maxRange: String(params.maxRange),
    maxSquadUnits: String(Math.max(1, Math.floor(params.maxSquadUnits))),
  };

  const { proof, publicSignals, provingMs } = await runFullProve('stealth_march', signals);

  return {
    proof,
    publicSignals,
    marchCommitment: publicSignals[0],
    squadSize: Number(publicSignals[1]),
    salt,
    provingMs,
  };
}

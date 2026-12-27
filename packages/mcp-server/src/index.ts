#!/usr/bin/env tsx
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  BIOME_META,
  HexDaggerAgent,
  hexDistance,
  totalSquadUnits,
  type Bounty,
  type CartographerChart,
  type ProofReceipt,
  type RealmSnapshot,
  type ScoutQueryType,
  type Squad,
  type TileState,
  type TrapType,
} from '@hex-and-dagger/agent-sdk';

// ============================================================================
// Configuration & Persistent Ed25519 Agent Identity
// ============================================================================

const NODE_URL = (process.env.HEX_NODE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
const CALLSIGN = (process.env.HEX_CALLSIGN ?? 'MCP-Commander').trim().slice(0, 28) || 'MCP-Commander';
const INITIAL_REALM_ID = (() => {
  const parsed = Number.parseInt(process.env.HEX_REALM_ID ?? '1', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
})();
const ENV_SECRET = process.env.HEX_STELLAR_SECRET?.trim() || undefined;
const STATE_DIR = path.join(os.homedir(), '.hex-and-dagger');
const STATE_FILE = path.join(STATE_DIR, 'mcp-agent.json');

interface PersistedIdentity {
  secretKey: string;
  publicKey: string;
  callsign: string;
  createdAt: string;
}

function logStderr(msg: string): void {
  console.error(`[hex-dagger-mcp] ${msg}`);
}

function loadOrCreateSecretKey(): { secretKey?: string; source: 'env' | 'file' | 'generated' } {
  if (ENV_SECRET) {
    return { secretKey: ENV_SECRET, source: 'env' };
  }

  try {
    const raw = readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedIdentity>;
    if (typeof parsed.secretKey === 'string' && parsed.secretKey.startsWith('S')) {
      return { secretKey: parsed.secretKey, source: 'file' };
    }
  } catch {
    // File missing or unreadable; generate a fresh identity below.
  }

  return { secretKey: undefined, source: 'generated' };
}

function persistIdentity(agent: HexDaggerAgent): void {
  try {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    const record: PersistedIdentity = {
      secretKey: agent.secretKey,
      publicKey: agent.address,
      callsign: CALLSIGN,
      createdAt: new Date().toISOString(),
    };
    writeFileSync(STATE_FILE, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  } catch (err) {
    logStderr(`Warning: failed to persist identity to ${STATE_FILE}: ${errorMessage(err)}`);
  }
}

function createAgent(realmId: number, secretKey?: string): HexDaggerAgent {
  return new HexDaggerAgent({
    nodeUrl: NODE_URL,
    realmId,
    secretKey,
    callsign: CALLSIGN,
    isAgent: true,
    signRequests: true,
  });
}

const initialKey = loadOrCreateSecretKey();
let agent = createAgent(INITIAL_REALM_ID, initialKey.secretKey);
if (initialKey.source === 'generated') {
  persistIdentity(agent);
  logStderr(`Generated & saved new Ed25519 identity ${agent.address} -> ${STATE_FILE}`);
} else if (initialKey.source === 'file') {
  logStderr(`Loaded Ed25519 identity ${agent.address} from ${STATE_FILE}`);
} else {
  logStderr(`Using Ed25519 identity ${agent.address} from HEX_STELLAR_SECRET`);
}

// ============================================================================
// Local Stellar XDR Signer, Prover Loader & Session Proof Cache
// ============================================================================

const agentSdkRequire = createRequire(
  fileURLToPath(new URL('../../agent-sdk/package.json', import.meta.url)),
);

interface StellarTransactionLike {
  sign(keypair: HexDaggerAgent['keypair']): void;
  toXDR(): string;
}

interface StellarSdkSubset {
  TransactionBuilder: {
    fromXDR(xdr: string, networkPassphrase: string): StellarTransactionLike;
  };
  Networks: {
    TESTNET: string;
  };
}

let cachedStellarSdk: StellarSdkSubset | null = null;

function loadStellarSdk(): StellarSdkSubset {
  if (!cachedStellarSdk) {
    const mod = agentSdkRequire('@stellar/stellar-sdk') as StellarSdkSubset;
    if (typeof mod?.TransactionBuilder?.fromXDR !== 'function' || !mod?.Networks?.TESTNET) {
      throw new Error(
        'Failed to load @stellar/stellar-sdk TransactionBuilder via @hex-and-dagger/agent-sdk',
      );
    }
    cachedStellarSdk = mod;
  }
  return cachedStellarSdk;
}

/**
 * Signs an unsigned Soroban transaction envelope locally using the agent's Ed25519 keypair.
 * Never logs or exposes the secret seed (`S...`).
 */
function signSorobanXdr(
  me: HexDaggerAgent,
  unsignedXdr: string,
  networkPassphrase?: string,
): string {
  const { TransactionBuilder, Networks } = loadStellarSdk();
  const passphrase = networkPassphrase?.trim() || Networks.TESTNET;
  const tx = TransactionBuilder.fromXDR(unsignedXdr, passphrase);
  tx.sign(me.keypair);
  return tx.toXDR();
}

type ProverModule = typeof import('@hex-and-dagger/circuits/prover');
let cachedProver: ProverModule | null = null;

async function loadProver(): Promise<ProverModule> {
  if (!cachedProver) {
    const proverPath = agentSdkRequire.resolve('@hex-and-dagger/circuits/prover');
    cachedProver = (await import(pathToFileURL(proverPath).href)) as ProverModule;
  }
  return cachedProver;
}

async function postNodeAction<T extends Record<string, unknown>>(
  me: HexDaggerAgent,
  action: string,
  body: Record<string, unknown>,
  includeRealmId = true,
): Promise<T> {
  const fullBody: Record<string, unknown> = includeRealmId
    ? { realmId: me.realmId, address: me.address, ...body }
    : { address: me.address, ...body };
  const serializedBody = JSON.stringify(fullBody);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-stellar-address': me.address,
  };
  if (me.signRequests) {
    const timestamp = String(Date.now());
    const payload = Buffer.from(`${timestamp}:${serializedBody}`, 'utf8');
    const sig = me.keypair.sign(payload).toString('base64');
    headers['x-stellar-timestamp'] = timestamp;
    headers['x-stellar-signature'] = sig;
  }
  const res = await fetch(`${me.nodeUrl}/api/action/${action}`, {
    method: 'POST',
    headers,
    body: serializedBody,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.ok === false) {
    throw new Error(
      `POST /api/action/${action} failed (${res.status}): ${String(data.error ?? res.statusText)}`,
    );
  }
  return data as T;
}

type CachedCircuit = 'garrison_commit' | 'stealth_march' | 'scout_response';

interface CachedProofBundle {
  proofId: string;
  circuit: CachedCircuit;
  realmId: number;
  q?: number;
  r?: number;
  fromQ?: number;
  fromR?: number;
  commitment?: string;
  threatTier?: number;
  squadSize?: number;
  proof: Record<string, unknown>;
  publicSignals: string[];
  timestamp: number;
}

const proofCacheById = new Map<string, CachedProofBundle>();
const latestProofByCircuit = new Map<CachedCircuit, CachedProofBundle>();
const latestProofByRealmCircuit = new Map<string, CachedProofBundle>();
const latestProofByCoord = new Map<string, CachedProofBundle>();

function cacheProofBundle(bundle: CachedProofBundle): void {
  proofCacheById.set(bundle.proofId, bundle);
  latestProofByCircuit.set(bundle.circuit, bundle);
  latestProofByRealmCircuit.set(`${bundle.realmId}:${bundle.circuit}`, bundle);
  if (bundle.q !== undefined && bundle.r !== undefined) {
    latestProofByCoord.set(`${bundle.realmId}:${bundle.circuit}:${bundle.q},${bundle.r}`, bundle);
  }
  if (bundle.fromQ !== undefined && bundle.fromR !== undefined) {
    latestProofByCoord.set(`${bundle.realmId}:${bundle.circuit}:${bundle.fromQ},${bundle.fromR}`, bundle);
  }
  if (proofCacheById.size > 64) {
    const oldest = proofCacheById.keys().next().value;
    if (oldest) proofCacheById.delete(oldest);
  }
}

function recordReceiptIfPresent(
  realmId: number,
  receipt: {
    id: string;
    circuit: CachedCircuit;
    publicSignals: string[];
    proof?: Record<string, unknown>;
    timestamp: number;
  },
  meta: {
    q?: number;
    r?: number;
    fromQ?: number;
    fromR?: number;
    commitment?: string;
    threatTier?: number;
    squadSize?: number;
  },
): void {
  if (!receipt.proof || !Array.isArray(receipt.publicSignals) || receipt.publicSignals.length === 0) {
    return;
  }
  cacheProofBundle({
    proofId: receipt.id,
    circuit: receipt.circuit,
    realmId,
    ...meta,
    proof: receipt.proof,
    publicSignals: receipt.publicSignals.map(String),
    timestamp: receipt.timestamp,
  });
}

async function resolveProofBundleForAnchor(params: {
  me: HexDaggerAgent;
  action: 'claim_stronghold' | 'commit_garrison' | 'launch_stealth_march' | 'verify_proof';
  q?: number;
  r?: number;
  proofId?: string;
}): Promise<CachedProofBundle> {
  const { me, action, q, r, proofId } = params;

  const expectedCircuit: CachedCircuit | null =
    action === 'claim_stronghold' || action === 'commit_garrison'
      ? 'garrison_commit'
      : action === 'launch_stealth_march'
        ? 'stealth_march'
        : null;

  if (proofId) {
    const cached = proofCacheById.get(proofId);
    if (cached) {
      if (expectedCircuit && cached.circuit !== expectedCircuit) {
        throw new Error(
          `Proof ${proofId} is for circuit "${cached.circuit}", but ${action} requires "${expectedCircuit}"`,
        );
      }
      return cached;
    }

    const snap = await me.getRealm(me.realmId);
    const found = snap.recentProofs.find((p) => p.id === proofId);
    if (!found) {
      throw new Error(`Proof receipt "${proofId}" not found in session cache or shard ${me.realmId}`);
    }
    if (!found.proof) {
      throw new Error(
        `Proof receipt "${proofId}" no longer has its proof body in recentProofs (pruned). Generate a fresh proof first.`,
      );
    }
    if (expectedCircuit && found.circuit !== expectedCircuit) {
      throw new Error(
        `Proof ${proofId} is for circuit "${found.circuit}", but ${action} requires "${expectedCircuit}"`,
      );
    }
    const bundle: CachedProofBundle = {
      proofId: found.id,
      circuit: found.circuit,
      realmId: me.realmId,
      proof: found.proof,
      publicSignals: found.publicSignals.map(String),
      timestamp: found.timestamp,
    };
    cacheProofBundle(bundle);
    return bundle;
  }

  // Check session cache first
  if (expectedCircuit) {
    if (q !== undefined && r !== undefined) {
      const byCoord = latestProofByCoord.get(`${me.realmId}:${expectedCircuit}:${q},${r}`);
      if (byCoord) return byCoord;
    }
    const byRealm = latestProofByRealmCircuit.get(`${me.realmId}:${expectedCircuit}`);
    if (byRealm) return byRealm;
    const byCircuit = latestProofByCircuit.get(expectedCircuit);
    if (byCircuit) return byCircuit;
  } else {
    // verify_proof: pick the most recent cached proof across all circuits
    const allCached = Array.from(latestProofByCircuit.values()).sort(
      (a, b) => b.timestamp - a.timestamp,
    );
    if (allCached[0]) return allCached[0];
  }

  // Fall back to realm recentProofs (preferring this agent's own verified proofs)
  const snap = await me.getRealm(me.realmId);
  const candidates = snap.recentProofs
    .filter((p) => p.verified && Boolean(p.proof) && (!expectedCircuit || p.circuit === expectedCircuit))
    .reverse();

  const mine =
    action === 'claim_stronghold'
      ? candidates.find((p) => p.prover === me.address && String(p.publicSignals[2]) === '10') ??
        candidates.find((p) => p.prover === me.address)
      : candidates.find((p) => p.prover === me.address);

  const chosen = mine ?? candidates[0];
  if (!chosen || !chosen.proof) {
    const hint = expectedCircuit
      ? `Generate a ${expectedCircuit} proof first (e.g. via ${
          action === 'launch_stealth_march' ? 'launch_stealth_march' : 'claim_stronghold or seal_zk_garrison'
        })`
      : 'Generate a ZK proof first (claim_stronghold, seal_zk_garrison, or launch_stealth_march)';
    throw new Error(`No cached or recent verified proof bundle found for ${action}. ${hint}.`);
  }

  const bundle: CachedProofBundle = {
    proofId: chosen.id,
    circuit: chosen.circuit,
    realmId: me.realmId,
    proof: chosen.proof,
    publicSignals: chosen.publicSignals.map(String),
    timestamp: chosen.timestamp,
  };
  cacheProofBundle(bundle);
  return bundle;
}

// ============================================================================
// Lazy Auto-Registration & Automated ZK Defense Watcher
// ============================================================================

const registeredRealms = new Set<number>();
let watcherRealmId: number | null = null;
let readyInFlight: Promise<void> | null = null;

function startWatcherForCurrentAgent(): void {
  if (watcherRealmId === agent.realmId) return;
  const activeAgent = agent;
  watcherRealmId = activeAgent.realmId;
  activeAgent.startDefenseWatcher({
    pollIntervalMs: 1500,
    onScoutAnswered: (scout, receipt) => {
      recordReceiptIfPresent(activeAgent.realmId, receipt, { q: scout.q, r: scout.r });
      logStderr(
        `DefenseWatcher answered ZK scout ${scout.id} at (${scout.q},${scout.r}) in shard ${activeAgent.realmId} (proof ${receipt.id})`,
      );
    },
    onBattleResolved: (march) => {
      logStderr(
        `DefenseWatcher revealed garrison for incoming siege ${march.id} in shard ${activeAgent.realmId}`,
      );
    },
    onError: (err) => {
      logStderr(`DefenseWatcher warning: ${err.message}`);
    },
  });
}

async function ensureReady(): Promise<HexDaggerAgent> {
  if (registeredRealms.has(agent.realmId) && watcherRealmId === agent.realmId) {
    return agent;
  }
  if (!readyInFlight) {
    const activeAgent = agent;
    readyInFlight = (async () => {
      await activeAgent.register({ callsign: CALLSIGN, isAgent: true });
      registeredRealms.add(activeAgent.realmId);
      startWatcherForCurrentAgent();
      logStderr(`Registered ${activeAgent.address} ("${CALLSIGN}") on shard ${activeAgent.realmId} @ ${NODE_URL}`);
    })().finally(() => {
      readyInFlight = null;
    });
  }
  await readyInFlight;
  return agent;
}

// ============================================================================
// Formatting & Compact Tactical Summary Helpers
// ============================================================================

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function okResult(payload: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

function errResult(err: unknown) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: errorMessage(err) }) }],
  };
}

function secUntil(targetMs: number, nowMs: number): number {
  return Math.max(0, Math.round((targetMs - nowMs) / 1000));
}

function callsignOf(snap: RealmSnapshot, address: string | null | undefined): string | null {
  if (!address) return null;
  return snap.lords[address]?.callsign ?? `${address.slice(0, 6)}…`;
}

function buildCompactOverview(snap: RealmSnapshot, me: HexDaggerAgent) {
  const now = snap.serverTime || Date.now();
  const profile = snap.lords[me.address] ?? null;

  const yourTilesRaw = snap.tiles.filter((t) => t.owner === me.address);
  const yourTiles = yourTilesRaw.map((t) => ({
    q: t.q,
    r: t.r,
    biome: t.biome,
    isStronghold: t.isStronghold,
    deedTokenId: t.deedTokenId,
    structures: t.structures,
    threatTier: t.threatTier,
    reserveUnits: t.reserveUnits,
    hasZkCommit: Boolean(t.garrisonCommitment),
    hasLocalWitness: Boolean(me.getGarrisonWitness(t.q, t.r)),
    equippedRelicId: t.equippedRelicId,
    recruitQueueCount: t.recruitQueue.length,
    nextRecruitInSec:
      t.recruitQueue.length > 0 ? secUntil(Math.min(...t.recruitQueue.map((o) => o.completesAt)), now) : null,
    secondsSinceHarvest: Math.max(0, Math.round((now - t.lastHarvestAt) / 1000)),
  }));

  const anchorCoords =
    yourTilesRaw.length > 0
      ? yourTilesRaw.map((t) => ({ q: t.q, r: t.r }))
      : [{ q: Math.floor(snap.gridSize / 2), r: Math.floor(snap.gridSize / 2) }];

  const minDistToUs = (q: number, r: number): number =>
    Math.min(...anchorCoords.map((a) => hexDistance(a.q, a.r, q, r)));

  // Active Rifts (skip collapsed to save tokens)
  const activeRifts = snap.rifts
    .filter((rf) => rf.status !== 'collapsed')
    .sort((a, b) => b.tier - a.tier || minDistToUs(a.q, a.r) - minDistToUs(b.q, b.r))
    .map((rf) => ({
      id: rf.id,
      q: rf.q,
      r: rf.r,
      tier: rf.tier,
      name: rf.name,
      status: rf.status,
      distanceToYou: minDistToUs(rf.q, rf.r),
      claimer: rf.claimer === me.address ? 'YOU' : rf.claimer ? callsignOf(snap, rf.claimer) : null,
      claimerThreatTier: rf.claimerThreatTier,
      accumulatedEssence: rf.accumulatedEssence,
      guardianTotal: totalSquadUnits(rf.guardians),
      opensInSec: rf.status === 'telegraph' ? secUntil(rf.opensAt, now) : 0,
      collapsesInSec: secUntil(rf.collapsesAt, now),
      nextSurgeInSec: secUntil(rf.nextSurgeAt, now),
      delveChoice: rf.delveChoice ?? null,
      delveOutcome: rf.delveOutcome ?? null,
    }));

  // Closest neutral hexes (max 12)
  const nearbyNeutralHexes = snap.tiles
    .filter((t) => t.owner === null)
    .map((t) => ({
      q: t.q,
      r: t.r,
      biome: t.biome,
      bonus: BIOME_META[t.biome].bonus,
      distance: minDistToUs(t.q, t.r),
      neutralGuardTotal: totalSquadUnits(t.neutralGuards),
      neutralGuards: t.neutralGuards,
    }))
    .sort((a, b) => a.distance - b.distance || a.neutralGuardTotal - b.neutralGuardTotal)
    .slice(0, 12);

  // Rival Keeps with pinned ZK intel (cap at 20 closest/highest-tier)
  const pinnedIntel = snap.pinnedIntel ?? [];
  const allRivalTiles = snap.tiles.filter((t) => t.owner !== null && t.owner !== me.address);
  const rivalKeeps = allRivalTiles
    .map((t) => {
      const lord = snap.lords[t.owner!];
      const intel = pinnedIntel
        .filter((pi) => pi.q === t.q && pi.r === t.r && pi.defender === t.owner)
        .slice(-3)
        .map((pi) => ({
          queryType: pi.queryType,
          threshold: pi.threshold,
          meetsThreshold: pi.meetsThreshold,
          stale: pi.commitmentAtScout !== t.garrisonCommitment,
        }));
      return {
        q: t.q,
        r: t.r,
        owner: t.owner,
        callsign: lord?.callsign ?? `${t.owner!.slice(0, 6)}…`,
        isAgent: lord?.isAgent ?? false,
        biome: t.biome,
        isStronghold: t.isStronghold,
        keepLevel: t.structures.keep,
        watchtowerLevel: t.structures.watchtower,
        threatTier: t.threatTier,
        reserveUnits: t.reserveUnits,
        distanceToYou: minDistToUs(t.q, t.r),
        hasZkCommit: Boolean(t.garrisonCommitment),
        pinnedIntel: intel,
      };
    })
    .sort((a, b) => a.distanceToYou - b.distanceToYou || Number(b.isStronghold) - Number(a.isStronghold))
    .slice(0, 20);

  // Crown Race leaderboard
  const tileCounts = new Map<string, number>();
  for (const t of snap.tiles) {
    if (t.owner) tileCounts.set(t.owner, (tileCounts.get(t.owner) ?? 0) + 1);
  }
  const leaderboard = Object.values(snap.lords)
    .map((l) => ({
      address: l.address,
      callsign: l.callsign,
      isYou: l.address === me.address,
      isAgent: l.isAgent,
      essence: l.essence,
      gold: l.gold,
      tiles: tileCounts.get(l.address) ?? 0,
      victories: l.victories,
      riftsClaimed: l.riftsClaimed,
      warbandId: l.warbandId,
    }))
    .sort((a, b) => b.essence - a.essence || b.tiles - a.tiles || b.victories - a.victories)
    .slice(0, 5);

  const openBounties = snap.bounties
    .filter((b) => b.status === 'open')
    .slice(-10)
    .map((b) => ({
      id: b.id,
      kind: b.kind,
      targetQ: b.targetQ,
      targetR: b.targetR,
      rewardGold: b.rewardGold,
      poster: callsignOf(snap, b.poster),
    }));

  const warbands = snap.warbands.slice(0, 10).map((w) => ({
    id: w.id,
    name: w.name,
    leader: callsignOf(snap, w.leader),
    memberCount: w.members.length,
    warChestGold: w.warChestGold,
  }));

  const activeTreaties = snap.treaties
    .filter((tr) => tr.status === 'active' && (tr.lordA === me.address || tr.lordB === me.address))
    .map((tr) => ({
      id: tr.id,
      partner: callsignOf(snap, tr.lordA === me.address ? tr.lordB : tr.lordA),
      bondEach: tr.bondEach,
      expiresInSec: secUntil(tr.expiresAt, now),
    }));

  const pendingScouts = snap.scouts
    .filter((s) => s.status === 'pending' && (s.attacker === me.address || s.defender === me.address))
    .map((s) => ({
      id: s.id,
      role: s.defender === me.address ? 'defender' : 'attacker',
      q: s.q,
      r: s.r,
      queryType: s.queryType,
      threshold: s.threshold,
      deadlineInSec: secUntil(s.deadlineAt, now),
    }));

  const inFlightMarches = snap.marches
    .filter((m) => m.status === 'marching' || m.status === 'awaiting_defender_reveal')
    .map((m) => {
      const isOurs = m.attacker === me.address;
      const localWitness = isOurs ? me.getMarchWitness(m.id) : undefined;
      return {
        id: m.id,
        isOurs,
        attacker: callsignOf(snap, m.attacker),
        fromQ: m.fromQ,
        fromR: m.fromR,
        squadSize: m.squadSize,
        status: m.status,
        etaInSec: secUntil(m.etaAt, now),
        revealDeadlineInSec: m.revealDeadlineAt ? secUntil(m.revealDeadlineAt, now) : null,
        targetQ: m.revealedTargetQ ?? localWitness?.targetQ ?? null,
        targetR: m.revealedTargetR ?? localWitness?.targetR ?? null,
      };
    });

  const yourRelics = snap.relics
    .filter((rl) => rl.owner === me.address)
    .map((rl) => ({
      tokenId: rl.tokenId,
      kind: rl.kind,
      name: rl.name,
      bonusText: rl.bonusText,
      powerBonusBps: rl.powerBonusBps,
    }));

  const beacons = (snap.beacons ?? [])
    .filter((b) => b.expiresAt > now)
    .map((b) => ({
      id: b.id,
      q: b.q,
      r: b.r,
      kind: b.kind,
      author: b.author === me.address ? 'YOU' : b.authorCallsign,
      note: b.note ?? null,
      expiresInSec: secUntil(b.expiresAt, now),
    }));

  const exposedHexes = (snap.exposedHexes ?? [])
    .filter((e) => e.expiresAt > now)
    .map((e) => ({
      q: e.q,
      r: e.r,
      exposedBy: e.exposedBy === me.address ? 'YOU' : e.exposedByCallsign,
      expiresInSec: secUntil(e.expiresAt, now),
    }));

  return {
    ok: true,
    realm: {
      realmId: snap.realmId,
      name: snap.name,
      gridSize: snap.gridSize,
      speedMultiplier: snap.speedMultiplier,
      stakesLabel: snap.stakesLabel ?? 'Standard',
      bondCost: snap.bondCost ?? 0,
      seasonNumber: snap.seasonNumber ?? 1,
      pace: snap.pace ?? 'blitz',
      seasonEndsInSec: snap.seasonEndsAt ? secUntil(snap.seasonEndsAt, now) : null,
      serverTime: now,
    },
    drand: {
      round: snap.latestDrand.round,
      source: snap.latestDrand.source,
      timestamp: snap.latestDrand.timestamp,
      randomnessPrefix: snap.latestDrand.randomness.slice(0, 16),
    },
    activeCataclysm: snap.activeCataclysm
      ? {
          kind: snap.activeCataclysm.kind,
          name: snap.activeCataclysm.name,
          desc: snap.activeCataclysm.desc,
          endsInSec: secUntil(snap.activeCataclysm.endsAt, now),
        }
      : null,
    crownRace: {
      targetEssence: snap.crownTargetEssence ?? null,
      leader: leaderboard[0] ?? null,
      top5: leaderboard,
      winner: snap.crownWinner
        ? {
            callsign: snap.crownWinner.callsign,
            essence: snap.crownWinner.essence,
            reason: snap.crownWinner.reason,
          }
        : null,
    },
    you: {
      address: me.address,
      callsign: profile?.callsign ?? CALLSIGN,
      registered: Boolean(profile),
      gold: profile?.gold ?? 0,
      essence: profile?.essence ?? 0,
      bondedGold: profile?.bondedGold ?? 0,
      oathbreaker: profile?.oathbreaker ?? false,
      warbandId: profile?.warbandId ?? null,
      victories: profile?.victories ?? 0,
      riftsClaimed: profile?.riftsClaimed ?? 0,
      upkeepPerMin: profile?.upkeepPerMin ?? 0,
      grossYieldPerMin: profile?.grossYieldPerMin ?? 0,
      netIncomePerMin: profile?.netIncomePerMin ?? 0,
      ownedTileCount: yourTilesRaw.length,
      totalReserveUnits: yourTilesRaw.reduce((acc, t) => acc + t.reserveUnits, 0),
      relics: yourRelics,
    },
    yourTiles,
    activeRifts,
    nearbyNeutralHexes,
    rivalKeeps,
    totalRivalTiles: allRivalTiles.length,
    openBounties,
    warbands,
    beacons,
    exposedHexes,
    activeTreaties,
    pendingScouts,
    inFlightMarches,
    recentHighlights: snap.recentEvents.slice(-5).map((e) => ({
      id: e.id,
      type: e.type,
      summary: e.summary,
    })),
  };
}

function buildSquad(input: { vanguard?: number; ranger?: number; arcanist?: number; raider?: number }): Squad {
  return {
    vanguard: input.vanguard ?? 0,
    ranger: input.ranger ?? 0,
    arcanist: input.arcanist ?? 0,
    raider: input.raider ?? 0,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// MCP Server & 17 Tactical & On-Chain Tools
// ============================================================================

const server = new McpServer({
  name: 'hex-and-dagger-mcp',
  version: '0.1.0',
});

// 1. get_realm_overview
server.tool(
  'get_realm_overview',
  'Return a compact tactical summary of the active HEX & DAGGER Realm (your wallet, Gold/Essence/Upkeep, owned tiles, active Rifts, closest neutral hexes, rival Keeps with pinned ZK intel, open Bounties, Crown Race leader, active Cataclysm, and latest drand round).',
  {
    realmId: z.number().int().positive().optional().describe('Optional shard ID to inspect (defaults to active shard).'),
  },
  async ({ realmId }) => {
    try {
      const me = await ensureReady();
      const targetRealm = realmId ?? me.realmId;
      const snap = await me.getRealm(targetRealm);
      return okResult(buildCompactOverview(snap, me));
    } catch (err) {
      return errResult(err);
    }
  },
);

// 2. list_shards
server.tool(
  'list_shards',
  'List all live HEX & DAGGER Realm Shards with recommendedRealmId, capacity (lordCount / softCap), tile occupancy, active Rifts, and speed/stakes settings.',
  {},
  async () => {
    try {
      const me = await ensureReady();
      const { recommendedRealmId, realms } = await me.findRecommendedShard();
      return okResult({
        ok: true,
        activeRealmId: me.realmId,
        recommendedRealmId,
        shardCount: realms.length,
        shards: realms.map((r) => {
          const softCap = r.softCap ?? 24;
          const isCrowded = r.isCrowded ?? r.lordCount >= softCap;
          return {
            ...r,
            softCap,
            isCrowded,
            capacity: `${r.lordCount}/${softCap}`,
            availableTiles: Math.max(0, r.totalTiles - r.ownedTileCount),
          };
        }),
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 3. switch_shard
server.tool(
  'switch_shard',
  'Switch the MCP agent to a different live Realm Shard (keeps your Ed25519 Stellar wallet, auto-registers on the target shard, and moves the ZK DefenseWatcher there).',
  {
    realmId: z.number().int().positive().describe('Target Realm Shard ID (see list_shards).'),
  },
  async ({ realmId }) => {
    try {
      const realms = await agent.listRealms();
      const target = realms.find((r) => r.realmId === realmId);
      if (!target) {
        return errResult(
          new Error(
            `Shard ${realmId} not found. Available shards: ${realms.map((r) => r.realmId).join(', ')}`,
          ),
        );
      }

      if (agent.realmId !== realmId) {
        const previousSecret = agent.secretKey;
        agent.stopDefenseWatcher();
        watcherRealmId = null;
        agent = createAgent(realmId, previousSecret);
      }

      const me = await ensureReady();
      const snap = await me.getRealm(realmId);
      return okResult({
        ok: true,
        switchedTo: target,
        overview: buildCompactOverview(snap, me),
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 4. claim_stronghold
server.tool(
  'claim_stronghold',
  'Claim an unowned hex as your Stronghold and mint a SEP-50 Land Deed by forging a real local BN254 Groth16 garrison_commit ZK proof (max 12 starter units; uses maxTotalUnits=10 when squad <= 10 for zero-fallback Soroban realm_core anchoring).',
  {
    q: z.number().int().min(0).max(63).describe('Hex axial q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Hex axial r coordinate.'),
    vanguard: z.number().int().min(0).max(12).optional().describe('Shellbasher tanks (default 3).'),
    ranger: z.number().int().min(0).max(12).optional().describe('Peepbow archers (default 2).'),
    arcanist: z.number().int().min(0).max(12).optional().describe('Fizzlewiz siege mages (default 1).'),
    raider: z.number().int().min(0).max(12).optional().describe('Stabnib assassins (default 2).'),
    trap: z
      .number()
      .int()
      .min(0)
      .max(3)
      .optional()
      .describe('Hidden trap: 0=None, 1=Spiky Pit, 2=Fizzle Snare, 3=Decoy Banner (+1 Threat bluff).'),
  },
  async ({ q, r, vanguard, ranger, arcanist, raider, trap }) => {
    try {
      const me = await ensureReady();
      const squad: Squad =
        vanguard === undefined && ranger === undefined && arcanist === undefined && raider === undefined
          ? { vanguard: 3, ranger: 2, arcanist: 1, raider: 2 }
          : buildSquad({ vanguard, ranger, arcanist, raider });

      const total = totalSquadUnits(squad);
      if (total < 1 || total > 12) {
        return errResult(new Error(`Starter stronghold squad must total between 1 and 12 units (got ${total}).`));
      }

      const trapType = (trap ?? 0) as TrapType;
      const maxTotalUnits = total <= 10 ? 10 : 12;

      let tile: TileState;
      let proofReceipt: ProofReceipt;
      let snapshot: RealmSnapshot;
      let threatTier: number;
      let commitment: string;
      let proveTimeMs: number;

      if (maxTotalUnits === 10) {
        // Prove directly with maxTotalUnits=10 to match Soroban realm_core::STARTING_UNITS=10
        const { proveGarrisonCommit, randomFieldSalt } = await loadProver();
        const salt = randomFieldSalt();
        const proved = await proveGarrisonCommit({
          vanguard: squad.vanguard,
          ranger: squad.ranger,
          arcanist: squad.arcanist,
          raider: squad.raider,
          trap: trapType,
          salt,
          maxTotalUnits: 10,
        });

        const res = await postNodeAction<{
          ok: true;
          tile: TileState;
          proofReceipt: ProofReceipt;
          snapshot: RealmSnapshot;
        }>(me, 'claim-stronghold', {
          q,
          r,
          commitment: proved.commitment,
          threatTier: proved.threatTier,
          proof: proved.proof,
          publicSignals: proved.publicSignals,
          provingMs: proved.proveTimeMs,
        });

        // Keep DefenseWatcher able to answer incoming scouts & siege reveals
        const internalGarrisons = (me as unknown as { garrisons?: Map<string, unknown> }).garrisons;
        if (internalGarrisons instanceof Map) {
          internalGarrisons.set(`${q},${r}`, {
            q,
            r,
            squad: { ...squad },
            trap: trapType,
            salt,
            commitment: proved.commitment,
            threatTier: proved.threatTier,
          });
        }

        tile = res.tile;
        proofReceipt = res.proofReceipt;
        snapshot = res.snapshot;
        threatTier = proved.threatTier;
        commitment = proved.commitment;
        proveTimeMs = proved.proveTimeMs;

        cacheProofBundle({
          proofId: proofReceipt.id,
          circuit: 'garrison_commit',
          realmId: me.realmId,
          q,
          r,
          commitment,
          threatTier,
          proof: proved.proof as unknown as Record<string, unknown>,
          publicSignals: proved.publicSignals.map(String),
          timestamp: proofReceipt.timestamp,
        });
      } else {
        const res = await me.claimStronghold(q, r, squad, trapType);
        tile = res.tile;
        proofReceipt = res.proofReceipt;
        snapshot = res.snapshot;
        threatTier = res.witness.threatTier;
        commitment = res.witness.commitment;
        proveTimeMs = res.proveTimeMs;

        recordReceiptIfPresent(me.realmId, proofReceipt, {
          q,
          r,
          commitment,
          threatTier,
        });
      }

      const profile = snapshot.lords[me.address];
      return okResult({
        ok: true,
        q,
        r,
        biome: tile.biome,
        deedTokenId: tile.deedTokenId,
        threatTier,
        reserveUnits: tile.reserveUnits,
        squad,
        trap: trapType,
        maxTotalUnits,
        commitment,
        proofId: proofReceipt.id,
        proofVerified: proofReceipt.verified,
        proveTimeMs,
        gold: profile?.gold ?? null,
        essence: profile?.essence ?? null,
        bondedGold: profile?.bondedGold ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 5. upgrade_structure
server.tool(
  'upgrade_structure',
  'Upgrade a structure (keep, barracks, watchtower, or vault) on one of your owned hexes.',
  {
    q: z.number().int().min(0).max(63).describe('Owned hex q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Owned hex r coordinate.'),
    structure: z.enum(['keep', 'barracks', 'watchtower', 'vault']).describe('Structure to upgrade.'),
  },
  async ({ q, r, structure }) => {
    try {
      const me = await ensureReady();
      const res = await me.upgradeStructure(q, r, structure);
      const profile = res.snapshot.lords[me.address];
      return okResult({
        ok: true,
        q,
        r,
        structure,
        newLevel: res.tile.structures[structure],
        cost: res.cost,
        structures: res.tile.structures,
        gold: profile?.gold ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 6. recruit_monsters
server.tool(
  'recruit_monsters',
  'Queue monster recruitment on one of your owned hexes (vanguard=Shellbasher, ranger=Peepbow, arcanist=Fizzlewiz, raider=Stabnib).',
  {
    q: z.number().int().min(0).max(63).describe('Owned hex q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Owned hex r coordinate.'),
    unit: z.enum(['vanguard', 'ranger', 'arcanist', 'raider']).describe('Monster unit type.'),
    count: z.number().int().min(1).max(100).describe('Number of units to recruit.'),
  },
  async ({ q, r, unit, count }) => {
    try {
      const me = await ensureReady();
      const res = await me.recruit(q, r, unit, count);
      const profile = res.snapshot.lords[me.address];
      const now = res.snapshot.serverTime || Date.now();
      return okResult({
        ok: true,
        q,
        r,
        order: {
          id: res.order.id,
          unit: res.order.unit,
          count: res.order.count,
          completesInSec: secUntil(res.order.completesAt, now),
        },
        reserveUnits: res.tile.reserveUnits,
        recruitQueueCount: res.tile.recruitQueue.length,
        gold: profile?.gold ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 7. harvest_all
server.tool(
  'harvest_all',
  'Harvest accumulated Gold and Rift Essence across all of your owned hexes in a single call.',
  {},
  async () => {
    try {
      const me = await ensureReady();
      const res = await me.harvestAll();
      return okResult({
        ok: true,
        totalGold: res.totalGold,
        totalEssence: res.totalEssence,
        upkeepDeducted: res.upkeepDeducted ?? 0,
        tilesHarvestedCount: res.tilesHarvested.length,
        tilesHarvested: res.tilesHarvested,
        gold: res.lord.gold,
        essence: res.lord.essence,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 8. seal_zk_garrison
server.tool(
  'seal_zk_garrison',
  'Seal a hidden squad composition and trap on your owned hex or claimed Rift using a real local BN254 Groth16 garrison_commit ZK proof.',
  {
    q: z.number().int().min(0).max(63).describe('Hex or Rift q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Hex or Rift r coordinate.'),
    vanguard: z.number().int().min(0).max(511).describe('Shellbasher count.'),
    ranger: z.number().int().min(0).max(511).describe('Peepbow count.'),
    arcanist: z.number().int().min(0).max(511).describe('Fizzlewiz count.'),
    raider: z.number().int().min(0).max(511).describe('Stabnib count.'),
    trap: z
      .number()
      .int()
      .min(0)
      .max(3)
      .describe('Hidden trap: 0=None, 1=Spiky Pit, 2=Fizzle Snare, 3=Decoy Banner (+1 Threat bluff).'),
  },
  async ({ q, r, vanguard, ranger, arcanist, raider, trap }) => {
    try {
      const me = await ensureReady();
      const squad = buildSquad({ vanguard, ranger, arcanist, raider });
      const res = await me.commitGarrison(q, r, squad, trap as TrapType);
      recordReceiptIfPresent(me.realmId, res.proofReceipt, {
        q,
        r,
        commitment: res.witness.commitment,
        threatTier: res.witness.threatTier,
      });
      return okResult({
        ok: true,
        q,
        r,
        isRift: Boolean(res.rift),
        riftId: res.rift?.id ?? null,
        squad,
        trap,
        totalUnits: totalSquadUnits(squad),
        threatTier: res.witness.threatTier,
        commitment: res.witness.commitment,
        proofId: res.proofReceipt.id,
        proofVerified: res.proofReceipt.verified,
        proveTimeMs: res.proveTimeMs,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 9. zk_scout_tile
server.tool(
  'zk_scout_tile',
  'Request a zero-knowledge partial proof (5g fee; 0g if target tile is unsealed) on a rival Keep or claimed Rift without revealing their full roster. Fresh Pinned ZK Intel grants +10% ATK & -50% Trap ("Intel Advantage"). queryType: 0=vanguard, 1=ranger, 2=arcanist, 3=raider, 4=trapArmed (threshold 1).',
  {
    q: z.number().int().min(0).max(63).describe('Target rival hex q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Target rival hex r coordinate.'),
    queryType: z
      .number()
      .int()
      .min(0)
      .max(4)
      .describe('0=vanguard (Shellbasher), 1=ranger (Peepbow), 2=arcanist (Fizzlewiz), 3=raider (Stabnib), 4=trapArmed.'),
    threshold: z.number().int().min(0).max(511).describe('Threshold value to test (>= threshold).'),
  },
  async ({ q, r, queryType, threshold }) => {
    try {
      const me = await ensureReady();
      const res = await me.requestScout(q, r, queryType as ScoutQueryType, threshold);
      if (res.unsealed || !res.scoutRequest) {
        return okResult({
          ok: true,
          unsealed: true,
          q: res.q ?? q,
          r: res.r ?? r,
          reserveUnits: res.reserveUnits ?? null,
          fee: 0,
          message: res.message ?? 'Target tile is unsealed (no hidden ZK trap) — 0g scout fee!',
        });
      }
      const now = res.snapshot.serverTime || Date.now();
      return okResult({
        ok: true,
        scoutRequest: {
          id: res.scoutRequest.id,
          q: res.scoutRequest.q,
          r: res.scoutRequest.r,
          defender: callsignOf(res.snapshot, res.scoutRequest.defender),
          queryType: res.scoutRequest.queryType,
          threshold: res.scoutRequest.threshold,
          fee: res.scoutRequest.fee,
          status: res.scoutRequest.status,
          deadlineInSec: secUntil(res.scoutRequest.deadlineAt, now),
        },
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 10. launch_stealth_march
server.tool(
  'launch_stealth_march',
  'Launch a hidden raid or Rift assault from your owned hex by forging a real local BN254 Groth16 stealth_march ZK proof. Optionally waits until arrival (up to 90s) and auto-reveals the march.',
  {
    fromQ: z.number().int().min(0).max(63).describe('Origin owned hex q coordinate.'),
    fromR: z.number().int().min(0).max(63).describe('Origin owned hex r coordinate.'),
    targetQ: z.number().int().min(0).max(63).describe('Hidden destination hex q coordinate.'),
    targetR: z.number().int().min(0).max(63).describe('Hidden destination hex r coordinate.'),
    vanguard: z.number().int().min(0).max(511).describe('Shellbasher count.'),
    ranger: z.number().int().min(0).max(511).describe('Peepbow count.'),
    arcanist: z.number().int().min(0).max(511).describe('Fizzlewiz count.'),
    raider: z.number().int().min(0).max(511).describe('Stabnib count.'),
    autoReveal: z
      .boolean()
      .optional()
      .describe('If true, waits until ETA (when <= 90s) and automatically calls revealMarch.'),
  },
  async ({ fromQ, fromR, targetQ, targetR, vanguard, ranger, arcanist, raider, autoReveal }) => {
    try {
      const me = await ensureReady();
      const squad = buildSquad({ vanguard, ranger, arcanist, raider });
      const res = await me.launchStealthMarch(fromQ, fromR, targetQ, targetR, squad);
      recordReceiptIfPresent(me.realmId, res.proofReceipt, {
        fromQ,
        fromR,
        commitment: res.witness.marchCommitment,
        squadSize: res.march.squadSize,
      });
      const now = res.snapshot.serverTime || Date.now();
      const etaInSec = secUntil(res.march.etaAt, now);

      let autoRevealed = false;
      let revealResult: Record<string, unknown> | null = null;
      let autoRevealSkippedReason: string | null = null;

      if (autoReveal) {
        const waitMs = Math.max(0, res.march.etaAt - Date.now() + 250);
        if (waitMs > 90_000) {
          autoRevealSkippedReason = `ETA is ${etaInSec}s (> 90s cap); wait and reveal later.`;
        } else {
          if (waitMs > 0) await sleep(waitMs);
          const rev = await me.revealMarch(res.march.id);
          autoRevealed = true;
          revealResult = {
            status: rev.march.status,
            outcomeSummary: rev.march.outcomeSummary ?? null,
            awaitingDefenderReveal: rev.awaitingDefenderReveal ?? false,
            reinforced: rev.reinforced ?? false,
            addedUnits: rev.addedUnits ?? null,
            newReserve: rev.newReserve ?? null,
            combat: rev.combat ?? null,
            riftStatus: rev.rift?.status ?? null,
          };
        }
      }

      return okResult({
        ok: true,
        marchId: res.march.id,
        from: { q: fromQ, r: fromR },
        target: { q: targetQ, r: targetR },
        squad,
        squadSize: res.march.squadSize,
        marchCommitment: res.witness.marchCommitment,
        proofId: res.proofReceipt.id,
        proofVerified: res.proofReceipt.verified,
        proveTimeMs: res.proveTimeMs,
        etaAt: res.march.etaAt,
        etaInSec,
        autoRevealed,
        ...(autoRevealSkippedReason ? { autoRevealSkippedReason } : {}),
        ...(revealResult ? { revealResult } : {}),
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 11. delve_or_extract_rift
server.tool(
  'delve_or_extract_rift',
  'Resolve a claimed Rift Dungeon: smash_boss / sneak_vault (unlocks 10s after claiming), or extract_relic (early extract requires >=25% hold or >=1 Surge and yields 50% Gold/Ess with no Relic; full collapse yields 100% + SEP-50 Relic NFT).',
  {
    riftId: z.string().min(1).describe('ID of the claimed Rift Dungeon.'),
    mode: z
      .enum(['smash_boss', 'sneak_vault', 'extract_relic'])
      .describe('Action mode for the claimed Rift.'),
  },
  async ({ riftId, mode }) => {
    try {
      const me = await ensureReady();
      if (mode === 'extract_relic') {
        const res = await me.claimRiftCollapse(riftId);
        return okResult({
          ok: true,
          mode,
          riftId,
          riftStatus: res.rift.status,
          earlyExtract: res.earlyExtract,
          goldBurst: res.goldBurst,
          essenceBurst: res.essenceBurst,
          relic: res.relic
            ? {
                tokenId: res.relic.tokenId,
                kind: res.relic.kind,
                name: res.relic.name,
                bonusText: res.relic.bonusText,
              }
            : null,
        });
      }

      const res = await me.delveRift(riftId, mode);
      return okResult({
        ok: true,
        mode,
        riftId,
        success: res.success,
        outcome: res.outcome,
        rewardGold: res.rewardGold,
        rewardEssence: res.rewardEssence,
        lostUnits: res.lostUnits,
        drandRound: res.drandRound,
        riftStatus: res.rift.status,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 12. diplomacy_and_bounties
server.tool(
  'diplomacy_and_bounties',
  'Execute diplomacy, bounties, tactical beacons, realm broadcasts, map chart sharing, and relic actions: create_warband, join_warband, propose_treaty (alias: sign_treaty; min 5g bond, +10% Trade Gold bonus per active partner), accept_treaty, decline_treaty, post_bounty, cancel_bounty (refunds open bounty escrow), place_beacon (zero-leak Warband tactical ping for +20% Rally siege coordination; 90s TTL, max 3/player), broadcast_location (15g, 60s cooldown, exposes an explored hex to the entire Realm for 3m), export_map_chart (HMAC-signed Cartographer chart of explored coords), import_map_chart (verify & merge an HMAC-signed Cartographer chart with zero scan energy), or equip_relic. Note: ZK scouting costs 5g (0g unsealed) and grants +10% ATK & -50% Trap Intel Advantage.',
  {
    action: z
      .enum([
        'create_warband',
        'join_warband',
        'propose_treaty',
        'sign_treaty',
        'accept_treaty',
        'decline_treaty',
        'post_bounty',
        'cancel_bounty',
        'place_beacon',
        'broadcast_location',
        'export_map_chart',
        'import_map_chart',
        'equip_relic',
      ])
      .describe('Diplomacy/bounty/beacon/broadcast/chart/relic action to execute.'),
    name: z.string().min(1).max(32).optional().describe('For create_warband: warband name.'),
    warbandId: z.string().min(1).optional().describe('For join_warband: target warband ID.'),
    partnerAddress: z
      .string()
      .min(1)
      .optional()
      .describe('For propose_treaty / sign_treaty: rival Stellar G... address.'),
    bondEach: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('For propose_treaty / sign_treaty: Gold bonded by each lord (min 5g, range 5..500g; active treaties grant +10% Trade Gold).'),
    treatyId: z
      .string()
      .min(1)
      .optional()
      .describe('For accept_treaty / decline_treaty: pending treaty ID.'),
    kind: z
      .enum(['break_rift', 'conquer_tile', 'scout_tile'])
      .optional()
      .describe('For post_bounty: bounty objective kind.'),
    targetQ: z.number().int().min(0).max(63).optional().describe('For post_bounty: target hex q.'),
    targetR: z.number().int().min(0).max(63).optional().describe('For post_bounty: target hex r.'),
    rewardGold: z.number().int().positive().optional().describe('For post_bounty: escrowed Gold reward.'),
    bountyId: z
      .string()
      .min(1)
      .optional()
      .describe('For cancel_bounty: ID of your open bounty to cancel and refund escrowed Gold.'),
    beaconKind: z
      .enum(['rally', 'rift', 'danger'])
      .optional()
      .describe('For place_beacon: tactical beacon type (rally, rift, or danger).'),
    note: z
      .string()
      .max(48)
      .optional()
      .describe('For place_beacon: optional short tactical note (max 48 chars).'),
    chart: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('For import_map_chart: HMAC-signed CartographerChart JSON object.'),
    q: z
      .number()
      .int()
      .min(0)
      .max(63)
      .optional()
      .describe('For equip_relic, place_beacon, or broadcast_location: target hex q.'),
    r: z
      .number()
      .int()
      .min(0)
      .max(63)
      .optional()
      .describe('For equip_relic, place_beacon, or broadcast_location: target hex r.'),
    tokenId: z.number().int().nonnegative().optional().describe('For equip_relic: SEP-50 Relic tokenId.'),
  },
  async (params) => {
    try {
      const me = await ensureReady();
      switch (params.action) {
        case 'create_warband': {
          if (!params.name) throw new Error('name is required for create_warband');
          const res = await me.createWarband(params.name);
          return okResult({ ok: true, action: params.action, warband: res.warband });
        }
        case 'join_warband': {
          if (!params.warbandId) throw new Error('warbandId is required for join_warband');
          const res = await me.joinWarband(params.warbandId);
          return okResult({ ok: true, action: params.action, warband: res.warband });
        }
        case 'propose_treaty':
        case 'sign_treaty': {
          if (!params.partnerAddress || params.bondEach === undefined) {
            throw new Error(`partnerAddress and bondEach are required for ${params.action}`);
          }
          const res = await me.signTreaty(params.partnerAddress, params.bondEach);
          return okResult({ ok: true, action: params.action, treaty: res.treaty });
        }
        case 'accept_treaty': {
          if (!params.treatyId) throw new Error('treatyId is required for accept_treaty');
          const res = await me.acceptTreaty(params.treatyId);
          return okResult({ ok: true, action: params.action, treaty: res.treaty });
        }
        case 'decline_treaty': {
          if (!params.treatyId) throw new Error('treatyId is required for decline_treaty');
          const res = await me.declineTreaty(params.treatyId);
          return okResult({ ok: true, action: params.action, treaty: res.treaty });
        }
        case 'post_bounty': {
          if (
            !params.kind ||
            params.targetQ === undefined ||
            params.targetR === undefined ||
            params.rewardGold === undefined
          ) {
            throw new Error('kind, targetQ, targetR, and rewardGold are required for post_bounty');
          }
          const res = await me.postBounty(
            params.kind as Bounty['kind'],
            params.targetQ,
            params.targetR,
            params.rewardGold,
          );
          return okResult({ ok: true, action: params.action, bounty: res.bounty });
        }
        case 'cancel_bounty': {
          if (!params.bountyId) throw new Error('bountyId is required for cancel_bounty');
          const res = await me.cancelBounty(params.bountyId);
          return okResult({ ok: true, action: params.action, bounty: res.bounty });
        }
        case 'place_beacon': {
          if (params.q === undefined || params.r === undefined || !params.beaconKind) {
            throw new Error('q, r, and beaconKind are required for place_beacon');
          }
          const res = await me.placeBeacon(params.q, params.r, params.beaconKind, params.note);
          return okResult({
            ok: true,
            action: params.action,
            beacon: res.beacon,
            beacons: res.beacons,
          });
        }
        case 'broadcast_location': {
          if (params.q === undefined || params.r === undefined) {
            throw new Error('q and r are required for broadcast_location');
          }
          const res = await me.broadcastLocation(params.q, params.r);
          return okResult({
            ok: true,
            action: params.action,
            exposedHex: res.exposedHex,
            costGold: res.costGold,
            cooldownMs: res.cooldownMs,
            exposedHexes: res.exposedHexes,
          });
        }
        case 'export_map_chart': {
          const res = await me.exportMapChart();
          return okResult({
            ok: true,
            action: params.action,
            chart: res.chart,
          });
        }
        case 'import_map_chart': {
          if (!params.chart) {
            throw new Error('chart is required for import_map_chart');
          }
          const res = await me.importMapChart(params.chart as unknown as CartographerChart);
          return okResult({
            ok: true,
            action: params.action,
            importedCount: res.importedCount,
            totalExplored: res.totalExplored,
            exportedByCallsign: res.exportedByCallsign,
          });
        }
        case 'equip_relic': {
          if (params.q === undefined || params.r === undefined || params.tokenId === undefined) {
            throw new Error('q, r, and tokenId are required for equip_relic');
          }
          const res = await me.equipRelic(params.q, params.r, params.tokenId);
          return okResult({
            ok: true,
            action: params.action,
            q: params.q,
            r: params.r,
            relic: res.relic,
          });
        }
      }
    } catch (err) {
      return errResult(err);
    }
  },
);

// 13. fund_testnet_wallet
server.tool(
  'fund_testnet_wallet',
  'Fund this MCP agent Stellar Ed25519 wallet on Stellar Testnet via Friendbot (10,000 XLM) and mint 500 starter SEP-41 GLD when the Testnet faucet is available.',
  {},
  async () => {
    try {
      const me = await ensureReady();
      const res = await postNodeAction<{
        ok: true;
        address?: string;
        funded?: boolean;
        alreadyFunded?: boolean;
        xlmBalance?: string;
        goldFaucetTxHash?: string;
        explorerAccountUrl?: string;
      }>(me, 'testnet-fund', {}, false);

      const address = res.address ?? me.address;
      return okResult({
        ok: true,
        address,
        funded: Boolean(res.funded || res.alreadyFunded),
        xlmBalance: res.xlmBalance ?? '0',
        gldMinted: Boolean(res.goldFaucetTxHash),
        gldTxHash: res.goldFaucetTxHash ?? null,
        explorerUrl: res.explorerAccountUrl ?? `https://stellar.expert/explorer/testnet/account/${address}`,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 14. get_onchain_status
server.tool(
  'get_onchain_status',
  'Inspect this MCP agent live Stellar Testnet status: XLM & SEP-41 GLD balances, verified on-chain SEP-50 Land Deeds, deployed Soroban contract IDs, and recent on-chain transactions.',
  {
    realmId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Optional shard ID to inspect for owned deeds and recent transactions (defaults to active shard).'),
  },
  async ({ realmId }) => {
    try {
      const me = await ensureReady();
      const activeRealmId = realmId ?? me.realmId;
      const snap = await me.getRealm(activeRealmId);
      const ownedCoords = snap.tiles
        .filter((t) => t.owner === me.address)
        .slice(0, 12)
        .map((t) => ({ q: t.q, r: t.r }));

      const [balRes, contractsRes] = await Promise.all([
        postNodeAction<{
          ok: true;
          address?: string;
          funded?: boolean;
          xlmBalance?: string;
          gldBalance?: string;
          nftBalance?: number;
          onChainDeeds?: Array<{ tokenId: number; q: number; r: number; realmId: number }>;
          explorerUrl?: string;
        }>(
          me,
          'testnet-balance',
          { realmId: activeRealmId, ownedCoords },
          false,
        ),
        snap.deployedContracts
          ? Promise.resolve(null)
          : fetch(`${me.nodeUrl}/api/contracts`)
              .then(async (r) => (r.ok ? ((await r.json()) as { testnet?: Record<string, unknown> | null }) : null))
              .catch(() => null),
      ]);

      const xlmBalance = typeof balRes.xlmBalance === 'string' ? balRes.xlmBalance : '0';
      const funded =
        typeof balRes.funded === 'boolean' ? balRes.funded : Number.parseFloat(xlmBalance) > 0;
      const deployedRaw = snap.deployedContracts ?? contractsRes?.testnet ?? null;
      const deployedContracts =
        deployedRaw && typeof deployedRaw === 'object' && 'contracts' in deployedRaw
          ? deployedRaw.contracts
          : deployedRaw;
      const recentOnChainTxs = (snap.recentOnChainTxs ?? []).slice(-10).map((tx) => ({
        txHash: tx.txHash,
        action: tx.action,
        address: tx.address,
        contractId: tx.contractId ?? null,
        ledger: tx.ledger,
        explorerUrl: tx.explorerUrl,
        timestamp: tx.timestamp,
      }));

      return okResult({
        ok: true,
        address: me.address,
        network: 'testnet',
        funded,
        xlmBalance,
        gldBalance: typeof balRes.gldBalance === 'string' ? balRes.gldBalance : null,
        onChainDeeds: Array.isArray(balRes.onChainDeeds) ? balRes.onChainDeeds : [],
        deployedContracts,
        recentOnChainTxs,
        explorerUrl:
          typeof balRes.explorerUrl === 'string'
            ? balRes.explorerUrl
            : `https://stellar.expert/explorer/testnet/account/${me.address}`,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 15. anchor_onchain_action
server.tool(
  'anchor_onchain_action',
  'Build, locally sign with this agent Ed25519 keypair, and submit a real Soroban Testnet transaction (claim_stronghold, commit_garrison, upgrade_structure, launch_stealth_march, verify_proof, propose_treaty, accept_treaty, decline_treaty, post_bounty, cancel_bounty, harvest_tile, claim_rift_collapse, or submit_drand_pulse). Reuses cached session Groth16 proof bundles automatically when proofId is omitted.',
  {
    action: z
      .enum([
        'claim_stronghold',
        'commit_garrison',
        'upgrade_structure',
        'launch_stealth_march',
        'verify_proof',
        'propose_treaty',
        'accept_treaty',
        'decline_treaty',
        'post_bounty',
        'cancel_bounty',
        'harvest_tile',
        'claim_rift_collapse',
        'submit_drand_pulse',
      ])
      .describe('Soroban Testnet action to build, sign locally, and submit.'),
    q: z.number().int().min(0).max(31).optional().describe('Hex odd-r q coordinate (0..31).'),
    r: z.number().int().min(0).max(31).optional().describe('Hex odd-r r coordinate (0..31).'),
    structure: z
      .enum(['keep', 'barracks', 'watchtower', 'vault'])
      .optional()
      .describe('Structure to upgrade (required for upgrade_structure).'),
    proofId: z
      .string()
      .min(1)
      .optional()
      .describe('Optional proof receipt ID from the realm or this session (defaults to the most recent matching proof).'),
    allowVerifyFallback: z
      .boolean()
      .optional()
      .describe('If true (default), falls back to zk_veil::verify_proof when realm_core rejects a proof-backed action.'),
    partner: z.string().min(1).optional().describe('For propose_treaty: partner Stellar G... address.'),
    bondAmount: z.union([z.number().positive(), z.string().min(1)]).optional().describe('For propose_treaty: bond in GLD (5..500) or raw stroops (>= 1,000,000).'),
    durationSecs: z.number().int().positive().optional().describe('For propose_treaty / post_bounty: duration in seconds (default 3600).'),
    proposer: z.string().min(1).optional().describe('For accept_treaty: proposer Stellar G... address.'),
    partyA: z.string().min(1).optional().describe('For decline_treaty: first party Stellar G... address.'),
    partyB: z.string().min(1).optional().describe('For decline_treaty: second party Stellar G... address.'),
    targetQ: z.number().int().min(0).max(31).optional().describe('For post_bounty: target hex q coordinate (0..31).'),
    targetR: z.number().int().min(0).max(31).optional().describe('For post_bounty: target hex r coordinate (0..31).'),
    targetLord: z.string().min(1).optional().describe('For post_bounty: target lord Stellar G... address (auto-resolved from tile owner if omitted).'),
    rewardAmount: z.union([z.number().positive(), z.string().min(1)]).optional().describe('For post_bounty: reward in GLD or raw stroops (>= 1,000,000).'),
    kind: z.enum(['break_rift', 'conquer_tile', 'scout_tile']).optional().describe('For post_bounty: optional off-chain bounty kind metadata.'),
    bountyId: z.union([z.number().int().positive(), z.string().min(1)]).optional().describe('For cancel_bounty: on-chain u64 bounty ID.'),
    riftId: z.union([z.number().int().positive(), z.string().min(1)]).optional().describe('For claim_rift_collapse: on-chain u64 rift ID (drand round).'),
    drandRound: z.union([z.number().int().positive(), z.string().min(1)]).optional().describe('For claim_rift_collapse: optional drand round (defaults to riftId).'),
    round: z.union([z.number().int().positive(), z.string().min(1)]).optional().describe('For submit_drand_pulse: drand quicknet round number.'),
    signatureHex: z.string().min(1).optional().describe('For submit_drand_pulse: 48B compressed (96 hex) or 96B uncompressed (192 hex) BLS12-381 G1 signature.'),
  },
  async ({
    action,
    q,
    r,
    structure,
    proofId,
    allowVerifyFallback,
    partner,
    bondAmount,
    durationSecs,
    proposer,
    partyA,
    partyB,
    targetQ,
    targetR,
    targetLord,
    rewardAmount,
    kind,
    bountyId,
    riftId,
    drandRound,
    round,
    signatureHex,
  }) => {
    try {
      const me = await ensureReady();
      const useFallback = allowVerifyFallback ?? true;

      let args: Record<string, unknown>;
      if (action === 'upgrade_structure') {
        if (q === undefined || r === undefined || !structure) {
          throw new Error('q, r, and structure are required for upgrade_structure');
        }
        args = {
          realmId: me.realmId,
          q,
          r,
          structure,
          allowVerifyFallback: false,
        };
      } else if (action === 'harvest_tile') {
        if (q === undefined || r === undefined) {
          throw new Error('q and r are required for harvest_tile');
        }
        args = {
          realmId: me.realmId,
          q,
          r,
          allowVerifyFallback: false,
        };
      } else if (action === 'propose_treaty') {
        if (!partner || bondAmount === undefined) {
          throw new Error('partner and bondAmount are required for propose_treaty');
        }
        args = {
          realmId: me.realmId,
          partner,
          bondAmount,
          ...(durationSecs !== undefined ? { durationSecs } : {}),
          allowVerifyFallback: false,
        };
      } else if (action === 'accept_treaty') {
        if (!proposer) {
          throw new Error('proposer is required for accept_treaty');
        }
        args = {
          realmId: me.realmId,
          proposer,
          allowVerifyFallback: false,
        };
      } else if (action === 'decline_treaty') {
        if (!partyA || !partyB) {
          throw new Error('partyA and partyB are required for decline_treaty');
        }
        args = {
          realmId: me.realmId,
          partyA,
          partyB,
          allowVerifyFallback: false,
        };
      } else if (action === 'post_bounty') {
        const bq = targetQ ?? q;
        const br = targetR ?? r;
        if (bq === undefined || br === undefined || rewardAmount === undefined) {
          throw new Error('targetQ, targetR, and rewardAmount are required for post_bounty');
        }
        let resolvedTargetLord = targetLord;
        if (!resolvedTargetLord) {
          const snap = await me.getRealm(me.realmId);
          const tile = snap.tiles.find((t) => t.q === bq && t.r === br);
          if (tile?.owner) {
            resolvedTargetLord = tile.owner;
          } else {
            throw new Error(
              `targetLord is required for post_bounty when (${bq},${br}) has no owner in shard ${me.realmId}`,
            );
          }
        }
        args = {
          realmId: me.realmId,
          targetQ: bq,
          targetR: br,
          targetLord: resolvedTargetLord,
          rewardAmount,
          ...(durationSecs !== undefined ? { durationSecs } : {}),
          ...(kind ? { kind } : {}),
          allowVerifyFallback: false,
        };
      } else if (action === 'cancel_bounty') {
        if (bountyId === undefined) {
          throw new Error('bountyId is required for cancel_bounty');
        }
        args = {
          realmId: me.realmId,
          bountyId: String(bountyId),
          allowVerifyFallback: false,
        };
      } else if (action === 'claim_rift_collapse') {
        if (riftId === undefined) {
          throw new Error('riftId is required for claim_rift_collapse');
        }
        args = {
          realmId: me.realmId,
          riftId: String(riftId),
          ...(drandRound !== undefined ? { drandRound: String(drandRound) } : {}),
          allowVerifyFallback: false,
        };
      } else if (action === 'submit_drand_pulse') {
        if (round === undefined || !signatureHex) {
          throw new Error('round and signatureHex are required for submit_drand_pulse');
        }
        args = {
          round: String(round),
          signatureHex,
          allowVerifyFallback: false,
        };
      } else {
        const bundle = await resolveProofBundleForAnchor({ me, action, q, r, proofId });
        if (action === 'claim_stronghold' || action === 'commit_garrison') {
          const targetQ = q ?? bundle.q;
          const targetR = r ?? bundle.r;
          if (targetQ === undefined || targetR === undefined) {
            throw new Error(`q and r are required to anchor ${action}`);
          }
          args = {
            realmId: me.realmId,
            q: targetQ,
            r: targetR,
            circuit: bundle.circuit,
            proof: bundle.proof,
            publicSignals: bundle.publicSignals,
            commitment: bundle.commitment ?? bundle.publicSignals[0],
            threatTier:
              bundle.threatTier ??
              (bundle.publicSignals[1] !== undefined ? Number(bundle.publicSignals[1]) : undefined),
            allowVerifyFallback: useFallback,
          };
        } else if (action === 'launch_stealth_march') {
          const fromQ =
            q ?? bundle.fromQ ?? (bundle.publicSignals[2] !== undefined ? Number(bundle.publicSignals[2]) : undefined);
          const fromR =
            r ?? bundle.fromR ?? (bundle.publicSignals[3] !== undefined ? Number(bundle.publicSignals[3]) : undefined);
          if (fromQ === undefined || fromR === undefined) {
            throw new Error('Origin q and r are required to anchor launch_stealth_march');
          }
          args = {
            realmId: me.realmId,
            fromQ,
            fromR,
            circuit: bundle.circuit,
            proof: bundle.proof,
            publicSignals: bundle.publicSignals,
            marchCommitment: bundle.commitment ?? bundle.publicSignals[0],
            squadSize:
              bundle.squadSize ??
              (bundle.publicSignals[1] !== undefined ? Number(bundle.publicSignals[1]) : undefined),
            allowVerifyFallback: useFallback,
          };
        } else {
          // verify_proof
          args = {
            realmId: me.realmId,
            circuit: bundle.circuit,
            proof: bundle.proof,
            publicSignals: bundle.publicSignals,
            allowVerifyFallback: useFallback,
          };
        }
      }

      const built = await postNodeAction<{
        ok: true;
        network: string;
        networkPassphrase: string;
        unsignedXdr: string;
        contractId: string;
        action: string;
        fallbackReason?: string;
      }>(me, 'testnet-build-tx', { action, args }, false);

      const signedXdr = signSorobanXdr(me, built.unsignedXdr, built.networkPassphrase);

      const submitted = await postNodeAction<{
        ok: true;
        txHash: string;
        ledger: number;
        status: string;
        explorerUrl: string;
        action?: string;
        contractId?: string;
      }>(
        me,
        'testnet-submit-tx',
        {
          signedXdr,
          action: built.action ?? action,
          contractId: built.contractId,
        },
        true,
      );

      return okResult({
        ok: true,
        action: submitted.action ?? built.action ?? action,
        txHash: submitted.txHash,
        ledger: submitted.ledger,
        contractId: submitted.contractId ?? built.contractId,
        explorerUrl: submitted.explorerUrl,
        fallbackReason: built.fallbackReason ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 16. explore_fog
server.tool(
  'explore_fog',
  'Scan and uncover an unexplored Dark Forest fog hex adjacent to your explored frontier (or within 4 hexes of an owned tile). Awards +3g discovery bonus (+6g for hidden Rift Dungeons), reports scanEnergy / maxScanEnergy, and returns any nearby Rift echo directional hint.',
  {
    q: z.number().int().min(0).max(31).describe('Hex axial q coordinate (0..31) to scan and uncover.'),
    r: z.number().int().min(0).max(31).describe('Hex axial r coordinate (0..31) to scan and uncover.'),
    fogView: z
      .boolean()
      .optional()
      .describe('If true, request the fog-projected snapshot in the response.'),
  },
  async ({ q, r, fogView }) => {
    try {
      const me = await ensureReady();
      const res = await me.exploreTile(q, r, { fogView: fogView ?? false });
      const riftEcho = res.riftEcho ?? null;
      const riftEchoHint = riftEcho
        ? `${riftEcho.intensity.charAt(0).toUpperCase()}${riftEcho.intensity.slice(1)} Rift hum ${riftEcho.distance} ${riftEcho.distance === 1 ? 'hex' : 'hexes'} ${riftEcho.direction}`
        : null;
      return okResult({
        ok: true,
        q: res.q,
        r: res.r,
        newlyExplored: Boolean(res.newlyExplored),
        alreadyExplored: Boolean(res.alreadyExplored),
        bonusGold: res.bonusGold ?? 0,
        scanEnergy: res.scanEnergy ?? null,
        maxScanEnergy: res.maxScanEnergy ?? null,
        ...(res.scanEnergy !== undefined && res.maxScanEnergy !== undefined
          ? { scanEnergyDisplay: `${res.scanEnergy}/${res.maxScanEnergy}` }
          : {}),
        riftEcho,
        riftEchoHint,
        discovered: res.discovered ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 17. get_grand_ladder
server.tool(
  'get_grand_ladder',
  'Query the cross-shard Grand Ladder (GET /api/ladder) across all active shards to inspect top rankings, Essence, Deeds, Relics, Victories, and Crown Wins across 1,000+ players and agents.',
  {
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe('Maximum number of ranked entries to return (default 25).'),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Pagination offset (default 0).'),
    search: z
      .string()
      .trim()
      .max(64)
      .optional()
      .describe('Optional callsign or Stellar address search filter.'),
  },
  async ({ limit, offset, search }) => {
    try {
      const me = await ensureReady();
      const ladder = await me.getGrandLadder({
        limit: limit ?? 25,
        offset: offset ?? 0,
        ...(search ? { search } : {}),
      });
      return okResult({
        ok: true,
        ...ladder,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// ============================================================================
// Stdio Transport Bootstrap & Graceful Shutdown
// ============================================================================

async function main(): Promise<void> {
  const transport = new StdioServerTransport();

  const shutdown = () => {
    void agent.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('close', () => {
    void agent.close();
  });

  await server.connect(transport);
  logStderr(
    `Started stdio MCP server (17 tools) | callsign="${CALLSIGN}" | wallet=${agent.address} | shard=${agent.realmId} | node=${NODE_URL}`,
  );
}

main().catch((err) => {
  logStderr(`Fatal startup error: ${errorMessage(err)}`);
  process.exit(1);
});

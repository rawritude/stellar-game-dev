import type {
  Bounty,
  RealmSnapshot,
  ScoutQueryType,
  Squad,
  StructureKind,
  TrapType,
  UnitKey,
} from '@hex-and-dagger/game-core';
import { signActionPayload, type ActionAuthHeaders } from './wallet';

const AUTH_EXEMPT_ACTIONS = new Set([
  'testnet-balance',
  'verify-proof-rpc',
  'arena-demo',
  'spawn-rift',
  'register-session',
]);

export interface RealmSummary {
  realmId: number;
  name: string;
  gridSize: number;
  speedMultiplier: number;
  stakesLabel: string;
  lordCount: number;
  ownedTileCount: number;
  totalTiles: number;
  activeRiftCount: number;
  isCrowned?: boolean;
  crownWinner?: CrownWinnerInfo | null;
}

export interface RealmsListResponse {
  realms: RealmSummary[];
  recommendedRealmId?: number;
}

export interface ExploreTileResponse {
  ok?: boolean;
  newlyExplored?: boolean;
  alreadyExplored?: boolean;
  q: number;
  r: number;
  discovered?: {
    biome: string;
    hasRift: boolean;
    riftName?: string | null;
    hasRivalKeep: boolean;
    rivalCallsign?: string | null;
    neutralUnits: number;
  };
  bonusGold?: number;
  snapshot?: RealmSnapshot;
  error?: string;
  message?: string;
}

export interface SpawnRealmResponse {
  ok: boolean;
  realm: RealmSummary;
  realms: RealmSummary[];
}

export interface BattleReportPayload {
  attackerName: string;
  defenderName: string;
  targetQ: number;
  targetR: number;
  isRift?: boolean;
  riftName?: string;
  attackerSquad: Squad;
  defenderSquad: Squad;
  attackerPower: number;
  defenderPower: number;
  attackerWins: boolean;
  trapTriggered?: string | null;
  defenderRouted?: boolean;
  critMultiplierBps?: number;
  drandRound?: number;
  deedTransferred?: boolean;
  riftClaimed?: boolean;
  rewardGold?: number;
  rewardEssence?: number;
  essenceSiphoned?: number;
  scoutedIntelAdvantage?: boolean;
  warbandRally?: boolean;
}

export interface CrownWinnerInfo {
  address: string;
  callsign: string;
  essence: number;
  tiles: number;
  relics: number;
  victories: number;
  crownedAt: number;
  drandRound: number;
  reason?: string;
  warbandName?: string | null;
}

export interface VerifyOnTestnetResponse {
  ok?: boolean;
  verifiedOnSoroban?: boolean;
  network?: string;
  contractId?: string;
  circuit?: string;
  circuitId?: number;
  latestLedger?: number;
  cpuInstructions?: number | string;
  minResourceFee?: number | string;
  latencyMs?: number;
  error?: string;
  message?: string;
}

export interface PinnedZkIntel {
  id: string;
  q: number;
  r: number;
  defender: string;
  scoutedBy: string;
  warbandId: string | null;
  queryType: ScoutQueryType;
  threshold: number;
  meetsThreshold: boolean;
  commitmentAtScout: string;
  verifiedAt: number;
}

export interface OnChainTxReceipt {
  id: string;
  txHash: string;
  network: 'testnet';
  action: string;
  address: string;
  contractId?: string;
  ledger: number;
  explorerUrl: string;
  timestamp: number;
}

export type ChronicleEntry = BattleReportPayload & {
  id?: string;
  timestamp?: number;
};

export interface OnChainDeedInfo {
  tokenId: number;
  q: number;
  r: number;
  realmId: number;
}

export interface TestnetBalanceResponse {
  ok?: boolean;
  address: string;
  funded?: boolean;
  xlmBalance: string;
  gldBalance?: string;
  nftBalance?: number;
  onChainDeeds?: OnChainDeedInfo[];
  explorerUrl?: string;
  error?: string;
  message?: string;
}

export interface TestnetMintRelicResponse {
  ok?: boolean;
  txHash: string;
  ledger: number;
  tokenId: number;
  contractId: string;
  explorerUrl: string;
  snapshot?: RealmSnapshot;
  error?: string;
  message?: string;
}

export interface ArenaDemoAgentInfo {
  callsign: string;
  address: string;
  color: string;
}

export interface ArenaDemoResponse {
  ok?: boolean;
  started?: boolean;
  alreadyRunning?: boolean;
  realmId: number;
  agents?: ArenaDemoAgentInfo[];
  error?: string;
  message?: string;
}

export interface TestnetFundResponse {
  ok?: boolean;
  address: string;
  funded: boolean;
  alreadyFunded?: boolean;
  xlmBalance: string;
  goldFaucetTxHash?: string;
  explorerAccountUrl: string;
  error?: string;
  message?: string;
}

export interface TestnetBuildTxResponse {
  ok?: boolean;
  network: 'testnet';
  networkPassphrase: string;
  unsignedXdr: string;
  contractId: string;
  action: string;
  latestLedger: number;
  minResourceFee: string;
  cpuInstructions?: number;
  error?: string;
  message?: string;
}

export interface TestnetSubmitTxResponse {
  ok?: boolean;
  network: 'testnet';
  txHash: string;
  ledger: number;
  status: string;
  explorerUrl: string;
  action?: string;
  contractId?: string;
  snapshot?: RealmSnapshot;
  error?: string;
  message?: string;
}

export interface ActionResponse {
  ok?: boolean;
  error?: string;
  message?: string;
  snapshot?: RealmSnapshot;
  battleReport?: BattleReportPayload;
  march?: { id: string; marchCommitment?: string };
  marchId?: string;
  unsealed?: boolean;
  reserveUnits?: number;
  [key: string]: unknown;
}

interface PendingWsAction {
  resolve: (data: ActionResponse) => void;
  reject: (err: Error) => void;
  timer: number;
}

class WsTransportError extends Error {
  readonly isTransport = true;
  constructor(message: string) {
    super(message);
    this.name = 'WsTransportError';
  }
}

let activeWs: WebSocket | null = null;
let currentRealmId = 1;
let currentViewer: string | null = null;
let wsReqCounter = 1;
const pendingWsActions = new Map<string, PendingWsAction>();

export function getActiveRealmId(): number {
  return currentRealmId;
}

export function getActiveViewer(): string | null {
  return currentViewer;
}

export function subscribeRealm(realmId: number, viewer?: string | null): void {
  currentRealmId = realmId;
  if (viewer !== undefined) {
    currentViewer = viewer;
  }
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    try {
      activeWs.send(
        JSON.stringify({
          type: 'subscribe',
          realmId,
          ...(currentViewer ? { viewer: currentViewer } : {}),
        }),
      );
    } catch {
      // reconnect handler will re-send subscribe
    }
  }
}

export const switchRealmSubscription = subscribeRealm;

function rejectAllPendingWs(reason: string): void {
  for (const [id, entry] of pendingWsActions.entries()) {
    window.clearTimeout(entry.timer);
    entry.reject(new WsTransportError(reason));
    pendingWsActions.delete(id);
  }
}

export function isRealmSocketOpen(): boolean {
  return activeWs !== null && activeWs.readyState === WebSocket.OPEN;
}

export function sendWsAction(
  actionName: string,
  payload: Record<string, unknown>,
  timeoutMs = 5000,
  auth?: ActionAuthHeaders | null,
): Promise<ActionResponse> {
  if (!activeWs || activeWs.readyState !== WebSocket.OPEN) {
    return Promise.reject(new WsTransportError('WebSocket is not open'));
  }

  const requestId = `ws-${Date.now()}-${wsReqCounter++}`;
  const frame: Record<string, unknown> = {
    type: 'action',
    requestId,
    action: actionName,
    realmId: typeof payload.realmId === 'number' ? payload.realmId : currentRealmId,
    payload,
  };
  if (auth) {
    frame.auth = auth;
  }

  return new Promise<ActionResponse>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pendingWsActions.delete(requestId);
      reject(new WsTransportError(`WebSocket action "${actionName}" timed out`));
    }, timeoutMs);

    pendingWsActions.set(requestId, { resolve, reject, timer });

    try {
      activeWs!.send(JSON.stringify(frame));
    } catch (err) {
      window.clearTimeout(timer);
      pendingWsActions.delete(requestId);
      reject(
        new WsTransportError(
          err instanceof Error ? err.message : 'Failed to send WebSocket action',
        ),
      );
    }
  });
}

export function fetchCircuitArtifactViaWs(
  filename: string,
  timeoutMs = 15000,
): Promise<Uint8Array> {
  if (!activeWs || activeWs.readyState !== WebSocket.OPEN) {
    return Promise.reject(new WsTransportError('WebSocket is not open'));
  }

  const requestId = `ws-art-${Date.now()}-${wsReqCounter++}`;

  return new Promise<Uint8Array>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pendingWsActions.delete(requestId);
      reject(new WsTransportError(`WebSocket circuit artifact "${filename}" timed out`));
    }, timeoutMs);

    pendingWsActions.set(requestId, {
      resolve: (data) => {
        const b64 = typeof data.base64 === 'string' ? data.base64 : '';
        if (!b64) {
          reject(new Error(`Empty circuit artifact payload for ${filename}`));
          return;
        }
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        resolve(bytes);
      },
      reject,
      timer,
    });

    try {
      activeWs!.send(
        JSON.stringify({
          type: 'circuit_artifact',
          requestId,
          filename,
        }),
      );
    } catch (err) {
      window.clearTimeout(timer);
      pendingWsActions.delete(requestId);
      reject(
        new WsTransportError(
          err instanceof Error ? err.message : 'Failed to request circuit artifact via WebSocket',
        ),
      );
    }
  });
}

async function postAction(
  path: string,
  body: Record<string, unknown>,
  timeoutMs = 5000,
): Promise<ActionResponse> {
  const actionName = path.replace(/^\/api\/action\//, '');
  const needsAuth = !AUTH_EXEMPT_ACTIONS.has(actionName);
  const payloadWithRealm: Record<string, unknown> = {
    realmId: currentRealmId,
    ...(needsAuth && body.fogView === undefined ? { fogView: true } : {}),
    ...body,
  };

  // Prefer live WebSocket action transport when open (sub-10ms, zero HTTP proxy 403s)
  if (isRealmSocketOpen()) {
    const wsAuth = needsAuth ? await signActionPayload(payloadWithRealm) : null;
    try {
      return await sendWsAction(actionName, payloadWithRealm, timeoutMs, wsAuth);
    } catch (err) {
      // If the server explicitly rejected the action (game logic error), surface it immediately.
      if (!(err instanceof WsTransportError)) {
        throw err;
      }
      // Otherwise fall back cleanly to HTTP POST (e.g. socket dropped or timed out).
    }
  }

  // Sign with a fresh timestamp/signature matching the exact JSON body sent over the wire
  const serializedBody = JSON.stringify(payloadWithRealm);
  const httpAuth = needsAuth ? await signActionPayload(payloadWithRealm) : null;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (httpAuth) {
    headers['x-stellar-address'] = httpAuth.address;
    headers['x-stellar-timestamp'] = httpAuth.timestamp;
    headers['x-stellar-signature'] = httpAuth.signature;
  }

  const res = await fetch(path, {
    method: 'POST',
    headers,
    body: serializedBody,
  });
  const data = (await res.json().catch(() => ({}))) as ActionResponse;
  if (!res.ok || data.error) {
    throw new Error(data.error || data.message || `Action failed (${res.status})`);
  }
  return data;
}

export async function fetchRealmSnapshot(
  realmId = currentRealmId,
  viewer?: string | null,
): Promise<RealmSnapshot> {
  const effectiveViewer = viewer !== undefined ? viewer : currentViewer;
  const params = new URLSearchParams({ realmId: String(realmId) });
  if (effectiveViewer) {
    params.set('viewer', effectiveViewer);
  }
  const res = await fetch(`/api/realm?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`Failed to fetch realm (${res.status})`);
  }
  return (await res.json()) as RealmSnapshot;
}

export async function fetchRealmsList(): Promise<RealmsListResponse> {
  const res = await fetch('/api/realms');
  if (!res.ok) {
    throw new Error(`Failed to fetch realms (${res.status})`);
  }
  const data = (await res.json()) as {
    realms?: RealmSummary[];
    recommendedRealmId?: number;
  };
  return {
    realms: Array.isArray(data.realms) ? data.realms : [],
    recommendedRealmId:
      typeof data.recommendedRealmId === 'number' && data.recommendedRealmId > 0
        ? data.recommendedRealmId
        : undefined,
  };
}

export async function listRealms(): Promise<RealmSummary[]> {
  const { realms } = await fetchRealmsList();
  return realms;
}

export async function spawnRealm(
  name?: string,
  highStakes = false,
): Promise<SpawnRealmResponse> {
  const res = await fetch('/api/realms/spawn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name?.trim() || undefined, highStakes }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<SpawnRealmResponse> & {
    error?: string;
    message?: string;
  };
  if (!res.ok || !data.realm || data.error) {
    throw new Error(data.error || data.message || `Failed to spawn shard (${res.status})`);
  }
  return {
    ok: Boolean(data.ok ?? true),
    realm: data.realm,
    realms: Array.isArray(data.realms) ? data.realms : [data.realm],
  };
}

export const realmApi = {
  register: (payload: { address: string; callsign: string; isAgent?: boolean; color?: string }) =>
    postAction('/api/action/register', payload),

  claimStronghold: (payload: {
    address: string;
    q: number;
    r: number;
    commitment: string;
    threatTier: number;
    proof: Record<string, unknown>;
    publicSignals: string[];
    provingMs?: number;
  }) => postAction('/api/action/claim-stronghold', payload),

  upgradeStructure: (payload: {
    address: string;
    q: number;
    r: number;
    structure: StructureKind;
  }) => postAction('/api/action/upgrade-structure', payload),

  recruit: (payload: {
    address: string;
    q: number;
    r: number;
    unit: UnitKey;
    count: number;
  }) => postAction('/api/action/recruit', payload),

  exploreTile: (payload: {
    address: string;
    q: number;
    r: number;
    scanHash?: string;
    fogView?: boolean;
  }) =>
    postAction('/api/action/explore-tile', {
      ...payload,
      fogView: payload.fogView ?? true,
    }) as unknown as Promise<ExploreTileResponse>,

  harvest: (payload: { address: string; q: number; r: number }) =>
    postAction('/api/action/harvest', payload),

  harvestAll: (payload: { address: string }) =>
    postAction('/api/action/harvest-all', payload),

  commitGarrison: (payload: {
    address: string;
    q: number;
    r: number;
    commitment: string;
    threatTier: number;
    proof: Record<string, unknown>;
    publicSignals: string[];
    provingMs?: number;
  }) => postAction('/api/action/commit-garrison', payload),

  requestScout: (payload: {
    address: string;
    q: number;
    r: number;
    queryType: ScoutQueryType;
    threshold: number;
  }) => postAction('/api/action/request-scout', payload),

  respondScout: (payload: {
    address: string;
    requestId: string;
    meetsThreshold: boolean;
    proof: Record<string, unknown>;
    publicSignals: string[];
    provingMs?: number;
  }) => postAction('/api/action/respond-scout', payload),

  launchStealthMarch: (payload: {
    address: string;
    fromQ: number;
    fromR: number;
    marchCommitment: string;
    squadSize: number;
    proof: Record<string, unknown>;
    publicSignals: string[];
    provingMs?: number;
  }) => postAction('/api/action/launch-stealth-march', payload),

  revealMarch: (payload: {
    address: string;
    marchId: string;
    targetQ: number;
    targetR: number;
    squad: Squad;
    salt: string;
  }) => postAction('/api/action/reveal-march', payload),

  resolveBattle: (payload: {
    address: string;
    marchId: string;
    defenderSquad?: Squad;
    defenderTrap?: TrapType;
    defenderSalt?: string;
  }) => postAction('/api/action/resolve-battle', payload),

  claimRiftCollapse: (payload: { address: string; riftId: string }) =>
    postAction('/api/action/claim-rift-collapse', payload),

  delveRift: (payload: {
    address: string;
    riftId: string;
    choice: 'smash_boss' | 'sneak_vault';
  }) => postAction('/api/action/delve-rift', payload),

  spawnRift: (payload: { address?: string }) => postAction('/api/action/spawn-rift', payload),

  createWarband: (payload: { address: string; name: string }) =>
    postAction('/api/action/create-warband', payload),

  joinWarband: (payload: { address: string; warbandId: string }) =>
    postAction('/api/action/join-warband', payload),

  signTreaty: (payload: { address: string; partnerAddress: string; bondEach: number }) =>
    postAction('/api/action/sign-treaty', payload),

  acceptTreaty: (payload: { address: string; treatyId: string }) =>
    postAction('/api/action/accept-treaty', payload),

  declineTreaty: (payload: { address: string; treatyId: string }) =>
    postAction('/api/action/decline-treaty', payload),

  postBounty: (payload: {
    address: string;
    kind: Bounty['kind'];
    targetQ: number;
    targetR: number;
    rewardGold: number;
  }) => postAction('/api/action/post-bounty', payload),

  claimBounty: (payload: { address: string; bountyId: string }) =>
    postAction('/api/action/claim-bounty', payload),

  cancelBounty: (payload: { address: string; bountyId: string }) =>
    postAction('/api/action/cancel-bounty', payload),

  equipRelic: (payload: { address: string; q: number; r: number; tokenId: number }) =>
    postAction('/api/action/equip-relic', payload),

  resetSeason: (payload: { realmId?: number } = {}) =>
    postAction('/api/action/reset-season', payload),

  verifyOnTestnet: (payload: { proofId: string; realmId?: number }) =>
    postAction('/api/action/verify-on-testnet', payload, 20000) as Promise<VerifyOnTestnetResponse>,

  testnetBalance: (payload: {
    address: string;
    realmId?: number;
    ownedCoords?: Array<{ q: number; r: number }>;
  }) => postAction('/api/action/testnet-balance', payload, 20000) as unknown as Promise<TestnetBalanceResponse>,

  testnetFund: (payload: { address: string }) =>
    postAction('/api/action/testnet-fund', payload, 25000) as unknown as Promise<TestnetFundResponse>,

  testnetMintRelic: (payload: {
    address: string;
    relicTokenId: number;
    relicKind: string;
    name: string;
    bonusDesc: string;
    realmId?: number;
  }) => postAction('/api/action/testnet-mint-relic', payload, 35000) as unknown as Promise<TestnetMintRelicResponse>,

  startArenaDemo: (payload: { realmId?: number; agentCount?: number }) =>
    postAction('/api/action/arena-demo', payload, 15000) as unknown as Promise<ArenaDemoResponse>,

  testnetBuildTx: (payload: {
    action:
      | 'verify_proof'
      | 'claim_stronghold'
      | 'commit_garrison'
      | 'launch_stealth_march'
      | 'upgrade_structure';
    address: string;
    args: Record<string, unknown>;
  }) => postAction('/api/action/testnet-build-tx', payload, 20000) as unknown as Promise<TestnetBuildTxResponse>,

  testnetSubmitTx: (payload: {
    signedXdr: string;
    address: string;
    action?: string;
    contractId?: string;
    realmId?: number;
  }) => postAction('/api/action/testnet-submit-tx', payload, 35000) as unknown as Promise<TestnetSubmitTxResponse>,
};

export function connectRealmSocket(
  onSnapshot: (snapshot: RealmSnapshot) => void,
  onStatus: (connected: boolean) => void,
  onRealms?: (realms: RealmSummary[]) => void,
  initialRealmId?: number,
  initialViewer?: string | null,
): () => void {
  if (typeof initialRealmId === 'number' && initialRealmId > 0) {
    currentRealmId = initialRealmId;
  }
  if (initialViewer !== undefined) {
    currentViewer = initialViewer;
  }
  let ws: WebSocket | null = null;
  let closed = false;
  let reconnectTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    try {
      ws = new WebSocket(url);
      activeWs = ws;

      ws.onopen = () => {
        if (ws && activeWs === ws) {
          onStatus(true);
          try {
            ws.send(
              JSON.stringify({
                type: 'subscribe',
                realmId: currentRealmId,
                ...(currentViewer ? { viewer: currentViewer } : {}),
              }),
            );
          } catch {
            // ignore transient send error
          }
        }
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            realmId?: number;
            requestId?: string;
            ok?: boolean;
            data?: RealmSnapshot | RealmSummary[] | ActionResponse;
            base64?: string;
            error?: string;
          };

          if (msg.type === 'realms' && Array.isArray(msg.data)) {
            onRealms?.(msg.data as RealmSummary[]);
            return;
          }

          if (msg.type === 'snapshot' && msg.data) {
            const snap = msg.data as RealmSnapshot;
            const incomingRealmId = msg.realmId ?? snap.realmId;
            if (incomingRealmId !== undefined && incomingRealmId !== currentRealmId) {
              return;
            }
            onSnapshot(snap);
            return;
          }

          if (msg.type === 'circuit_artifact_result' && msg.requestId) {
            const pending = pendingWsActions.get(msg.requestId);
            if (!pending) return;
            window.clearTimeout(pending.timer);
            pendingWsActions.delete(msg.requestId);

            if (msg.ok && msg.base64) {
              pending.resolve({ ok: true, base64: msg.base64 } as ActionResponse);
            } else {
              pending.reject(new Error(msg.error || 'Failed to load circuit artifact via WebSocket'));
            }
            return;
          }

          if (msg.type === 'action_result' && msg.requestId) {
            const pending = pendingWsActions.get(msg.requestId);
            if (!pending) return;
            window.clearTimeout(pending.timer);
            pendingWsActions.delete(msg.requestId);

            if (msg.ok) {
              pending.resolve((msg.data ?? { ok: true }) as ActionResponse);
            } else {
              const errMsg = msg.error || 'WebSocket action failed';
              // If server doesn't support this action yet, allow HTTP fallback.
              if (/unknown action/i.test(errMsg)) {
                pending.reject(new WsTransportError(errMsg));
              } else {
                pending.reject(new Error(errMsg));
              }
            }
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (activeWs === ws) {
          activeWs = null;
          onStatus(false);
          rejectAllPendingWs('WebSocket connection closed');
        }
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2200);
        }
      };

      ws.onerror = () => {
        if (activeWs === ws) onStatus(false);
      };
    } catch {
      if (activeWs === ws) activeWs = null;
      onStatus(false);
      reconnectTimer = window.setTimeout(connect, 2500);
    }
  };

  connect();

  return () => {
    closed = true;
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    if (ws) {
      if (activeWs === ws) {
        activeWs = null;
        rejectAllPendingWs('WebSocket client disconnected');
      }
      ws.close();
    }
  };
}

import type {
  Bounty,
  RealmSnapshot,
  ScoutQueryType,
  Squad,
  StructureKind,
  TrapType,
  UnitKey,
} from '@hex-and-dagger/game-core';

export interface ActionResponse {
  ok?: boolean;
  error?: string;
  message?: string;
  snapshot?: RealmSnapshot;
  march?: { id: string; marchCommitment?: string };
  marchId?: string;
  [key: string]: unknown;
}

async function postAction(path: string, body: Record<string, unknown>): Promise<ActionResponse> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as ActionResponse;
  if (!res.ok || data.error) {
    throw new Error(data.error || data.message || `Action failed (${res.status})`);
  }
  return data;
}

export async function fetchRealmSnapshot(): Promise<RealmSnapshot> {
  const res = await fetch('/api/realm');
  if (!res.ok) {
    throw new Error(`Failed to fetch realm (${res.status})`);
  }
  return (await res.json()) as RealmSnapshot;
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

  harvest: (payload: { address: string; q: number; r: number }) =>
    postAction('/api/action/harvest', payload),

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

  spawnRift: (payload: { address?: string }) => postAction('/api/action/spawn-rift', payload),

  createWarband: (payload: { address: string; name: string }) =>
    postAction('/api/action/create-warband', payload),

  joinWarband: (payload: { address: string; warbandId: string }) =>
    postAction('/api/action/join-warband', payload),

  signTreaty: (payload: { address: string; partnerAddress: string; bondEach: number }) =>
    postAction('/api/action/sign-treaty', payload),

  postBounty: (payload: {
    address: string;
    kind: Bounty['kind'];
    targetQ: number;
    targetR: number;
    rewardGold: number;
  }) => postAction('/api/action/post-bounty', payload),

  claimBounty: (payload: { address: string; bountyId: string }) =>
    postAction('/api/action/claim-bounty', payload),
};

export function connectRealmSocket(
  onSnapshot: (snapshot: RealmSnapshot) => void,
  onStatus: (connected: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let reconnectTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    try {
      ws = new WebSocket(url);
      ws.onopen = () => onStatus(true);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type?: string; data?: RealmSnapshot };
          if (msg.type === 'snapshot' && msg.data) {
            onSnapshot(msg.data);
          }
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        onStatus(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2200);
        }
      };
      ws.onerror = () => {
        onStatus(false);
      };
    } catch {
      onStatus(false);
      reconnectTimer = window.setTimeout(connect, 2500);
    }
  };

  connect();

  return () => {
    closed = true;
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    if (ws) ws.close();
  };
}

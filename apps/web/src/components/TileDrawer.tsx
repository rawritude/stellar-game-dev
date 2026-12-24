import React, { useEffect, useMemo, useState } from 'react';
import {
  BIOME_META,
  BROADCAST_LOCATION_COST,
  SPACE_ZONE_META,
  TRAP_SPECS,
  UNIT_SPECS,
  computeMarchLogistics,
  computeThreatTier,
  getMaxMarchRange,
  getSpaceZone,
  hexDistance,
  totalSquadUnits,
  type BeaconKind,
  type RealmSnapshot,
  type RiftDungeon,
  type ScoutQueryType,
  type ScoutRequest,
  type Squad,
  type StealthMarch,
  type StructureKind,
  type TileState,
  type TrapType,
  type UnitKey,
} from '@hex-and-dagger/game-core';
import {
  AlertTriangle,
  Bot,
  Castle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Coins,
  Compass,
  Crosshair,
  Eye,
  EyeOff,
  Flag,
  Flame,
  Footprints,
  Hammer,
  Loader2,
  Radar,
  Radio,
  Send,
  Shield,
  Sparkles,
  Star,
  Swords,
  Timer,
  Trophy,
  X,
  Zap,
} from 'lucide-react';
import { getGarrisonWitness, getMarchWitness } from '../lib/zkClient';
import { shortAddress } from '../lib/wallet';
import type { PinnedZkIntel, ScaledLordProfile, ScaledTileState } from '../lib/api';
import {
  BADGE_OATHBREAKER,
  BADGE_WARBAND,
  BIOME_PROPS,
  FX_SWORDS,
  FX_ZK_SHIELD,
  getKeepSprite,
  getNeutralMobKind,
  getNeutralMobSprite,
  getRiftMobKind,
  getRiftSprite,
  getStructureSprite,
  LOOT_CHEST_SPRITE,
  MOB_LABELS,
  MOB_SPRITES,
  RELIC_ICONS,
  TRAP_ICONS,
  UNIT_PORTRAITS,
  UNIT_SPRITES,
} from '../lib/sprites';
import type { TutorialStepId } from './TutorialCoach';

type ExtendedSnapshotWithIntel = RealmSnapshot & {
  pinnedIntel?: PinnedZkIntel[];
};

interface TileDrawerProps {
  snapshot: RealmSnapshot | null;
  myAddress: string | null;
  selectedTile: TileState | null;
  nowMs: number;
  busy: boolean;
  targetingFrom: { q: number; r: number } | null;
  pickedTarget: { q: number; r: number } | null;
  onStartTargeting: (fromQ: number, fromR: number) => void;
  onCancelTargeting: () => void;
  onSelectTile: (q: number, r: number) => void;
  onQuickTargetTile: (targetQ: number, targetR: number) => void;
  onClaimStronghold: (q: number, r: number) => Promise<void>;
  onUpgradeStructure: (q: number, r: number, structure: StructureKind) => Promise<void>;
  onRecruit: (q: number, r: number, unit: UnitKey, count: number) => Promise<void>;
  onHarvest: (q: number, r: number) => Promise<void>;
  onCommitGarrison: (q: number, r: number, squad: Squad, trap: TrapType, maxUnits: number) => Promise<void>;
  onLaunchStealthMarch: (
    fromQ: number,
    fromR: number,
    targetQ: number,
    targetR: number,
    squad: Squad,
    maxUnits: number,
  ) => Promise<void>;
  onRequestScout: (q: number, r: number, queryType: ScoutQueryType, threshold: number) => Promise<void>;
  onRespondScout: (req: ScoutRequest) => Promise<void>;
  onRevealMarch: (march: StealthMarch) => Promise<void>;
  onResolveBattle: (march: StealthMarch, asDefender: boolean) => Promise<void>;
  onClaimRiftCollapse: (riftId: string) => Promise<void>;
  onDelveRift: (riftId: string, choice: 'smash_boss' | 'sneak_vault') => Promise<void>;
  onEquipRelic: (q: number, r: number, tokenId: number) => Promise<void>;
  onExploreTile?: (q: number, r: number) => Promise<void> | void;
  onPlaceBeacon?: (q: number, r: number, kind: BeaconKind, note?: string) => Promise<void> | void;
  onBroadcastLocation?: (q: number, r: number) => Promise<void> | void;
  onDropKeepNearby?: () => void;
  isFrontierSelected?: boolean;
  scanningCoord?: { q: number; r: number } | null;
  nextStepHint?: string | null;
  activeTutorialStep?: TutorialStepId | null;
  requestedTab?: { tab: 'recruit' | 'zk' | 'march'; nonce: number } | null;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}

const UNIT_KEYS: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];

function getRelicRarity(relic: { kind: string; powerBonusBps: number }): {
  label: 'Legendary' | 'Epic' | 'Rare';
  bg: string;
  color: string;
  border: string;
} {
  if (relic.kind === 'crown_of_shards' || relic.powerBonusBps >= 1800) {
    return { label: 'Legendary', bg: '#78350f', color: '#fef08a', border: '#fbbf24' };
  }
  if (relic.kind === 'rift_dagger' || relic.kind === 'siege_horn' || relic.powerBonusBps >= 1500) {
    return { label: 'Epic', bg: '#581c87', color: '#e9d5ff', border: '#c084fc' };
  }
  return { label: 'Rare', bg: '#0c4a6e', color: '#bae6fd', border: '#38bdf8' };
}

function getCounterUnit(target: UnitKey): UnitKey {
  if (target === 'ranger' || target === 'arcanist') return 'raider';
  if (target === 'vanguard') return 'ranger';
  return 'vanguard';
}

function getPackCounterTip(squad: Squad): { dominant: UnitKey; counter: UnitKey; tip: string } {
  const keys: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];
  let dominant: UnitKey = 'vanguard';
  let bestCount = -1;
  for (const k of keys) {
    if (squad[k] > bestCount) {
      bestCount = squad[k];
      dominant = k;
    }
  }
  const counter = getCounterUnit(dominant);
  return {
    dominant,
    counter,
    tip: `${UNIT_SPECS[dominant].name} pack — ${UNIT_SPECS[counter].name}s counter them!`,
  };
}

function buildSmartSquad(reserve: number, ratio = 0.75, counterUnit?: UnitKey): Squad {
  const safeReserve = Math.max(0, Math.floor(reserve));
  if (safeReserve === 0) return { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };
  const target =
    ratio >= 0.99
      ? safeReserve
      : Math.min(safeReserve, Math.max(2, Math.floor(safeReserve * ratio)));
  const squad: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };
  // Bias smart squad toward the counter class when facing a known neutral/Rift pack
  const cycle: UnitKey[] = counterUnit
    ? [counterUnit, counterUnit, 'vanguard', 'raider', 'ranger', 'arcanist']
    : ['vanguard', 'raider', 'ranger', 'arcanist'];
  for (let i = 0; i < target; i++) {
    squad[cycle[i % cycle.length]] += 1;
  }
  return squad;
}

function estimateCombatOdds(params: {
  attacker: Squad;
  defender: Squad | null;
  defenderKeepLevel: number;
  defenderBiome: TileState['biome'];
  defenderThreatTier?: number;
  isHiddenRival?: boolean;
  logisticsMultiplier?: number;
}): {
  atkPow: number;
  defPow: number;
  tier: 'strong' | 'close' | 'risky' | 'unknown';
  label: string;
} {
  const {
    attacker,
    defender,
    defenderKeepLevel,
    defenderBiome,
    defenderThreatTier = 0,
    isHiddenRival,
    logisticsMultiplier = 1,
  } = params;
  const safeLogistics = Math.max(0.5, Math.min(1, logisticsMultiplier));

  const baseAtk =
    attacker.vanguard * UNIT_SPECS.vanguard.power +
    attacker.ranger * UNIT_SPECS.ranger.power +
    attacker.arcanist * UNIT_SPECS.arcanist.power +
    attacker.raider * UNIT_SPECS.raider.power;

  if (isHiddenRival || !defender) {
    // Hidden ZK garrison: estimate roughly from public Threat Tier
    const tierMidUnits = defenderThreatTier >= 3 ? 28 : defenderThreatTier === 2 ? 16 : defenderThreatTier === 1 ? 6 : 0;
    const estDef = Math.round(tierMidUnits * 14.2 * (1 + defenderKeepLevel * 0.18 + (defenderBiome === 'peaks' ? 0.2 : 0)));
    const atkPow = Math.round(baseAtk * safeLogistics);
    const tier =
      estDef === 0 ? 'strong' : atkPow >= estDef * 1.2 ? 'strong' : atkPow >= estDef * 0.85 ? 'close' : 'risky';
    return {
      atkPow,
      defPow: estDef,
      tier: 'unknown',
      label: `${atkPow} PWR vs T${defenderThreatTier} Est. (${tier === 'strong' ? 'Looks Favored' : tier === 'close' ? 'Scout First?' : 'Heavy Keep!'})`,
    };
  }

  const defTotal = Math.max(1, totalSquadUnits(defender));
  const atkTotal = Math.max(1, totalSquadUnits(attacker));

  let atkPow =
    baseAtk +
    (attacker.vanguard * (defender.raider / defTotal) +
      attacker.ranger * (defender.vanguard / defTotal) +
      attacker.raider * ((defender.ranger + defender.arcanist) / defTotal)) *
      4.5;
  atkPow *= safeLogistics;

  let defPow =
    defender.vanguard * UNIT_SPECS.vanguard.power +
    defender.ranger * UNIT_SPECS.ranger.power +
    defender.arcanist * UNIT_SPECS.arcanist.power +
    defender.raider * UNIT_SPECS.raider.power +
    (defender.vanguard * (attacker.raider / atkTotal) +
      defender.ranger * (attacker.vanguard / atkTotal) +
      defender.raider * ((attacker.ranger + attacker.arcanist) / atkTotal)) *
      4.5;

  const arcanistSiegeReduction = Math.min(0.6, attacker.arcanist * 0.04);
  const fortBonus = Math.max(0, defenderKeepLevel * 0.18 * (1 - arcanistSiegeReduction));
  const biomeDefBonus = defenderBiome === 'peaks' ? 0.2 : 0;
  defPow *= 1 + fortBonus + biomeDefBonus;

  const rAtk = Math.round(atkPow);
  const rDef = Math.round(defPow);
  const ratio = rAtk / Math.max(1, rDef);
  if (ratio >= 1.22) {
    return { atkPow: rAtk, defPow: rDef, tier: 'strong', label: 'Strong Edge!' };
  }
  if (ratio >= 0.92) {
    return { atkPow: rAtk, defPow: rDef, tier: 'close', label: 'Close Fight!' };
  }
  return { atkPow: rAtk, defPow: rDef, tier: 'risky', label: 'Risky — Send More!' };
}

const STRUCTURE_META: Array<{ key: StructureKind; name: string; desc: string; tooltip?: string }> = [
  { key: 'keep', name: 'Critter Keep', desc: '+18% Def · +5E/m Lv2+' },
  {
    key: 'barracks',
    name: 'Monster Barracks',
    desc: '+Supply & Long March',
    tooltip: '+Supply Cap, faster recruit speed & offsets Long March fatigue (+5%/Lv)',
  },
  { key: 'watchtower', name: 'Peep Watchtower', desc: 'Scout & Stealth Radar' },
  { key: 'vault', name: 'Shiny Vault', desc: '+Gold · +5E/m Lv2+' },
];

const MarchLogisticsNote: React.FC<{ dist: number; barracksLevel: number }> = ({
  dist,
  barracksLevel,
}) => {
  if (dist < 3) return null;
  const logistics = computeMarchLogistics(dist, barracksLevel);
  if (logistics.pct < 100) {
    return (
      <div
        style={{
          marginTop: 5,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          padding: '2px 7px',
          borderRadius: 99,
          background: 'rgba(120, 53, 15, 0.36)',
          border: '1px solid rgba(251, 191, 36, 0.45)',
          color: '#fde68a',
          fontSize: 10,
          fontWeight: 700,
          lineHeight: 1.25,
        }}
        title={`Attacks beyond 2 hexes lose -5% power per extra hex. Upgrade Barracks at your launch hex to Lv.${barracksLevel + 1} to offset +5%.`}
      >
        <Footprints size={11} color="#fbbf24" style={{ flexShrink: 0 }} />
        <span>
          Long March: {logistics.pct}% PWR (-{logistics.penaltyPct}% · Lv.{barracksLevel + 1} Barracks offsets)
        </span>
      </div>
    );
  }
  return (
    <div
      style={{
        marginTop: 5,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '2px 7px',
        borderRadius: 99,
        background: 'rgba(6, 78, 59, 0.38)',
        border: '1px solid rgba(52, 211, 153, 0.45)',
        color: '#a7f3d0',
        fontSize: 10,
        fontWeight: 700,
        lineHeight: 1.25,
      }}
      title="Your Barracks fully offsets Long March fatigue for this distance."
    >
      <Footprints size={11} color="#34d399" style={{ flexShrink: 0 }} />
      <span>Barracks Logistics: 100% PWR (0% fatigue)</span>
    </div>
  );
};

const SCOUT_LABELS: Record<ScoutQueryType, string> = {
  0: 'Shellbashers ≥',
  1: 'Peepbows ≥',
  2: 'Fizzlewizzes ≥',
  3: 'Stabnibs ≥',
  4: 'Hidden Trap Armed?',
};

export const TileDrawer: React.FC<TileDrawerProps> = ({
  snapshot,
  myAddress,
  selectedTile,
  nowMs,
  busy,
  targetingFrom,
  pickedTarget,
  onStartTargeting,
  onCancelTargeting,
  onSelectTile,
  onQuickTargetTile,
  onClaimStronghold,
  onUpgradeStructure,
  onRecruit,
  onHarvest,
  onCommitGarrison,
  onLaunchStealthMarch,
  onRequestScout,
  onRespondScout,
  onRevealMarch,
  onResolveBattle,
  onClaimRiftCollapse,
  onDelveRift,
  onEquipRelic,
  onExploreTile,
  onPlaceBeacon,
  onBroadcastLocation,
  onDropKeepNearby,
  isFrontierSelected = false,
  scanningCoord = null,
  nextStepHint = null,
  activeTutorialStep = null,
  requestedTab = null,
  collapsed: controlledCollapsed,
  onCollapsedChange,
}) => {
  const maxMarchRange = getMaxMarchRange(snapshot?.gridSize ?? 16);
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const setCollapsed = (next: boolean) => {
    setInternalCollapsed(next);
    onCollapsedChange?.(next);
  };

  // Local Garrison Editor state
  const [garrisonSquad, setGarrisonSquad] = useState<Squad>({
    vanguard: 3,
    ranger: 2,
    arcanist: 1,
    raider: 2,
  });
  const [garrisonTrap, setGarrisonTrap] = useState<TrapType>(0);

  // Local Stealth March Squad state
  const [marchSquad, setMarchSquad] = useState<Squad>({
    vanguard: 2,
    ranger: 2,
    arcanist: 1,
    raider: 2,
  });

  // Rival Scout Query state
  const [scoutType, setScoutType] = useState<ScoutQueryType>(0);
  const [scoutThreshold, setScoutThreshold] = useState<number>(4);

  // Sub-section switcher on owned tiles so drawer stays crisp & uncluttered
  const [ownedSection, setOwnedSection] = useState<'build' | 'garrison' | 'march'>('build');

  // Sync garrison editor from local witness vault whenever selected tile changes
  useEffect(() => {
    if (!selectedTile || !myAddress) return;
    const saved = getGarrisonWitness(myAddress, selectedTile.q, selectedTile.r);
    if (saved) {
      setGarrisonSquad({ ...saved.squad });
      setGarrisonTrap(saved.trap);
    } else {
      const cap = Math.max(1, selectedTile.reserveUnits || 8);
      const v = Math.min(3, cap);
      const r = Math.min(2, Math.max(0, cap - v));
      const a = Math.min(1, Math.max(0, cap - v - r));
      const d = Math.min(2, Math.max(0, cap - v - r - a));
      setGarrisonSquad({ vanguard: v, ranger: r, arcanist: a, raider: d });
      setGarrisonTrap(0);
    }
  }, [selectedTile?.q, selectedTile?.r, myAddress]);

  // Auto-clamp Stealth March steppers whenever available reserve drops (e.g. right after launching a march)
  useEffect(() => {
    const reserve = Math.max(0, selectedTile?.reserveUnits ?? 0);
    setMarchSquad((prev) => {
      const total = prev.vanguard + prev.ranger + prev.arcanist + prev.raider;
      if (total <= reserve) return prev;
      let excess = total - reserve;
      const next: Squad = { ...prev };
      for (const k of ['raider', 'arcanist', 'ranger', 'vanguard'] as UnitKey[]) {
        if (excess <= 0) break;
        const cut = Math.min(next[k], excess);
        next[k] -= cut;
        excess -= cut;
      }
      return next;
    });
  }, [selectedTile?.q, selectedTile?.r, selectedTile?.reserveUnits]);

  // Switch to march tab automatically when a target is picked on the map
  useEffect(() => {
    if (pickedTarget && selectedTile && selectedTile.owner === myAddress) {
      setOwnedSection('march');
    }
  }, [pickedTarget, selectedTile, myAddress]);

  // Controlled tab sync from interactive tutorial coach actions
  useEffect(() => {
    if (!requestedTab) return;
    const mapped: 'build' | 'garrison' | 'march' =
      requestedTab.tab === 'recruit'
        ? 'build'
        : requestedTab.tab === 'zk'
          ? 'garrison'
          : 'march';
    setOwnedSection(mapped);
  }, [requestedTab?.nonce]);

  const myTiles = useMemo(
    () => (snapshot && myAddress ? snapshot.tiles.filter((t) => t.owner === myAddress) : []),
    [snapshot, myAddress],
  );
  const myRelics = useMemo(
    () => (snapshot && myAddress ? snapshot.relics.filter((r) => r.owner === myAddress) : []),
    [snapshot, myAddress],
  );
  const hasStronghold = myTiles.length > 0;

  // Urgent pending ZK actions for the current player
  const pendingIncomingScouts = useMemo(() => {
    if (!snapshot || !myAddress) return [];
    return snapshot.scouts.filter((s) => s.defender === myAddress && s.status === 'pending');
  }, [snapshot, myAddress]);

  const myActiveMarches = useMemo(() => {
    if (!snapshot || !myAddress) return [];
    return snapshot.marches.filter(
      (m) => m.attacker === myAddress && (m.status === 'marching' || m.status === 'awaiting_defender_reveal'),
    );
  }, [snapshot, myAddress]);

  const incomingSieges = useMemo(() => {
    if (!snapshot || !myAddress) return [];
    return snapshot.marches.filter((m) => {
      if (m.status !== 'awaiting_defender_reveal') return false;
      if (m.revealedTargetQ === undefined || m.revealedTargetR === undefined) return false;
      const targetTile = snapshot.tiles.find(
        (t) => t.q === m.revealedTargetQ && t.r === m.revealedTargetR,
      );
      return targetTile?.owner === myAddress;
    });
  }, [snapshot, myAddress]);

  const selectedRift: RiftDungeon | null = useMemo(() => {
    if (!snapshot || !selectedTile) return null;
    return (
      snapshot.rifts.find(
        (rf) => rf.q === selectedTile.q && rf.r === selectedTile.r && rf.status !== 'collapsed',
      ) ?? null
    );
  }, [snapshot, selectedTile]);

  const tileScoutHistory = useMemo(() => {
    if (!snapshot || !selectedTile) return [];
    return snapshot.scouts
      .filter((s) => s.q === selectedTile.q && s.r === selectedTile.r)
      .slice(-4)
      .reverse();
  }, [snapshot, selectedTile]);

  const domainLinks = useMemo(() => {
    if (!snapshot || !selectedTile?.owner) return 0;
    return snapshot.tiles.filter(
      (t) =>
        t.owner === selectedTile.owner &&
        hexDistance(selectedTile.q, selectedTile.r, t.q, t.r) === 1,
    ).length;
  }, [snapshot, selectedTile]);

  const [quickRatio, setQuickRatio] = useState<number>(0.75);

  const isMine = Boolean(selectedTile && myAddress && selectedTile.owner === myAddress);
  const myLord = myAddress && snapshot ? snapshot.lords[myAddress] : null;
  const ownerLord = selectedTile?.owner && snapshot ? snapshot.lords[selectedTile.owner] : null;
  const isWarbandAlly = Boolean(
    !isMine &&
      myLord?.warbandId &&
      ownerLord?.warbandId &&
      myLord.warbandId === ownerLord.warbandId,
  );
  const isMyClaimedRift = Boolean(
    myAddress && selectedRift && selectedRift.status === 'claimed' && selectedRift.claimer === myAddress,
  );
  const isFriendlyTarget = isMine || isWarbandAlly || isMyClaimedRift;
  const isRival = Boolean(selectedTile && selectedTile.owner && selectedTile.owner !== myAddress && !isWarbandAlly);
  const savedWitness =
    selectedTile && myAddress && isMine
      ? getGarrisonWitness(myAddress, selectedTile.q, selectedTile.r)
      : null;
  const equippedRelic =
    selectedTile?.equippedRelicId != null && snapshot
      ? snapshot.relics.find((r) => r.tokenId === selectedTile.equippedRelicId) ?? null
      : null;

  const tilePinnedIntel = useMemo(() => {
    if (!snapshot || !selectedTile || !myAddress) return [];
    const extSnap = snapshot as ExtendedSnapshotWithIntel;
    const allIntel = extSnap.pinnedIntel ?? [];
    const myWb = myLord?.warbandId ?? null;
    return allIntel
      .filter((intel) => {
        if (intel.q !== selectedTile.q || intel.r !== selectedTile.r) return false;
        return intel.scoutedBy === myAddress || (myWb !== null && intel.warbandId === myWb);
      })
      .sort((a, b) => b.verifiedAt - a.verifiedAt);
  }, [snapshot, selectedTile, myAddress, myLord?.warbandId]);

  const hasFreshIntelOnSelected = useMemo(() => {
    if (!selectedTile || tilePinnedIntel.length === 0) return false;
    if (!selectedTile.garrisonCommitment) return false;
    return tilePinnedIntel.some((intel) => intel.commitmentAtScout === selectedTile.garrisonCommitment);
  }, [selectedTile, tilePinnedIntel]);

  const warbandRallyAllyTile = useMemo(() => {
    if (!snapshot || !selectedTile || !myAddress || !myLord?.warbandId) return null;
    if (!selectedRift && !isRival) return null;
    return (
      snapshot.tiles.find((t) => {
        if (!t.owner || t.owner === myAddress) return false;
        const lord = snapshot.lords[t.owner];
        if (!lord?.warbandId || lord.warbandId !== myLord.warbandId) return false;
        return hexDistance(selectedTile.q, selectedTile.r, t.q, t.r) <= 2;
      }) ?? null
    );
  }, [snapshot, selectedTile, selectedRift, isRival, myAddress, myLord?.warbandId]);

  // Strongest owned origin tile within Circom stealth_march range (1 <= hexDistance <= maxMarchRange) with reserve >= 2
  const strongestInRangeOrigin = useMemo(() => {
    if (!selectedTile || !myAddress || myTiles.length === 0) return null;
    const candidates = myTiles
      .filter((t) => {
        if (t.q === selectedTile.q && t.r === selectedTile.r) return false;
        const d = hexDistance(t.q, t.r, selectedTile.q, selectedTile.r);
        return d >= 1 && d <= maxMarchRange && t.reserveUnits >= 2;
      })
      .sort((a, b) => {
        if (b.reserveUnits !== a.reserveUnits) return b.reserveUnits - a.reserveUnits;
        return (
          hexDistance(a.q, a.r, selectedTile.q, selectedTile.r) -
          hexDistance(b.q, b.r, selectedTile.q, selectedTile.r)
        );
      });
    return candidates[0] ?? null;
  }, [selectedTile, myAddress, myTiles, maxMarchRange]);

  const packCounterInfo = useMemo(() => {
    if (!selectedTile || isFriendlyTarget) return null;
    if (selectedRift && selectedRift.status === 'open') {
      return getPackCounterTip(selectedRift.guardians);
    }
    if (!selectedTile.owner && totalSquadUnits(selectedTile.neutralGuards) > 0) {
      return getPackCounterTip(selectedTile.neutralGuards);
    }
    return null;
  }, [selectedTile, selectedRift, isFriendlyTarget]);

  const quickSquad = useMemo(
    () =>
      strongestInRangeOrigin
        ? buildSmartSquad(
            strongestInRangeOrigin.reserveUnits,
            quickRatio,
            packCounterInfo?.counter,
          )
        : null,
    [strongestInRangeOrigin, quickRatio, packCounterInfo?.counter],
  );
  const quickSquadTotal = quickSquad ? totalSquadUnits(quickSquad) : 0;

  const quickOdds = useMemo(() => {
    if (!selectedTile || !quickSquad || isFriendlyTarget) return null;
    const dist = strongestInRangeOrigin
      ? hexDistance(
          strongestInRangeOrigin.q,
          strongestInRangeOrigin.r,
          selectedTile.q,
          selectedTile.r,
        )
      : 0;
    const logisticsMultiplier = strongestInRangeOrigin
      ? computeMarchLogistics(dist, strongestInRangeOrigin.structures.barracks).multiplier
      : 1;
    if (selectedRift && selectedRift.status === 'open') {
      return estimateCombatOdds({
        attacker: quickSquad,
        defender: selectedRift.guardians,
        defenderKeepLevel: 0,
        defenderBiome: selectedTile.biome,
        logisticsMultiplier,
      });
    }
    if (selectedRift && selectedRift.status === 'claimed' && selectedRift.claimer !== myAddress) {
      return estimateCombatOdds({
        attacker: quickSquad,
        defender: null,
        defenderKeepLevel: 0,
        defenderBiome: selectedTile.biome,
        defenderThreatTier: selectedRift.claimerThreatTier,
        isHiddenRival: true,
        logisticsMultiplier,
      });
    }
    if (selectedTile.owner) {
      return estimateCombatOdds({
        attacker: quickSquad,
        defender: null,
        defenderKeepLevel: selectedTile.structures.keep,
        defenderBiome: selectedTile.biome,
        defenderThreatTier: selectedTile.threatTier,
        isHiddenRival: true,
        logisticsMultiplier,
      });
    }
    return estimateCombatOdds({
      attacker: quickSquad,
      defender: selectedTile.neutralGuards,
      defenderKeepLevel: 0,
      defenderBiome: selectedTile.biome,
      logisticsMultiplier,
    });
  }, [selectedTile, selectedRift, quickSquad, strongestInRangeOrigin, isFriendlyTarget, myAddress]);

  const hasQuickActionCard = Boolean(
    (isFriendlyTarget || isRival || Boolean(selectedRift)) &&
      strongestInRangeOrigin &&
      quickSquad &&
      quickSquadTotal >= 2,
  );
  const showQuickRiftRaidCard = Boolean(
    hasQuickActionCard && selectedRift && selectedRift.status === 'open' && !isFriendlyTarget,
  );
  const showQuickRivalSiegeCard = Boolean(
    hasQuickActionCard && isRival && !isFriendlyTarget,
  );

  // Merge verified pinned intel and recent scout requests into one deduplicated list
  const unifiedScoutIntel = useMemo(() => {
    const rows: Array<{
      id: string;
      status: 'verified' | 'pending' | 'timed_out';
      meetsThreshold?: boolean;
      sourceLabel?: 'ALLY' | 'YOU';
      label: string;
    }> = [];
    const seenVerifiedKeys = new Set<string>();
    const seenPinnedQueries = new Set<string>();

    for (const intel of tilePinnedIntel) {
      const normThreshold = intel.queryType === 4 ? 1 : intel.threshold;
      const queryKey = `${intel.queryType}:${normThreshold}`;
      const fullKey = `${queryKey}:${intel.meetsThreshold ? 1 : 0}`;
      if (seenVerifiedKeys.has(fullKey)) continue;
      seenVerifiedKeys.add(fullKey);
      seenPinnedQueries.add(queryKey);
      rows.push({
        id: `pin-${intel.id}`,
        status: 'verified',
        meetsThreshold: intel.meetsThreshold,
        sourceLabel: intel.scoutedBy !== myAddress ? 'ALLY' : 'YOU',
        label:
          intel.queryType === 4
            ? intel.meetsThreshold
              ? 'Hidden Trap ARMED'
              : 'No Trap Armed'
            : `${SCOUT_LABELS[intel.queryType]} ${normThreshold}`,
      });
    }

    for (const sc of tileScoutHistory) {
      const normThreshold = sc.queryType === 4 ? 1 : sc.threshold;
      const queryKey = `${sc.queryType}:${normThreshold}`;
      if (sc.status === 'answered') {
        const fullKey = `${queryKey}:${sc.meetsThreshold ? 1 : 0}`;
        if (seenVerifiedKeys.has(fullKey) || seenPinnedQueries.has(queryKey)) continue;
        seenVerifiedKeys.add(fullKey);
      }
      rows.push({
        id: `sc-${sc.id}`,
        status:
          sc.status === 'pending'
            ? 'pending'
            : sc.status === 'timed_out'
              ? 'timed_out'
              : 'verified',
        meetsThreshold: sc.meetsThreshold,
        sourceLabel: sc.attacker === myAddress ? 'YOU' : undefined,
        label:
          sc.queryType === 4
            ? sc.status === 'answered'
              ? sc.meetsThreshold
                ? 'Hidden Trap ARMED'
                : 'No Trap Armed'
              : 'Trap Armed?'
            : `${SCOUT_LABELS[sc.queryType]} ${normThreshold}`,
      });
    }

    return rows;
  }, [tilePinnedIntel, tileScoutHistory, myAddress]);

  // Accrued harvestable RealmGold preview for the selected owned tile (matches HeaderHUD formula)
  const selectedTileAccruedGold = useMemo(() => {
    if (!selectedTile || !snapshot || !isMine) return 0;
    const refNow = nowMs ?? snapshot.serverTime ?? Date.now();
    const hasCrown = Boolean(
      myAddress && snapshot.relics.some((r) => r.owner === myAddress && r.kind === 'crown_of_shards'),
    );
    const isHighStakes = Boolean(snapshot.stakesLabel && /high/i.test(snapshot.stakesLabel));
    const yieldMult = isHighStakes ? 1.35 : 1;
    let goldPerMin =
      (24 + selectedTile.structures.vault * 12 + (selectedTile.isStronghold ? 10 : 0)) * yieldMult;
    if (selectedTile.biome === 'meadow') goldPerMin *= 1.25;
    if (snapshot.activeCataclysm?.kind === 'gilded_tide') goldPerMin *= 1.4;
    if (hasCrown) goldPerMin *= 1.2;

    const elapsedSec = Math.max(0, (refNow - selectedTile.lastHarvestAt) / 1000);
    if (elapsedSec < 2) return 0;
    const netTilePerMin = Math.max(6, goldPerMin - selectedTile.reserveUnits * 0.15);
    return Math.floor((netTilePerMin * elapsedSec) / 60);
  }, [selectedTile, snapshot, isMine, myAddress, nowMs]);

  const adjustUnit = (
    setter: React.Dispatch<React.SetStateAction<Squad>>,
    key: UnitKey,
    delta: number,
    maxTotal: number,
  ) => {
    setter((prev) => {
      const currentTotal = totalSquadUnits(prev);
      const nextVal = Math.max(0, prev[key] + delta);
      if (delta > 0 && currentTotal >= maxTotal) return prev;
      return { ...prev, [key]: nextVal };
    });
  };

  const garrisonTotal = totalSquadUnits(garrisonSquad);
  const previewThreat = computeThreatTier(garrisonSquad, garrisonTrap);
  const marchTotal = totalSquadUnits(marchSquad);

  if (collapsed) {
    return (
      <div className="right-drawer collapsed">
        <button
          type="button"
          className="game-panel btn-chunky btn-purple btn-sm"
          style={{ padding: '10px 12px' }}
          onClick={() => setCollapsed(false)}
          title="Expand Tile Inspector"
        >
          <ChevronLeft size={16} /> Tile
        </button>
      </div>
    );
  }

  return (
    <aside className="game-panel right-drawer" style={{ overflow: 'hidden' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '5px 8px 5px 11px',
          flexShrink: 0,
        }}
      >
        <span
          className="font-display"
          style={{ fontSize: 12, fontWeight: 700, color: '#c4b5fd', letterSpacing: '0.02em' }}
        >
          {selectedTile ? `Hex (${selectedTile.q}, ${selectedTile.r})` : 'Tile Inspector'}
        </span>
        <button
          type="button"
          className="btn-chunky btn-slate btn-sm"
          style={{ padding: '4px 6px' }}
          onClick={() => setCollapsed(true)}
          title="Collapse Tile Drawer"
          aria-label="Collapse Tile Drawer"
        >
          <ChevronRight size={14} />
        </button>
      </div>
      <div style={{ height: 1.5, background: 'rgba(14,10,32,0.75)', flexShrink: 0 }} />
      <div className="sidebar-scroll" style={{ overflowY: 'auto', overflowX: 'hidden', minWidth: 0, padding: '6px 9px 8px', display: 'flex', flexDirection: 'column', gap: 5, flex: 1 }}>
        {/* === URGENT ZK ALERTS (Incoming Scouts, Reveal Marches, Incoming Sieges) === */}
        {pendingIncomingScouts.map((req) => (
          <div key={req.id} className="alert-card alert-card-scout">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 12.5 }}>
              <Eye size={15} color="#38bdf8" />
              <span>Incoming ZK Scout on ({req.q},{req.r})!</span>
            </div>
            <div style={{ fontSize: 12, color: '#e2e8f0', marginTop: 4 }}>
              Query: <b>{SCOUT_LABELS[req.queryType]} {req.queryType === 4 ? '' : req.threshold}</b>
              <span style={{ color: '#94a3b8', marginLeft: 6 }}>
                ({Math.max(0, Math.ceil((req.deadlineAt - nowMs) / 1000))}s left)
              </span>
            </div>
            <button
              className="btn-chunky btn-sky btn-sm"
              style={{ width: '100%', marginTop: 7 }}
              disabled={busy}
              onClick={() => onRespondScout(req)}
            >
              <Shield size={13} /> Answer Scout Secretly (Verified)
            </button>
          </div>
        ))}

        {incomingSieges.map((m) => (
          <div key={m.id} className="alert-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 12.5 }}>
              <AlertTriangle size={15} color="#fb923c" />
              <span>SIEGE AT ({m.revealedTargetQ},{m.revealedTargetR})!</span>
            </div>
            <div style={{ fontSize: 12, color: '#fde68a', marginTop: 3 }}>
              {snapshot?.lords[m.attacker]?.callsign || shortAddress(m.attacker)} struck with{' '}
              <b>{m.squadSize} critters</b>! Reveal your ZK Garrison to defend!
            </div>
            <button
              className="btn-chunky btn-orange btn-sm"
              style={{ width: '100%', marginTop: 7 }}
              disabled={busy}
              onClick={() => onResolveBattle(m, true)}
            >
              <Swords size={13} /> Reveal ZK Garrison &amp; Defend!
            </button>
          </div>
        ))}

        {myActiveMarches.map((m) => {
          const secsToImpact = Math.max(0, Math.ceil((m.etaAt - nowMs) / 1000));
          const w = myAddress ? getMarchWitness(myAddress, m.id, m.marchCommitment) : null;
          const canReveal = m.status === 'marching' && secsToImpact === 0;
          const defenderDeadlineSecs = m.revealDeadlineAt
            ? Math.max(0, Math.ceil((m.revealDeadlineAt - nowMs) / 1000))
            : 0;
          const canForceResolve = m.status === 'awaiting_defender_reveal' && defenderDeadlineSecs === 0;

          return (
            <div key={m.id} className="alert-card" style={{ borderColor: '#fbbf24' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, fontWeight: 700 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#fef08a' }}>
                  <Swords size={14} /> Your Stealth March ({m.squadSize} critters)
                </span>
                <span className="mono" style={{ fontSize: 11, color: '#fdba74' }}>
                  {m.status === 'marching'
                    ? secsToImpact > 0
                      ? `ETA ${secsToImpact}s`
                      : 'READY!'
                    : `Def ${defenderDeadlineSecs}s`}
                </span>
              </div>
              {w && (
                <div style={{ fontSize: 11.5, color: '#cbd5e1', marginTop: 2 }}>
                  Secret Target: ({w.targetQ},{w.targetR}) from ({m.fromQ},{m.fromR})
                </div>
              )}
              {canReveal && (
                <button
                  className="btn-chunky btn-gold btn-sm"
                  style={{ width: '100%', marginTop: 7 }}
                  disabled={busy}
                  onClick={() => onRevealMarch(m)}
                >
                  <Sparkles size={13} /> Reveal March &amp; Strike Target!
                </button>
              )}
              {canForceResolve && (
                <button
                  className="btn-chunky btn-pink btn-sm"
                  style={{ width: '100%', marginTop: 7 }}
                  disabled={busy}
                  onClick={() => onResolveBattle(m, false)}
                >
                  <Trophy size={13} /> Resolve Siege (Defender Timed Out!)
                </button>
              )}
            </div>
          );
        })}

        {/* Quiet 1-line next-step hint guiding players from Keep drop to Crown Victory */}
        {nextStepHint && (
          <div className="drawer-next-hint">
            <Compass size={12} color="#5eead4" style={{ flexShrink: 0 }} />
            <span>{nextStepHint}</span>
          </div>
        )}

        {/* === SELECTED TILE INSPECTOR === */}
        {!selectedTile ? (
          <div className="game-card" style={{ padding: 20, textAlign: 'center' }}>
            <img
              src={getKeepSprite(2)}
              alt="Keep"
              className="float-bob pixel-art"
              style={{ width: 68, height: 68, marginBottom: 8, filter: 'drop-shadow(0 3px 0 #0e0a20)' }}
            />
            <div className="font-display" style={{ fontSize: 16, fontWeight: 700, color: '#fef08a' }}>
              Tap Any Hex on the Atlas
            </div>
            <p style={{ fontSize: 12.5, color: '#b8b0d8', marginTop: 6, lineHeight: 1.45 }}>
              Click a lit clearing hex to plant your Critter Keep, scan misty frontier tiles, or raid swirling Rift Dungeons.
            </p>
          </div>
        ) : selectedTile.visibility === 'unexplored' ? (
          (() => {
            const isScanning =
              scanningCoord !== null &&
              scanningCoord.q === selectedTile.q &&
              scanningCoord.r === selectedTile.r;
            const scaledLord = myLord as ScaledLordProfile | null;
            const maxEnergy =
              scaledLord && typeof scaledLord.maxScanEnergy === 'number'
                ? scaledLord.maxScanEnergy
                : 12;
            let maxWtLv = 0;
            for (const t of myTiles) {
              if (t.structures.watchtower > maxWtLv) maxWtLv = t.structures.watchtower;
            }
            const regenMs = Math.max(2000, 5000 - maxWtLv * 800);
            const regenSec = Math.round((regenMs / 1000) * 10) / 10;
            const rawEnergy =
              scaledLord && typeof scaledLord.scanEnergy === 'number'
                ? scaledLord.scanEnergy
                : null;
            const curEnergy =
              rawEnergy !== null && scaledLord && typeof scaledLord.scanEnergyUpdatedAt === 'number'
                ? Math.min(
                    maxEnergy,
                    rawEnergy +
                      Math.floor(Math.max(0, nowMs - scaledLord.scanEnergyUpdatedAt) / regenMs),
                  )
                : rawEnergy;
            const outOfEnergy = curEnergy !== null && curEnergy < 1;

            return (
              <div className="game-card fog-inspector-card">
                <div className="fog-inspector-orb">
                  {isScanning ? (
                    <Loader2 size={28} color="#5eead4" className="spin-slow" />
                  ) : (
                    <Radar size={28} color="#a78bfa" />
                  )}
                </div>
                <div className="font-display" style={{ fontSize: 16.5, fontWeight: 700, color: '#e9d5ff' }}>
                  Uncharted Mist ({selectedTile.q}, {selectedTile.r})
                </div>
                <p style={{ fontSize: 12, color: '#b8b0d8', lineHeight: 1.45, marginTop: 4 }}>
                  {isFrontierSelected
                    ? 'On your explored frontier. Run a local scan to unveil terrain, neutral packs, or hidden Rift Dungeons (+3g bonus, +6g for Rifts).'
                    : 'Deep inside the Fog of War. Uncover an adjacent hex first to reach this sector.'}
                </p>
                {curEnergy !== null && (
                  <div className={`scan-energy-pill ${outOfEnergy ? 'is-empty' : ''}`}>
                    <Zap size={12} color={outOfEnergy ? '#fbbf24' : '#5eead4'} />
                    <span className="mono">
                      {curEnergy}/{maxEnergy} Energy
                    </span>
                    <span style={{ opacity: 0.72 }}>·</span>
                    <span>+1 every {regenSec}s</span>
                  </div>
                )}
                <button
                  type="button"
                  className="btn-chunky btn-sky"
                  style={{ width: '100%', marginTop: 10, padding: '11px 14px', fontSize: 13.5 }}
                  disabled={busy || isScanning || outOfEnergy || !isFrontierSelected || !onExploreTile}
                  onClick={() => {
                    if (onExploreTile) void onExploreTile(selectedTile.q, selectedTile.r);
                  }}
                >
                  {isScanning ? (
                    <>
                      <Loader2 size={15} className="spin-slow" />
                      Scanning Mist...
                    </>
                  ) : outOfEnergy ? (
                    <>
                      <Timer size={15} />
                      Recharging Scan Energy…
                    </>
                  ) : isFrontierSelected ? (
                    <>
                      <Radar size={15} />
                      Explore Hex (Local Scan)
                    </>
                  ) : (
                    <>
                      <Compass size={15} />
                      Explore an adjacent tile first
                    </>
                  )}
                </button>
              </div>
            );
          })()
        ) : (
          <>
            {/* Biome & Deed Header Card */}
            <div
              className="game-card"
              style={{
                padding: '5px 9px',
                borderColor: BIOME_META[selectedTile.biome].fill,
                background: `linear-gradient(135deg, ${BIOME_META[selectedTile.biome].fill}28 0%, rgba(21,17,44,0.92) 70%)`,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    <img
                      src={BIOME_PROPS[selectedTile.biome]}
                      alt={selectedTile.biome}
                      className="pixel-art"
                      style={{ width: 20, height: 20, filter: 'drop-shadow(0 1.5px 0 #0e0a20)' }}
                    />
                    <span
                      className="font-display"
                      style={{ fontSize: 15, fontWeight: 700, color: BIOME_META[selectedTile.biome].accent, lineHeight: 1.1 }}
                    >
                      {BIOME_META[selectedTile.biome].name}
                    </span>
                    <span className="badge" style={{ background: '#140f2b', color: '#c4b5fd', fontSize: 10, padding: '1px 6px' }}>
                      ({selectedTile.q}, {selectedTile.r})
                    </span>
                    {(() => {
                      const zone = getSpaceZone(selectedTile.q, selectedTile.r, snapshot?.gridSize ?? 16);
                      const zMeta = SPACE_ZONE_META[zone];
                      const bonusLabel =
                        zone === 'core'
                          ? '+30%g · +2E/m'
                          : zone === 'mid'
                            ? '+15%g'
                            : '';
                      const bg =
                        zone === 'core'
                          ? 'rgba(88, 28, 135, 0.72)'
                          : zone === 'mid'
                            ? 'rgba(12, 74, 110, 0.72)'
                            : 'rgba(6, 78, 59, 0.72)';
                      return (
                        <span
                          className="badge"
                          title={zMeta.desc}
                          style={{
                            background: bg,
                            color: zMeta.accent,
                            borderColor: `${zMeta.accent}88`,
                            fontSize: 9.5,
                            padding: '1px 6px',
                          }}
                        >
                          {zMeta.name}
                          {bonusLabel ? ` ${bonusLabel}` : ''}
                        </span>
                      );
                    })()}
                  </div>
                  <div style={{ fontSize: 11, color: '#e2e8f0', marginTop: 2 }}>
                    Bonus: <b>{BIOME_META[selectedTile.biome].bonus}</b>
                  </div>
                </div>
                {selectedTile.owner ? (
                  <img
                    src={getKeepSprite(selectedTile.structures.keep)}
                    alt={`Keep Lv${selectedTile.structures.keep}`}
                    className="pixel-art"
                    style={{ width: 38, height: 38, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
                  />
                ) : (
                  <img
                    src={BIOME_PROPS[selectedTile.biome]}
                    alt={selectedTile.biome}
                    className="pixel-art"
                    style={{ width: 34, height: 34, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
                  />
                )}
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 4,
                  marginTop: 4,
                  paddingTop: 4,
                  borderTop: '1px solid rgba(255,255,255,0.1)',
                  fontSize: 10.5,
                }}
              >
                {selectedTile.owner ? (
                  <>
                    <span
                      className="badge"
                      style={{
                        background: ownerLord?.color || '#38bdf8',
                        color: '#120d26',
                      }}
                    >
                      {isMine ? 'YOUR TERRITORY' : ownerLord?.callsign || shortAddress(selectedTile.owner)}
                      {ownerLord?.isAgent && <Bot size={11} color="#120d26" />}
                    </span>
                    {ownerLord?.warbandId && (
                      <span className="badge" style={{ background: '#1e1640', color: '#fde047' }} title="Warband Member">
                        <img src={BADGE_WARBAND} alt="Warband" className="badge-sprite" />
                        Warband
                      </span>
                    )}
                    {ownerLord?.oathbreaker && (
                      <span className="badge" style={{ background: '#4c0519', color: '#fda4af', borderColor: '#fb7185' }} title="Broke a staked treaty!">
                        <img src={BADGE_OATHBREAKER} alt="Oathbreaker" className="badge-sprite" />
                        Oathbreaker
                      </span>
                    )}
                    {selectedTile.deedTokenId !== null && (
                      <span className="badge" style={{ background: '#2b2554', color: '#5eead4' }}>
                        Deed #{selectedTile.deedTokenId}
                      </span>
                    )}
                    <span className="badge" style={{ background: '#3b1c7a', color: '#fef08a' }}>
                      {selectedTile.garrisonCommitment && (
                        <img src={FX_ZK_SHIELD} alt="ZK Sealed" className="badge-sprite" />
                      )}
                      Threat T{selectedTile.threatTier}
                    </span>
                    {isRival && selectedTile.visibility === 'explored' && (
                      <span
                        className="badge"
                        style={{
                          background: 'rgba(51, 65, 85, 0.92)',
                          color: '#fde68a',
                          borderColor: 'rgba(251, 191, 36, 0.5)',
                        }}
                        title="Outside active vision — troop reserves, traps, or Threat Tier may have changed since your last visit."
                      >
                        <EyeOff size={10} color="#fde68a" />
                        Last Seen (Stale Intel)
                      </span>
                    )}
                    {(() => {
                      const shieldUntil = (selectedTile as ScaledTileState).spawnShieldUntil;
                      if (!shieldUntil || shieldUntil <= nowMs) return null;
                      const secsLeft = Math.max(1, Math.ceil((shieldUntil - nowMs) / 1000));
                      return (
                        <span
                          className="spawn-veil-pill"
                          title="PvP protected — attacking a rival or Rift drops your shield"
                          aria-label={`Spawn Veil ${secsLeft}s remaining: PvP protected, attacking a rival or Rift drops your shield`}
                        >
                          <Shield size={11} color="#fde047" />
                          <span>Spawn Veil · {secsLeft}s</span>
                        </span>
                      );
                    })()}
                    {domainLinks > 0 && (
                      <span
                        className="badge"
                        style={{ background: '#0f766e', color: '#ccfbf1', borderColor: '#2dd4bf' }}
                        title="Connected Domain bonus from adjacent owned hexes (+10% Gold & +8% Def per link, capped at 3)"
                      >
                        {Math.min(3, domainLinks)} Link{domainLinks === 1 ? '' : 's'} +{Math.min(3, domainLinks) * 10}%g
                      </span>
                    )}
                    {isMine && savedWitness && savedWitness.trap === 3 ? (
                      <span
                        className="decoy-bluff-pill"
                        title={TRAP_SPECS[3].desc}
                      >
                        <img
                          src={TRAP_ICONS[3]}
                          alt={TRAP_SPECS[3].name}
                          className="pixel-art"
                          style={{ width: 15, height: 15, flexShrink: 0 }}
                        />
                        <span>
                          Bluff Active — Rivals see Threat T{selectedTile.threatTier} (Real: T
                          {computeThreatTier(savedWitness.squad, 0)})
                        </span>
                      </span>
                    ) : (
                      isMine &&
                      savedWitness &&
                      savedWitness.trap > 0 &&
                      TRAP_ICONS[savedWitness.trap] && (
                        <span
                          className="badge"
                          style={{ background: '#500724', color: '#fbcfe8', borderColor: '#f472b6' }}
                          title={TRAP_SPECS[savedWitness.trap].desc}
                        >
                          <img
                            src={TRAP_ICONS[savedWitness.trap]}
                            alt={TRAP_SPECS[savedWitness.trap].name}
                            className="pixel-art"
                            style={{ width: 15, height: 15 }}
                          />
                          {TRAP_SPECS[savedWitness.trap].name}
                        </span>
                      )
                    )}
                    {equippedRelic && (
                      <span
                        className="badge"
                        style={{ background: '#3b1c7a', color: '#fde047', borderColor: '#fbbf24' }}
                        title={equippedRelic.bonusText}
                      >
                        <img
                          src={RELIC_ICONS[equippedRelic.kind]}
                          alt={equippedRelic.name}
                          className="pixel-art"
                          style={{ width: 15, height: 15 }}
                        />
                        {equippedRelic.name}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="badge" style={{ background: '#262048', color: '#cbd5e1' }}>
                    Unclaimed Wilds • {totalSquadUnits(selectedTile.neutralGuards)} Neutral Critters
                  </span>
                )}
              </div>

              {hasStronghold && (onPlaceBeacon || onBroadcastLocation) && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 3,
                    marginTop: 3,
                    paddingTop: 3,
                    borderTop: '1px solid rgba(255,255,255,0.08)',
                    flexWrap: 'nowrap',
                  }}
                >
                  {(() => {
                    const isWarband = Boolean(myLord?.warbandId);
                    const baseTip = isWarband
                      ? 'Share a live beacon ping with your Warband (60s)'
                      : 'Personal map pin — join a Warband to share pings with allies';
                    const exposedEntry = (snapshot?.exposedHexes ?? []).find(
                      (e) => e.q === selectedTile.q && e.r === selectedTile.r && e.expiresAt > nowMs,
                    );
                    const canShowExposeBtn = !exposedEntry && !isMine && Boolean(onBroadcastLocation);
                    const showFourthChip = Boolean(exposedEntry || canShowExposeBtn);
                    const gold = myLord?.gold ?? 0;
                    const cantAffordExpose = gold < BROADCAST_LOCATION_COST;
                    const chips: Array<{
                      kind: BeaconKind;
                      label: string;
                      color: string;
                      border: string;
                      bg: string;
                      icon: React.ReactNode;
                      tip: string;
                    }> = [
                      {
                        kind: 'rally',
                        label: showFourthChip ? 'Rally' : 'Ping Rally',
                        color: '#fde68a',
                        border: 'rgba(251, 191, 36, 0.45)',
                        bg: 'rgba(120, 53, 15, 0.42)',
                        icon: <Flag size={10} color="#fbbf24" />,
                        tip: `${baseTip}. Rally allies here for +20% Warband Rally!`,
                      },
                      {
                        kind: 'rift',
                        label: showFourthChip ? 'Rift' : 'Ping Rift',
                        color: '#f5d0fe',
                        border: 'rgba(232, 121, 249, 0.45)',
                        bg: 'rgba(112, 26, 117, 0.42)',
                        icon: <Flame size={10} color="#e879f9" />,
                        tip: `${baseTip}. Mark a Rift Dungeon location.`,
                      },
                      {
                        kind: 'danger',
                        label: showFourthChip ? 'Danger' : 'Ping Danger',
                        color: '#fecdd3',
                        border: 'rgba(251, 113, 133, 0.45)',
                        bg: 'rgba(136, 19, 55, 0.42)',
                        icon: <AlertTriangle size={10} color="#fb7185" />,
                        tip: `${baseTip}. Warn allies about enemy threats or traps.`,
                      },
                    ];
                    return (
                      <>
                        {onPlaceBeacon &&
                          chips.map((chip) => (
                            <button
                              key={chip.kind}
                              type="button"
                              disabled={busy}
                              title={chip.tip}
                              onClick={() => void onPlaceBeacon(selectedTile.q, selectedTile.r, chip.kind)}
                              style={{
                                flex: 1,
                                minWidth: 0,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 3,
                                padding: '2px 4px',
                                borderRadius: 6,
                                border: `1px solid ${chip.border}`,
                                background: chip.bg,
                                color: chip.color,
                                fontSize: showFourthChip ? 9 : 9.5,
                                fontWeight: 700,
                                lineHeight: 1.2,
                                cursor: busy ? 'not-allowed' : 'pointer',
                                whiteSpace: 'nowrap',
                                opacity: busy ? 0.6 : 1,
                              }}
                            >
                              {chip.icon}
                              {chip.label}
                            </button>
                          ))}
                        {exposedEntry ? (
                          <span
                            title={`Exposed to the entire Realm by ${exposedEntry.exposedByCallsign}`}
                            style={{
                              flex: '1.15 1 0',
                              minWidth: 0,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 3,
                              padding: '2px 4px',
                              borderRadius: 6,
                              border: '1px solid rgba(251, 113, 133, 0.72)',
                              background: 'rgba(159, 18, 57, 0.62)',
                              color: '#fecdd3',
                              fontSize: 9,
                              fontWeight: 700,
                              lineHeight: 1.2,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <Radio size={10} color="#fb7185" />
                            <span className="mono">
                              Exposed · {Math.max(1, Math.ceil((exposedEntry.expiresAt - nowMs) / 1000))}s
                            </span>
                          </span>
                        ) : (
                          canShowExposeBtn && (
                            <button
                              type="button"
                              disabled={busy || cantAffordExpose}
                              title={`Broadcast this hex's coordinates to every Lord on the shard for 3 min (${BROADCAST_LOCATION_COST}g, 60s cooldown) — keeps ZK garrison hidden`}
                              onClick={() => void onBroadcastLocation?.(selectedTile.q, selectedTile.r)}
                              style={{
                                flex: '1.2 1 0',
                                minWidth: 0,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 3,
                                padding: '2px 4px',
                                borderRadius: 6,
                                border: '1px solid rgba(244, 63, 94, 0.55)',
                                background: cantAffordExpose ? 'rgba(51, 65, 85, 0.45)' : 'rgba(136, 19, 55, 0.56)',
                                color: cantAffordExpose ? '#94a3b8' : '#fda4af',
                                fontSize: 9,
                                fontWeight: 700,
                                lineHeight: 1.2,
                                cursor: busy || cantAffordExpose ? 'not-allowed' : 'pointer',
                                whiteSpace: 'nowrap',
                                opacity: busy || cantAffordExpose ? 0.65 : 1,
                              }}
                            >
                              <Radio size={10} color={cantAffordExpose ? '#94a3b8' : '#fb7185'} />
                              Expose {BROADCAST_LOCATION_COST}g
                            </button>
                          )
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* === 1-CLICK QUICK ACTION: STEALTH MARCH / RAID RIFT / REINFORCE === */}
            {(isFriendlyTarget || isRival || Boolean(selectedRift)) && strongestInRangeOrigin && quickSquad && quickSquadTotal >= 2 && (() => {
              const dist = hexDistance(
                strongestInRangeOrigin.q,
                strongestInRangeOrigin.r,
                selectedTile.q,
                selectedTile.r,
              );
              const isTelegraphRift = Boolean(selectedRift && selectedRift.status === 'telegraph' && !isFriendlyTarget);
              const isOpenRiftRaid = Boolean(selectedRift && selectedRift.status === 'open' && !isFriendlyTarget);

              // Friendly tile / Warband / Claimed Rift -> 1-Click Reinforcements!
              if (isFriendlyTarget) {
                const useCompactReinforce = isMine && !selectedRift;
                if (useCompactReinforce) {
                  return (
                    <div
                      className="quick-action-card reinforce"
                      style={{
                        padding: '5px 8px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div className="font-display" style={{ fontSize: 11.5, fontWeight: 700, color: '#6ee7b7', display: 'flex', alignItems: 'center', gap: 4, lineHeight: 1.15 }}>
                          <Send size={11} /> Pull Reinforcements
                        </div>
                        <div style={{ fontSize: 10, color: '#a7f3d0', marginTop: 1, lineHeight: 1.15 }}>
                          From ({strongestInRangeOrigin.q},{strongestInRangeOrigin.r}) · {strongestInRangeOrigin.reserveUnits} reserve · {dist} hex
                        </div>
                      </div>
                      <button
                        className="btn-chunky btn-mint btn-sm"
                        style={{ flexShrink: 0, padding: '4px 8px', fontSize: 11 }}
                        disabled={busy}
                        onClick={() =>
                          void onLaunchStealthMarch(
                            strongestInRangeOrigin.q,
                            strongestInRangeOrigin.r,
                            selectedTile.q,
                            selectedTile.r,
                            quickSquad,
                            strongestInRangeOrigin.reserveUnits,
                          )
                        }
                      >
                        <Send size={11} /> +{quickSquadTotal}
                      </button>
                    </div>
                  );
                }

                return (
                  <div className="quick-action-card reinforce">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#6ee7b7', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Send size={14} /> Supply Line Reinforce
                      </span>
                      <span className="odds-badge strong">
                        From ({strongestInRangeOrigin.q},{strongestInRangeOrigin.r}) · {dist} hex
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: '#d1fae5', marginTop: 4 }}>
                      Ferry critters from ({strongestInRangeOrigin.q},{strongestInRangeOrigin.r}) ({strongestInRangeOrigin.reserveUnits} reserve) with zero self-combat!
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 7 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {UNIT_KEYS.map((uk) =>
                          quickSquad[uk] > 0 ? (
                            <span
                              key={uk}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                                background: 'rgba(10,18,24,0.72)',
                                borderRadius: 99,
                                padding: '2px 6px 2px 2px',
                                fontSize: 10.5,
                              }}
                            >
                              <img src={UNIT_PORTRAITS[uk]} alt={UNIT_SPECS[uk].name} className="monster-avatar-sm" style={{ width: 16, height: 16 }} />
                              <b style={{ color: UNIT_SPECS[uk].color }}>{quickSquad[uk]}</b>
                            </span>
                          ) : null,
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                        {[0.5, 0.75, 1.0].map((r) => (
                          <button
                            key={r}
                            className={`btn-chunky btn-sm ${quickRatio === r ? 'btn-mint' : 'btn-slate'}`}
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() => setQuickRatio(r)}
                          >
                            {r === 1 ? 'ALL' : `${Math.round(r * 100)}%`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <button
                      className="btn-chunky btn-mint"
                      style={{ width: '100%', marginTop: 8, padding: '8px 12px', fontSize: 12.5 }}
                      disabled={busy}
                      onClick={() =>
                        void onLaunchStealthMarch(
                          strongestInRangeOrigin.q,
                          strongestInRangeOrigin.r,
                          selectedTile.q,
                          selectedTile.r,
                          quickSquad,
                          strongestInRangeOrigin.reserveUnits,
                        )
                      }
                    >
                      <Send size={14} /> Send Reinforcements from ({strongestInRangeOrigin.q},{strongestInRangeOrigin.r}) · +{quickSquadTotal}
                    </button>
                  </div>
                );
              }

              // Unowned / Open Rift / Rival Keep -> 1-Click Quick Stealth March Here!
              if (isTelegraphRift) {
                return (
                  <div className="quick-action-card rift">
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#fbcfe8', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Timer size={14} color="#fde047" />
                      <span>
                        Rift Telegraphing — opens in {Math.max(0, Math.ceil(((selectedRift?.opensAt ?? nowMs) - nowMs) / 1000))}s!
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: '#e9d5ff', marginTop: 3 }}>
                      Your strongest Keep ({strongestInRangeOrigin.q},{strongestInRangeOrigin.r}) is in range ({dist} hex) with {strongestInRangeOrigin.reserveUnits} critters ready!
                    </div>
                  </div>
                );
              }

              const odds = quickOdds;
              return (
                <div className={`quick-action-card ${isOpenRiftRaid ? 'rift' : ''}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: isOpenRiftRaid ? '#fbcfe8' : '#fef08a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Zap size={14} color={isOpenRiftRaid ? '#f472b6' : '#fbbf24'} />
                      {isOpenRiftRaid ? 'Quick Rift Raid' : isRival ? 'Quick Stealth Siege' : 'Quick Stealth March Here'}
                    </span>
                    <span style={{ fontSize: 10.5, color: '#e2e8f0', fontWeight: 600 }}>
                      ({strongestInRangeOrigin.q},{strongestInRangeOrigin.r}) · {dist} hex
                    </span>
                  </div>

                  {isRival && hasFreshIntelOnSelected && (
                    <div
                      style={{
                        marginTop: 5,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '3px 8px',
                        borderRadius: 99,
                        background: 'rgba(13, 148, 136, 0.25)',
                        border: '1px solid #2dd4bf',
                        color: '#5eead4',
                        fontSize: 10.5,
                        fontWeight: 700,
                      }}
                    >
                      <Eye size={11} /> Intel Ready: +10% ATK · -50% Trap
                    </div>
                  )}

                  <MarchLogisticsNote
                    dist={dist}
                    barracksLevel={strongestInRangeOrigin.structures.barracks}
                  />

                  {odds && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                      <span className={`odds-badge ${odds.tier}`}>
                        {odds.tier === 'unknown'
                          ? odds.label
                          : `${odds.atkPow} PWR vs ${odds.defPow} PWR · ${odds.label}`}
                      </span>
                      <div style={{ display: 'flex', gap: 3 }}>
                        {[0.5, 0.75, 1.0].map((r) => (
                          <button
                            key={r}
                            className={`btn-chunky btn-sm ${quickRatio === r ? 'btn-gold' : 'btn-slate'}`}
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() => setQuickRatio(r)}
                          >
                            {r === 1 ? 'ALL' : `${Math.round(r * 100)}%`}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                    {UNIT_KEYS.map((uk) =>
                      quickSquad[uk] > 0 ? (
                        <span
                          key={uk}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            background: 'rgba(12,9,28,0.72)',
                            borderRadius: 99,
                            padding: '2px 6px 2px 2px',
                            fontSize: 10.5,
                          }}
                        >
                          <img src={UNIT_PORTRAITS[uk]} alt={UNIT_SPECS[uk].name} className="monster-avatar-sm" style={{ width: 16, height: 16 }} />
                          <b style={{ color: UNIT_SPECS[uk].color }}>{quickSquad[uk]}</b>
                        </span>
                      ) : null,
                    )}
                    <span style={{ fontSize: 10.5, color: '#cbd5e1', alignSelf: 'center', marginLeft: 3 }}>
                      ({quickSquadTotal}/{strongestInRangeOrigin.reserveUnits})
                    </span>
                  </div>

                  <button
                    className={`btn-chunky ${isOpenRiftRaid ? 'btn-pink' : 'btn-orange'}`}
                    style={{ width: '100%', marginTop: 8, padding: '9px 12px', fontSize: 13 }}
                    disabled={busy}
                    onClick={() =>
                      void onLaunchStealthMarch(
                        strongestInRangeOrigin.q,
                        strongestInRangeOrigin.r,
                        selectedTile.q,
                        selectedTile.r,
                        quickSquad,
                        strongestInRangeOrigin.reserveUnits,
                      )
                    }
                  >
                    <Swords size={15} />
                    {isOpenRiftRaid
                      ? `1-Click Raid Rift (${quickSquadTotal} Critters · ZK)`
                      : isRival
                        ? `1-Click Stealth Siege (${quickSquadTotal} Critters · ZK)`
                        : `1-Click Expand Here (${quickSquadTotal} Critters · ZK)`}
                  </button>
                </div>
              );
            })()}

            {/* === RIFT DUNGEON CARD (if active on this tile) === */}
            {selectedRift && (
              <div
                className="game-card"
                style={{
                  padding: 12,
                  borderColor: selectedRift.status === 'claimed' ? '#2dd4bf' : '#f472b6',
                  background:
                    'linear-gradient(135deg, rgba(236,72,153,0.18) 0%, rgba(126,34,206,0.22) 100%)',
                }}
              >
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <img
                    src={selectedRift.status === 'claimed' ? LOOT_CHEST_SPRITE : getRiftSprite(selectedRift.tier)}
                    alt={`Tier ${selectedRift.tier} Rift`}
                    className="pixel-art float-bob"
                    style={{
                      width: 56,
                      height: 56,
                      flexShrink: 0,
                      filter: 'drop-shadow(0 3px 0 #0e0a20)',
                    }}
                  />
                  <div style={{ flex: 1 }}>
                    <div className="font-display" style={{ fontSize: 15, fontWeight: 700, color: '#fbcfe8', display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <span>{selectedRift.name}</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 1 }} aria-label={`Tier ${selectedRift.tier}`}>
                        {Array.from({ length: selectedRift.tier }).map((_, i) => (
                          <Star key={i} size={12} fill="#fde047" color="#fde047" />
                        ))}
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: '#e2e8f0', marginTop: 2 }}>
                      Status: <b style={{ color: '#fde047' }}>{selectedRift.status.toUpperCase()}</b> •{' '}
                      Essence Pool: <b style={{ color: '#5eead4' }}>{Math.floor(selectedRift.accumulatedEssence)}</b>
                    </div>
                    <div style={{ fontSize: 11, color: '#c4b5fd', marginTop: 2 }}>
                      <Timer size={11} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />
                      {selectedRift.status === 'telegraph'
                        ? `Opens in ${Math.max(0, Math.ceil((selectedRift.opensAt - nowMs) / 1000))}s (anti-bot telegraph!)`
                        : `Collapses in ${Math.max(0, Math.ceil((selectedRift.collapsesAt - nowMs) / 1000))}s`}
                    </div>
                  </div>
                </div>

                {warbandRallyAllyTile && (
                  <div className="warband-rally-badge" title={`Warband ally owns (${warbandRallyAllyTile.q},${warbandRallyAllyTile.r}) within 2 hexes!`}>
                    <img src={BADGE_WARBAND} alt="Warband Rally" className="badge-sprite" />
                    <span>Warband Rally +20% ATK</span>
                    <span className="mono" style={{ marginLeft: 'auto', fontSize: 9.5, color: '#a5f3fc' }}>
                      Ally ({warbandRallyAllyTile.q},{warbandRallyAllyTile.r})
                    </span>
                  </div>
                )}

                <div style={{ fontSize: 11.5, color: '#cbd5e1', marginTop: 8 }}>
                  {selectedRift.claimer ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <img
                        src={getRiftSprite(selectedRift.tier)}
                        alt="Rift"
                        className="pixel-art"
                        style={{ width: 20, height: 20 }}
                      />
                      <span>
                        Held by:{' '}
                        <b style={{ color: snapshot?.lords[selectedRift.claimer]?.color || '#5eead4' }}>
                          {snapshot?.lords[selectedRift.claimer]?.callsign || shortAddress(selectedRift.claimer)}
                        </b>
                      </span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <img
                        src={MOB_SPRITES[getRiftMobKind(selectedRift.tier)]}
                        alt={MOB_LABELS[getRiftMobKind(selectedRift.tier)]}
                        className="pixel-art float-bob"
                        style={{ width: 32, height: 32, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
                      />
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                        {UNIT_KEYS.map((uk) => (
                          <span
                            key={uk}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              background: 'rgba(12,9,28,0.6)',
                              borderRadius: 99,
                              padding: '2px 7px 2px 3px',
                              fontSize: 11,
                            }}
                          >
                            <img src={UNIT_PORTRAITS[uk]} alt={UNIT_SPECS[uk].name} className="monster-avatar-sm" style={{ width: 18, height: 18 }} />
                            <b>{selectedRift.guardians[uk]}</b>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {selectedRift.status === 'claimed' && selectedRift.claimer === myAddress && (() => {
                  const delveInfo = selectedRift as RiftDungeon & {
                    delveChoice?: 'smash_boss' | 'sneak_vault' | null;
                    delveOutcome?: string | null;
                    relicBonusBps?: number;
                    claimedAt?: number;
                  };
                  const tier = selectedRift.tier;
                  const claimedAt = delveInfo.claimedAt;
                  const hasClaimedAt = typeof claimedAt === 'number' && claimedAt > 0;
                  const holdElapsedMs = hasClaimedAt ? Math.max(0, nowMs - claimedAt) : 0;
                  const delveUnlockSecs = hasClaimedAt
                    ? Math.max(0, Math.ceil((10_000 - holdElapsedMs) / 1000))
                    : 0;
                  const delveLocked = delveUnlockSecs > 0;

                  if (delveInfo.delveChoice) {
                    return (
                      <div className="delve-complete-badge">
                        <CheckCircle2 size={15} color="#5eead4" style={{ flexShrink: 0, marginTop: 1 }} />
                        <div style={{ minWidth: 0 }}>
                          <div className="font-display" style={{ fontSize: 11.5, fontWeight: 700, color: '#fef08a' }}>
                            Rift Delve Complete ({delveInfo.delveChoice === 'smash_boss' ? 'Vault Boss' : 'Side-Vault'})
                          </div>
                          <div style={{ fontSize: 11, color: '#ccfbf1', marginTop: 1, lineHeight: 1.3 }}>
                            {delveInfo.delveOutcome || 'Bonus loot claimed!'}
                          </div>
                        </div>
                      </div>
                    );
                  }
                  const smashGold = 45 * tier;
                  const smashEss = 30 * tier;
                  const sneakGold = 28 * tier;
                  const sneakEss = 15 * tier;
                  return (
                    <div className="delve-gambit-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span className="font-display" style={{ fontSize: 12.5, fontWeight: 700, color: '#fef08a', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Sparkles size={13} color="#fde047" />
                          Rift Delve Gambit
                        </span>
                        <span
                          className="badge"
                          style={{
                            background: delveLocked ? '#78350f' : '#3b1c7a',
                            color: delveLocked ? '#fde047' : '#e9d5ff',
                            fontSize: 9.5,
                            padding: '1px 6px',
                          }}
                        >
                          {delveLocked ? `Unlocks in ${delveUnlockSecs}s` : '1× per Rift'}
                        </span>
                      </div>
                      <div className="delve-choices-grid">
                        <button
                          type="button"
                          className="delve-choice-btn smash"
                          disabled={busy || delveLocked}
                          onClick={() => void onDelveRift(selectedRift.id, 'smash_boss')}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <img src={FX_SWORDS} alt="Smash Boss" className="pixel-art" style={{ width: 18, height: 18 }} />
                            <span className="font-display" style={{ fontSize: 11.5, fontWeight: 700, color: '#fed7aa' }}>
                              Smash Vault Boss
                            </span>
                          </div>
                          <div style={{ fontSize: 9.5, color: '#fef08a', fontWeight: 600 }}>
                            +{smashGold}g · +{smashEss}e
                          </div>
                          <div style={{ fontSize: 9, color: '#e9d5ff', lineHeight: 1.25 }}>
                            {delveLocked ? `Hold ${delveUnlockSecs}s to unlock` : 'drand risk/reward · +Empowered Relic!'}
                          </div>
                        </button>
                        <button
                          type="button"
                          className="delve-choice-btn sneak"
                          disabled={busy || delveLocked}
                          onClick={() => void onDelveRift(selectedRift.id, 'sneak_vault')}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <img src={LOOT_CHEST_SPRITE} alt="Sneak Side-Vault" className="pixel-art" style={{ width: 18, height: 18 }} />
                            <span className="font-display" style={{ fontSize: 11.5, fontWeight: 700, color: '#99f6e4' }}>
                              Sneak Side-Vault
                            </span>
                          </div>
                          <div style={{ fontSize: 9.5, color: '#fef08a', fontWeight: 600 }}>
                            +{sneakGold}g · +{sneakEss}e
                          </div>
                          <div style={{ fontSize: 9, color: '#ccfbf1', lineHeight: 1.25 }}>
                            {delveLocked ? `Hold ${delveUnlockSecs}s to unlock` : 'Zero casualties · +20s Rift Stability!'}
                          </div>
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {(() => {
                  const isMyClaimed = selectedRift.status === 'claimed' && selectedRift.claimer === myAddress;
                  const claimedAt = (selectedRift as RiftDungeon & { claimedAt?: number }).claimedAt;
                  const hasClaimedAt = typeof claimedAt === 'number' && claimedAt > 0;
                  const isCollapsedReady = nowMs >= selectedRift.collapsesAt;
                  const totalDuration = hasClaimedAt ? Math.max(1, selectedRift.collapsesAt - claimedAt) : 0;
                  const holdElapsedMs = hasClaimedAt ? Math.max(0, nowMs - claimedAt) : 0;
                  const minHoldMs = totalDuration * 0.25;
                  const hasSurge = selectedRift.surgeCount >= 1;
                  const earlyUnlockSecs =
                    isMyClaimed && hasClaimedAt && !isCollapsedReady && !hasSurge
                      ? Math.max(0, Math.ceil((minHoldMs - holdElapsedMs) / 1000))
                      : 0;
                  const extractLocked = earlyUnlockSecs > 0;
                  const riftExtra = selectedRift as RiftDungeon & {
                    delveChoice?: 'smash_boss' | 'sneak_vault' | null;
                    relicBonusBps?: number;
                  };
                  const isEmpoweredRift =
                    Boolean(riftExtra.relicBonusBps && riftExtra.relicBonusBps > 0) ||
                    riftExtra.delveChoice === 'smash_boss';

                  return (
                    <>
                      <div style={{ display: 'flex', gap: 6, marginTop: 9 }}>
                        {selectedRift.claimer === myAddress && (
                          <button
                            className="btn-chunky btn-gold btn-sm"
                            style={{ flex: 1 }}
                            disabled={busy || extractLocked}
                            title={
                              !isCollapsedReady && isEmpoweredRift
                                ? 'Early extract skips Empowered Relic NFT — wait for full collapse to mint it!'
                                : undefined
                            }
                            onClick={() => onClaimRiftCollapse(selectedRift.id)}
                          >
                            <img src={LOOT_CHEST_SPRITE} alt="Loot" className="pixel-art" style={{ width: 18, height: 18 }} />
                            {isCollapsedReady
                              ? 'Claim Collapse (100% + Relic!)'
                              : extractLocked
                                ? `Early Extract in ${earlyUnlockSecs}s (or 1 Surge)`
                                : 'Early Extract (50% · No Relic)'}
                          </button>
                        )}
                        {hasStronghold &&
                          selectedRift.status !== 'telegraph' &&
                          selectedRift.claimer !== myAddress &&
                          !showQuickRiftRaidCard && (
                          <button
                            className="btn-chunky btn-pink btn-sm"
                            style={{ flex: 1 }}
                            disabled={busy}
                            onClick={() => onQuickTargetTile(selectedRift.q, selectedRift.r)}
                          >
                            <img src={FX_SWORDS} alt="Raid" className="badge-sprite" /> Raid Rift from My Keep
                          </button>
                        )}
                      </div>
                      {isMyClaimed && (
                        <div
                          style={{
                            fontSize: 10,
                            color: !isCollapsedReady && isEmpoweredRift ? '#fde047' : '#cbd5e1',
                            marginTop: 5,
                            textAlign: 'center',
                            lineHeight: 1.3,
                          }}
                        >
                          {!isCollapsedReady && isEmpoweredRift
                            ? 'Early extract skips Empowered Relic NFT — wait for full collapse to mint it!'
                            : 'Early Extract: 50% Gold/Ess (No Relic) · Full Collapse: 100% + SEP-50 Relic'}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            )}

            {/* === ACTIVE RIFT WHEN PLAYER HAS NO KEEP YET (NEVER show Claim Stronghold!) === */}
            {!selectedTile.owner && !hasStronghold && selectedRift && (
              <div className="game-card" style={{ padding: 13, borderColor: '#f472b6' }}>
                <div className="font-display" style={{ fontSize: 14, fontWeight: 700, color: '#fbcfe8', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Sparkles size={15} color="#f472b6" />
                  <span>Active Rift Dungeon</span>
                </div>
                <p style={{ fontSize: 12, color: '#e2e8f0', marginTop: 5, lineHeight: 1.45 }}>
                  Active Rift Dungeon — Drop your Keep nearby first, then raid it!
                </p>
                <button
                  type="button"
                  className="btn-chunky btn-mint"
                  style={{ width: '100%', marginTop: 10, padding: '10px 14px', fontSize: 13.5 }}
                  disabled={busy || !onDropKeepNearby}
                  onClick={() => onDropKeepNearby?.()}
                >
                  <Castle size={15} />
                  Drop Keep Nearby
                </button>
              </div>
            )}

            {/* === CLAIM STRONGHOLD (Empty Non-Rift Tile & Player Has No Stronghold Yet) === */}
            {!selectedTile.owner && !hasStronghold && !selectedRift && (() => {
              const bondCost = (snapshot as (RealmSnapshot & { bondCost?: number }) | null)?.bondCost ?? 60;
              const needsRebirthRelief = Boolean(myLord && myLord.gold < bondCost);
              return (
                <div className="game-card" style={{ padding: 13, borderColor: needsRebirthRelief ? '#fde047' : '#2dd4bf' }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <img
                      src={getKeepSprite(1)}
                      alt="Starter Critter Keep"
                      className="pixel-art float-bob"
                      style={{
                        width: 54,
                        height: 54,
                        flexShrink: 0,
                        filter: 'drop-shadow(0 3px 0 #0e0a20)',
                      }}
                    />
                    <div>
                      <div className="font-display" style={{ fontSize: 15, fontWeight: 700, color: '#5eead4' }}>
                        Plant Your Critter Keep
                      </div>
                      <div style={{ fontSize: 11.5, color: '#cbd5e1', marginTop: 2, lineHeight: 1.35 }}>
                        Claim this clearing to mint your Land Deed and seal your starter squad with a local ZK proof.
                      </div>
                    </div>
                  </div>
                  <button
                    className="btn-chunky btn-mint"
                    style={{ width: '100%', marginTop: 11, padding: '10px 14px', fontSize: 13.5 }}
                    disabled={busy}
                    onClick={() => onClaimStronghold(selectedTile.q, selectedTile.r)}
                  >
                    <Castle size={16} />{' '}
                    {needsRebirthRelief
                      ? `Drop Keep at (${selectedTile.q},${selectedTile.r}) — Free`
                      : `Drop Keep at (${selectedTile.q},${selectedTile.r})`}
                  </button>
                  {needsRebirthRelief && (
                    <div
                      style={{
                        marginTop: 7,
                        padding: '5px 8px',
                        borderRadius: 8,
                        background: 'rgba(250,204,21,0.14)',
                        border: '1px solid rgba(250,204,21,0.45)',
                        color: '#fef08a',
                        fontSize: 11,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                      }}
                    >
                      <Sparkles size={13} color="#fde047" />
                      Rebirth Relief: Free Keep Bond
                    </div>
                  )}
                </div>
              );
            })()}

            {/* === EXPAND INTO DISCOVERED NEUTRAL HEX (Already Own a Keep — ONE Clear March & Capture Action) === */}
            {!selectedTile.owner && hasStronghold && !selectedRift && (
              <div className="game-card" style={{ padding: 12, borderColor: '#fb923c' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                  <img
                    src={getNeutralMobSprite(selectedTile.q, selectedTile.r)}
                    alt={MOB_LABELS[getNeutralMobKind(selectedTile.q, selectedTile.r)]}
                    className="pixel-art float-bob"
                    style={{ width: 38, height: 38, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="font-display" style={{ fontSize: 14, fontWeight: 700, color: '#fde047' }}>
                      Neutral Borderlands
                    </div>
                    <div style={{ fontSize: 11, color: '#cbd5e1' }}>
                      {selectedTile.visibility === 'explored'
                        ? 'Last seen outside active vision — move closer to scout live counts.'
                        : (
                          <>
                            Wild <b>{MOB_LABELS[getNeutralMobKind(selectedTile.q, selectedTile.r)]}</b> pack
                          </>
                        )}
                    </div>
                    {selectedTile.visibility !== 'explored' && packCounterInfo && (
                      <div style={{ fontSize: 10.5, color: UNIT_SPECS[packCounterInfo.counter].color, fontWeight: 700, marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Swords size={11} />
                        <span>{packCounterInfo.tip}</span>
                      </div>
                    )}
                  </div>
                </div>

                {selectedTile.visibility !== 'explored' && totalSquadUnits(selectedTile.neutralGuards) > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                    {UNIT_KEYS.map((uk) =>
                      selectedTile.neutralGuards[uk] > 0 ? (
                        <span
                          key={uk}
                          title={UNIT_SPECS[uk].name}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            background: 'rgba(12,9,28,0.65)',
                            borderRadius: 99,
                            padding: '2px 8px 2px 3px',
                            fontSize: 11,
                          }}
                        >
                          <img src={UNIT_PORTRAITS[uk]} alt={UNIT_SPECS[uk].name} className="monster-avatar-sm" style={{ width: 18, height: 18 }} />
                          <b style={{ color: UNIT_SPECS[uk].color }}>{selectedTile.neutralGuards[uk]}</b>
                        </span>
                      ) : null,
                    )}
                  </div>
                )}

                {strongestInRangeOrigin && quickSquad && quickSquadTotal >= 1 ? (() => {
                  const dist = hexDistance(
                    strongestInRangeOrigin.q,
                    strongestInRangeOrigin.r,
                    selectedTile.q,
                    selectedTile.r,
                  );
                  const oddsLabel = quickOdds
                    ? quickOdds.tier === 'strong'
                      ? 'Favored'
                      : quickOdds.tier === 'close'
                        ? 'Close'
                        : 'Risky'
                    : null;
                  return (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 9, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          {quickOdds && (
                            <span className={`odds-badge ${quickOdds.tier}`}>
                              {quickOdds.atkPow} vs {quickOdds.defPow} · {quickOdds.label}
                            </span>
                          )}
                          <span className="mono" style={{ fontSize: 9.5, color: '#94a3b8' }}>
                            {dist} hex
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: 3 }}>
                          {[0.5, 0.75, 1.0].map((r) => (
                            <button
                              key={r}
                              type="button"
                              className={`btn-chunky btn-sm ${quickRatio === r ? 'btn-gold' : 'btn-slate'}`}
                              style={{ padding: '2px 6px', fontSize: 10 }}
                              onClick={() => setQuickRatio(r)}
                            >
                              {r === 1 ? 'ALL' : `${Math.round(r * 100)}%`}
                            </button>
                          ))}
                        </div>
                      </div>
                      <MarchLogisticsNote
                        dist={dist}
                        barracksLevel={strongestInRangeOrigin.structures.barracks}
                      />
                      <button
                        type="button"
                        className="btn-chunky btn-orange"
                        style={{ width: '100%', marginTop: 9, padding: '9px 12px', fontSize: 13 }}
                        disabled={busy}
                        onClick={() =>
                          void onLaunchStealthMarch(
                            strongestInRangeOrigin.q,
                            strongestInRangeOrigin.r,
                            selectedTile.q,
                            selectedTile.r,
                            quickSquad,
                            strongestInRangeOrigin.reserveUnits,
                          )
                        }
                      >
                        <Swords size={15} />
                        March &amp; Capture ({oddsLabel ? `${oddsLabel} · ` : ''}{quickSquadTotal} Critters)
                      </button>
                    </>
                  );
                })() : (
                  <button
                    type="button"
                    className="btn-chunky btn-slate btn-sm"
                    style={{ width: '100%', marginTop: 9 }}
                    disabled
                  >
                    <Compass size={13} />
                    Need an owned Keep within {maxMarchRange} hexes (2+ critters)
                  </button>
                )}
              </div>
            )}

            {/* === WARBAND ALLY SHARED VISION INTEL === */}
            {isWarbandAlly && selectedTile.owner && (
              <div className="game-card warband-ally-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className="font-display" style={{ fontSize: 14, fontWeight: 700, color: '#67e8f9', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <img src={BADGE_WARBAND} alt="Warband Ally" className="pixel-art" style={{ width: 20, height: 20 }} />
                    Warband Ally Intel
                  </span>
                  <span className="badge" style={{ background: '#0e7490', color: '#cffafe', borderColor: '#22d3ee', fontSize: 9.5 }}>
                    ALLY · SHARED VISION
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: '#e0f2fe', lineHeight: 1.4 }}>
                  Your Warband shares live vision on <b>{ownerLord?.callsign || shortAddress(selectedTile.owner)}</b>&apos;s Keep — no fog-of-war veil!
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
                  <div className="ally-stat-box">
                    <div className="mono" style={{ fontSize: 13, fontWeight: 700, color: '#67e8f9' }}>
                      Lv{selectedTile.structures.keep}
                    </div>
                    <div style={{ fontSize: 9.5, color: '#94a3b8' }}>Keep</div>
                  </div>
                  <div className="ally-stat-box">
                    <div className="mono" style={{ fontSize: 13, fontWeight: 700, color: '#fde047' }}>
                      T{selectedTile.threatTier}
                    </div>
                    <div style={{ fontSize: 9.5, color: '#94a3b8' }}>Threat</div>
                  </div>
                  <div className="ally-stat-box">
                    <div className="mono" style={{ fontSize: 13, fontWeight: 700, color: '#5eead4' }}>
                      {selectedTile.reserveUnits}
                    </div>
                    <div style={{ fontSize: 9.5, color: '#94a3b8' }}>Reserve</div>
                  </div>
                </div>
                {selectedTile.garrisonCommitment && (
                  <div style={{ fontSize: 10.5, color: '#a5f3fc', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <img src={FX_ZK_SHIELD} alt="ZK" className="badge-sprite" />
                    <span>ZK Garrison sealed (Grants +20% Rally ATK to nearby Rifts T1–T3 &amp; rival sieges!)</span>
                  </div>
                )}
              </div>
            )}

            {/* === RIVAL TILE ACTIONS (ZK Scout + Unified Verified Intel + Conquer) === */}
            {isRival && (
              <div className="game-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className="font-display" style={{ fontSize: 14.5, fontWeight: 700, color: '#7dd3fc' }}>
                    <Eye size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
                    ZK Fog-of-War Scout
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span className="badge" style={{ background: '#78350f', color: '#fde047', fontSize: 9.5 }}>
                      5g
                    </span>
                    <span className="badge" style={{ background: '#1e1640', color: '#c4b5fd' }}>
                      Keep Lv{selectedTile.structures.keep}
                    </span>
                  </div>
                </div>

                {warbandRallyAllyTile && (
                  <div className="warband-rally-badge" title={`Warband ally owns (${warbandRallyAllyTile.q},${warbandRallyAllyTile.r}) within 2 hexes!`}>
                    <img src={BADGE_WARBAND} alt="Warband Rally" className="badge-sprite" />
                    <span>Warband Rally +20% ATK</span>
                    <span className="mono" style={{ marginLeft: 'auto', fontSize: 9.5, color: '#a5f3fc' }}>
                      Ally ({warbandRallyAllyTile.q},{warbandRallyAllyTile.r})
                    </span>
                  </div>
                )}

                <div style={{ fontSize: 10.5, color: '#99f6e4', lineHeight: 1.3 }}>
                  Fresh Intel grants <b>+10% ATK &amp; -50% Trap</b> (0g if target is unsealed).
                </div>

                {/* Unified Verified Scout Intel Card (deduplicates pinned intel + recent scout history) */}
                {unifiedScoutIntel.length > 0 && (
                  <div className="zk-dossier-card">
                    <div className="zk-dossier-title font-display">
                      <img src={FX_ZK_SHIELD} alt="Scout Intel" className="badge-sprite" />
                      <span>Verified Scout Intel</span>
                      <span className="badge" style={{ marginLeft: 'auto', background: '#065f46', color: '#a7f3d0', fontSize: 9, padding: '0 6px' }}>
                        {unifiedScoutIntel.length}
                      </span>
                    </div>
                    <div className="zk-dossier-list">
                      {unifiedScoutIntel.map((row) => {
                        const isPending = row.status === 'pending';
                        const isTimedOut = row.status === 'timed_out';
                        const isYes = row.status === 'verified' && Boolean(row.meetsThreshold);
                        return (
                          <div
                            key={row.id}
                            className={`zk-dossier-pill ${isPending || isTimedOut ? '' : isYes ? 'yes' : 'no'}`}
                            style={
                              isPending
                                ? { background: 'rgba(133, 77, 14, 0.35)', borderColor: 'rgba(250, 204, 21, 0.45)', color: '#fef08a' }
                                : isTimedOut
                                  ? { background: 'rgba(51, 65, 85, 0.45)', borderColor: 'rgba(148, 163, 184, 0.35)', color: '#cbd5e1' }
                                  : undefined
                            }
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                              {isPending ? (
                                <Timer size={12} color="#fde047" style={{ flexShrink: 0 }} />
                              ) : isTimedOut ? (
                                <AlertTriangle size={12} color="#94a3b8" style={{ flexShrink: 0 }} />
                              ) : (
                                <CheckCircle2
                                  size={12}
                                  color={isYes ? '#6ee7b7' : '#fda4af'}
                                  style={{ flexShrink: 0 }}
                                />
                              )}
                              <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {row.label}
                              </span>
                            </div>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                              {row.sourceLabel && (
                                <span className="mono" style={{ fontSize: 9, opacity: 0.78 }}>
                                  {row.sourceLabel}
                                </span>
                              )}
                              <span
                                className="badge"
                                style={{
                                  fontSize: 9,
                                  padding: '0 5px',
                                  background: isPending
                                    ? '#854d0e'
                                    : isTimedOut
                                      ? '#475569'
                                      : isYes
                                        ? '#047857'
                                        : '#9f1239',
                                  color: '#fff',
                                }}
                              >
                                {isPending ? (
                                  'PENDING'
                                ) : isTimedOut ? (
                                  'TIMEOUT'
                                ) : isYes ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                                    <Check size={9} strokeWidth={3} /> YES
                                  </span>
                                ) : (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                                    <X size={9} strokeWidth={3} /> NO
                                  </span>
                                )}
                              </span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 1-Tap Scout Presets */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {(
                    [
                      { label: 'Trap Armed?', queryType: 4 as ScoutQueryType, threshold: 1 },
                      { label: 'Heavy Guard?', queryType: 0 as ScoutQueryType, threshold: 5 },
                      { label: 'Stabnibs?', queryType: 3 as ScoutQueryType, threshold: 3 },
                    ]
                  ).map((preset) => {
                    const active =
                      scoutType === preset.queryType &&
                      (preset.queryType === 4 || scoutThreshold === preset.threshold);
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        className={`btn-chunky btn-sm ${active ? 'btn-sky' : 'btn-slate'}`}
                        style={{ padding: '2px 7px', fontSize: 10, borderRadius: 99 }}
                        onClick={() => {
                          setScoutType(preset.queryType);
                          setScoutThreshold(preset.threshold);
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 74px', gap: 6 }}>
                  <select
                    className="game-select"
                    value={scoutType}
                    onChange={(e) => {
                      const val = Number(e.target.value) as ScoutQueryType;
                      setScoutType(val);
                      if (val === 4) setScoutThreshold(1);
                    }}
                  >
                    <option value={0}>Shellbashers ≥</option>
                    <option value={1}>Peepbows ≥</option>
                    <option value={2}>Fizzlewizzes ≥</option>
                    <option value={3}>Stabnibs ≥</option>
                    <option value={4}>Trap Armed?</option>
                  </select>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    disabled={scoutType === 4}
                    className="game-input"
                    value={scoutType === 4 ? 1 : scoutThreshold}
                    onChange={(e) => setScoutThreshold(Math.max(0, Number(e.target.value)))}
                  />
                </div>

                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="btn-chunky btn-sky btn-sm"
                    style={{ flex: 1 }}
                    disabled={busy || !myAddress}
                    onClick={() =>
                      onRequestScout(
                        selectedTile.q,
                        selectedTile.r,
                        scoutType,
                        scoutType === 4 ? 1 : scoutThreshold,
                      )
                    }
                  >
                    <Eye size={13} /> Send ZK Scout (5g)
                  </button>
                  {hasStronghold && !showQuickRivalSiegeCard && (
                    <button
                      className="btn-chunky btn-orange btn-sm"
                      style={{ flex: 1 }}
                      disabled={busy}
                      onClick={() => onQuickTargetTile(selectedTile.q, selectedTile.r)}
                    >
                      <Swords size={13} /> Siege Tile
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* === OWNED TILE COMMAND CENTER === */}
            {isMine && (
              <>
                {/* 3 Crisp Sub-Tabs for Owned Tile (Progressive Disclosure) */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
                  <button
                    className={`btn-chunky btn-sm ${ownedSection === 'build' ? 'btn-gold' : 'btn-slate'}`}
                    style={{ padding: '4px 5px', fontSize: 10.5, gap: 3 }}
                    onClick={() => setOwnedSection('build')}
                  >
                    <Hammer size={11} /> Recruit &amp; Build
                  </button>
                  <button
                    className={`btn-chunky btn-sm ${ownedSection === 'garrison' ? 'btn-purple' : 'btn-slate'}${activeTutorialStep === 'seal_trap' && isMine ? ' tutorial-spotlight-pulse' : ''}`}
                    style={{ padding: '4px 5px', fontSize: 10.5, gap: 3, whiteSpace: 'nowrap' }}
                    onClick={() => setOwnedSection('garrison')}
                  >
                    <img src={FX_ZK_SHIELD} alt="Secret Defense" className="badge-sprite" style={{ width: 12, height: 12 }} /> Secret Defense
                  </button>
                  <button
                    className={`btn-chunky btn-sm ${ownedSection === 'march' ? 'btn-orange' : 'btn-slate'}`}
                    style={{ padding: '4px 5px', fontSize: 10.5, gap: 3 }}
                    onClick={() => setOwnedSection('march')}
                  >
                    <Swords size={11} /> Send Army
                  </button>
                </div>

                {/* --- SUB-TAB 1: BUILD, HARVEST & RECRUIT --- */}
                {ownedSection === 'build' && (
                  <>
                    {/* Hero Army + Expand / Seal Quick Row */}
                    <div className="game-card" style={{ padding: '5px 9px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 9, color: '#b8b0d8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.03em', lineHeight: 1.1 }}>
                            Reserve Army
                          </div>
                          <div className="font-display" style={{ fontSize: 14.5, fontWeight: 700, color: '#5eead4', lineHeight: 1.15 }}>
                            {selectedTile.reserveUnits} Critters Ready
                          </div>
                        </div>
                        <button
                          className="btn-chunky btn-gold btn-sm"
                          style={{ padding: '3px 8px', fontSize: 10.5, flexShrink: 0, whiteSpace: 'nowrap' }}
                          disabled={busy}
                          onClick={() => onHarvest(selectedTile.q, selectedTile.r)}
                          title={
                            selectedTileAccruedGold >= 1
                              ? `Harvest ~${selectedTileAccruedGold}g accrued on this hex`
                              : 'Harvest accrued gold from this hex'
                          }
                        >
                          <Coins size={11} /> {selectedTileAccruedGold >= 1 ? `Harvest +${selectedTileAccruedGold}g` : 'Harvest'}
                        </button>
                      </div>
                      {(() => {
                        const localSealedTotal = savedWitness ? totalSquadUnits(savedWitness.squad) : 0;
                        const hasUnsealed =
                          selectedTile.reserveUnits > 0 &&
                          (selectedTile.threatTier === 0 || selectedTile.reserveUnits > localSealedTotal);
                        const unsealedCount =
                          selectedTile.threatTier === 0
                            ? selectedTile.reserveUnits
                            : Math.max(0, selectedTile.reserveUnits - localSealedTotal);
                        return (
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: hasUnsealed ? '1fr 1fr' : '1fr',
                              gap: 4,
                              marginTop: 5,
                            }}
                          >
                            <button
                              type="button"
                              className={`btn-chunky btn-orange btn-sm${activeTutorialStep === 'capture_hex' && isMine ? ' tutorial-spotlight-pulse' : ''}`}
                              style={{ width: '100%', padding: '4px 6px', fontSize: 10.5, gap: 3, whiteSpace: 'nowrap' }}
                              disabled={busy || selectedTile.reserveUnits < 1}
                              onClick={() => {
                                setOwnedSection('march');
                                onStartTargeting(selectedTile.q, selectedTile.r);
                              }}
                            >
                              <Crosshair size={11} /> {hasUnsealed ? 'Launch March' : 'Expand / Launch March'}
                            </button>
                            {hasUnsealed && (
                              <button
                                type="button"
                                className={`btn-chunky btn-purple btn-sm${activeTutorialStep === 'seal_trap' && isMine ? ' tutorial-spotlight-pulse' : ''}`}
                                style={{ width: '100%', padding: '4px 6px', fontSize: 10.5, gap: 3, whiteSpace: 'nowrap' }}
                                title="Hides exact troop counts, arms your trap, and forces rivals to pay 5g to scout — your units can still march anytime!"
                                disabled={busy}
                                onClick={() => {
                                  const fullSquad = buildSmartSquad(selectedTile.reserveUnits, 1.0);
                                  void onCommitGarrison(
                                    selectedTile.q,
                                    selectedTile.r,
                                    fullSquad,
                                    savedWitness?.trap ?? 0,
                                    selectedTile.reserveUnits,
                                  );
                                }}
                              >
                                <Shield size={11} /> Hide {unsealedCount} + Trap
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </div>

                    {/* Fortify: Structures Upgrade Grid */}
                    <div className="game-card" style={{ padding: '4px 8px 5px' }}>
                      <div className="font-display" style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 3, color: '#fef08a', lineHeight: 1.15 }}>
                        Fortify Structures
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                        {STRUCTURE_META.map((st) => {
                          const lv = selectedTile.structures[st.key];
                          const maxed = lv >= 3;
                          const cost = (lv + 1) * 35;
                          const tipDesc = st.tooltip ?? st.desc;
                          return (
                            <button
                              key={st.key}
                              className={`btn-chunky btn-slate btn-sm${activeTutorialStep === 'recruit_build' && isMine && st.key === 'keep' ? ' tutorial-spotlight-pulse' : ''}`}
                              disabled={busy || maxed}
                              title={maxed ? `${st.name} MAX (${tipDesc})` : `Upgrade ${st.name} to Lv.${lv + 1} (${cost}g) · ${tipDesc}`}
                              onClick={() => onUpgradeStructure(selectedTile.q, selectedTile.r, st.key)}
                              style={{
                                width: '100%',
                                minWidth: 0,
                                overflow: 'hidden',
                                alignItems: 'center',
                                justifyContent: 'flex-start',
                                gap: 5,
                                padding: '3px 6px',
                                textAlign: 'left',
                                boxSizing: 'border-box',
                              }}
                            >
                              <img
                                src={getStructureSprite(st.key, lv)}
                                alt={st.name}
                                className="pixel-art"
                                style={{ width: 22, height: 22, flexShrink: 0, filter: 'drop-shadow(0 1.5px 0 #0e0a20)' }}
                              />
                              <div
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, minWidth: 0 }}>
                                  <span style={{ fontSize: 10.5, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {st.name.replace('Monster ', '').replace('Peep ', '').replace('Shiny ', '').replace('Critter ', '')}
                                  </span>
                                  <span style={{ color: '#fde047', fontSize: 9.5, flexShrink: 0 }}>Lv{lv}</span>
                                </div>
                                <div style={{ fontSize: 8.5, color: '#cbd5e1', fontFamily: 'var(--font-body)', lineHeight: 1.15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {maxed ? 'MAX' : `${st.desc} · ${cost}g`}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Equip SEP-50 Relic Loadout Vault (when player owns any Relics!) */}
                    {myRelics.length > 0 && (
                      <div
                        className="game-card"
                        style={{
                          padding: '7px 9px',
                          borderColor: equippedRelic ? '#fbbf24' : 'rgba(192, 132, 252, 0.45)',
                          background: 'linear-gradient(135deg, rgba(168,85,247,0.16) 0%, rgba(21,17,44,0.92) 80%)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                          <span className="font-display" style={{ fontSize: 12.5, fontWeight: 700, color: '#fde047', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <img src={LOOT_CHEST_SPRITE} alt="Relics" className="pixel-art" style={{ width: 18, height: 18 }} />
                            Relic Loadout ({myRelics.length})
                          </span>
                          <span style={{ fontSize: 9.5, color: '#d8b4fe' }}>
                            {equippedRelic ? `Equipped #${equippedRelic.tokenId}` : 'None equipped'}
                          </span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {myRelics.map((rel) => {
                            const rarity = getRelicRarity(rel);
                            const isHere = selectedTile.equippedRelicId === rel.tokenId;
                            const isEmpowered = /empowered/i.test(rel.bonusText);
                            const otherTile = snapshot?.tiles.find(
                              (t) =>
                                t.equippedRelicId === rel.tokenId &&
                                (t.q !== selectedTile.q || t.r !== selectedTile.r),
                            );
                            return (
                              <button
                                key={rel.tokenId}
                                className={`btn-chunky btn-sm ${isHere ? 'btn-gold' : 'btn-slate'}`}
                                disabled={busy || isHere}
                                onClick={() => onEquipRelic(selectedTile.q, selectedTile.r, rel.tokenId)}
                                style={{
                                  width: '100%',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  padding: '5px 7px',
                                  textAlign: 'left',
                                  gap: 6,
                                }}
                              >
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                  <span className="relic-vault-sprite-box" style={{ width: 26, height: 26, borderColor: rarity.border }}>
                                    <img src={RELIC_ICONS[rel.kind]} alt={rel.name} className="relic-icon" style={{ width: 20, height: 20 }} />
                                  </span>
                                  <span style={{ minWidth: 0 }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', lineHeight: 1.15 }}>
                                      <span style={{ fontSize: 11, fontWeight: 700 }}>
                                        #{rel.tokenId} {rel.name}
                                      </span>
                                      <span
                                        className="badge"
                                        style={{
                                          background: rarity.bg,
                                          color: rarity.color,
                                          borderColor: rarity.border,
                                          fontSize: 8,
                                          padding: '0 4px',
                                        }}
                                      >
                                        {rarity.label}
                                      </span>
                                      {isEmpowered && (
                                        <span
                                          className="badge"
                                          style={{
                                            background: '#9d174d',
                                            color: '#fbcfe8',
                                            borderColor: '#f472b6',
                                            fontSize: 8,
                                            padding: '0 4px',
                                          }}
                                        >
                                          Empowered
                                        </span>
                                      )}
                                    </span>
                                    <span
                                      style={{
                                        display: 'block',
                                        fontSize: 9.5,
                                        opacity: 0.88,
                                        fontFamily: 'var(--font-body)',
                                        marginTop: 1,
                                      }}
                                    >
                                      {rel.bonusText}
                                      {otherTile ? ` · on (${otherTile.q},${otherTile.r})` : ''}
                                    </span>
                                  </span>
                                </span>
                                <span style={{ fontSize: 9.5, fontWeight: 700, flexShrink: 0 }}>
                                  {isHere ? 'ACTIVE' : 'EQUIP'}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Live Recruit Queue Progress Bars */}
                    {selectedTile.recruitQueue.length > 0 && (
                      <div className="game-card" style={{ padding: '7px 9px' }}>
                        <div className="font-display" style={{ fontSize: 11.5, fontWeight: 700, color: '#86efac', marginBottom: 4 }}>
                          Training Queue ({selectedTile.recruitQueue.length})
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                          {selectedTile.recruitQueue.map((ord) => {
                            const spec = UNIT_SPECS[ord.unit];
                            const total = Math.max(1000, ord.completesAt - ord.startedAt);
                            const pct = Math.max(0, Math.min(100, ((nowMs - ord.startedAt) / total) * 100));
                            const secs = Math.max(0, Math.ceil((ord.completesAt - nowMs) / 1000));
                            return (
                              <div key={ord.id}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 2 }}>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                    <img
                                      src={UNIT_SPRITES[ord.unit].idle}
                                      alt={spec.name}
                                      className="pixel-art"
                                      style={{ width: 18, height: 18 }}
                                    />
                                    +{ord.count} <b style={{ color: spec.color }}>{spec.name}</b>
                                  </span>
                                  <span className="mono" style={{ fontSize: 10.5, color: '#fde047' }}>
                                    {secs}s
                                  </span>
                                </div>
                                <div className="progress-track">
                                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* 4 Monster Squad Recruit Cards */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div className="font-display" style={{ fontSize: 11.5, fontWeight: 700, color: '#e9d5ff', lineHeight: 1.15 }}>
                        Recruit Monster Squads
                      </div>
                      {UNIT_KEYS.map((key, idx) => {
                        const u = UNIT_SPECS[key];
                        return (
                          <div
                            key={key}
                            className="game-card recruit-card"
                            title={u.tagline}
                            style={{
                              padding: '3px 7px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 7,
                              borderColor: `${u.color}66`,
                            }}
                          >
                            <img src={UNIT_PORTRAITS[key]} alt={u.name} className="monster-avatar" style={{ width: 32, height: 32 }} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                <span className="font-display" style={{ fontWeight: 700, fontSize: 12, color: u.color, lineHeight: 1.15 }}>
                                  {u.name}
                                </span>
                                <span style={{ fontSize: 9, color: '#b8b0d8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {u.title}
                                </span>
                              </div>
                              <div style={{ fontSize: 9.5, color: '#cbd5e1', marginTop: 1, lineHeight: 1.15 }}>
                                PWR {u.power} • {u.cost}g • Beats <b>{UNIT_SPECS[u.counters].name}</b>
                              </div>
                            </div>
                            <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                              <button
                                className={`btn-chunky btn-lime btn-sm${activeTutorialStep === 'recruit_build' && isMine && idx === 0 ? ' tutorial-spotlight-pulse' : ''}`}
                                style={{ padding: '3px 7px', fontSize: 10.5 }}
                                disabled={busy}
                                onClick={() => onRecruit(selectedTile.q, selectedTile.r, key, 1)}
                                title={`Recruit 1 ${u.name} (${u.cost}g)`}
                              >
                                +1
                              </button>
                              <button
                                className="btn-chunky btn-mint btn-sm"
                                style={{ padding: '3px 7px', fontSize: 10.5 }}
                                disabled={busy}
                                onClick={() => onRecruit(selectedTile.q, selectedTile.r, key, 3)}
                                title={`Recruit 3 ${u.name} (${u.cost * 3}g)`}
                              >
                                +3
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {/* --- SUB-TAB 2: SECRET DEFENSE & TRAP EDITOR --- */}
                {ownedSection === 'garrison' && (
                  <div className="game-card" style={{ padding: '9px 10px', display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#d8b4fe', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <img src={FX_ZK_SHIELD} alt="Secret Defense Shield" className="pixel-art" style={{ width: 20, height: 20 }} />
                        Secret Defense &amp; Trap
                      </span>
                      <span
                        className="badge"
                        style={{
                          background: garrisonTotal > selectedTile.reserveUnits ? '#be123c' : '#3b1c7a',
                          color: '#fff',
                          fontSize: 10,
                          padding: '1px 7px',
                        }}
                      >
                        {garrisonTotal} / {selectedTile.reserveUnits} cap
                      </span>
                    </div>

                    <p style={{ fontSize: 11, color: '#b8b0d8', lineHeight: 1.35 }}>
                      Hides exact squad counts &amp; arms your trap — rivals only see Threat Tier until impact!
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {UNIT_KEYS.map((key) => {
                        const u = UNIT_SPECS[key];
                        return (
                          <div
                            key={key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              background: 'rgba(12,9,28,0.65)',
                              padding: '4px 8px',
                              borderRadius: 9,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} title={u.tagline}>
                              <img
                                src={UNIT_PORTRAITS[key]}
                                alt={u.name}
                                className="monster-avatar-sm"
                                style={{ width: 24, height: 24 }}
                              />
                              <span className="font-display" style={{ fontSize: 12.5, color: u.color }}>
                                {u.name}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <button
                                className="btn-chunky btn-slate btn-sm"
                                style={{ padding: '2px 8px', fontSize: 11.5 }}
                                onClick={() =>
                                  adjustUnit(setGarrisonSquad, key, -1, selectedTile.reserveUnits)
                                }
                              >
                                -
                              </button>
                              <span className="mono" style={{ width: 22, textAlign: 'center', fontWeight: 700, fontSize: 12 }}>
                                {garrisonSquad[key]}
                              </span>
                              <button
                                className="btn-chunky btn-slate btn-sm"
                                style={{ padding: '2px 8px', fontSize: 11.5 }}
                                onClick={() =>
                                  adjustUnit(setGarrisonSquad, key, 1, selectedTile.reserveUnits)
                                }
                              >
                                +
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Trap Selector */}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: '#fde047' }}>
                          Hidden Defense Trap
                        </span>
                        {savedWitness && savedWitness.trap > 0 && TRAP_ICONS[savedWitness.trap] && (
                          <span
                            className="badge"
                            style={{ background: '#500724', color: '#fbcfe8', borderColor: '#f472b6', fontSize: 9.5, padding: '0 6px' }}
                          >
                            <img
                              src={TRAP_ICONS[savedWitness.trap]}
                              alt={TRAP_SPECS[savedWitness.trap].name}
                              className="pixel-art"
                              style={{ width: 12, height: 12 }}
                            />
                            Armed
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                        {([0, 1, 2, 3] as TrapType[]).map((tid) => {
                          const tr = TRAP_SPECS[tid];
                          const active = garrisonTrap === tid;
                          const icon = TRAP_ICONS[tid];
                          return (
                            <button
                              key={tid}
                              className={`btn-chunky btn-sm ${active ? 'btn-pink' : 'btn-slate'}`}
                              style={{ justifyContent: 'flex-start', alignItems: 'center', gap: 5, padding: '5px 7px', textAlign: 'left' }}
                              onClick={() => setGarrisonTrap(tid)}
                              title={tr.desc}
                            >
                              {icon && (
                                <img
                                  src={icon}
                                  alt={tr.name}
                                  className="trap-icon"
                                  style={{ width: 20, height: 20 }}
                                />
                              )}
                              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                <span style={{ fontSize: 11, lineHeight: 1.15 }}>{tr.name}</span>
                                <span style={{ fontSize: 9, opacity: 0.85, fontFamily: 'var(--font-body)' }}>
                                  {tr.cost > 0 ? `${tr.cost}g` : 'Free'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      <div style={{ fontSize: 10.5, color: '#cbd5e1', marginTop: 4, lineHeight: 1.3 }}>
                        {TRAP_SPECS[garrisonTrap].desc}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '5px 9px',
                        borderRadius: 9,
                        background: 'rgba(168,85,247,0.16)',
                        border: '1px solid rgba(192,132,252,0.38)',
                        fontSize: 11.5,
                      }}
                    >
                      <span>Public Threat Tier</span>
                      <span className="font-display" style={{ fontWeight: 700, color: '#fef08a' }}>
                        Tier {previewThreat} {garrisonTrap === 3 ? '(Bluffed +1!)' : ''}
                      </span>
                    </div>

                    <button
                      className={`btn-chunky btn-purple${activeTutorialStep === 'seal_trap' && isMine ? ' tutorial-spotlight-pulse' : ''}`}
                      style={{ width: '100%', padding: '7px 12px', fontSize: 12.5 }}
                      disabled={busy || garrisonTotal > selectedTile.reserveUnits}
                      onClick={() =>
                        onCommitGarrison(
                          selectedTile.q,
                          selectedTile.r,
                          garrisonSquad,
                          garrisonTrap,
                          selectedTile.reserveUnits,
                        )
                      }
                    >
                      <Shield size={14} /> Seal Secret Defense
                    </button>

                    {savedWitness && (
                      <div style={{ fontSize: 10.5, color: '#5eead4', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <CheckCircle2 size={12} style={{ flexShrink: 0 }} /> Defense saved privately on your device for auto-scouting &amp; battle.
                      </div>
                    )}
                  </div>
                )}

                {/* --- SUB-TAB 3: LAUNCH STEALTH MARCH (HIDDEN DESTINATION) --- */}
                {ownedSection === 'march' && (
                  <div className="game-card" style={{ padding: '9px 10px', display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#fdba74', display: 'flex', alignItems: 'center', gap: 5 }}>
                      <Swords size={13} />
                      Launch Stealth March
                    </div>
                    <p style={{ fontSize: 11, color: '#b8b0d8', lineHeight: 1.35 }}>
                      Rivals see shadows leave your Keep — never your destination until arrival! (range ≤ {maxMarchRange})
                    </p>

                    {/* Target Picker Box */}
                    <div
                      style={{
                        padding: '7px 9px',
                        borderRadius: 10,
                        background: 'rgba(12,9,28,0.75)',
                        border: pickedTarget ? '1.5px solid #fb923c' : '1.5px dashed rgba(251,146,60,0.45)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 10, color: '#94a3b8' }}>Target Hex (Range ≤ {maxMarchRange})</div>
                        {pickedTarget ? (
                          <div className="font-display" style={{ fontSize: 13.5, color: '#fef08a' }}>
                            ({pickedTarget.q}, {pickedTarget.r}) •{' '}
                            {hexDistance(selectedTile.q, selectedTile.r, pickedTarget.q, pickedTarget.r)} hexes
                          </div>
                        ) : (
                          <div style={{ fontSize: 11.5, color: '#fdba74' }}>None picked yet</div>
                        )}
                      </div>

                      {targetingFrom ? (
                        <button className="btn-chunky btn-slate btn-sm" onClick={onCancelTargeting}>
                          <X size={12} /> Cancel
                        </button>
                      ) : (
                        <button
                          className="btn-chunky btn-orange btn-sm"
                          onClick={() => onStartTargeting(selectedTile.q, selectedTile.r)}
                        >
                          <Crosshair size={12} /> Pick on Map
                        </button>
                      )}
                    </div>

                    {pickedTarget && snapshot && (() => {
                      const ptTile = snapshot.tiles.find((t) => t.q === pickedTarget.q && t.r === pickedTarget.r) ?? null;
                      if (!ptTile || !ptTile.owner || ptTile.owner === myAddress || !ptTile.garrisonCommitment) return null;
                      const ptOwner = snapshot.lords[ptTile.owner];
                      if (myLord?.warbandId && ptOwner?.warbandId === myLord.warbandId) return null;
                      const allIntel = (snapshot as ExtendedSnapshotWithIntel).pinnedIntel ?? [];
                      const hasFreshIntel = allIntel.some((intel) => {
                        if (intel.q !== ptTile.q || intel.r !== ptTile.r) return false;
                        if (intel.commitmentAtScout !== ptTile.garrisonCommitment) return false;
                        return intel.scoutedBy === myAddress || (myLord?.warbandId != null && intel.warbandId === myLord.warbandId);
                      });
                      if (!hasFreshIntel) return null;
                      return (
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '4px 9px',
                            borderRadius: 99,
                            background: 'rgba(13, 148, 136, 0.25)',
                            border: '1px solid #2dd4bf',
                            color: '#5eead4',
                            fontSize: 10.5,
                            fontWeight: 700,
                            alignSelf: 'flex-start',
                          }}
                        >
                          <Eye size={11} /> Intel Ready: +10% ATK · -50% Trap
                        </div>
                      );
                    })()}

                    {pickedTarget && snapshot && (() => {
                      const ptTile = snapshot.tiles.find((t) => t.q === pickedTarget.q && t.r === pickedTarget.r) ?? null;
                      const ptRiftOpen = snapshot.rifts.find((rf) => rf.q === pickedTarget.q && rf.r === pickedTarget.r && rf.status === 'open') ?? null;
                      const ptRift = snapshot.rifts.find((rf) => rf.q === pickedTarget.q && rf.r === pickedTarget.r && rf.status === 'claimed') ?? null;
                      const ptOwnerLord = ptTile?.owner ? snapshot.lords[ptTile.owner] : null;
                      const isFriendlyPick = Boolean(
                        ptTile &&
                          myAddress &&
                          (ptTile.owner === myAddress ||
                            (myLord?.warbandId && ptOwnerLord?.warbandId && myLord.warbandId === ptOwnerLord.warbandId) ||
                            (ptRift && ptRift.claimer === myAddress)),
                      );
                      if (isFriendlyPick) return null;
                      const dist = hexDistance(selectedTile.q, selectedTile.r, pickedTarget.q, pickedTarget.r);
                      const logisticsMultiplier = computeMarchLogistics(dist, selectedTile.structures.barracks).multiplier;
                      const sendOdds =
                        ptTile && marchTotal > 0
                          ? ptRiftOpen
                            ? estimateCombatOdds({
                                attacker: marchSquad,
                                defender: ptRiftOpen.guardians,
                                defenderKeepLevel: 0,
                                defenderBiome: ptTile.biome,
                                logisticsMultiplier,
                              })
                            : ptRift && ptRift.claimer !== myAddress
                              ? estimateCombatOdds({
                                  attacker: marchSquad,
                                  defender: null,
                                  defenderKeepLevel: 0,
                                  defenderBiome: ptTile.biome,
                                  defenderThreatTier: ptRift.claimerThreatTier,
                                  isHiddenRival: true,
                                  logisticsMultiplier,
                                })
                              : ptTile.owner
                                ? estimateCombatOdds({
                                    attacker: marchSquad,
                                    defender: null,
                                    defenderKeepLevel: ptTile.structures.keep,
                                    defenderBiome: ptTile.biome,
                                    defenderThreatTier: ptTile.threatTier,
                                    isHiddenRival: true,
                                    logisticsMultiplier,
                                  })
                                : estimateCombatOdds({
                                    attacker: marchSquad,
                                    defender: ptTile.neutralGuards,
                                    defenderKeepLevel: 0,
                                    defenderBiome: ptTile.biome,
                                    logisticsMultiplier,
                                  })
                          : null;
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                          {sendOdds && (
                            <span className={`odds-badge ${sendOdds.tier}`}>
                              {sendOdds.tier === 'unknown'
                                ? sendOdds.label
                                : `${sendOdds.atkPow} PWR vs ${sendOdds.defPow} PWR · ${sendOdds.label}`}
                            </span>
                          )}
                          <MarchLogisticsNote
                            dist={dist}
                            barracksLevel={selectedTile.structures.barracks}
                          />
                        </div>
                      );
                    })()}

                    {/* March Squad Steppers */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {UNIT_KEYS.map((key) => {
                        const u = UNIT_SPECS[key];
                        return (
                          <div
                            key={key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              background: 'rgba(12,9,28,0.65)',
                              padding: '4px 8px',
                              borderRadius: 9,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} title={u.tagline}>
                              <img
                                src={UNIT_PORTRAITS[key]}
                                alt={u.name}
                                className="monster-avatar-sm"
                                style={{ width: 24, height: 24 }}
                              />
                              <span className="font-display" style={{ fontSize: 12.5, color: u.color }}>
                                {u.name}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <button
                                className="btn-chunky btn-slate btn-sm"
                                style={{ padding: '2px 8px', fontSize: 11.5 }}
                                onClick={() =>
                                  adjustUnit(setMarchSquad, key, -1, selectedTile.reserveUnits)
                                }
                              >
                                -
                              </button>
                              <span className="mono" style={{ width: 22, textAlign: 'center', fontWeight: 700, fontSize: 12 }}>
                                {marchSquad[key]}
                              </span>
                              <button
                                className="btn-chunky btn-slate btn-sm"
                                style={{ padding: '2px 8px', fontSize: 11.5 }}
                                onClick={() =>
                                  adjustUnit(setMarchSquad, key, 1, selectedTile.reserveUnits)
                                }
                              >
                                +
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div style={{ fontSize: 10.5, color: marchTotal > selectedTile.reserveUnits ? '#fb7185' : '#b8b0d8', display: 'flex', justifyContent: 'space-between' }}>
                      <span>March Size: <b>{marchTotal}</b> / {selectedTile.reserveUnits} reserve</span>
                      {selectedTile.reserveUnits === 0 && <span>Recruit more first!</span>}
                    </div>

                    {(() => {
                      const ptTile = pickedTarget && snapshot
                        ? snapshot.tiles.find((t) => t.q === pickedTarget.q && t.r === pickedTarget.r) ?? null
                        : null;
                      const ptRift = pickedTarget && snapshot
                        ? snapshot.rifts.find((rf) => rf.q === pickedTarget.q && rf.r === pickedTarget.r && rf.status === 'claimed') ?? null
                        : null;
                      const ptOwnerLord = ptTile?.owner && snapshot ? snapshot.lords[ptTile.owner] : null;
                      const isFriendlyPick = Boolean(
                        ptTile &&
                          myAddress &&
                          (ptTile.owner === myAddress ||
                            (myLord?.warbandId && ptOwnerLord?.warbandId && myLord.warbandId === ptOwnerLord.warbandId) ||
                            (ptRift && ptRift.claimer === myAddress)),
                      );
                      return (
                        <button
                          className={`btn-chunky ${isFriendlyPick ? 'btn-mint' : 'btn-orange'}`}
                          style={{ width: '100%', padding: '7px 12px', fontSize: 12.5 }}
                          disabled={
                            busy ||
                            !pickedTarget ||
                            marchTotal < 1 ||
                            marchTotal > selectedTile.reserveUnits ||
                            hexDistance(selectedTile.q, selectedTile.r, pickedTarget.q, pickedTarget.r) < 1 ||
                            hexDistance(selectedTile.q, selectedTile.r, pickedTarget.q, pickedTarget.r) > maxMarchRange
                          }
                          onClick={() => {
                            if (!pickedTarget) return;
                            void onLaunchStealthMarch(
                              selectedTile.q,
                              selectedTile.r,
                              pickedTarget.q,
                              pickedTarget.r,
                              marchSquad,
                              selectedTile.reserveUnits,
                            );
                          }}
                        >
                          {isFriendlyPick ? (
                            <>
                              <Send size={14} /> Send Reinforcements ({marchTotal} Critters)
                            </>
                          ) : (
                            <>
                              <Swords size={14} /> Launch Stealth March ({marchTotal} Critters)
                            </>
                          )}
                        </button>
                      );
                    })()}
                  </div>
                )}
              </>
            )}

            {/* Quick jump back to one of your tiles if inspecting elsewhere */}
            {!isMine && myTiles.length > 0 && (
              <button
                className="btn-chunky btn-slate btn-sm"
                style={{ width: '100%' }}
                onClick={() => onSelectTile(myTiles[0].q, myTiles[0].r)}
              >
                <Castle size={13} /> Jump Back to My Keep ({myTiles[0].q},{myTiles[0].r})
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
};

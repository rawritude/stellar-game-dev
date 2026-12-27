import {
  computeEffectiveScanEnergy,
  displayRate,
  formatDuration,
  getPaceRules,
  getScanEnergyRegenMs,
  type RealmSnapshot,
} from '@hex-and-dagger/game-core';

/** Crown goals of the shard on screen; they differ between Blitz and a two-week season. */
export function crownGoal(snapshot: RealmSnapshot | null) {
  const { crown } = getPaceRules(snapshot?.pace);
  const essence = snapshot?.crownTargetEssence ?? crown.essence;
  const deeds = snapshot?.crownDeedsTarget ?? crown.deeds;
  const deedsEssence = snapshot?.crownDeedsEssenceTarget ?? crown.deedsEssence;
  return {
    essence,
    deeds,
    deedsEssence,
    text: `${essence.toLocaleString()} Essence, or ${deeds} Deeds and ${deedsEssence.toLocaleString()} Essence`,
  };
}

/** Time until `at`, e.g. "45s" or "5h 12m". */
export function until(at: number, nowMs: number): string {
  return formatDuration(at - nowMs);
}

export function rate(perGameMinute: number, snapshot: RealmSnapshot | null): string {
  const { value, unit } = displayRate(perGameMinute, getPaceRules(snapshot?.pace));
  return `${value.toLocaleString()} / ${unit}`;
}

function watchtowerLevel(snapshot: RealmSnapshot, me: string): number {
  return snapshot.tiles.reduce((max, t) => (t.owner === me ? Math.max(max, t.structures.watchtower) : max), 0);
}

/** How long one point of scan energy takes in this shard. */
export function scanRegenMs(snapshot: RealmSnapshot | null, me: string | null): number {
  const level = snapshot && me ? watchtowerLevel(snapshot, me) : 0;
  return getScanEnergyRegenMs(level, getPaceRules(snapshot?.pace).scanRegenScale);
}

export function seasonStatus(snapshot: RealmSnapshot, nowMs: number): { short: string; long: string; progress: number | null } {
  const n = snapshot.seasonNumber ?? 1;
  if (snapshot.crownWinner) {
    return { short: 'Season over', long: `Season ${n} won by ${snapshot.crownWinner.callsign}`, progress: 1 };
  }
  const { seasonStartedAt: start, seasonEndsAt: end } = snapshot;
  if (!start || !end) return { short: `Season ${n}`, long: `Season ${n} · ends when a lord takes the Crown`, progress: null };
  const day = Math.floor((nowMs - start) / 86_400_000) + 1;
  const days = Math.round((end - start) / 86_400_000);
  return {
    short: `Day ${Math.min(day, days)} of ${days}`,
    long: `Season ${n} · ${until(end, nowMs)} left`,
    progress: Math.min(1, Math.max(0, (nowMs - start) / (end - start))),
  };
}

export interface AgendaItem {
  id: string;
  title: string;
  /** Moment it happens; omitted when it can be done now. */
  at?: number;
  tone: 'danger' | 'ready' | 'wait';
  q?: number;
  r?: number;
}

/** Everything that needs this lord's attention, most urgent first, then in the order it happens. */
export function buildAgenda(
  snapshot: RealmSnapshot,
  me: string,
  nowMs: number,
  fullAt: Array<{ q: number; r: number; at: number }>,
): AgendaItem[] {
  const items: AgendaItem[] = [];
  const mine = snapshot.tiles.filter((t) => t.owner === me);
  const holds = (q?: number, r?: number) => {
    const rift = snapshot.rifts.find((x) => x.q === q && x.r === r && x.status === 'claimed');
    return rift ? rift.claimer === me : mine.some((t) => t.q === q && t.r === r);
  };

  for (const m of snapshot.marches) {
    const q = m.revealedTargetQ;
    const r = m.revealedTargetR;
    if (m.status === 'awaiting_defender_reveal' && m.attacker !== me && holds(q, r)) {
      items.push({ id: m.id, title: `Siege at (${q},${r}): defend before`, at: m.revealDeadlineAt ?? nowMs, tone: 'danger', q, r });
    } else if (m.attacker === me && m.status === 'marching') {
      const arrived = nowMs >= m.etaAt;
      items.push({
        id: m.id,
        title: arrived ? `${m.squadSize} critters arrived: strike now` : `March of ${m.squadSize} arrives`,
        at: arrived ? undefined : m.etaAt,
        tone: arrived ? 'ready' : 'wait',
        q: m.fromQ,
        r: m.fromR,
      });
    } else if (m.attacker === me && m.status === 'awaiting_defender_reveal') {
      items.push({ id: m.id, title: `Your siege at (${q},${r}) is decided by`, at: m.revealDeadlineAt ?? nowMs, tone: 'wait', q, r });
    }
  }
  for (const s of snapshot.scouts) {
    if (s.defender !== me || s.status !== 'pending') continue;
    items.push({ id: s.id, title: `Scout at (${s.q},${s.r}): answer before`, at: s.deadlineAt, tone: 'danger', q: s.q, r: s.r });
  }
  for (const t of snapshot.treaties) {
    if (t.status !== 'pending' || t.lordB !== me) continue;
    items.push({ id: t.id, title: `${snapshot.lords[t.lordA]?.callsign ?? 'A lord'} offers a pact, open for`, at: t.expiresAt, tone: 'ready' });
  }
  for (const rf of snapshot.rifts) {
    if (rf.status !== 'claimed' || rf.claimer !== me) continue;
    const done = nowMs >= rf.collapsesAt;
    items.push({
      id: rf.id,
      title: done ? `${rf.name}: collect your Relic` : `${rf.name} pays out`,
      at: done ? undefined : rf.collapsesAt,
      tone: done ? 'ready' : 'wait',
      q: rf.q,
      r: rf.r,
    });
    const delveAt = (rf.claimedAt ?? rf.spawnedAt) + 10_000 * getPaceRules(snapshot.pace).timeScale;
    if (!rf.delveChoice && !done) {
      const open = nowMs >= delveAt;
      items.push({ id: `${rf.id}:delve`, title: open ? `${rf.name}: choose your delve` : 'Delve opens', at: open ? undefined : delveAt, tone: open ? 'ready' : 'wait', q: rf.q, r: rf.r });
    }
  }
  for (const t of mine) {
    const last = t.recruitQueue[t.recruitQueue.length - 1];
    if (last) {
      const n = t.recruitQueue.reduce((sum, o) => sum + o.count, 0);
      items.push({ id: last.id, title: `${n} recruits ready at (${t.q},${t.r})`, at: last.completesAt, tone: 'wait', q: t.q, r: t.r });
    }
    if (t.spawnShieldUntil && t.spawnShieldUntil > nowMs) {
      items.push({ id: `shield:${t.q},${t.r}`, title: 'New-player shield ends', at: t.spawnShieldUntil, tone: 'wait', q: t.q, r: t.r });
    }
    if (!t.garrisonCommitment && t.reserveUnits > 0) {
      items.push({ id: `seal:${t.q},${t.r}`, title: `(${t.q},${t.r}) is unsealed: hide its squad`, tone: 'ready', q: t.q, r: t.r });
    }
  }
  const lord = snapshot.lords[me];
  if (snapshot.pace === 'campaign' && snapshot.fogMode && lord && mine.length > 0) {
    const scan = computeEffectiveScanEnergy(lord, watchtowerLevel(snapshot, me), nowMs, getPaceRules(snapshot.pace).scanRegenScale);
    if (scan.scanEnergy >= scan.maxScanEnergy) {
      items.push({ id: 'scan', title: `Scan energy is full: ${scan.maxScanEnergy} scans ready`, tone: 'ready' });
    }
  }
  const full = fullAt.filter((f) => f.at <= nowMs);
  const next = fullAt.filter((f) => f.at > nowMs).sort((a, b) => a.at - b.at)[0];
  if (full.length > 0) {
    items.push({ id: 'storage', title: `${full.length} ${full.length === 1 ? 'hex is' : 'hexes are'} full: collect income`, tone: 'ready' });
  } else if (next) {
    items.push({ id: 'storage', title: 'Storage fills up', at: next.at, tone: 'wait' });
  }

  const order = { danger: 0, ready: 1, wait: 2 };
  return items.sort((a, b) => order[a.tone] - order[b.tone] || (a.at ?? 0) - (b.at ?? 0));
}

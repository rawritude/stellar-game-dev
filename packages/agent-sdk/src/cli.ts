#!/usr/bin/env tsx
import { HexDaggerAgent } from './index.js';
import { runPlaytest } from './playtest.js';

function parseArg(flag: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return fallback;
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'status';
  const nodeUrl = parseArg('--url', process.env.HEX_NODE_URL ?? 'http://localhost:3001')!;
  const realmId = Number(parseArg('--realm', process.env.HEX_REALM_ID ?? '1')) || 1;

  if (cmd === 'status') {
    const agent = new HexDaggerAgent({ nodeUrl, realmId });
    const [health, realms, realm] = await Promise.all([
      agent.getHealth(),
      agent.listRealms(),
      agent.getRealm(),
    ]);
    console.log(`HEX & DAGGER World Node: ${nodeUrl} (${realms.length} shards live)`);
    for (const s of realms) {
      console.log(
        `  • #${s.realmId} ${s.name} — ${s.gridSize}×${s.gridSize} | ${s.stakesLabel} | ${s.lordCount} lords | ${s.activeRiftCount} rifts`,
      );
    }
    console.log(`Selected Realm: #${realm.realmId} ${realm.name} (${realm.gridSize}x${realm.gridSize})`);
    console.log(`drand: ${health.latestDrand.source} round #${health.latestDrand.round}`);
    console.log(`Cataclysm: ${realm.activeCataclysm?.name ?? 'None'}`);
    console.log(`Lords Connected: ${Object.keys(realm.lords).length}`);
    console.log(
      `Active Rifts: ${realm.rifts.filter((r) => r.status !== 'collapsed').length} | Verified ZK Proofs: ${realm.recentProofs.length}`,
    );
    return;
  }

  if (cmd === 'watch') {
    const agent = new HexDaggerAgent({ nodeUrl, realmId });
    console.log(`Watching live events from ${nodeUrl}/ws (realm #${realmId}, Ctrl+C to stop)...`);
    const stop = agent.watchEvents((evt) => {
      const ts = new Date(evt.timestamp).toISOString().slice(11, 19);
      console.log(`[${ts}] #${evt.id} (${evt.type}) ${evt.summary}`);
    });
    process.on('SIGINT', () => {
      stop();
      process.exit(0);
    });
    return;
  }

  if (cmd === 'playtest') {
    await runPlaytest(nodeUrl, realmId);
    process.exit(0);
  }

  console.log('Usage: hex-agent <status|watch|playtest> [--url http://localhost:3001] [--realm 1]');
  process.exit(1);
}

main().catch((err) => {
  console.error('[hex-agent] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});

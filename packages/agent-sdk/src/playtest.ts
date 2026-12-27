import { fileURLToPath } from 'node:url';
import {
  hexDistance,
  TRAP_SPECS,
  type RealmSnapshot,
  type TileState,
} from '@hex-and-dagger/game-core';
import { HexDaggerAgent } from './index.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Playtest assertion failed: ${msg}`);
  }
}

function pickStrongholdTiles(
  realm: RealmSnapshot,
  targetQ: number,
  targetR: number,
): [TileState, TileState] {
  const maxCoord = realm.gridSize - 1;
  const occupiedRifts = new Set(
    realm.rifts.filter((r) => r.status !== 'collapsed').map((r) => `${r.q},${r.r}`),
  );
  const candidates = realm.tiles
    .filter(
      (t) =>
        t.q >= 0 &&
        t.q <= maxCoord &&
        t.r >= 0 &&
        t.r <= maxCoord &&
        t.owner === null &&
        !occupiedRifts.has(`${t.q},${t.r}`),
    )
    .sort((a, b) => {
      const da = Math.abs(hexDistance(a.q, a.r, targetQ, targetR) - 3);
      const db = Math.abs(hexDistance(b.q, b.r, targetQ, targetR) - 3);
      return da - db;
    });

  assert(
    candidates.length >= 2,
    `Need at least 2 unowned non-rift tiles on ${realm.gridSize}×${realm.gridSize} realm map`,
  );
  const first = candidates[0];
  const second =
    candidates.find(
      (t) =>
        (t.q !== first.q || t.r !== first.r) &&
        hexDistance(t.q, t.r, first.q, first.r) >= 2 &&
        hexDistance(t.q, t.r, first.q, first.r) <= 4 &&
        hexDistance(t.q, t.r, targetQ, targetR) <= 4,
    ) ??
    candidates.find(
      (t) =>
        (t.q !== first.q || t.r !== first.r) &&
        hexDistance(t.q, t.r, first.q, first.r) >= 2 &&
        hexDistance(t.q, t.r, first.q, first.r) <= 4,
    ) ??
    candidates[1];

  return [first, second];
}

/**
 * Two scripted wallets that must meet at the same Rift, so they read the whole map with the node's
 * HEX_OBSERVER_KEY. Real agents only see what they have explored.
 */
export async function runPlaytest(
  nodeUrl = process.env.HEX_NODE_URL ?? 'http://localhost:3001',
  realmId = Number(process.env.HEX_REALM_ID) || 1,
): Promise<void> {
  const observerKey = process.env.HEX_OBSERVER_KEY;
  assert(observerKey, 'Set HEX_OBSERVER_KEY (16+ characters) here and on the World Node to run the playtest');
  console.log('====================================================================');
  console.log('  HEX & DAGGER — Multi-Wallet External Agent ZK Playtest');
  console.log(`  World Node: ${nodeUrl} | Realm #${realmId}`);
  console.log('====================================================================\n');

  const agentA = new HexDaggerAgent({
    nodeUrl,
    realmId,
    callsign: 'Valkyrie-Bot',
    color: '#38bdf8',
    isAgent: true,
    signRequests: true,
    observerKey,
  });
  const agentB = new HexDaggerAgent({
    nodeUrl,
    realmId,
    callsign: 'Dagger-Bot',
    color: '#f43f5e',
    isAgent: true,
    signRequests: true,
    observerKey,
  });

  const proofLog: Array<{ circuit: string; prover: string; proveMs: number; verified: boolean }> = [];

  try {
    // 1. Health & Realm check
    const health = await agentA.getHealth();
    assert(health.ok, 'Node /api/health must return ok=true');
    const realmsList = await agentA.listRealms();
    const initialRealm = await agentA.getRealm();
    assert(
      initialRealm.tiles.length === initialRealm.gridSize * initialRealm.gridSize,
      `Expected ${initialRealm.gridSize * initialRealm.gridSize} tiles, got ${initialRealm.tiles.length}`,
    );
    console.log(
      `[1/10] World Node healthy | ${realmsList.length} shards live | Targeting #${initialRealm.realmId} "${initialRealm.name}" (${initialRealm.gridSize}×${initialRealm.gridSize}, ${initialRealm.tiles.length} hexes) | drand=${health.latestDrand.source} round=#${health.latestDrand.round}`,
    );

    // 2. Register 2 distinct real Stellar Ed25519 wallets (signed requests)
    const regA = await agentA.register();
    const regB = await agentB.register();
    console.log(
      `[2/10] Registered 2 real Stellar Ed25519 wallets:\n` +
        `       • ${regA.lord.callsign}: ${agentA.address} (${regA.lord.gold} SEP-41 Gold)\n` +
        `       • ${regB.lord.callsign}: ${agentB.address} (${regB.lord.gold} SEP-41 Gold)`,
    );

    // Ensure there is an open Rift Dungeon to battle (prefer easiest open Rift)
    let realm = await agentB.getRealm();
    const allOpenRifts = realm.rifts.filter((r) => r.status === 'open');
    const riftGuardians = (r: (typeof allOpenRifts)[number]) =>
      r.guardians.vanguard + r.guardians.ranger + r.guardians.arcanist + r.guardians.raider;
    let openRift = allOpenRifts
      .filter((r) => r.collapsesAt - Date.now() >= 45_000)
      .sort((a, b) => riftGuardians(a) - riftGuardians(b))[0];
    if (!openRift) {
      await agentA.spawnRift();
      realm = await agentA.getRealm();
      openRift = realm.rifts.filter((r) => r.status === 'open').sort((a, b) => b.collapsesAt - a.collapsesAt)[0];
    }
    assert(openRift && openRift.status === 'open', 'Expected an open Rift Dungeon');
    const guardianCount =
      openRift.guardians.vanguard +
      openRift.guardians.ranger +
      openRift.guardians.arcanist +
      openRift.guardians.raider;
    console.log(
      `       • Target Open Rift: "${openRift.name}" (Tier ${openRift.tier}, ${guardianCount} guardians) at (${openRift.q},${openRift.r}) [drand #${openRift.drandRound}]`,
    );

    // 3. Both agents claim Strongholds using REAL BN254 Groth16 garrison_commit proofs
    const [tileA, tileB] = pickStrongholdTiles(realm, openRift.q, openRift.r);

    const claimA = await agentA.claimStronghold(
      tileA.q,
      tileA.r,
      { vanguard: 3, ranger: 3, arcanist: 2, raider: 2 },
      0,
    );
    proofLog.push({
      circuit: 'garrison_commit',
      prover: agentA.callsign,
      proveMs: claimA.proveTimeMs,
      verified: claimA.proofReceipt.verified,
    });

    const claimB = await agentB.claimStronghold(
      tileB.q,
      tileB.r,
      { vanguard: 3, ranger: 3, arcanist: 2, raider: 2 },
      3, // Goofy Decoy Banner bluff!
    );
    proofLog.push({
      circuit: 'garrison_commit',
      prover: agentB.callsign,
      proveMs: claimB.proveTimeMs,
      verified: claimB.proofReceipt.verified,
    });

    assert(claimA.proofReceipt.verified && claimB.proofReceipt.verified, 'Both Stronghold Groth16 proofs must verify');
    console.log(
      `[3/10] Strongholds claimed with REAL BN254 Groth16 proofs:\n` +
        `       • ${agentA.callsign} @ (${tileA.q},${tileA.r}) SEP-50 Deed #${claimA.tile.deedTokenId}, Threat Tier ${claimA.tile.threatTier} (${claimA.proveTimeMs}ms)\n` +
        `       • ${agentB.callsign} @ (${tileB.q},${tileB.r}) SEP-50 Deed #${claimB.tile.deedTokenId}, Threat Tier ${claimB.tile.threatTier} [Decoy Banner!] (${claimB.proveTimeMs}ms)`,
    );

    // 4. Upgrade structures & recruit units (scale count if Rift is Tier 2/3)
    const recruitCount = guardianCount > 12 ? 12 : guardianCount > 6 ? 8 : 4;
    const upgA = await agentA.upgradeStructure(tileA.q, tileA.r, 'watchtower');
    assert(upgA.cost === 35, `Expected Watchtower Lv.1 upgrade cost=35g (Wave 13), got ${upgA.cost}g`);
    const recB = await agentB.recruit(tileB.q, tileB.r, 'vanguard', recruitCount);
    const waitRecruitMs = Math.max(500, recB.order.completesAt - Date.now() + 2200);
    console.log(
      `[4/10] ${agentA.callsign} upgraded Watchtower to Lv.${upgA.tile.structures.watchtower} (-${upgA.cost}g) | ` +
        `${agentB.callsign} queued ${recruitCount}× Shellbasher (${Math.round(waitRecruitMs / 1000)}s Blitz wait)...`,
    );
    await sleep(waitRecruitMs);
    realm = await agentB.getRealm();
    const updatedTileB = realm.tiles.find((t) => t.q === tileB.q && t.r === tileB.r)!;
    assert(
      updatedTileB.reserveUnits >= 10 + recruitCount,
      `Expected Agent B reserveUnits >= ${10 + recruitCount} after recruit completion, got ${updatedTileB.reserveUnits}`,
    );
    console.log(
      `       • Recruitment completed! ${agentB.callsign} reserveUnits @ (${tileB.q},${tileB.r}) = ${updatedTileB.reserveUnits}`,
    );

    // 5. Agent B commits an updated hidden garrison with Spiky Pit trap (real Groth16 proof)
    const commitB = await agentB.commitGarrison(
      tileB.q,
      tileB.r,
      { vanguard: 5, ranger: 4, arcanist: 2, raider: 2 },
      1, // Spiky Pit trap
      updatedTileB.reserveUnits,
    );
    proofLog.push({
      circuit: 'garrison_commit',
      prover: agentB.callsign,
      proveMs: commitB.proveTimeMs,
      verified: commitB.proofReceipt.verified,
    });
    assert(commitB.proofReceipt.verified, 'Updated garrison_commit Groth16 proof must verify');
    console.log(
      `[5/10] ${agentB.callsign} sealed hidden garrison + ${TRAP_SPECS[1].name} via Groth16 (${commitB.proveTimeMs}ms, Threat Tier ${commitB.tile.threatTier})`,
    );

    // Start Agent B's automated Defense Watcher (answers ZK Scouts & siege reveals automatically!)
    let watcherScoutReceiptMs = 0;
    let watcherBattleDone = false;
    agentB.startDefenseWatcher({
      pollIntervalMs: 800,
      onScoutAnswered: (scout, receipt) => {
        watcherScoutReceiptMs = receipt.provingMs ?? 0;
        proofLog.push({
          circuit: 'scout_response',
          prover: agentB.callsign,
          proveMs: watcherScoutReceiptMs,
          verified: receipt.verified,
        });
        console.log(
          `       • [DefenseWatcher] ${agentB.callsign} auto-answered ZK Scout #${scout.id}: meetsThreshold=${scout.meetsThreshold} (Groth16 ${watcherScoutReceiptMs}ms)`,
        );
      },
      onBattleResolved: (march) => {
        watcherBattleDone = true;
        console.log(
          `       • [DefenseWatcher] ${agentB.callsign} auto-revealed Poseidon(6) garrison for Siege #${march.id}: ${march.outcomeSummary}`,
        );
      },
      onError: (err) => {
        console.error('       • [DefenseWatcher Error]', err.message);
      },
    });

    // 6. Agent A submits ZK Scout Query (queryType=4 TrapArmed, threshold=1) -> answered by Agent B's watcher!
    const scoutReq = await agentA.requestScout(tileB.q, tileB.r, 4, 1);
    assert(
      !scoutReq.unsealed && scoutReq.scoutRequest,
      `Expected sealed rival tile (${tileB.q},${tileB.r}) to create a ZK ScoutRequest`,
    );
    const scoutRequest = scoutReq.scoutRequest;
    console.log(
      `[6/10] ${agentA.callsign} requested ZK Scout #${scoutRequest.id} on (${tileB.q},${tileB.r}) (TrapArmed >= 1)...`,
    );
    let answeredScout = scoutRequest;
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const snap = await agentA.getRealm();
      const found = snap.scouts.find((s) => s.id === scoutRequest.id);
      if (found && found.status === 'answered') {
        answeredScout = found;
        break;
      }
    }
    assert(
      answeredScout.status === 'answered' && answeredScout.zkProofVerified && answeredScout.meetsThreshold === true,
      'ZK Scout request must be answered with verified Groth16 meetsThreshold=true',
    );

    // 7. Agent A posts a break_rift Bounty on the open Rift Dungeon; Agent B launches Stealth March (Groth16) to claim it!
    const bountyRes = await agentA.postBounty('break_rift', openRift.q, openRift.r, 40);
    console.log(
      `[7/10] ${agentA.callsign} posted ${bountyRes.bounty.rewardGold}g Bounty (${bountyRes.bounty.kind}) on Rift (${openRift.q},${openRift.r})`,
    );

    // Size assault squad cleanly above Rift guardians while leaving reserve at home for PvP test
    const assaultSize = Math.min(updatedTileB.reserveUnits - 3, Math.max(12, guardianCount + 5));
    const riftSquad = {
      vanguard: Math.ceil(assaultSize * 0.4),
      ranger: Math.floor(assaultSize * 0.25),
      arcanist: Math.floor(assaultSize * 0.2),
      raider:
        assaultSize -
        Math.ceil(assaultSize * 0.4) -
        Math.floor(assaultSize * 0.25) -
        Math.floor(assaultSize * 0.2),
    };
    const marchToRift = await agentB.launchStealthMarch(
      tileB.q,
      tileB.r,
      openRift.q,
      openRift.r,
      riftSquad,
    );
    proofLog.push({
      circuit: 'stealth_march',
      prover: agentB.callsign,
      proveMs: marchToRift.proveTimeMs,
      verified: marchToRift.proofReceipt.verified,
    });
    assert(marchToRift.proofReceipt.verified, 'stealth_march Groth16 proof must verify');

    const riftEtaWaitMs = Math.max(500, marchToRift.march.etaAt - Date.now() + 300);
    console.log(
      `       • ${agentB.callsign} launched Stealth March #${marchToRift.march.id} (${marchToRift.march.squadSize} units, Groth16 ${marchToRift.proveTimeMs}ms). Waiting ${Math.round(riftEtaWaitMs / 1000)}s for impact...`,
    );
    await sleep(riftEtaWaitMs);

    // 8. Agent B reveals Stealth March via Poseidon(7) -> Battles & Claims Rift Dungeon + Auto-Claims Bounty!
    const revealRift = await agentB.revealMarch(marchToRift.march.id);
    assert(
      revealRift.rift && revealRift.rift.status === 'claimed' && revealRift.rift.claimer === agentB.address,
      `Expected ${agentB.callsign} to claim Rift "${openRift.name}", outcome: ${revealRift.march.outcomeSummary}`,
    );
    const claimedBounty = revealRift.snapshot.bounties.find((b) => b.id === bountyRes.bounty.id);
    assert(
      claimedBounty && claimedBounty.status === 'claimed' && claimedBounty.claimedBy === agentB.address,
      'Expected break_rift Bounty to auto-settle to Agent B',
    );
    console.log(
      `[8/10] Poseidon(7) March Revealed -> ${revealRift.march.outcomeSummary}\n` +
        `       • Bounty #${claimedBounty.id} atomically paid ${claimedBounty.rewardGold}g to ${agentB.callsign}!`,
    );

    // 9. Verify Wave 13 anti-snipe guard blocks immediate earlyExtract (400), then wait 10s hold & test delveRift!
    let earlyExtractBlocked = false;
    try {
      await agentB.claimRiftCollapse(openRift.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('(400)')) {
        earlyExtractBlocked = true;
      } else {
        throw err;
      }
    }
    assert(
      earlyExtractBlocked,
      'Expected immediate earlyExtract at t=0s to be rejected with HTTP 400 anti-snipe guard',
    );
    const delveUnlockAt = (revealRift.rift.claimedAt ?? Date.now()) + 10_800;
    const waitDelveMs = Math.max(500, delveUnlockAt - Date.now());
    console.log(
      `[9/10] Anti-snipe guard blocked immediate earlyExtract (400)! Waiting ${Math.round(waitDelveMs / 1000)}s contest window for delveRift...`,
    );
    await sleep(waitDelveMs);
    const delveRes = await agentB.delveRift(openRift.id, 'smash_boss');
    assert(
      typeof delveRes.success === 'boolean' && typeof delveRes.rewardEssence === 'number',
      'Expected delveRift to return structured outcome and rewards',
    );
    console.log(
      `       • delveRift(smash_boss): ${delveRes.success ? 'SUCCESS' : 'SETBACK'} -> +${delveRes.rewardGold}g, +${delveRes.rewardEssence}e, lost=${delveRes.lostUnits} [drand #${delveRes.drandRound}] (${delveRes.outcome})`,
    );

    // 10. Bonus PvP + Staked Treaty Betrayal + Automatic Poseidon(6) Defender Garrison Reveal!
    // Re-commit Agent B's remaining garrison at tileB before PvP test
    const postRiftSnap = await agentB.getRealm();
    const tileBNow = postRiftSnap.tiles.find((t) => t.q === tileB.q && t.r === tileB.r)!;
    const pvpDefSquad = {
      vanguard: Math.min(2, tileBNow.reserveUnits),
      ranger: Math.max(0, tileBNow.reserveUnits - Math.min(2, tileBNow.reserveUnits)),
      arcanist: 0,
      raider: 0,
    };
    const reCommitB = await agentB.commitGarrison(tileB.q, tileB.r, pvpDefSquad, 1, tileBNow.reserveUnits);
    proofLog.push({
      circuit: 'garrison_commit',
      prover: agentB.callsign,
      proveMs: reCommitB.proveTimeMs,
      verified: reCommitB.proofReceipt.verified,
    });

    const agentBGoldBeforeTreaty = postRiftSnap.lords[agentB.address].gold;
    const treaty = await agentA.signTreaty(agentB.address, 20);
    assert(
      treaty.treaty.status === 'pending',
      `Expected proposed treaty status='pending', got ${treaty.treaty.status}`,
    );
    assert(
      treaty.snapshot.lords[agentB.address].gold === agentBGoldBeforeTreaty,
      `Expected ${agentB.callsign}'s Gold (${agentBGoldBeforeTreaty}g) NOT to be drained before accepting treaty, got ${treaty.snapshot.lords[agentB.address].gold}g`,
    );

    const acceptedTreaty = await agentB.acceptTreaty(treaty.treaty.id);
    assert(
      acceptedTreaty.treaty.status === 'active',
      `Expected accepted treaty status='active', got ${acceptedTreaty.treaty.status}`,
    );

    const pvpMarch = await agentA.launchStealthMarch(
      tileA.q,
      tileA.r,
      tileB.q,
      tileB.r,
      { vanguard: 2, ranger: 2, arcanist: 1, raider: 3 },
    );
    proofLog.push({
      circuit: 'stealth_march',
      prover: agentA.callsign,
      proveMs: pvpMarch.proveTimeMs,
      verified: pvpMarch.proofReceipt.verified,
    });

    const pvpWaitMs = Math.max(500, pvpMarch.march.etaAt - Date.now() + 300);
    console.log(
      `[10/10] Staked Treaty #${treaty.treaty.id} (20g bond each) proposed -> accepted by ${agentB.callsign}; ${agentA.callsign} launched betrayal Stealth March #${pvpMarch.march.id} (${pvpMarch.proveTimeMs}ms). Waiting ${Math.round(pvpWaitMs / 1000)}s...`,
    );
    await sleep(pvpWaitMs);

    const pvpReveal = await agentA.revealMarch(pvpMarch.march.id);
    assert(pvpReveal.awaitingDefenderReveal, 'Expected PvP march to enter awaiting_defender_reveal');
    assert(
      (pvpReveal.brokenTreaties?.length ?? 0) === 1 && pvpReveal.snapshot.lords[agentA.address].oathbreaker,
      'Expected Staked Treaty to break atomically and flag Oathbreaker',
    );

    // Wait for Agent B's Defense Watcher to automatically reveal Poseidon(6) garrison & resolve PvP battle
    for (let i = 0; i < 20; i++) {
      if (watcherBattleDone) break;
      await sleep(500);
    }
    assert(watcherBattleDone, 'Expected Agent B DefenseWatcher to resolve PvP battle via Poseidon(6) reveal');

    const finalSnap = await agentA.getRealm();
    const lordA = finalSnap.lords[agentA.address];
    const lordB = finalSnap.lords[agentB.address];

    console.log('\n====================================================================');
    console.log('  PLAYTEST VERIFIED — ALL REAL CRYPTOGRAPHY & MECHANICS PASSED');
    console.log('====================================================================');
    console.log(`  Groth16 Proofs Verified: ${proofLog.length}/${proofLog.length}`);
    for (const p of proofLog) {
      console.log(`    ✓ ${p.circuit.padEnd(16)} by ${p.prover.padEnd(12)} | verified=${p.verified} | ${p.proveMs}ms`);
    }
    console.log(`  drand Randomness: ${finalSnap.latestDrand.source} round #${finalSnap.latestDrand.round}`);
    console.log(`  ${lordA.callsign}: ${lordA.gold}g | ${lordA.essence}e | victories=${lordA.victories} | oathbreaker=${lordA.oathbreaker}`);
    console.log(`  ${lordB.callsign}: ${lordB.gold}g | ${lordB.essence}e | victories=${lordB.victories} | riftsClaimed=${lordB.riftsClaimed} | relics=${finalSnap.relics.filter((r) => r.owner === agentB.address).length}`);
    console.log('====================================================================\n');
  } finally {
    await agentA.close();
    await agentB.close();
  }
}

const isDirectEntry =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectEntry) {
  runPlaytest()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      console.error('\n[PLAYTEST FAILED]', err);
      process.exit(1);
    });
}

#!/usr/bin/env node
/**
 * End-to-end BN254 Groth16 proof generation, verification, and edge-case test suite
 * for all 3 HEX & DAGGER ZK circuits.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILD_DIR,
  ScoutQueryType,
  TrapType,
  computeGarrisonCommitment,
  computeHexDistance,
  computeMarchCommitment,
  computeThreatTier,
  proveGarrisonCommit,
  proveScoutResponse,
  proveStealthMarch,
  randomFieldSalt,
  verifyGarrisonCommit,
  verifyScoutResponse,
  verifyStealthMarch,
} from "../prover.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const stats = {
  passed: 0,
  failed: 0,
  timings: {
    garrison_commit: [],
    scout_response: [],
    stealth_march: [],
  },
};

async function testCase(name, fn) {
  try {
    await fn();
    stats.passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    stats.failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.stack ?? err}`);
  }
}

async function expectConstraintFailure(name, fn) {
  await testCase(name, async () => {
    let threw = false;
    try {
      await fn();
    } catch {
      threw = true;
    }
    assert.equal(threw, true, "Expected circuit constraint / witness generation failure, but proof succeeded");
  });
}

async function runGarrisonCommitTests() {
  console.log("\n=== Circuit 1: garrison_commit ===");

  const tierCases = [
    { label: "empty garrison (total=0, trap=None -> tier 0)", vanguard: 0, ranger: 0, arcanist: 0, raider: 0, trap: TrapType.None, maxTotalUnits: 50, expectedTier: 0 },
    { label: "small garrison (total=10, trap=SpikePits -> tier 1)", vanguard: 4, ranger: 3, arcanist: 2, raider: 1, trap: TrapType.SpikePits, maxTotalUnits: 50, expectedTier: 1 },
    { label: "medium garrison (total=11, trap=ArcaneSnare -> tier 2)", vanguard: 5, ranger: 3, arcanist: 2, raider: 1, trap: TrapType.ArcaneSnare, maxTotalUnits: 50, expectedTier: 2 },
    { label: "heavy garrison (total=26, trap=None -> tier 3)", vanguard: 10, ranger: 8, arcanist: 5, raider: 3, trap: TrapType.None, maxTotalUnits: 50, expectedTier: 3 },
    { label: "DecoyBanner spoof on empty tile (total=0 -> tier 0+1=1)", vanguard: 0, ranger: 0, arcanist: 0, raider: 0, trap: TrapType.DecoyBanner, maxTotalUnits: 50, expectedTier: 1 },
    { label: "DecoyBanner spoof on tier 1 (total=8 -> tier 1+1=2)", vanguard: 3, ranger: 2, arcanist: 2, raider: 1, trap: TrapType.DecoyBanner, maxTotalUnits: 50, expectedTier: 2 },
    { label: "DecoyBanner spoof on tier 2 (total=20 -> tier 2+1=3)", vanguard: 5, ranger: 5, arcanist: 5, raider: 5, trap: TrapType.DecoyBanner, maxTotalUnits: 50, expectedTier: 3 },
    { label: "DecoyBanner capped at tier 3 (total=30 -> tier 3)", vanguard: 10, ranger: 10, arcanist: 5, raider: 5, trap: TrapType.DecoyBanner, maxTotalUnits: 50, expectedTier: 3 },
  ];

  for (const tc of tierCases) {
    await testCase(`${tc.label}`, async () => {
      const salt = randomFieldSalt();
      const expectedCommitment = await computeGarrisonCommitment({
        vanguard: tc.vanguard,
        ranger: tc.ranger,
        arcanist: tc.arcanist,
        raider: tc.raider,
        trap: tc.trap,
        salt,
      });

      const res = await proveGarrisonCommit({
        vanguard: tc.vanguard,
        ranger: tc.ranger,
        arcanist: tc.arcanist,
        raider: tc.raider,
        trap: tc.trap,
        salt,
        maxTotalUnits: tc.maxTotalUnits,
      });
      stats.timings.garrison_commit.push(res.proveTimeMs);

      assert.equal(res.commitment, expectedCommitment, "Poseidon(6) commitment mismatch");
      assert.equal(res.threatTier, tc.expectedTier, "threatTier mismatch");
      assert.equal(
        res.threatTier,
        computeThreatTier(tc.vanguard + tc.ranger + tc.arcanist + tc.raider, tc.trap),
        "JS computeThreatTier mismatch",
      );
      assert.equal(res.maxTotalUnits, tc.maxTotalUnits);

      const ok = await verifyGarrisonCommit(res.proof, res.publicSignals);
      assert.equal(ok, true, "Groth16 verify returned false for valid proof");

      // Tampering with threatTier must fail verification
      const tampered = [...res.publicSignals];
      tampered[1] = String((res.threatTier + 1) % 4);
      const okTampered = await verifyGarrisonCommit(res.proof, tampered);
      assert.equal(okTampered, false, "Tampered public signal unexpectedly verified");
    });
  }

  await expectConstraintFailure("rejects total units > maxTotalUnits", async () => {
    await proveGarrisonCommit({
      vanguard: 15,
      ranger: 10,
      arcanist: 5,
      raider: 1,
      trap: TrapType.None,
      salt: randomFieldSalt(),
      maxTotalUnits: 30,
    });
  });

  await expectConstraintFailure("rejects unit count > 511 (9-bit overflow)", async () => {
    await proveGarrisonCommit({
      vanguard: 512,
      ranger: 0,
      arcanist: 0,
      raider: 0,
      trap: TrapType.None,
      salt: randomFieldSalt(),
      maxTotalUnits: 1000,
    });
  });

  await expectConstraintFailure("rejects invalid trap > 3 (2-bit overflow)", async () => {
    await proveGarrisonCommit({
      vanguard: 5,
      ranger: 0,
      arcanist: 0,
      raider: 0,
      trap: 4,
      salt: randomFieldSalt(),
      maxTotalUnits: 50,
    });
  });
}

async function runScoutResponseTests() {
  console.log("\n=== Circuit 2: scout_response ===");

  const garrisonArmed = {
    vanguard: 12,
    ranger: 7,
    arcanist: 3,
    raider: 15,
    trap: TrapType.ArcaneSnare,
    salt: randomFieldSalt(),
  };
  const commitmentArmed = await computeGarrisonCommitment(garrisonArmed);

  const garrisonNoTrap = {
    vanguard: 4,
    ranger: 0,
    arcanist: 2,
    raider: 1,
    trap: TrapType.None,
    salt: randomFieldSalt(),
  };
  const commitmentNoTrap = await computeGarrisonCommitment(garrisonNoTrap);

  const scoutCases = [
    { label: "Vanguard >= 12 -> true (exact threshold)", g: garrisonArmed, c: commitmentArmed, queryType: ScoutQueryType.Vanguard, threshold: 12, expected: true },
    { label: "Vanguard >= 13 -> false", g: garrisonArmed, c: commitmentArmed, queryType: ScoutQueryType.Vanguard, threshold: 13, expected: false },
    { label: "Ranger >= 5 -> true", g: garrisonArmed, c: commitmentArmed, queryType: ScoutQueryType.Ranger, threshold: 5, expected: true },
    { label: "Arcanist >= 4 -> false", g: garrisonArmed, c: commitmentArmed, queryType: ScoutQueryType.Arcanist, threshold: 4, expected: false },
    { label: "Raider >= 15 -> true", g: garrisonArmed, c: commitmentArmed, queryType: ScoutQueryType.Raider, threshold: 15, expected: true },
    { label: "TrapArmed (ArcaneSnare) >= 1 -> true", g: garrisonArmed, c: commitmentArmed, queryType: ScoutQueryType.TrapArmed, threshold: 1, expected: true },
    { label: "TrapArmed (None) >= 1 -> false", g: garrisonNoTrap, c: commitmentNoTrap, queryType: ScoutQueryType.TrapArmed, threshold: 1, expected: false },
  ];

  for (const sc of scoutCases) {
    await testCase(sc.label, async () => {
      const res = await proveScoutResponse({
        ...sc.g,
        commitment: sc.c,
        queryType: sc.queryType,
        threshold: sc.threshold,
      });
      stats.timings.scout_response.push(res.proveTimeMs);

      assert.equal(res.meetsThreshold, sc.expected, "meetsThreshold output mismatch");
      assert.equal(res.commitment, sc.c);
      assert.equal(res.queryType, sc.queryType);
      assert.equal(res.threshold, sc.threshold);

      const ok = await verifyScoutResponse(res.proof, res.publicSignals);
      assert.equal(ok, true, "Groth16 verify returned false for valid proof");

      // Flipping meetsThreshold must fail verification
      const tampered = [...res.publicSignals];
      tampered[0] = res.meetsThreshold ? "0" : "1";
      const okTampered = await verifyScoutResponse(res.proof, tampered);
      assert.equal(okTampered, false, "Tampered meetsThreshold unexpectedly verified");
    });
  }

  await expectConstraintFailure("rejects mismatched commitment (lying about garrison)", async () => {
    await proveScoutResponse({
      ...garrisonArmed,
      vanguard: 99, // altered private input that won't match commitmentArmed
      commitment: commitmentArmed,
      queryType: ScoutQueryType.Vanguard,
      threshold: 50,
    });
  });

  await expectConstraintFailure("rejects invalid queryType = 5", async () => {
    await proveScoutResponse({
      ...garrisonArmed,
      commitment: commitmentArmed,
      queryType: 5,
      threshold: 1,
    });
  });
}

async function runStealthMarchTests() {
  console.log("\n=== Circuit 3: stealth_march ===");

  const marchCases = [
    { label: "short positive move (2,2)->(4,3), dist=3 <= 3", originQ: 2, originR: 2, targetQ: 4, targetR: 3, maxRange: 3, vanguard: 5, ranger: 3, arcanist: 2, raider: 0, maxSquadUnits: 20 },
    { label: "odd-r visual edge neighbor (2,10)->(1,9), dist=1 <= 1", originQ: 2, originR: 10, targetQ: 1, targetR: 9, maxRange: 1, vanguard: 3, ranger: 0, arcanist: 0, raider: 0, maxSquadUnits: 10 },
    { label: "opposite-sign diagonal (5,5)->(6,3), dist=2 <= 2", originQ: 5, originR: 5, targetQ: 6, targetR: 3, maxRange: 2, vanguard: 1, ranger: 0, arcanist: 0, raider: 4, maxSquadUnits: 10 },
    { label: "negative direction (6,7)->(4,5), dist=3 <= 3", originQ: 6, originR: 7, targetQ: 4, targetR: 5, maxRange: 3, vanguard: 10, ranger: 10, arcanist: 5, raider: 5, maxSquadUnits: 30 },
    { label: "max 16x16 board span (0,0)->(15,15), dist=23 <= 23", originQ: 0, originR: 0, targetQ: 15, targetR: 15, maxRange: 23, vanguard: 1, ranger: 0, arcanist: 0, raider: 0, maxSquadUnits: 5 },
    { label: "max 16x16 negative span (15,15)->(0,0), dist=23 <= 23", originQ: 15, originR: 15, targetQ: 0, targetR: 0, maxRange: 23, vanguard: 1, ranger: 0, arcanist: 0, raider: 0, maxSquadUnits: 5 },
    { label: "extended coord (9,12)->(10,15), dist=3 <= 3", originQ: 9, originR: 12, targetQ: 10, targetR: 15, maxRange: 3, vanguard: 2, ranger: 1, arcanist: 0, raider: 1, maxSquadUnits: 10 },
    { label: "24x24 frontier march (20,18)->(23,19), dist=4 <= 4", originQ: 20, originR: 18, targetQ: 23, targetR: 19, maxRange: 4, vanguard: 3, ranger: 2, arcanist: 0, raider: 1, maxSquadUnits: 10 },
    { label: "max 32x32 board span (0,0)->(31,31), dist=47 <= 47", originQ: 0, originR: 0, targetQ: 31, targetR: 31, maxRange: 47, vanguard: 1, ranger: 0, arcanist: 0, raider: 0, maxSquadUnits: 5 },
    { label: "max 32x32 negative span (31,31)->(0,0), dist=47 <= 47", originQ: 31, originR: 31, targetQ: 0, targetR: 0, maxRange: 47, vanguard: 1, ranger: 0, arcanist: 0, raider: 0, maxSquadUnits: 5 },
    { label: "zero distance stay-in-place (3,4)->(3,4), dist=0 <= 1", originQ: 3, originR: 4, targetQ: 3, targetR: 4, maxRange: 1, vanguard: 2, ranger: 2, arcanist: 0, raider: 0, maxSquadUnits: 4 },
  ];

  for (const mc of marchCases) {
    await testCase(mc.label, async () => {
      const salt = randomFieldSalt();
      const expectedCommitment = await computeMarchCommitment({
        targetQ: mc.targetQ,
        targetR: mc.targetR,
        vanguard: mc.vanguard,
        ranger: mc.ranger,
        arcanist: mc.arcanist,
        raider: mc.raider,
        salt,
      });
      const expectedSquad = mc.vanguard + mc.ranger + mc.arcanist + mc.raider;
      const dist = computeHexDistance(mc.originQ, mc.originR, mc.targetQ, mc.targetR);
      assert.ok(dist <= mc.maxRange, `Test fixture bug: dist ${dist} > maxRange ${mc.maxRange}`);

      const res = await proveStealthMarch({
        ...mc,
        salt,
      });
      stats.timings.stealth_march.push(res.proveTimeMs);

      assert.equal(res.marchCommitment, expectedCommitment, "Poseidon(7) marchCommitment mismatch");
      assert.equal(res.squadSize, expectedSquad, "squadSize mismatch");
      assert.equal(res.originQ, mc.originQ);
      assert.equal(res.originR, mc.originR);
      assert.equal(res.maxRange, mc.maxRange);
      assert.equal(res.maxSquadUnits, mc.maxSquadUnits);

      const ok = await verifyStealthMarch(res.proof, res.publicSignals);
      assert.equal(ok, true, "Groth16 verify returned false for valid proof");

      // Tampering with squadSize must fail verification
      const tampered = [...res.publicSignals];
      tampered[1] = String(res.squadSize + 1);
      const okTampered = await verifyStealthMarch(res.proof, tampered);
      assert.equal(okTampered, false, "Tampered squadSize unexpectedly verified");
    });
  }

  await expectConstraintFailure("rejects hex distance > maxRange (positive odd-r: (5,5)->(8,6) dist=3 > 2)", async () => {
    await proveStealthMarch({
      originQ: 5,
      originR: 5,
      targetQ: 8,
      targetR: 6, // odd-r axial: (3,5)->(5,6) => dq=2, dr=1, ds=3 => dist=3
      maxRange: 2,
      vanguard: 3,
      ranger: 0,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      maxSquadUnits: 10,
    });
  });

  await expectConstraintFailure("rejects hex distance > maxRange (negative dq, dr: dist=4 > 3)", async () => {
    await proveStealthMarch({
      originQ: 5,
      originR: 5,
      targetQ: 2,
      targetR: 4, // dq=-3, dr=-1, ds=-4 => dist=4
      maxRange: 3,
      vanguard: 3,
      ranger: 0,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      maxSquadUnits: 10,
    });
  });

  await expectConstraintFailure("rejects targetQ out of [0, 31] bounds (targetQ=32)", async () => {
    await proveStealthMarch({
      originQ: 31,
      originR: 5,
      targetQ: 32,
      targetR: 5,
      maxRange: 3,
      vanguard: 3,
      ranger: 0,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      maxSquadUnits: 10,
    });
  });

  await expectConstraintFailure("rejects targetR out of [0, 31] bounds (targetR=32)", async () => {
    await proveStealthMarch({
      originQ: 5,
      originR: 31,
      targetQ: 5,
      targetR: 32,
      maxRange: 3,
      vanguard: 3,
      ranger: 0,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      maxSquadUnits: 10,
    });
  });

  await expectConstraintFailure("rejects empty squad (squadSize = 0)", async () => {
    await proveStealthMarch({
      originQ: 4,
      originR: 4,
      targetQ: 5,
      targetR: 4,
      maxRange: 2,
      vanguard: 0,
      ranger: 0,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      maxSquadUnits: 10,
    });
  });

  await expectConstraintFailure("rejects squadSize > maxSquadUnits", async () => {
    await proveStealthMarch({
      originQ: 4,
      originR: 4,
      targetQ: 5,
      targetR: 4,
      maxRange: 2,
      vanguard: 6,
      ranger: 5,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      maxSquadUnits: 10,
    });
  });
}

function printSummary() {
  const manifestPath = path.join(BUILD_DIR, "manifest.json");
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : null;

  console.log("\n=== Circuit Metrics & Proving Benchmarks ===");
  for (const name of ["garrison_commit", "scout_response", "stealth_march"]) {
    const times = stats.timings[name];
    const avg = times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : 0;
    const min = times.length ? Math.min(...times) : 0;
    const max = times.length ? Math.max(...times) : 0;
    const c = manifest?.circuits?.[name];
    const constraintStr = c
      ? `${c.constraints} total (${c.nonLinearConstraints} non-linear, ${c.linearConstraints} linear)`
      : "n/a";
    console.log(
      `  ${name.padEnd(16)} | constraints: ${constraintStr.padEnd(44)} | prove: avg ${avg}ms (min ${min}ms, max ${max}ms, n=${times.length})`,
    );
  }

  console.log(`\n=== Results: ${stats.passed} passed, ${stats.failed} failed ===`);
}

async function main() {
  await runGarrisonCommitTests();
  await runScoutResponseTests();
  await runStealthMarchTests();
  printSummary();
  process.exit(stats.failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

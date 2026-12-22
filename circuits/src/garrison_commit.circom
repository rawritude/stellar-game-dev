pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/comparators.circom";
include "circomlib/circuits/bitify.circom";

/**
 * GarrisonCommit
 *
 * Commits a hidden hex tile garrison (4 unit types + trap + salt) using Poseidon(6)
 * and publishes a public threatTier (0..3) while proving unit counts fit within
 * [0, 511], trap is in [0, 3], and total units <= maxTotalUnits.
 *
 * Trap types:
 *   0 = None
 *   1 = SpikePits
 *   2 = ArcaneSnare
 *   3 = DecoyBanner (spoofs threatTier by +1 up to max 3)
 *
 * Threat tiers (before DecoyBanner):
 *   0: total == 0
 *   1: 1 <= total <= 10
 *   2: 11 <= total <= 25
 *   3: total > 25
 */
template GarrisonCommit() {
    // Private inputs
    signal input vanguard;
    signal input ranger;
    signal input arcanist;
    signal input raider;
    signal input trap;
    signal input salt;

    // Public inputs
    signal input maxTotalUnits;

    // Public outputs
    signal output commitment;
    signal output threatTier;

    // 1. Range checks: each unit in [0, 511] (9 bits), trap in [0, 3] (2 bits), maxTotalUnits in 16 bits
    component vanguardBits = Num2Bits(9);
    vanguardBits.in <== vanguard;

    component rangerBits = Num2Bits(9);
    rangerBits.in <== ranger;

    component arcanistBits = Num2Bits(9);
    arcanistBits.in <== arcanist;

    component raiderBits = Num2Bits(9);
    raiderBits.in <== raider;

    component trapBits = Num2Bits(2);
    trapBits.in <== trap;

    component maxUnitsBits = Num2Bits(16);
    maxUnitsBits.in <== maxTotalUnits;

    // 2. Total units <= maxTotalUnits
    signal total <== vanguard + ranger + arcanist + raider;

    component withinCap = LessEqThan(16);
    withinCap.in[0] <== total;
    withinCap.in[1] <== maxTotalUnits;
    withinCap.out === 1;

    // 3. Poseidon(6) commitment
    component hasher = Poseidon(6);
    hasher.inputs[0] <== vanguard;
    hasher.inputs[1] <== ranger;
    hasher.inputs[2] <== arcanist;
    hasher.inputs[3] <== raider;
    hasher.inputs[4] <== trap;
    hasher.inputs[5] <== salt;
    commitment <== hasher.out;

    // 4. Base threatTier from total (total is in [0, 2044], fits in 12 bits)
    component ge1 = GreaterEqThan(12);
    ge1.in[0] <== total;
    ge1.in[1] <== 1;

    component ge11 = GreaterEqThan(12);
    ge11.in[0] <== total;
    ge11.in[1] <== 11;

    component ge26 = GreaterEqThan(12);
    ge26.in[0] <== total;
    ge26.in[1] <== 26;

    signal baseTier <== ge1.out + ge11.out + ge26.out;

    // 5. DecoyBanner spoof: if trap == 3 and baseTier < 3 (i.e. ge26.out == 0), boost by +1
    component isDecoy = IsEqual();
    isDecoy.in[0] <== trap;
    isDecoy.in[1] <== 3;

    signal decoyBoost <== isDecoy.out * (1 - ge26.out);
    threatTier <== baseTier + decoyBoost;
}

component main {public [maxTotalUnits]} = GarrisonCommit();

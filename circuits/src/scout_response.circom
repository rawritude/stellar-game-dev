pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/comparators.circom";
include "circomlib/circuits/bitify.circom";

/**
 * ScoutResponse
 *
 * Proves a truthful yes/no answer (meetsThreshold in {0, 1}) to a scout query
 * against a previously committed garrison without revealing exact troop counts.
 *
 * queryType:
 *   0 = Vanguard count
 *   1 = Ranger count
 *   2 = Arcanist count
 *   3 = Raider count
 *   4 = TrapArmed (1 if trap > 0, else 0)
 */
template ScoutResponse() {
    // Private inputs
    signal input vanguard;
    signal input ranger;
    signal input arcanist;
    signal input raider;
    signal input trap;
    signal input salt;

    // Public inputs
    signal input commitment;
    signal input queryType;
    signal input threshold;

    // Public outputs
    signal output meetsThreshold;

    // 1. Range checks for soundness of comparisons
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

    component thresholdBits = Num2Bits(16);
    thresholdBits.in <== threshold;

    // 2. Verify commitment matches Poseidon(6)
    component hasher = Poseidon(6);
    hasher.inputs[0] <== vanguard;
    hasher.inputs[1] <== ranger;
    hasher.inputs[2] <== arcanist;
    hasher.inputs[3] <== raider;
    hasher.inputs[4] <== trap;
    hasher.inputs[5] <== salt;
    hasher.out === commitment;

    // 3. Compute trapArmed = (trap > 0) ? 1 : 0
    component trapIsZero = IsZero();
    trapIsZero.in <== trap;
    signal trapArmed <== 1 - trapIsZero.out;

    // 4. One-hot selector on queryType in {0, 1, 2, 3, 4}
    component eq[5];
    for (var i = 0; i < 5; i++) {
        eq[i] = IsEqual();
        eq[i].in[0] <== queryType;
        eq[i].in[1] <== i;
    }

    // Enforce queryType is strictly one of 0, 1, 2, 3, 4
    eq[0].out + eq[1].out + eq[2].out + eq[3].out + eq[4].out === 1;

    signal sel0 <== eq[0].out * vanguard;
    signal sel1 <== eq[1].out * ranger;
    signal sel2 <== eq[2].out * arcanist;
    signal sel3 <== eq[3].out * raider;
    signal sel4 <== eq[4].out * trapArmed;

    signal selectedValue <== sel0 + sel1 + sel2 + sel3 + sel4;

    // 5. Compare selectedValue >= threshold
    component cmp = GreaterEqThan(16);
    cmp.in[0] <== selectedValue;
    cmp.in[1] <== threshold;
    meetsThreshold <== cmp.out;
}

component main {public [commitment, queryType, threshold]} = ScoutResponse();

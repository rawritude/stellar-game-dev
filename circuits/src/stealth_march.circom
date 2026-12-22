pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/comparators.circom";
include "circomlib/circuits/bitify.circom";

/**
 * AbsSigned
 *
 * Computes |x| for a signed integer x in [-OFFSET, OFFSET - 1],
 * where 2 * OFFSET <= 2^N_BITS.
 * Shifts x by +OFFSET so shifted = x + OFFSET is guaranteed non-negative
 * and fits within N_BITS.
 */
template AbsSigned(OFFSET, N_BITS) {
    signal input in;
    signal output out;

    signal shifted <== in + OFFSET;

    // Ensure shifted fits in N_BITS
    component bits = Num2Bits(N_BITS);
    bits.in <== shifted;

    // isNeg == 1 iff shifted < OFFSET iff in < 0
    component lt = LessThan(N_BITS);
    lt.in[0] <== shifted;
    lt.in[1] <== OFFSET;

    // If isNeg == 0 => out = in; if isNeg == 1 => out = -in
    out <== (1 - 2 * lt.out) * in;
}

/**
 * StealthMarch
 *
 * Commits a hidden march destination (targetQ, targetR) and squad composition
 * using Poseidon(7), while publicly proving:
 *   - targetQ, targetR in [0, 9]
 *   - each unit count in [0, 511]
 *   - 1 <= squadSize <= maxSquadUnits
 *   - axial hex distance (|dq| + |dr| + |dq + dr|) / 2 <= maxRange
 */
template StealthMarch() {
    // Private inputs
    signal input targetQ;
    signal input targetR;
    signal input vanguard;
    signal input ranger;
    signal input arcanist;
    signal input raider;
    signal input salt;

    // Public inputs
    signal input originQ;
    signal input originR;
    signal input maxRange;
    signal input maxSquadUnits;

    // Public outputs
    signal output marchCommitment;
    signal output squadSize;

    // 1. Validate board coordinates: targetQ, targetR, originQ, originR in [0, 9]
    component targetQBits = Num2Bits(4);
    targetQBits.in <== targetQ;
    component targetQLt10 = LessThan(4);
    targetQLt10.in[0] <== targetQ;
    targetQLt10.in[1] <== 10;
    targetQLt10.out === 1;

    component targetRBits = Num2Bits(4);
    targetRBits.in <== targetR;
    component targetRLt10 = LessThan(4);
    targetRLt10.in[0] <== targetR;
    targetRLt10.in[1] <== 10;
    targetRLt10.out === 1;

    component originQBits = Num2Bits(4);
    originQBits.in <== originQ;
    component originQLt10 = LessThan(4);
    originQLt10.in[0] <== originQ;
    originQLt10.in[1] <== 10;
    originQLt10.out === 1;

    component originRBits = Num2Bits(4);
    originRBits.in <== originR;
    component originRLt10 = LessThan(4);
    originRLt10.in[0] <== originR;
    originRLt10.in[1] <== 10;
    originRLt10.out === 1;

    // 2. Unit range checks: each unit in [0, 511] (9 bits)
    component vanguardBits = Num2Bits(9);
    vanguardBits.in <== vanguard;

    component rangerBits = Num2Bits(9);
    rangerBits.in <== ranger;

    component arcanistBits = Num2Bits(9);
    arcanistBits.in <== arcanist;

    component raiderBits = Num2Bits(9);
    raiderBits.in <== raider;

    // Bound public inputs maxRange (8 bits -> 2*maxRange fits in 9 bits) and maxSquadUnits (16 bits)
    component maxRangeBits = Num2Bits(8);
    maxRangeBits.in <== maxRange;

    component maxSquadBits = Num2Bits(16);
    maxSquadBits.in <== maxSquadUnits;

    // 3. Squad size: 1 <= squadSize <= maxSquadUnits
    squadSize <== vanguard + ranger + arcanist + raider;

    component squadIsZero = IsZero();
    squadIsZero.in <== squadSize;
    squadIsZero.out === 0;

    component squadWithinCap = LessEqThan(16);
    squadWithinCap.in[0] <== squadSize;
    squadWithinCap.in[1] <== maxSquadUnits;
    squadWithinCap.out === 1;

    // 4. Axial hex distance: (|dq| + |dr| + |dq + dr|) / 2 <= maxRange
    // Since target, origin in [0, 9]:
    //   dq in [-9, 9], dr in [-9, 9], dq + dr in [-18, 18]
    // Using OFFSET = 32, N_BITS = 6 -> shifted values lie in [14, 50] subset of [0, 63]
    signal dq <== targetQ - originQ;
    signal dr <== targetR - originR;
    signal ds <== dq + dr;

    component absDq = AbsSigned(32, 6);
    absDq.in <== dq;

    component absDr = AbsSigned(32, 6);
    absDr.in <== dr;

    component absDs = AbsSigned(32, 6);
    absDs.in <== ds;

    // |dq| + |dr| + |dq + dr| is always even for integers, so <= 2 * maxRange is exact
    signal twoDist <== absDq.out + absDr.out + absDs.out;

    component distWithinRange = LessEqThan(9);
    distWithinRange.in[0] <== twoDist;
    distWithinRange.in[1] <== 2 * maxRange;
    distWithinRange.out === 1;

    // 5. Poseidon(7) commitment
    component hasher = Poseidon(7);
    hasher.inputs[0] <== targetQ;
    hasher.inputs[1] <== targetR;
    hasher.inputs[2] <== vanguard;
    hasher.inputs[3] <== ranger;
    hasher.inputs[4] <== arcanist;
    hasher.inputs[5] <== raider;
    hasher.inputs[6] <== salt;
    marchCommitment <== hasher.out;
}

component main {public [originQ, originR, maxRange, maxSquadUnits]} = StealthMarch();

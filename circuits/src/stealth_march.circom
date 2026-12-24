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
 *   - targetQ, targetR in [0, 31] (up to 32x32 Shard)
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

    // 1. Validate board coordinates: targetQ, targetR, originQ, originR in [0, 31] (up to 32x32 Shard)
    // Num2Bits(5) strictly enforces 0 <= coord <= 31 (< 32).
    component targetQBits = Num2Bits(5);
    targetQBits.in <== targetQ;

    component targetRBits = Num2Bits(5);
    targetRBits.in <== targetR;

    component originQBits = Num2Bits(5);
    originQBits.in <== originQ;

    component originRBits = Num2Bits(5);
    originRBits.in <== originR;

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

    // 4. Odd-r offset -> axial hex distance: (|dq| + |dr| + |dq + dr|) / 2 <= maxRange
    // Visually, the board is a rectangular odd-r hex grid: axialQ = q - floor(r / 2).
    // Since targetR, originR are already decomposed by Num2Bits(5), floor(r / 2) is exact:
    //   halfR = bit1 + 2*bit2 + 4*bit3 + 8*bit4  (in [0, 15])
    // For coords in [0, 31]:
    //   dq in [-46, 46], dr in [-31, 31], dq + dr in [-47, 47]
    // Using OFFSET = 64, N_BITS = 7 -> shifted values lie in [17, 111] subset of [0, 127]
    signal targetHalfR <== targetRBits.out[1] + 2 * targetRBits.out[2] + 4 * targetRBits.out[3] + 8 * targetRBits.out[4];
    signal originHalfR <== originRBits.out[1] + 2 * originRBits.out[2] + 4 * originRBits.out[3] + 8 * originRBits.out[4];
    signal targetAxQ <== targetQ - targetHalfR;
    signal originAxQ <== originQ - originHalfR;

    signal dq <== targetAxQ - originAxQ;
    signal dr <== targetR - originR;
    signal ds <== dq + dr;

    component absDq = AbsSigned(64, 7);
    absDq.in <== dq;

    component absDr = AbsSigned(64, 7);
    absDr.in <== dr;

    component absDs = AbsSigned(64, 7);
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

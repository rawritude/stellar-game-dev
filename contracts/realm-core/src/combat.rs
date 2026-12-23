use crate::types::{
    Squad, CATACLYSM_SIEGE_FOG, TRAP_ARCANE_SNARE, TRAP_DECOY_BANNER, TRAP_SPIKE_PITS,
};

pub struct CombatResult {
    pub attacker_won: bool,
    pub attacker_score: u64,
    pub defender_score: u64,
    pub attacker_crit: bool,
    pub defender_crit: bool,
}

/// Computes axial hex distance `(|dq| + |dr| + |dq + dr|) / 2`.
pub fn hex_distance(q1: u32, r1: u32, q2: u32, r2: u32) -> u32 {
    let dq = (q2 as i64) - (q1 as i64);
    let dr = (r2 as i64) - (r1 as i64);
    let ds = dq + dr;
    ((dq.abs() + dr.abs() + ds.abs()) / 2) as u32
}

/// Computes weighted 4-class RPS power for `mine` (in milli-units, `1000 = 1 unit`)
/// fighting `enemy` (also in milli-units):
/// - `shellbasher` beats `stabnib` (+40%), weak to `fizzlewiz` (-20%)
/// - `peepbow` beats `fizzlewiz` (+40%), weak to `stabnib` (-20%)
/// - `fizzlewiz` beats `shellbasher` (+40%), weak to `peepbow` (-20%)
/// - `stabnib` beats `peepbow` (+40%), weak to `shellbasher` (-20%)
fn rps_power_milli(mine: [u64; 4], enemy: [u64; 4]) -> u64 {
    let enemy_total = enemy[0]
        .saturating_add(enemy[1])
        .saturating_add(enemy[2])
        .saturating_add(enemy[3]);
    let mine_total = mine[0]
        .saturating_add(mine[1])
        .saturating_add(mine[2])
        .saturating_add(mine[3]);
    if enemy_total == 0 {
        return mine_total.saturating_mul(100) / 1000;
    }

    let class_score = |count_milli: u64, strong_against: u64, weak_against: u64| -> u64 {
        let bonus = strong_against.saturating_mul(40) / enemy_total;
        let penalty = weak_against.saturating_mul(20) / enemy_total;
        let mult = 100u64.saturating_add(bonus).saturating_sub(penalty);
        count_milli.saturating_mul(mult) / 1000
    };

    class_score(mine[0], enemy[3], enemy[2])
        + class_score(mine[1], enemy[2], enemy[3])
        + class_score(mine[2], enemy[0], enemy[1])
        + class_score(mine[3], enemy[1], enemy[0])
}

fn biome_defense_bps(biome: u32) -> u64 {
    match biome {
        1 => 800,  // Forest: +8%
        2 => 1200, // Highlands: +12%
        3 => 600,  // ArcaneMarsh: +6%
        4 => 1500, // ObsidianPeak: +15%
        _ => 0,    // Plains: 0%
    }
}

/// Deterministic 4-class RPS battle engine with Wave 13 buffed traps (35%, halved to 17.5%
/// with ZK Scout Intel), `+10%` Scout Intel ATK, `+20%` Warband Rally ATK, fortification,
/// biome, cataclysm, `drand` crit variance, and reveal-timeout Routed penalty.
#[allow(clippy::too_many_arguments)]
pub fn resolve_combat(
    attacker: &Squad,
    defender: &Squad,
    defender_trap: u32,
    keep_level: u32,
    biome: u32,
    active_cataclysm: u32,
    defender_routed: bool,
    scout_intel: bool,
    warband_rally: bool,
    entropy: &[u8; 32],
) -> CombatResult {
    // Track effective attacker squad in milli-units (1000 = 1 unit) for exact 35% / 17.5% trap shred
    let mut atk_milli: [u64; 4] = [
        (attacker.shellbasher as u64) * 1000,
        (attacker.peepbow as u64) * 1000,
        (attacker.fizzlewiz as u64) * 1000,
        (attacker.stabnib as u64) * 1000,
    ];
    let def_milli: [u64; 4] = [
        (defender.shellbasher as u64) * 1000,
        (defender.peepbow as u64) * 1000,
        (defender.fizzlewiz as u64) * 1000,
        (defender.stabnib as u64) * 1000,
    ];
    let mut decoy_penalty = false;

    // Retention permille after trap shred: 650 (35% shred), or 825 (17.5% shred) with Scout Intel
    let retain_permille: u64 = if scout_intel { 825 } else { 650 };

    // Apply defender trap only when defender revealed on time
    if !defender_routed {
        match defender_trap {
            TRAP_SPIKE_PITS => {
                // Damages melee classes (shellbasher + stabnib) by 35% (17.5% with Scout Intel)
                atk_milli[0] = (atk_milli[0] * retain_permille) / 1000;
                atk_milli[3] = (atk_milli[3] * retain_permille) / 1000;
            }
            TRAP_ARCANE_SNARE => {
                // Damages ranged/magic classes (peepbow + fizzlewiz) by 35% (17.5% with Scout Intel)
                atk_milli[1] = (atk_milli[1] * retain_permille) / 1000;
                atk_milli[2] = (atk_milli[2] * retain_permille) / 1000;
            }
            TRAP_DECOY_BANNER => {
                decoy_penalty = true;
            }
            _ => {}
        }
    }

    let mut atk_score = rps_power_milli(atk_milli, def_milli);
    let mut def_score = rps_power_milli(def_milli, atk_milli);

    if decoy_penalty {
        atk_score = (atk_score * 95) / 100;
    }

    if active_cataclysm == CATACLYSM_SIEGE_FOG {
        // Siege Fog favors stealth attackers (+10%)
        atk_score = (atk_score * 110) / 100;
    }

    // Additive tactical attacker bonuses: Scout Intel (+10%) and Warband Rally (+20%)
    let mut atk_bonus_bps: u64 = 10_000;
    if scout_intel {
        atk_bonus_bps += 1_000;
    }
    if warband_rally {
        atk_bonus_bps += 2_000;
    }
    if atk_bonus_bps != 10_000 {
        atk_score = (atk_score * atk_bonus_bps) / 10_000;
    }

    if defender_routed {
        // Routed penalty: 0 fort/biome bonus + 35% combat penalty
        def_score = (def_score * 65) / 100;
    } else {
        let fort_bps = 10_000u64 + (keep_level as u64) * 1_200 + biome_defense_bps(biome);
        def_score = (def_score * fort_bps) / 10_000;
    }

    // drand variance [90%..110%] + 10% crit chance (+25%)
    let atk_var = 90u64 + (entropy[0] % 21) as u64;
    let attacker_crit = entropy[1] < 26;
    let atk_mult = if attacker_crit { atk_var + 25 } else { atk_var };
    atk_score = (atk_score * atk_mult) / 100;

    let def_var = 90u64 + (entropy[2] % 21) as u64;
    let defender_crit = entropy[3] < 26;
    let def_mult = if defender_crit { def_var + 25 } else { def_var };
    def_score = (def_score * def_mult) / 100;

    CombatResult {
        attacker_won: atk_score > def_score,
        attacker_score: atk_score,
        defender_score: def_score,
        attacker_crit,
        defender_crit,
    }
}

/// Backwards-compatible combat simulation entrypoint (no scout intel / warband rally bonuses).
#[allow(clippy::too_many_arguments)]
pub fn simulate_combat(
    attacker: &Squad,
    defender: &Squad,
    defender_trap: u32,
    keep_level: u32,
    biome: u32,
    active_cataclysm: u32,
    defender_routed: bool,
    entropy: &[u8; 32],
) -> CombatResult {
    resolve_combat(
        attacker,
        defender,
        defender_trap,
        keep_level,
        biome,
        active_cataclysm,
        defender_routed,
        false,
        false,
        entropy,
    )
}

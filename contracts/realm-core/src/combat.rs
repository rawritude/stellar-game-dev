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

/// Computes weighted 4-class RPS power for `mine` fighting `enemy`:
/// - `shellbasher` beats `stabnib` (+40%), weak to `fizzlewiz` (-20%)
/// - `peepbow` beats `fizzlewiz` (+40%), weak to `stabnib` (-20%)
/// - `fizzlewiz` beats `shellbasher` (+40%), weak to `peepbow` (-20%)
/// - `stabnib` beats `peepbow` (+40%), weak to `shellbasher` (-20%)
fn rps_power(mine: &Squad, enemy: &Squad) -> u64 {
    let enemy_total = enemy.total() as u64;
    if enemy_total == 0 {
        return (mine.total() as u64) * 100;
    }

    let class_score = |count: u32, strong_against: u32, weak_against: u32| -> u64 {
        let bonus = ((strong_against as u64) * 40) / enemy_total;
        let penalty = ((weak_against as u64) * 20) / enemy_total;
        let mult = 100u64.saturating_add(bonus).saturating_sub(penalty);
        (count as u64).saturating_mul(mult)
    };

    class_score(mine.shellbasher, enemy.stabnib, enemy.fizzlewiz)
        + class_score(mine.peepbow, enemy.fizzlewiz, enemy.stabnib)
        + class_score(mine.fizzlewiz, enemy.shellbasher, enemy.peepbow)
        + class_score(mine.stabnib, enemy.peepbow, enemy.shellbasher)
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

/// Deterministic 4-class RPS battle engine with traps, fortification, biome, cataclysm,
/// `drand` crit variance, and reveal-timeout Routed penalty.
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
    let mut eff_atk = attacker.clone();
    let mut decoy_penalty = false;

    // Apply defender trap only when defender revealed on time
    if !defender_routed {
        match defender_trap {
            TRAP_SPIKE_PITS => {
                // Damages melee classes (shellbasher + stabnib) by 20%
                eff_atk.shellbasher = eff_atk.shellbasher.saturating_sub(eff_atk.shellbasher / 5);
                eff_atk.stabnib = eff_atk.stabnib.saturating_sub(eff_atk.stabnib / 5);
            }
            TRAP_ARCANE_SNARE => {
                // Damages ranged/magic classes (fizzlewiz + peepbow) by 20%
                eff_atk.fizzlewiz = eff_atk.fizzlewiz.saturating_sub(eff_atk.fizzlewiz / 5);
                eff_atk.peepbow = eff_atk.peepbow.saturating_sub(eff_atk.peepbow / 5);
            }
            TRAP_DECOY_BANNER => {
                decoy_penalty = true;
            }
            _ => {}
        }
    }

    let mut atk_score = rps_power(&eff_atk, defender);
    let mut def_score = rps_power(defender, &eff_atk);

    if decoy_penalty {
        atk_score = (atk_score * 95) / 100;
    }

    if active_cataclysm == CATACLYSM_SIEGE_FOG {
        // Siege Fog favors stealth attackers (+10%)
        atk_score = (atk_score * 110) / 100;
    }

    if defender_routed {
        // Routed penalty: 0 fort/biome bonus + 35% combat penalty
        def_score = (def_score * 65) / 100;
    } else {
        let fort_bps = 10_000u64
            + (keep_level as u64) * 1_200
            + biome_defense_bps(biome);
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

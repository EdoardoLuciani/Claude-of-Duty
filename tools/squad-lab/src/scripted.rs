//! The hand-written squad rules the network replaced, approximated, to compare it against.
//! Cover and peeking while the player is visible, one high position held while contact lasts
//! (src/ai/squad.ts), a grenade and one flanker against a stationary player, and everyone
//! searching from the last known position once contact is lost (src/ai/search.ts).
use crate::arena::{Arena, dist};
use crate::sim::{BURST, Choice, Move, SQUAD, Sim};

#[derive(Default)]
pub struct Script {
    last_seen: Option<u16>,
    planted: f32,
    last_t: f32,
    high: Option<(usize, u16)>,
    flanker: Option<usize>,
    arrived: [f32; 4],
}

impl Script {
    /// Call every tick before decisions.
    pub fn watch(&mut self, sim: &Sim) {
        let dt = sim.t - self.last_t;
        self.last_t = sim.t;
        let side = &sim.sides[SQUAD];
        if side.units.iter().any(|&u| sim.units[u].alive() && sim.units[u].sees[0]) {
            let at = sim.player().near();
            let same = self.last_seen.is_some_and(|p| dist(sim.a.pos[p as usize], sim.a.pos[at as usize]) < 8.0);
            self.planted = if same { self.planted + dt } else { 0.0 };
            self.last_seen = Some(at);
        } else if side.contact_age > 3.0 {
            self.high = None;
            if side.contact_age > 6.0 {
                (self.planted, self.flanker) = (0.0, None);
            }
        }
        // The opening gunshot is the first known position.
        if self.last_seen.is_none() {
            self.last_seen = side.support.iter().max_by(|a, b| a.1.total_cmp(&b.1)).map(|s| s.0);
        }
    }

    pub fn decide(&mut self, sim: &mut Sim, i: usize) {
        let a = sim.a;
        let (origin, age) = (sim.units[i].to, sim.sides[SQUAD].contact_age);
        let Some(known) = self.last_seen else { return };
        if sim.units[i].ladder {
            return keep(sim, i);
        }
        if self.high.is_some_and(|(u, _)| !sim.units[u].alive()) {
            self.high = None;
        }
        if let Some((u, p)) = self.high && u == i {
            return if origin == p { peek(sim, i) } else { sim.send(i, p, Move::Run, 1) };
        }
        if age < 3.0 {
            let d = dist(a.pos[origin as usize], a.pos[known as usize]);
            if self.planted > 3.0 && sim.units[i].grenades > 0 && sim.units[i].sees[0] && d > 7.0 && d < 26.0 && sim.rng.f() < 0.3 {
                return sim.act(i, Choice { kind: Move::Grenade, dest: known, stance: 0, fire: BURST });
            }
            if self.high.is_none() && sim.squad_alive() > 1 && !sim.units[i].sees[0] && sim.rng.f() < 0.3 {
                // One soldier may take a high position that is reachable on foot.
                let spot = (0..200).map(|_| sim.rng.below(a.n) as u16).filter(|&p| {
                    let d = dist(a.pos[p as usize], a.pos[known as usize]);
                    a.pos[p as usize][1] > 2.4 && d > 6.0 && d < 40.0 && a.travel(origin, p) < 16.0
                        && a.seen(0, 0, p, known) > 0.0 && !climbs(a, origin, p)
                }).min_by(|&p, &q| a.travel(origin, p).total_cmp(&a.travel(origin, q)));
                if let Some(p) = spot {
                    self.high = Some((i, p));
                    return sim.send(i, p, Move::Run, 1);
                }
            }
            if self.planted > 8.0 && self.flanker.is_none_or(|f| !sim.units[f].alive() || f == i) && !sim.units[i].sees[0] {
                self.flanker = Some(i);
            }
            let flank = self.flanker == Some(i);
            if sim.units[i].moving() && !sim.units[i].sees[0] {
                return keep(sim, i);
            }
            // Best cover point near by: hidden when crouched, a shot when standing.
            let mut best = (score(sim, origin, origin, known), origin);
            for _ in 0..40 {
                let p = if a.near[origin as usize].is_empty() || flank { sim.rng.below(a.n) as u16 } else { sim.rng.pick(&a.near[origin as usize]) };
                if a.travel(origin, p) < if flank { 8.0 } else { 3.0 } {
                    let s = score(sim, origin, p, known);
                    if s > best.0 {
                        best = (s, p);
                    }
                }
            }
            return if best.1 == origin { peek(sim, i) } else { sim.send(i, best.1, Move::Run, 1) };
        }
        // Contact lost: walk to the last known position, then look around it.
        self.flanker = None;
        if a.travel(origin, known) > 1.0 && self.arrived[i] == 0.0 {
            return sim.send(i, known, if a.travel(origin, known) > 9.0 { Move::Run } else { Move::Covered }, 0);
        }
        self.arrived[i] = sim.t;
        if sim.units[i].moving() {
            return keep(sim, i);
        }
        let around = &a.near[known as usize];
        if !around.is_empty() {
            let p = sim.rng.pick(around);
            sim.send(i, p, Move::Covered, 0);
        }
        self.arrived[i] = 0.0;
        if sim.rng.f() < 0.2 {
            // The search moves on with new evidence (steps, shots).
            self.last_seen = sim.sides[SQUAD].support.iter().max_by(|a, b| a.1.total_cmp(&b.1)).map(|s| s.0);
        }
    }
}

fn keep(sim: &mut Sim, i: usize) {
    let u = &sim.units[i];
    let c = Choice { kind: Move::Continue, dest: u.to, stance: u.stance, fire: BURST };
    sim.act(i, c);
}
/// Half the time up and shooting, half behind cover.
fn peek(sim: &mut Sim, i: usize) {
    let up = sim.units[i].suppressed < 1.15 && sim.rng.f() < 0.55;
    let c = Choice { kind: Move::Stay, dest: sim.units[i].to, stance: !up as usize, fire: BURST };
    sim.act(i, c);
}
fn climbs(a: &Arena, from: u16, to: u16) -> bool {
    let mut p = from;
    while p != to {
        let q = a.step(p, to);
        if a.edge(p, q).ladder {
            return true;
        }
        p = q;
    }
    false
}
fn score(sim: &Sim, from: u16, p: u16, known: u16) -> f32 {
    let a = sim.a;
    let d = dist(a.pos[p as usize], a.pos[known as usize]);
    let crowd = sim.sides[SQUAD].units.iter()
        .filter(|&&u| sim.units[u].alive() && sim.units[u].to != from && dist(a.pos[sim.units[u].dest() as usize], a.pos[p as usize]) < 3.0).count() as f32;
    2.0 * a.seen(0, 0, p, known) - 2.0 * a.seen(0, 1, known, p) - 0.2 * a.travel(from, p)
        - 0.05 * (7.0 - d).max(0.0) - 0.03 * (d - 30.0).max(0.0) - crowd
}

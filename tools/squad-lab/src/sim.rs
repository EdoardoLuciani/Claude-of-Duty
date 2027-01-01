//! A simplified firefight on the arena: a dozen soldiers at most against one player. Soldiers follow
//! src/ai/tuning.ts; the player's health, armour and aim follow recorded games. Nobody knows more
//! than they have seen or heard; the soldiers share all of it at once.
use crate::arena::{Arena, NONE, RUN, Routes, dist};
use crate::rng::Rng;
use std::f32::consts::{PI, TAU};

pub const DT: f32 = 0.25;
/// The two sides, each with its own policy.
pub const SQUAD: usize = 0;
pub const PLAYER: usize = 1;
/// Most soldiers in one fight.
const CROWD: usize = 12;
pub const NCTX: usize = 29 + 2;
pub const NOPT: usize = 33;
pub const NPRIV: usize = 14;
pub const TIME_LIMIT: f32 = 120.0;
const SUPPORT: usize = 32;
const FUSE: f32 = 3.5;
/// Seconds before a grenade leaves a soldier's hand.
const WINDUP: f32 = 0.5;
/// A soldier counts a grenade this close as a danger; it hurts out to `GRENADE.0`.
const BLAST: f32 = 7.0;
/// Radius and damage at the centre, as the game's grenades and missiles.
const GRENADE: (f32, f32) = (10.0, 250.0);
const MISSILE: (f32, f32) = (20.0, 500.0);
const FLIGHT: f32 = 3.0;
/// The player cooks grenades: this much fuse is left when one lands.
const COOKED: (f32, f32) = (0.5, 2.0);
const HEAR_STEPS: f32 = 24.0;
/// How strongly a covered route avoids places the enemy may see.
const CAUTION: f32 = 14.0;
/// Weight of "somewhere else entirely" against a clue, spread over the map whatever its size.
const ELSEWHERE: f32 = 16.0;
/// Ways to shoot, as `LEARNED_FIRE` in src/ai/tuning.ts: rounds in a burst, and seconds from
/// the start of one burst to the next.
const HOLD: usize = 0;
const AIMED: usize = 1;
pub const BURST: usize = 2;
const SPRAY: usize = 3;
const FIRE: [(usize, usize, f32, f32); 4] = [(0, 0, 0.0, 0.0), (1, 2, 0.35, 0.7), (3, 7, 0.45, 1.35), (12, 20, 1.4, 2.2)];
const MAGAZINE: u32 = 30;
#[derive(Clone, Copy)]
struct Gun {
    /// Seconds between shots.
    wait: f32,
    pellets: u32,
    /// What one hit does, headshots included.
    damage: f32,
    /// Share of shots on target up close.
    steady: f32,
    /// Aim error, radians.
    spread: f32,
}
const SOLDIER: Gun = Gun { wait: 1.0 / 9.35, pellets: 1, damage: 17.0, steady: 1.0, spread: 0.032 };
/// The player's guns. Pace and damage are as recorded in games; `steady` and `spread` give each the
/// recorded damage per second at each distance, next to the others.
const GUNS: [Gun; 7] = [
    Gun { wait: 0.36, pellets: 1, damage: 48.0, steady: 0.8, spread: 0.011 }, // pistol
    Gun { wait: 0.64, pellets: 8, damage: 16.0, steady: 0.85, spread: 0.021 }, // shotgun
    Gun { wait: 0.09, pellets: 1, damage: 33.0, steady: 0.47, spread: 0.011 }, // submachine gun
    Gun { wait: 0.2, pellets: 1, damage: 75.0, steady: 0.6, spread: 0.009 }, // rifle
    Gun { wait: 0.09, pellets: 1, damage: 42.0, steady: 0.5, spread: 0.01 }, // carbine
    Gun { wait: 0.1, pellets: 1, damage: 90.0, steady: 0.27, spread: 0.011 }, // machine gun
    Gun { wait: 1.9, pellets: 1, damage: 138.0, steady: 0.95, spread: 0.004 }, // sniper rifle
];
/// Seconds a spraying soldier keeps firing at where the player was last seen.
const MEMORY: f32 = 1.2;
/// Seconds before a soldier who comes under fire thinks again.
const REACTION: f32 = 0.2;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Move {
    Stay,
    Continue,
    /// Shortest way at a run.
    Run,
    /// Out of sight where possible, at a run.
    Covered,
    /// Out of sight, crouched and silent.
    Quiet,
    Grenade,
    /// The player's missile on a marked spot under open sky.
    Strike,
}
#[derive(Clone, Copy, Debug)]
pub struct Choice {
    pub kind: Move,
    pub dest: u16,
    pub stance: usize,
    pub fire: usize,
}

pub struct Unit {
    pub side: usize,
    pub from: u16,
    pub to: u16,
    pub left: f32,
    pub total: f32,
    pub ladder: bool,
    pub path: Vec<u16>,
    pub kind: Move,
    pub stance: usize,
    pub yaw: f32,
    pub hp: f32,
    pub full: f32,
    pub grenades: u32,
    pub strikes: u32,
    pub bandages: u32,
    healing: f32,
    /// Per enemy: how far recognition has got, and whether it is in view now.
    aware: [f32; CROWD],
    pub sees: [bool; CROWD],
    /// Where a soldier last saw the player, and how long ago.
    last: (u16, f32),
    pub suppressed: f32,
    /// 1 when running, falling to 0 as a stopped body settles.
    unsteady: f32,
    pub hurt_age: f32,
    hurt_from: u16,
    pub decide_at: f32,
    think_every: f32,
    speed: f32,
    gun: Gun,
    pub fire: usize,
    ammo: u32,
    /// Rounds left in this burst; seconds until the next round, burst and full magazine.
    burst: usize,
    cool: f32,
    gap: f32,
    reload: f32,
    /// How this one likes to fight, and what the last tick was worth to it.
    pub mood: Mood,
    pub reward: f32,
    /// Recoil built up by recent rounds.
    kick: f32,
    pub shots: u32,
    pub climbs: u32,
    /// Seconds spent waiting for someone to clear the way.
    blocked: f32,
}
impl Unit {
    pub fn alive(&self) -> bool {
        self.hp > 0.0
    }
    pub fn moving(&self) -> bool {
        self.left > 0.0
    }
    /// The place this body counts as being at.
    pub fn near(&self) -> u16 {
        if self.left > self.total * 0.5 { self.from } else { self.to }
    }
    pub fn dest(&self) -> u16 {
        self.path.first().copied().unwrap_or(self.to)
    }
    pub fn posture(&self) -> usize {
        if self.ladder {
            0
        } else if self.moving() {
            (self.kind == Move::Quiet) as usize
        } else {
            self.stance
        }
    }
    pub fn sees_any(&self) -> bool {
        self.sees.iter().any(|&s| s)
    }
    fn firing(&self) -> bool {
        self.fire != HOLD && self.reload <= 0.0 && (self.sees_any() || self.covering())
    }
    /// Pouring fire on the place where the player was just seen.
    fn covering(&self) -> bool {
        self.side == SQUAD && self.fire == SPRAY && self.last.1 < MEMORY
    }
    /// Hit (age 0) or narrowly missed (age 1): a soldier who was not under fire thinks again.
    fn alarm(&mut self, from: u16, age: f32, now: f32) {
        if self.side == SQUAD && self.hurt_age > 1.5 {
            self.decide_at = self.decide_at.min(now + REACTION);
        }
        (self.hurt_from, self.hurt_age) = (from, self.hurt_age.min(age));
    }
    fn rest(&mut self, dt: f32) {
        self.cool -= dt;
        self.gap -= dt;
        self.reload -= dt;
        self.kick *= (-dt / 0.5).exp();
    }
    /// One tick on the trigger: the recoil each round is fired with.
    fn shoot(&mut self, rng: &mut Rng, out: &mut Vec<f32>) {
        out.clear();
        let mut left = DT;
        while left > 1e-4 {
            let wait = self.reload.max(self.cool).max(if self.burst == 0 { self.gap } else { 0.0 });
            if wait > 1e-4 {
                let wait = wait.min(left);
                self.rest(wait);
                left -= wait;
            } else if self.ammo == 0 {
                (self.ammo, self.reload) = (MAGAZINE, 2.6);
            } else {
                if self.burst == 0 {
                    let (fewest, most, soonest, latest) = FIRE[self.fire];
                    self.burst = fewest + rng.below(most - fewest + 1);
                    self.gap = rng.range(soonest, latest) + 0.5 * self.suppressed;
                }
                out.push(self.kick);
                self.kick += 1.0;
                self.burst -= 1;
                self.ammo -= 1;
                self.cool = self.gun.wait;
            }
        }
    }
    pub fn at(&self, a: &Arena) -> [f32; 3] {
        let (p, q) = (a.pos[self.from as usize], a.pos[self.to as usize]);
        let t = if self.total > 0.0 { 1.0 - self.left / self.total } else { 1.0 };
        [0, 1, 2].map(|i| p[i] + (q[i] - p[i]) * t)
    }
}

/// What one side believes and shares.
pub struct Side {
    pub units: Vec<usize>,
    pub foes: Vec<usize>,
    /// Chance of each enemy being at each place.
    belief: Vec<Vec<f32>>,
    pub contact_age: f32,
    pub support: Vec<(u16, f32)>,
    /// Where they could be a few seconds from now.
    soon: Vec<(u16, f32)>,
    /// Danger of every place to a standing and a crouched body.
    pub risk: [Vec<f32>; 2],
    pub deaths: Vec<(u16, f32)>,
    pub center: [f32; 3],
    spread: f32,
}

pub struct Grenade {
    pub at: u16,
    pub left: f32,
    /// Nobody sees a missile coming.
    pub missile: bool,
}

/// What the squad's first 30 seconds looked like, for judging variety.
#[derive(Default, Clone)]
pub struct Approach {
    inside: [bool; CROWD],
    above: [u32; CROWD],
    pub around: bool,
    pub grenade: bool,
    pub first_entry: Option<f32>,
}
impl Approach {
    pub const KINDS: usize = 24;
    /// Soldiers who reached the player's own floor or roof.
    pub fn entered(&self) -> usize {
        self.inside.iter().filter(|&&i| i).count()
    }
    /// Someone spent three seconds on an upper level of another building.
    pub fn high(&self) -> bool {
        self.above.iter().any(|&t| t as f32 * DT >= 3.0)
    }
    pub fn kind(&self) -> usize {
        self.entered().min(2) * 8 + [self.high(), self.grenade, self.around].iter().fold(0, |k, &b| k * 2 + b as usize)
    }
}

pub struct Sim<'a> {
    pub approach: Approach,
    pub a: &'a Arena,
    pub rng: Rng,
    pub units: Vec<Unit>,
    pub sides: [Side; 2],
    pub grenades: Vec<Grenade>,
    pub blasts: Vec<u16>,
    /// Soldiers lost to bullets, grenades and missiles.
    pub toll: [u32; 3],
    pub t: f32,
    pub over: bool,
    region: Option<Vec<u16>>,
    pub choices: Vec<Choice>,
    pub opts: Vec<f32>,
    pub ctx: Vec<f32>,
    pub priv_: Vec<f32>,
    routes: Routes,
    scratch: Vec<f32>,
    path: Vec<u16>,
}

/// A soldier's temperament, each from -1 to 1. It changes what the soldier is rewarded for, so
/// different soldiers want different things and learn to fight differently.
#[derive(Clone, Copy, Default, Debug)]
pub struct Mood {
    /// How much losing a soldier matters.
    pub care: f32,
    /// How much every passing second costs.
    pub haste: f32,
}
impl Mood {
    pub fn random(rng: &mut Rng) -> Self {
        Self { care: rng.range(-1.0, 1.0), haste: rng.range(-1.0, 1.0) }
    }
}

pub struct Setup {
    pub soldiers: usize,
    /// Keep the player on one floor or roof (index into `Arena::regions`).
    pub camp: Option<usize>,
    /// Everyone's temperament; each soldier draws its own when not given.
    pub mood: Option<Mood>,
    pub player_start: Option<u16>,
    /// Where all soldiers begin; when not given each starts alone, as `WAVE_SPAWN` in the game.
    pub squad_start: Option<u16>,
    /// Aim error relative to the recorded player's: above 1 is a worse shot.
    pub handicap: f32,
}

fn turn(from: f32, to: f32) -> f32 {
    (to - from + PI).rem_euclid(TAU) - PI
}
fn bearing(from: [f32; 3], to: [f32; 3]) -> f32 {
    (to[0] - from[0]).atan2(to[2] - from[2])
}
/// Chance that a normal error of width `s` stays within `half`.
fn within(half: f32, s: f32) -> f32 {
    let x = half / (s * std::f32::consts::SQRT_2);
    let t = 1.0 / (1.0 + 0.47047 * x);
    1.0 - t * (0.34802 + t * (-0.09588 + t * 0.74786)) * (-x * x).exp()
}

impl<'a> Sim<'a> {
    pub fn new(a: &'a Arena, seed: u64, s: &Setup) -> Self {
        let mut rng = Rng::new(seed);
        let region = s.camp.map(|r| a.regions[r].places.clone());
        let ground: Vec<u16> = (0..a.n as u16).filter(|&p| a.pos[p as usize][1] < 1.0).collect();
        let start = s.player_start.unwrap_or_else(|| match &region {
            Some(r) => rng.pick(r),
            None => rng.below(a.n) as u16,
        });
        let soldiers = s.soldiers;
        // Plates take a quarter off a hit and then absorb 50 each.
        let health = 100.0 + rng.below(4) as f32 * 50.0 / 0.75;
        // Nothing the soldiers can tell, such as their number, gives the player's gun away.
        let mut gun = GUNS[rng.below(GUNS.len())];
        gun.spread *= s.handicap;
        let mut units = Vec::new();
        let hidden: Vec<u16> = ground.iter().copied().filter(|&p| {
            a.seen(0, 0, start, p) == 0.0 && (25.0..70.0).contains(&dist(a.pos[p as usize], a.pos[start as usize]))
        }).collect();
        let around: Vec<u16> = match s.squad_start {
            Some(at) => a.near[at as usize].iter().copied().chain([at]).collect(),
            None => if hidden.is_empty() { ground } else { hidden },
        };
        for i in 0..=soldiers {
            let player = i == soldiers;
            let at = if player { start } else { rng.pick(&around) };
            units.push(Unit {
                side: player as usize,
                mood: if player { Mood::default() } else { s.mood.unwrap_or_else(|| Mood::random(&mut rng)) },
                reward: 0.0,
                from: at, to: at, left: 0.0, total: 0.0, ladder: false, path: Vec::new(),
                kind: Move::Stay, stance: 0,
                yaw: if player { rng.range(-PI, PI) } else { bearing(a.pos[at as usize], a.pos[start as usize]) },
                hp: if player { health } else { 100.0 },
                full: if player { health } else { 100.0 },
                grenades: if player { 1 + rng.below(3) as u32 } else { 1 },
                strikes: if player { rng.below(3) as u32 } else { 0 },
                bandages: 2 * player as u32,
                healing: 0.0,
                aware: [0.0; CROWD], sees: [false; CROWD], last: (at, 99.0), suppressed: 0.0, unsteady: 0.0,
                hurt_age: 99.0, hurt_from: at,
                decide_at: if player { 0.0 } else { rng.f() },
                think_every: if player { 0.5 } else { 1.0 },
                speed: if player { 1.2 } else { 1.0 },
                gun: if player { gun } else { SOLDIER },
                fire: BURST, ammo: MAGAZINE, burst: 0, cool: 0.0, gap: rng.range(0.4, 1.4), reload: 0.0, kick: 0.0,
                shots: 0, climbs: 0, blocked: 0.0,
            });
        }
        let team: Vec<usize> = (0..soldiers).collect();
        let sides = [(team.clone(), vec![soldiers]), (vec![soldiers], team)].map(|(units, foes)| {
            Side {
                belief: vec![vec![1.0; a.n]; foes.len()],
                units, foes, contact_age: 20.0, support: Vec::new(), soon: Vec::new(),
                risk: [vec![0.0; a.n], vec![0.0; a.n]], deaths: Vec::new(), center: [0.0; 3], spread: 0.0,
            }
        });
        let mut sim = Self {
            approach: Approach::default(), a, rng, units, sides,
            grenades: Vec::new(), blasts: Vec::new(), toll: [0; 3], t: 0.0, over: false, region,
            choices: Vec::new(), opts: Vec::new(), ctx: Vec::new(), priv_: Vec::new(),
            routes: Routes::default(), scratch: Vec::new(), path: Vec::new(),
        };
        // A gunshot started this: both sides know roughly where the other is.
        sim.hear(SQUAD, 0, 6.0);
        for i in 0..soldiers {
            sim.hear(PLAYER, i, 9.0);
        }
        sim.refresh();
        sim
    }

    pub fn player(&self) -> &Unit {
        self.units.last().unwrap()
    }
    pub fn squad_alive(&self) -> usize {
        self.units.iter().filter(|u| u.side == SQUAD && u.alive()).count()
    }
    /// The other side learns roughly where `foe` is, if anyone there can hear it.
    fn overhear(&mut self, foe: usize, within: f32, error: impl Fn(f32) -> f32) {
        let at = self.a.pos[self.units[foe].near() as usize];
        let side = 1 - self.units[foe].side;
        let ears = &self.sides[side];
        let close = ears.units.iter().filter(|&&e| self.units[e].alive())
            .map(|&e| dist(self.a.pos[self.units[e].near() as usize], at)).fold(f32::MAX, f32::min);
        if close < within {
            let k = ears.foes.iter().position(|&f| f == foe).unwrap();
            self.hear(side, k, error(close));
        }
    }

    fn hear(&mut self, side: usize, foe: usize, error: f32) {
        let a = self.a;
        let mut c = a.pos[self.units[self.sides[side].foes[foe]].near() as usize];
        c[0] += self.rng.gauss() * error * 0.6;
        c[2] += self.rng.gauss() * error * 0.6;
        c[1] += self.rng.gauss() * 0.8;
        let b = &mut self.sides[side].belief[foe];
        for (b, p) in b.iter_mut().zip(&a.pos) {
            // Height is easier to hear than distance: a shot from above sounds above.
            let d = (p[0] - c[0]).powi(2) + (p[2] - c[2]).powi(2) + 3.0 * (p[1] - c[1]).powi(2);
            *b *= (-d / (2.0 * error * error)).exp() + ELSEWHERE / a.n as f32;
        }
        normalise(b);
    }

    /// One tick of the world. Decisions are made by the caller between ticks.
    pub fn step(&mut self) {
        self.t += DT;
        self.blasts.clear();
        self.travel();
        for u in &mut self.units {
            let pace = if !u.moving() { 0.0 } else if u.kind == Move::Quiet { 0.6 } else { 1.0 };
            u.unsteady = (u.unsteady - DT / 0.5).max(pace);
        }
        self.look();
        self.fire();
        self.explode();
        for u in &mut self.units {
            u.hurt_age += DT;
            u.suppressed = (u.suppressed - 0.55 * DT).max(0.0);
            if u.bandages > 0 && u.alive() && u.hp < 60.0 && u.hurt_age > 3.0 && !u.sees_any() {
                u.healing += DT;
                if u.healing >= 4.0 {
                    (u.healing, u.bandages, u.hp) = (0.0, u.bandages - 1, (u.hp + 60.0).min(100.0));
                }
            } else {
                u.healing = 0.0;
            }
        }
        if (self.t / DT) as u32 % 2 == 0 {
            self.track();
            self.refresh();
        }
        if self.t <= 30.0 {
            self.note_approach();
        }
        let (dead, wiped, late) = (!self.player().alive(), self.squad_alive() == 0, self.t >= TIME_LIMIT);
        let (player, soldiers) = self.units.split_last_mut().unwrap();
        for u in soldiers {
            u.reward -= 0.006 * (1.0 + u.mood.haste) * DT;
            // Waiting forever loses: they have to finish the job.
            u.reward += if dead { 1.0 } else if late { -0.8 } else { 0.0 };
        }
        player.reward -= if dead { 1.0 } else if late { 0.3 } else { 0.0 };
        self.over = dead || wiped || late;
    }

    fn note_approach(&mut self) {
        let a = self.a;
        let home = self.player().near() as usize;
        let mut round = [0.0f32; 2];
        for (i, u) in self.units.iter().enumerate().filter(|(_, u)| u.side == SQUAD) {
            let p = u.near() as usize;
            if !u.alive() {
                continue;
            }
            let same = a.building[p] == a.building[home];
            if same && (a.pos[p][1] - a.pos[home][1]).abs() < 1.5 {
                self.approach.inside[i] = true;
                self.approach.first_entry.get_or_insert(self.t);
            } else if !same && a.pos[p][1] > 2.8 {
                self.approach.above[i] += 1;
            }
            let (s, c) = bearing(a.pos[home], a.pos[p]).sin_cos();
            round = [round[0] + s, round[1] + c];
        }
        let n = self.squad_alive() as f32;
        self.approach.around |= n > 1.0 && (round[0].powi(2) + round[1].powi(2)).sqrt() / n < 0.5;
    }

    fn travel(&mut self) {
        let a = self.a;
        for i in 0..self.units.len() {
            if !self.units[i].alive() {
                continue;
            }
            let mut budget = DT;
            while budget > 0.0 {
                let u = &mut self.units[i];
                if u.left <= 0.0 {
                    u.from = u.to;
                    (u.total, u.ladder) = (0.0, false);
                    let Some(&next) = u.path.last() else { break };
                    let e = a.edge(u.from, next);
                    // One body per place and one climber per ladder. Bodies squeeze past after a second.
                    let from = u.from;
                    let busy = self.units.iter().enumerate().any(|(k, o)| k != i && o.alive() && if e.ladder {
                        o.ladder && ((o.from, o.to) == (from, next) || (o.from, o.to) == (next, from))
                    } else {
                        o.to == next && self.units[i].blocked < 1.0
                    });
                    let u = &mut self.units[i];
                    if busy {
                        u.blocked += budget;
                        break;
                    }
                    u.blocked = 0.0;
                    u.path.pop();
                    // Soldiers slow down to shoot on the move.
                    let firing = u.side == SQUAD && u.firing();
                    let pace = if e.ladder { 1.0 } else if u.kind == Move::Quiet { 0.5 } else if firing { 3.0 / RUN } else { u.speed };
                    (u.to, u.left, u.total, u.ladder) = (next, e.time / pace, e.time / pace, e.ladder);
                    u.climbs += e.ladder as u32;
                }
                let u = &mut self.units[i];
                let used = budget.min(u.left);
                u.left -= used;
                budget -= used;
            }
            let u = &self.units[i];
            if u.moving() && u.kind != Move::Quiet && self.rng.f() < 0.4 {
                self.overhear(i, HEAR_STEPS, |d| 1.0 + d * 0.12);
            }
        }
    }

    fn look(&mut self) {
        let a = self.a;
        for i in 0..self.units.len() {
            if !self.units[i].alive() {
                self.units[i].sees = [false; CROWD];
                continue;
            }
            let yaw = self.gaze(i);
            let u = &self.units[i];
            let (near, here, eye) = (u.near(), a.pos[u.near() as usize], u.posture());
            let (mut aware, mut sees, mut last) = (u.aware, [false; CROWD], (u.last.0, u.last.1 + DT));
            let cone = if u.sees_any() || u.hurt_age < 3.0 { 0.42 } else { 0.62 };
            for (k, &f) in self.sides[u.side].foes.iter().enumerate() {
                let foe = &self.units[f];
                if !foe.alive() {
                    aware[k] = 0.0;
                    continue;
                }
                let there = a.pos[foe.near() as usize];
                let d = dist(here, there);
                let shown = a.seen(eye, foe.posture(), near, foe.near());
                let inside = turn(yaw, bearing(here, there)).cos() > cone || d < 4.5;
                if shown > 0.0 && inside {
                    let quick = if u.side == SQUAD { 0.44 } else { 0.16 } + d * 0.0075 + if u.hurt_age < 6.0 { 0.0 } else { 0.2 };
                    let still = if foe.moving() { 1.0 } else { 1.5 };
                    aware[k] = (aware[k] + DT / (quick * still / shown.max(0.34))).min(1.0);
                    sees[k] = aware[k] >= 1.0;
                    if sees[k] {
                        last = (foe.near(), 0.0);
                    }
                } else {
                    aware[k] = (aware[k] - DT * 0.35).max(0.0);
                }
            }
            let u = &mut self.units[i];
            // Spotting the player is a reason to think again, and the aim takes a moment to settle.
            if u.side == SQUAD && sees[0] && u.last.1 > 1.0 {
                u.unsteady = u.unsteady.max(0.05);
                u.decide_at = u.decide_at.min(self.t + REACTION);
            }
            (u.yaw, u.aware, u.sees, u.last) = (yaw, aware, sees, last);
        }
    }

    /// Where a unit turns its head: a visible enemy, incoming fire, or the likeliest direction.
    fn gaze(&self, i: usize) -> f32 {
        let (a, u) = (self.a, &self.units[i]);
        let side = &self.sides[u.side];
        let here = a.pos[u.near() as usize];
        let seen = side.foes.iter().enumerate().filter(|&(k, _)| u.sees[k])
            .map(|(_, &f)| a.pos[self.units[f].near() as usize])
            .min_by(|p, q| dist(here, *p).total_cmp(&dist(here, *q)));
        let want = if let Some(p) = seen {
            bearing(here, p)
        } else if u.covering() {
            bearing(here, a.pos[u.last.0 as usize])
        } else if u.hurt_age < 1.5 {
            bearing(here, a.pos[u.hurt_from as usize])
        } else if u.moving() && u.kind == Move::Run {
            bearing(a.pos[u.from as usize], a.pos[u.to as usize])
        } else {
            let mut sectors = [0.0f32; 12];
            for &(p, w) in &side.support {
                let s = a.seen(u.posture(), 0, u.near(), p);
                if s > 0.0 {
                    let b = bearing(here, a.pos[p as usize]).rem_euclid(TAU);
                    sectors[(b / TAU * 12.0) as usize % 12] += w * s;
                }
            }
            let (best, mass) = sectors.iter().enumerate().max_by(|p, q| p.1.total_cmp(q.1)).unwrap();
            if *mass > 0.01 {
                (best as f32 + 0.5) / 12.0 * TAU
            } else if let Some(&(p, _)) = side.support.iter().max_by(|p, q| p.1.total_cmp(&q.1)) {
                // Nothing in view: face the way they would come.
                let step = a.step(u.near(), p);
                if step == NONE { u.yaw } else { bearing(here, a.pos[step as usize]) }
            } else {
                u.yaw
            }
        };
        u.yaw + turn(u.yaw, want).clamp(-TAU * DT, TAU * DT)
    }

    fn fire(&mut self) {
        let a = self.a;
        let mut kicks: Vec<f32> = Vec::new();
        let mut hits: Vec<(usize, usize, u32, f32)> = Vec::new();
        for i in 0..self.units.len() {
            let aim = self.aim(i);
            let u = &mut self.units[i];
            let Some((f, there)) = aim else {
                u.rest(DT);
                continue;
            };
            if u.side == PLAYER {
                kicks.clear();
                u.cool = u.cool.max(0.0);
                while u.cool < DT {
                    kicks.extend((0..u.gun.pellets).map(|_| 0.0));
                    u.cool += u.gun.wait;
                }
                u.cool -= DT;
            } else {
                u.shoot(&mut self.rng, &mut kicks);
            }
            let (u, foe) = (&self.units[i], &self.units[f]);
            let d = dist(a.pos[u.near() as usize], a.pos[there as usize]).max(1.0);
            let spread = u.gun.spread * if foe.moving() { 1.35 } else { 1.0 };
            let shown = if u.sees_any() { a.seen(u.posture(), foe.posture(), u.near(), foe.near()) } else { 0.0 };
            let tall = if foe.posture() == 0 { 0.85 } else { 0.5 } * shown;
            let landed = kicks.iter().filter(|&&kick| {
                let spread = spread * if u.side == PLAYER {
                    (1.0 + 0.3 * u.suppressed) * (1.0 + 1.6 * u.unsteady)
                } else {
                    0.12 + 0.04 * kick * kick + 0.15 * u.suppressed + 2.0 * u.unsteady
                };
                shown > 0.0 && self.rng.f() < u.gun.steady * within(0.23, spread * d) * within(tall, spread * 0.8 * d)
            }).count() as f32;
            let rounds = kicks.len() as u32;
            // Fire on an empty spot bothers nobody.
            let close = dist(a.pos[foe.near() as usize], a.pos[there as usize]) < 3.0;
            if rounds > 0 {
                hits.push((i, f, if close { rounds } else { 0 }, landed * u.gun.damage));
            }
            self.units[i].shots += rounds;
        }
        for (i, f, rounds, damage) in hits {
            let (shooter, side) = (self.units[i].near(), self.units[i].side);
            if rounds > 0 {
                let foe = &mut self.units[f];
                // A miss does not spoil a soldier's aim, but it does make them think again.
                let rattled = if side == SQUAD { 0.05 * rounds as f32 } else if damage > 0.0 { 0.35 } else { 0.0 };
                foe.suppressed = (foe.suppressed + rattled).min(1.6);
                foe.alarm(shooter, if damage > 0.0 { 0.0 } else { 1.0 }, self.t);
            }
            self.overhear(i, f32::MAX, |d| 1.0 + 0.06 * d);
            self.wound(f, damage, 0);
        }
    }

    /// Who a unit shoots at this tick and where, if it may: nobody shoots through a teammate.
    fn aim(&self, i: usize) -> Option<(usize, u16)> {
        let (a, u) = (self.a, &self.units[i]);
        if !u.alive() || u.ladder || u.fire == HOLD {
            return None;
        }
        let here = a.pos[u.near() as usize];
        let seen = self.sides[u.side].foes.iter().enumerate().filter(|&(k, _)| u.sees[k])
            .map(|(_, &f)| (f, self.units[f].near()))
            .min_by(|p, q| dist(here, a.pos[p.1 as usize]).total_cmp(&dist(here, a.pos[q.1 as usize])));
        let (f, place) = seen.or_else(|| u.covering().then(|| (self.units.len() - 1, u.last.0)))?;
        let there = a.pos[place as usize];
        let d = dist(here, there).max(1.0);
        let way = [0, 1, 2].map(|k| (there[k] - here[k]) / d);
        let blocked = self.units.iter().enumerate().any(|(m, o)| {
            let p = a.pos[o.near() as usize];
            let along: f32 = (0..3).map(|k| (p[k] - here[k]) * way[k]).sum();
            m != i && o.side == u.side && o.alive() && along > 0.3 && along < d
                && dist(p, [0, 1, 2].map(|k| here[k] + way[k] * along)) < 0.5
        });
        (turn(u.yaw, bearing(here, there)).abs() <= 0.5 && !blocked).then_some((f, place))
    }

    fn wound(&mut self, f: usize, damage: f32, cause: usize) {
        let u = &mut self.units[f];
        if damage <= 0.0 || !u.alive() {
            return;
        }
        let dealt = damage.min(u.hp);
        u.hp -= dealt;
        let (side, dead, at, full) = (u.side, u.hp <= 0.0, u.near(), u.full);
        let (player, team) = self.units.split_last_mut().unwrap();
        // They win and lose together: every hit and every loss counts for all of them.
        if side == PLAYER {
            team.iter_mut().for_each(|u| u.reward += 0.5 * dealt / full);
            player.reward -= 0.3 * dealt / full;
            return;
        }
        let soldiers = team.len() as f32;
        player.reward += 0.45 * dealt / full / soldiers;
        team.iter_mut().for_each(|u| u.reward -= 0.05 * dealt / full);
        if dead {
            self.toll[cause] += 1;
            self.sides[SQUAD].deaths.push((at, self.t));
            team.iter_mut().for_each(|u| u.reward -= 0.15 * 3f32.powf(u.mood.care));
            player.reward += 0.9 / soldiers;
        }
    }

    fn explode(&mut self) {
        let a = self.a;
        self.grenades.iter_mut().for_each(|g| g.left -= DT);
        while let Some(i) = self.grenades.iter().position(|g| g.left <= 0.0) {
            let g = self.grenades.swap_remove(i);
            self.blasts.push(g.at);
            let (radius, power) = if g.missile { MISSILE } else { GRENADE };
            for i in 0..self.units.len() {
                let near = self.units[i].near();
                let d = dist(a.pos[near as usize], a.pos[g.at as usize]);
                // A blast reaches round a corner, weaker.
                let open = if a.seen(1, self.units[i].posture(), g.at, near) > 0.0 { 1.0 } else if a.travel(g.at, near) < 1.0 { 0.65 } else { 0.0 };
                if d < radius && open > 0.0 {
                    let left = 1.0 - d / radius;
                    self.units[i].alarm(g.at, 0.0, self.t);
                    self.units[i].suppressed = (self.units[i].suppressed + 1.4 * left * open).min(1.6);
                    let fade = if self.units[i].side == PLAYER { 1.6 } else { 2.0 };
                    self.wound(i, power * left.powf(fade) * open, 1 + g.missile as usize);
                }
            }
        }
    }

    /// Move the belief on: they may have walked, and they are not where we can see they are not.
    fn track(&mut self) {
        let a = self.a;
        for s in 0..2 {
            let mut contact = false;
            for k in 0..self.sides[s].foes.len() {
                let foe = &self.units[self.sides[s].foes[k]];
                if !foe.alive() {
                    continue;
                }
                let spotted = self.sides[s].units.iter().any(|&u| self.units[u].sees[k]);
                let mut b = std::mem::take(&mut self.sides[s].belief[k]);
                if spotted {
                    contact = true;
                    b.iter_mut().for_each(|b| *b = 0.0);
                    b[foe.near() as usize] = 1.0;
                } else {
                    diffuse(a, &mut b, &mut self.scratch, 0.6);
                    for &u in &self.sides[s].units {
                        let u = &self.units[u];
                        if !u.alive() {
                            continue;
                        }
                        let here = a.pos[u.near() as usize];
                        let (fx, fz) = u.yaw.sin_cos();
                        let row = a.seen_row(u.posture(), u.near());
                        for ((b, &s), p) in b.iter_mut().zip(row).zip(&a.pos) {
                            let (x, z) = (p[0] - here[0], p[2] - here[2]);
                            if s > 0 && x * fx + z * fz >= 0.62 * (x * x + z * z).sqrt() {
                                *b *= 1.0 - 0.75 * s as f32 / 255.0;
                            }
                        }
                    }
                    normalise(&mut b);
                }
                self.sides[s].belief[k] = b;
            }
            self.sides[s].contact_age = if contact { 0.0 } else { self.sides[s].contact_age + 2.0 * DT };
        }
    }

    /// Rebuild what planning reads from the belief: likely places and the danger they cast.
    fn refresh(&mut self) {
        let a = self.a;
        for s in 0..2 {
            let mut sum = std::mem::take(&mut self.scratch);
            sum.clear();
            sum.resize(a.n, 0.0);
            for (k, &f) in self.sides[s].foes.iter().enumerate() {
                if self.units[f].alive() {
                    sum.iter_mut().zip(&self.sides[s].belief[k]).for_each(|(s, b)| *s += b);
                }
            }
            let mut ahead = sum.clone();
            self.sides[s].support = draw(&sum, &mut self.rng);
            if s == SQUAD {
                for _ in 0..4 {
                    diffuse(a, &mut ahead, &mut sum, 0.7);
                }
                self.sides[s].soon = draw(&ahead, &mut self.rng);
            } else {
                self.sides[s].soon = self.sides[s].support.clone();
            }
            self.scratch = sum;
            let side = &mut self.sides[s];
            for body in 0..2 {
                side.risk[body].iter_mut().for_each(|r| *r = 0.0);
                for &(p, w) in &side.support {
                    let w = w / 255.0;
                    side.risk[body].iter_mut().zip(a.threat_row(body, p)).for_each(|(r, &t)| *r += w * t as f32);
                }
            }
            let total: f32 = side.support.iter().map(|s| s.1).sum::<f32>().max(1e-6);
            side.center = [0, 1, 2].map(|i| side.support.iter().map(|&(p, w)| a.pos[p as usize][i] * w).sum::<f32>() / total);
            side.spread = side.support.iter().map(|&(p, w)| dist(a.pos[p as usize], side.center) * w).sum::<f32>() / total;
        }
    }

    pub fn due(&self, i: usize) -> bool {
        self.units[i].alive() && self.t >= self.units[i].decide_at
    }

    fn origin(&self, i: usize) -> u16 {
        self.units[i].to
    }

    /// Fill `ctx`, `priv_`, `choices` and `opts` for one unit.
    pub fn think(&mut self, i: usize) {
        let a = self.a;
        let s = self.units[i].side;
        let player = s == PLAYER;
        let origin = self.origin(i);
        let risk = std::mem::take(&mut self.sides[s].risk);
        let mut routes = std::mem::take(&mut self.routes);

        let mut choices = std::mem::take(&mut self.choices);
        choices.clear();
        let add = |c: &mut Vec<Choice>, kind, dest, stance, fire| c.push(Choice { kind, dest, stance, fire });
        // How to shoot is part of every option; the player just shoots.
        let ways = if player { BURST..BURST + 1 } else { 0..FIRE.len() };
        for stance in 0..2 {
            ways.clone().for_each(|w| add(&mut choices, Move::Stay, origin, stance, w));
        }
        let (dest, stance, fire) = (self.units[i].dest(), self.units[i].stance, self.units[i].fire);
        if !self.units[i].path.is_empty() {
            add(&mut choices, Move::Continue, dest, stance, fire);
            if !player {
                add(&mut choices, Move::Continue, dest, stance, self.rng.below(FIRE.len()));
            }
        }
        let region = if player { self.region.take() } else { None };
        for n in 0..15 {
            let dest = match (&region, n % 5) {
                (Some(r), _) => self.rng.pick(r),
                (None, 0 | 1) if !a.near[origin as usize].is_empty() => self.rng.pick(&a.near[origin as usize]),
                (None, 2 | 3) => (0..60).map(|_| self.rng.below(a.n) as u16).find(|&p| a.travel(origin, p) < 12.0).unwrap_or(origin),
                // Somewhere they might be, or next to it.
                _ if !self.sides[s].support.is_empty() => {
                    let p = self.rng.pick(&self.sides[s].support).0;
                    if n % 2 == 0 || a.near[p as usize].is_empty() { p } else { self.rng.pick(&a.near[p as usize]) }
                }
                _ => self.rng.below(a.n) as u16,
            };
            if dest != origin {
                let kind = [Move::Run, Move::Covered, Move::Quiet][self.rng.below(3)];
                let stance = self.rng.below(2);
                let fire = if player { BURST } else { self.rng.below(FIRE.len()) };
                add(&mut choices, kind, dest, stance, fire);
            }
        }
        if region.is_some() {
            self.region = region;
        }
        // As in the game, nobody throws at a guess.
        // The player also throws at footsteps: round a corner or down the stairs.
        if self.units[i].grenades > 0 && !self.units[i].ladder && self.sides[s].contact_age < if player { 12.0 } else { 3.0 } {
            for _ in 0..3 {
                if self.sides[s].support.is_empty() {
                    break;
                }
                let p = self.rng.pick(&self.sides[s].support).0;
                let d = dist(a.pos[origin as usize], a.pos[p as usize]);
                // It has to land where the thrower can see, or right beside it.
                let open = |q: u16| a.seen(0, 0, origin, q) > 0.0;
                let beside = |q: u16| open(q) || a.adj[q as usize].iter().any(|e| open(e.to));
                if d > if player { 4.0 } else { 7.0 } && d < 27.0 && (beside(p) || player && a.adj[p as usize].iter().any(|e| beside(e.to))) {
                    add(&mut choices, Move::Grenade, p, 0, fire);
                }
            }
        }
        if self.units[i].strikes > 0 && !self.units[i].ladder && !self.grenades.iter().any(|g| g.missile) {
            for _ in 0..4 {
                let Some(&(p, _)) = (!self.sides[s].support.is_empty()).then(|| &self.sides[s].support[self.rng.below(self.sides[s].support.len())]) else { break };
                let p = if self.rng.below(2) == 0 || a.near[p as usize].is_empty() { p } else { self.rng.pick(&a.near[p as usize]) };
                if a.sky[p as usize] && a.seen(0, 0, origin, p) > 0.0 {
                    add(&mut choices, Move::Strike, p, 1, fire);
                }
            }
        }

        let goals: Vec<u16> = choices.iter().filter(|c| matches!(c.kind, Move::Covered | Move::Quiet)).map(|c| c.dest).collect();
        if !goals.is_empty() {
            routes.solve(a, origin, |p| CAUTION * risk[0][p], &goals);
        }

        let me = &self.units[i];
        let side = &self.sides[s];
        let here = a.pos[origin as usize];
        let mates: Vec<&Unit> = side.units.iter().filter(|&&m| m != i && self.units[m].alive()).map(|&m| &self.units[m]).collect();
        // Which likely places a teammate already covers, now and in a few seconds.
        let watched = |p: u16| mates.iter().any(|m| a.threat(m.stance, 0, m.dest(), p) > 0.05);
        let now: Vec<(u16, f32, bool)> = side.support.iter().map(|&(p, w)| (p, w, watched(p))).collect();
        let soon: Vec<(u16, f32, bool)> = side.soon.iter().map(|&(p, w)| (p, w, watched(p))).collect();
        let heat = |p: u16| -> f32 {
            side.deaths.iter().filter(|d| dist(a.pos[d.0 as usize], a.pos[p as usize]) < 4.0)
                .map(|d| (-(self.t - d.1) / 30.0).exp()).sum()
        };
        let blast = |p: u16| -> f32 {
            self.grenades.iter().filter(|g| !g.missile && dist(a.pos[g.at as usize], a.pos[p as usize]) < BLAST && a.seen(1, 0, g.at, p) > 0.0)
                .map(|g| 1.0 - 0.15 * g.left).sum()
        };
        let direction = |p: u16| bearing(side.center, a.pos[p as usize]);

        let mut opts = std::mem::take(&mut self.opts);
        let mut path = std::mem::take(&mut self.path);
        opts.clear();
        let mut kept = 0;
        for c in 0..choices.len() {
            let Choice { kind, dest, stance, fire } = choices[c];
            let mut route = [0.0f32; 4]; // seconds, danger, climbs, past deaths
            if matches!(kind, Move::Run | Move::Covered | Move::Quiet | Move::Continue) {
                match kind {
                    Move::Run => walk(a, origin, dest, &mut path),
                    Move::Continue => path.clone_from(&me.path),
                    _ => if !routes.path(origin, dest, &mut path) { continue },
                }
                if path.is_empty() || path.len() > 70 {
                    continue;
                }
                let quiet = kind == Move::Quiet || (kind == Move::Continue && me.kind == Move::Quiet);
                let mut at = origin;
                for &p in path.iter().rev() {
                    let e = a.edge(at, p);
                    let time = e.time * if quiet && !e.ladder { 2.0 } else { 1.0 };
                    route[0] += time;
                    route[1] += time * risk[quiet as usize][p as usize];
                    route[2] += e.ladder as u32 as f32;
                    route[3] = route[3].max(heat(p));
                    at = p;
                }
            }
            choices[kept] = choices[c];
            kept += 1;
            let strike = kind == Move::Strike;
            let throw = strike || kind == Move::Grenade;
            let there = a.pos[dest as usize];
            let (mut view, mut fresh, mut check, mut walk_to) = (0.0, 0.0, 0.0, 0.0);
            for &(p, w, watched) in &now {
                let t = a.threat(stance, 0, dest, p);
                view += w * t;
                fresh += if watched { 0.0 } else { w * t };
                walk_to += w * a.travel(dest, p).min(20.0);
                if throw {
                    check += w * (dist(a.pos[p as usize], there) < if strike { 10.0 } else { 4.5 } && a.seen(1, 0, dest, p) > 0.0) as u32 as f32;
                } else {
                    check += w * (a.travel(dest, p) < 0.9) as u32 as f32;
                }
            }
            let later: f32 = soon.iter().filter(|s| !s.2).map(|&(p, w, _)| w * a.threat(stance, 0, dest, p)).sum();
            let mass = 1.0 / now.iter().map(|n| n.1).sum::<f32>().max(1.0);
            let close = mates.iter().map(|m| a.travel(m.dest(), dest)).fold(9.0, f32::min);
            let angles = || mates.iter().map(|m| turn(direction(m.dest()), direction(dest)).abs());
            let angle = angles().fold(PI, f32::min);
            let crowd = angles().filter(|&x| x < PI / 4.0).count() as f32;
            let friendly = mates.iter().filter(|m| dist(a.pos[m.near() as usize], there) < 8.0).count() as f32;
            let f = [
                (kind == Move::Stay) as u32 as f32,
                (kind == Move::Continue) as u32 as f32,
                (kind == Move::Run) as u32 as f32,
                (kind == Move::Covered) as u32 as f32,
                (kind == Move::Quiet) as u32 as f32,
                throw as u32 as f32,
                stance as f32,
                route[0] / 10.0,
                (route[1] / 2.0).min(3.0),
                route[2],
                route[3],
                risk[0][dest as usize].min(2.0) * 2.0,
                risk[stance][dest as usize].min(2.0) * 2.0,
                view * 2.0,
                view * mass * 2.0,
                fresh * mass * 2.0,
                later * mass * 2.0,
                check * mass,
                walk_to * mass / 10.0,
                (there[1] - here[1]) / 5.0,
                (there[1] - side.center[1]) / 5.0,
                dist(there, side.center) / 25.0,
                close / 9.0,
                angle / PI,
                friendly / 3.0,
                heat(dest),
                blast(dest),
                a.open[dest as usize] * 4.0,
                (a.building[dest as usize] > 0) as u32 as f32,
                crowd / 3.0,
                (fire == HOLD) as u32 as f32,
                (fire == AIMED) as u32 as f32,
                (fire == SPRAY) as u32 as f32,
            ];
            opts.extend_from_slice(&f);
        }
        choices.truncate(kept);

        let seeing = |u: &Unit| u.sees_any() as u32 as f32;
        let total = side.units.len() as f32;
        let mut ctx = std::mem::take(&mut self.ctx);
        ctx.clear();
        ctx.extend_from_slice(&[
            me.hp / me.full,
            me.grenades as f32 / 2.0,
            me.bandages as f32 / 2.0,
            me.posture() as f32,
            me.moving() as u32 as f32,
            me.ladder as u32 as f32,
            seeing(me),
            me.sees.iter().filter(|&&s| s).count() as f32 / 3.0,
            me.suppressed,
            (-me.hurt_age / 3.0).exp(),
            risk[0][origin as usize].min(2.0) * 2.0,
            risk[1][origin as usize].min(2.0) * 2.0,
            (-side.contact_age / 4.0).exp(),
            (side.contact_age / 30.0).min(1.5),
            side.spread / 15.0,
            (side.center[1] - here[1]) / 5.0,
            dist(side.center, here) / 30.0,
            here[1] / 7.0,
            (a.building[origin as usize] > 0) as u32 as f32,
            mates.len() as f32 / 3.0,
            total / 4.0,
            mates.iter().map(|m| seeing(m)).sum::<f32>() / 3.0,
            mates.iter().map(|m| a.travel(m.near(), origin)).fold(12.0, f32::min) / 12.0,
            (total - 1.0 - mates.len() as f32) / 3.0,
            side.foes.iter().filter(|&&f| self.units[f].alive()).count() as f32 / 4.0,
            self.t / TIME_LIMIT,
            blast(origin),
            me.ammo as f32 / MAGAZINE as f32,
            (me.reload > 0.0) as u32 as f32,
            if player { me.strikes as f32 / 2.0 } else { me.mood.care },
            if player { 0.01 / me.gun.spread } else { me.mood.haste },
        ]);
        debug_assert_eq!(ctx.len(), NCTX);

        // Only the outcome estimate used in training may read the truth.
        let foes: Vec<&Unit> = side.foes.iter().map(|&f| &self.units[f]).filter(|f| f.alive()).collect();
        let closest = foes.iter().min_by(|p, q| a.travel(origin, p.near()).total_cmp(&a.travel(origin, q.near())));
        self.priv_.clear();
        self.priv_.extend_from_slice(&closest.map_or([0.0; 7], |f| [
            a.travel(origin, f.near()) / 12.0,
            dist(here, a.pos[f.near() as usize]) / 30.0,
            a.seen(me.posture(), f.posture(), me.near(), f.near()),
            a.seen(f.posture(), me.posture(), f.near(), me.near()),
            (a.pos[f.near() as usize][1] - here[1]) / 5.0,
            seeing(f),
            f.suppressed,
        ]));
        self.priv_.push(foes.iter().map(|f| f.hp / f.full).sum::<f32>() / side.foes.len() as f32);
        self.priv_.push(mates.iter().map(|m| m.hp / m.full).sum::<f32>() / 3.0);
        self.priv_.push(self.region.is_some() as u32 as f32);
        // Luck of the draw that no soldier may know: how well armed and armoured the player is.
        let (armed, gun) = (self.units.last().unwrap(), self.units.last().unwrap().gun);
        self.priv_.extend_from_slice(&[
            gun.pellets as f32 * gun.damage * gun.steady / gun.wait / 250.0,
            0.01 / gun.spread,
            armed.strikes as f32 / 2.0,
            armed.full / 250.0,
        ]);

        self.ctx = ctx;
        self.opts = opts;
        self.path = path;
        self.choices = choices;
        self.routes = routes;
        self.sides[s].risk = risk;
    }

    /// Carry out one of the choices from the last `think`.
    pub fn act(&mut self, i: usize, choice: Choice) {
        let origin = self.origin(i);
        let Choice { kind, dest, stance, fire } = choice;
        let mut path = std::mem::take(&mut self.units[i].path);
        match kind {
            Move::Stay => path.clear(),
            Move::Run => walk(self.a, origin, dest, &mut path),
            Move::Covered | Move::Quiet => {
                self.routes.path(origin, dest, &mut path);
            }
            Move::Continue => {}
            Move::Strike => {
                self.grenades.push(Grenade { at: dest, left: FLIGHT, missile: true });
                self.units[i].strikes -= 1;
            }
            Move::Grenade => {
                let player = self.units[i].side == PLAYER;
                let left = if player { self.rng.range(COOKED.0, COOKED.1) + 0.5 } else { WINDUP + FUSE };
                self.grenades.push(Grenade { at: dest, left, missile: false });
                // One landing beside a soldier makes them think again at once.
                for k in 0..self.units.len() {
                    let u = &self.units[k];
                    let near = u.near();
                    if u.side == SQUAD && dist(self.a.pos[near as usize], self.a.pos[dest as usize]) < BLAST && self.a.seen(1, 0, dest, near) > 0.0 {
                        self.units[k].decide_at = self.units[k].decide_at.min(self.t + 0.5 + REACTION);
                    }
                }
                self.units[i].grenades -= 1;
                self.approach.grenade |= self.units[i].side == SQUAD && self.t <= 30.0;
            }
        }
        let u = &mut self.units[i];
        (u.path, u.fire) = (path, fire);
        if !matches!(kind, Move::Continue | Move::Grenade | Move::Strike) {
            (u.kind, u.stance) = (kind, stance);
        }
        u.decide_at = self.t + u.think_every;
    }

    /// For a hand-written opponent: a covered or direct walk without scoring options.
    pub fn send(&mut self, i: usize, dest: u16, kind: Move, stance: usize) {
        if kind != Move::Run && kind != Move::Stay {
            let mut routes = std::mem::take(&mut self.routes);
            let risk = &self.sides[self.units[i].side].risk[0];
            routes.solve(self.a, self.origin(i), |p| CAUTION * risk[p], &[dest]);
            self.routes = routes;
        }
        self.act(i, Choice { kind, dest, stance, fire: BURST });
    }
}

/// Shortest route, last place first.
fn walk(a: &Arena, from: u16, to: u16, out: &mut Vec<u16>) {
    out.clear();
    let mut p = from;
    while p != to {
        p = a.step(p, to);
        out.push(p);
    }
    out.reverse();
}

fn diffuse(a: &Arena, b: &mut Vec<f32>, scratch: &mut Vec<f32>, share: f32) {
    scratch.clear();
    scratch.extend(b.iter().map(|b| b * (1.0 - share)));
    for (p, &m) in b.iter().enumerate() {
        if m > 1e-6 {
            let each = m * share / a.adj[p].len() as f32;
            for e in &a.adj[p] {
                // A ladder or a long flight takes several steps to cross.
                let cross = (0.5 / e.time).min(1.0);
                scratch[e.to as usize] += each * cross;
                scratch[p] += each * (1.0 - cross);
            }
        }
    }
    std::mem::swap(b, scratch);
}

fn normalise(b: &mut [f32]) {
    let sum: f32 = b.iter().sum();
    if sum < 1e-9 {
        let even = 1.0 / b.len() as f32;
        b.iter_mut().for_each(|b| *b = even);
    } else {
        b.iter_mut().for_each(|b| *b /= sum);
    }
}

/// A small fair sample of a belief: evenly spaced draws, equal places merged.
fn draw(b: &[f32], rng: &mut Rng) -> Vec<(u16, f32)> {
    let total: f32 = b.iter().sum();
    let mut out: Vec<(u16, f32)> = Vec::with_capacity(SUPPORT);
    if total <= 0.0 {
        return out;
    }
    let step = total / SUPPORT as f32;
    let (mut next, mut sum) = (rng.f() * step, 0.0);
    for (p, &m) in b.iter().enumerate() {
        sum += m;
        let mut w = 0.0;
        while next < sum {
            w += step;
            next += step;
        }
        if w > 0.0 {
            out.push((p as u16, w));
        }
    }
    out
}

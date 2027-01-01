//! Repeat identical starts to see how varied and effective a squad is, and record replays.
use crate::arena::{Arena, dist};
use crate::net::PolicyTape;
use crate::rng::Rng;
use crate::scripted::Script;
use crate::sim::{Approach, Mood, SQUAD, Setup, Sim};
use crate::train::{Brains, choose};
use std::{collections::HashMap, fmt::Write, thread};

#[derive(Default, Clone)]
pub struct Fight {
    won: bool,
    timeout: bool,
    lost: usize,
    seconds: f32,
    approach: Approach,
    ladder: u32,
    /// Each soldier's position over the first 30 s, sampled every 3 s.
    track: Vec<[f32; 3]>,
}

/// Play one fight; `log` receives one JSON frame per tick when given.
pub fn play(a: &Arena, b: &Brains, seed: u64, setup: &Setup, scripted: bool, mut log: Option<&mut String>) -> Fight {
    let mut sim = Sim::new(a, seed, setup);
    let mut script = scripted.then(Script::default);
    let (mut tape, mut probs) = (PolicyTape::default(), Vec::new());
    let mut f = Fight::default();
    let soldiers = setup.soldiers;
    while !sim.over {
        if let Some(s) = &mut script {
            s.watch(&sim);
        }
        for i in 0..sim.units.len() {
            if !sim.due(i) {
                continue;
            }
            if sim.units[i].side == SQUAD && let Some(s) = &mut script {
                s.decide(&mut sim, i);
                sim.units[i].decide_at = sim.t + 1.0;
                continue;
            }
            sim.think(i);
            let (k, _) = choose(&b.policy[sim.units[i].side], &mut sim, &mut tape, &mut probs);
            let c = sim.choices[k];
            sim.act(i, c);
        }
        let fired: Vec<u32> = sim.units.iter().map(|u| u.shots).collect();
        sim.step();
        if let Some(log) = &mut log {
            frame(&sim, &fired, log);
        }
        if sim.t <= 30.0 && sim.t % 3.0 == 0.0 {
            f.track.extend(sim.units[..soldiers].iter().map(|u| a.pos[u.near() as usize]));
        }
    }
    f.won = !sim.player().alive();
    f.lost = soldiers - sim.squad_alive();
    f.timeout = !f.won && f.lost < soldiers;
    f.seconds = sim.t;
    f.approach = sim.approach.clone();
    f.ladder = sim.units[..soldiers].iter().map(|u| u.climbs).sum();
    f
}

fn frame(sim: &Sim, fired: &[u32], out: &mut String) {
    out.push_str(if out.is_empty() { "{\"u\":[" } else { ",{\"u\":[" });
    for (i, u) in sim.units.iter().enumerate() {
        let [x, y, z] = u.at(sim.a);
        let flags = u.posture() as u32 | (u.sees_any() as u32) << 1 | ((u.shots > fired[i]) as u32) << 2 | (u.ladder as u32) << 3;
        let _ = write!(out, "{}[{x:.1},{y:.1},{z:.1},{:.2},{:.0},{flags}]", if i > 0 { "," } else { "" }, u.yaw, u.hp.max(0.0));
    }
    out.push_str("],\"b\":[");
    for (i, (p, w)) in sim.sides[SQUAD].support.iter().enumerate() {
        let [x, y, z] = sim.a.pos[*p as usize];
        let _ = write!(out, "{}[{x:.1},{y:.1},{z:.1},{w:.2}]", if i > 0 { "," } else { "" });
    }
    out.push_str("],\"g\":[");
    let live = sim.grenades.iter().map(|g| (g.at, 0)).chain(sim.blasts.iter().map(|&p| (p, 1)));
    for (i, (p, boom)) in live.enumerate() {
        let [x, y, z] = sim.a.pos[p as usize];
        let _ = write!(out, "{}[{x:.1},{y:.1},{z:.1},{boom}]", if i > 0 { "," } else { "" });
    }
    out.push_str("]}");
}

/// A fixed, fair starting point for a camp position: the squad begins 25-35 m away.
pub fn start(a: &Arena, region: usize, seed: u64) -> (u16, u16) {
    let mut rng = Rng::new(seed);
    let places = &a.regions[region].places;
    let player = rng.pick(places);
    loop {
        let p = rng.below(a.n) as u16;
        let d = dist(a.pos[p as usize], a.pos[player as usize]);
        if a.building[p as usize] == 0 && a.pos[p as usize][1] < 1.0 && d > 24.0 && d < 36.0 {
            return (player, p);
        }
    }
}

const STARTS: usize = 6;
const REPEATS: usize = 60;

/// How many equally common approaches would be this unpredictable.
fn kinds(fights: &[Fight]) -> f32 {
    let mut count: HashMap<_, f32> = HashMap::new();
    for f in fights {
        *count.entry(f.approach.kind()).or_default() += 1.0;
    }
    let n = fights.len() as f32;
    (-count.values().map(|c| c / n * (c / n).ln()).sum::<f32>()).exp()
}
/// Mean distance between two repeats of the same start, soldier by soldier.
fn apart(fights: &[Fight]) -> f32 {
    let (mut sum, mut n) = (0.0, 0.0);
    for (i, f) in fights.iter().enumerate() {
        for g in &fights[i + 1..] {
            for (p, q) in f.track.iter().zip(&g.track) {
                sum += dist(*p, *q);
                n += 1.0;
            }
        }
    }
    sum / n
}

/// Who fights: the hand-written rules, learned squads of any temperament, or one temperament.
const SQUADS: [(&str, Option<Mood>); 6] = [
    ("current", None),
    ("learned", None),
    ("bold+hasty", Some(Mood { care: -1.0, haste: 1.0 })),
    ("bold+patient", Some(Mood { care: -1.0, haste: -1.0 })),
    ("careful+hasty", Some(Mood { care: 1.0, haste: 1.0 })),
    ("careful+patient", Some(Mood { care: 1.0, haste: -1.0 })),
];

pub fn eval(a: &Arena, b: &Brains, threads: usize, only: Option<&str>, moods: bool, handicap: f32, soldiers: usize) {
    for r in 0..a.regions.len() {
        let name = &a.regions[r].name;
        if only.is_some_and(|o| !o.split(',').any(|o| name.contains(o))) {
            continue;
        }
        for (label, mood) in &SQUADS[..if moods { 6 } else { 2 }] {
            let scripted = *label == "current";
            let all: Vec<Vec<Fight>> = (0..STARTS).map(|s| {
                let (player, squad) = start(a, r, s as u64);
                let per = REPEATS.div_ceil(threads);
                thread::scope(|sc| {
                    let jobs: Vec<_> = (0..threads).map(|t| sc.spawn(move || {
                        (0..per).map(|k| {
                            let seed = (s * 1000 + t * per + k) as u64 + 500_000;
                            let setup = Setup { soldiers, camp: Some(r), mood: *mood, player_start: Some(player), squad_start: Some(squad), handicap };
                            play(a, b, seed, &setup, scripted, None)
                        }).collect::<Vec<_>>()
                    })).collect();
                    jobs.into_iter().flat_map(|j| j.join().unwrap()).collect()
                })
            }).collect();
            let flat: Vec<&Fight> = all.iter().flatten().collect();
            let n = flat.len() as f32;
            let share = |f: &dyn Fn(&Fight) -> bool| 100.0 * flat.iter().filter(|x| f(x)).count() as f32 / n;
            let entry: Vec<f32> = flat.iter().filter_map(|f| f.approach.first_entry).collect();
            println!(
                "{name:7} {label:15} win {:3.0}% timeout {:3.0}% lost {:.1} {:4.1}s | on your floor by 30s: 0 {:3.0}% 1 {:3.0}% 2 {:3.0}% 3+ {:3.0}% other height {:3.0}% grenade {:3.0}% surround {:3.0}% ladders {:.1} first in {:4.1}s | approaches {:4.1} apart {:4.1}m",
                share(&|f| f.won), share(&|f| f.timeout),
                flat.iter().map(|f| f.lost as f32).sum::<f32>() / n, flat.iter().map(|f| f.seconds).sum::<f32>() / n,
                share(&|f| f.approach.entered() == 0), share(&|f| f.approach.entered() == 1), share(&|f| f.approach.entered() == 2), share(&|f| f.approach.entered() >= 3), share(&|f| f.approach.high()), share(&|f| f.approach.grenade), share(&|f| f.approach.around),
                flat.iter().map(|f| f.ladder as f32).sum::<f32>() / n,
                entry.iter().sum::<f32>() / entry.len().max(1) as f32,
                all.iter().map(|f| kinds(f)).sum::<f32>() / STARTS as f32,
                all.iter().map(|f| apart(f)).sum::<f32>() / STARTS as f32,
            );
        }
    }
}

/// Fights from the same start, hand-written rules and learned squads side by side.
pub fn replays(a: &Arena, b: &Brains, names: &[&str], each: usize, soldiers: usize) -> String {
    let mut out = String::from("[");
    for name in names {
        let r = a.regions.iter().position(|r| r.name == *name).unwrap_or_else(|| panic!("no floor called {name}"));
        let (player, squad) = start(a, r, 1);
        for scripted in [true, false] {
            for k in 0..each {
                let mood = Mood::random(&mut Rng::new(900 + k as u64));
                let setup = Setup { soldiers: if scripted { soldiers.min(4) } else { soldiers }, camp: Some(r), mood: Some(mood), player_start: Some(player), squad_start: Some(squad), handicap: 1.0 };
                let mut frames = String::new();
                let f = play(a, b, 900 + k as u64, &setup, scripted, Some(&mut frames));
                let end = if f.won { "player down" } else if f.timeout { "time up" } else { "squad down" };
                let _ = write!(
                    out, "{}{{\"floor\":\"{name}\",\"ai\":\"{}\",\"run\":{},\"end\":\"{end}\",\"care\":{:.2},\"haste\":{:.2},\"lost\":{},\"frames\":[{frames}]}}",
                    if out.len() > 1 { "," } else { "" }, if scripted { "current" } else { "learned" }, k + 1, mood.care, mood.haste, f.lost
                );
            }
        }
    }
    out.push(']');
    out
}

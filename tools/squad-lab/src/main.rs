//! Offline experiment: squads that learn their own tactics against a player who learns too.
mod arena;
mod eval;
mod net;
mod rng;
mod scripted;
mod sim;
mod train;

use std::{env, fs, time::Instant};

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let number = |name: &str, or: f32| flag(name).map_or(or, |v| v.parse().unwrap());
    let dir = flag("--dir").unwrap_or_else(|| ".cache/squad-lab".into());
    let threads = number("--threads", 20.0) as usize;
    let brain = flag("--brain").unwrap_or_else(|| format!("{dir}/brains.bin"));
    let start = Instant::now();
    let a = arena::Arena::load(&dir);
    eprintln!("arena: {} places, floors {:?}, {:.1}s", a.n,
        a.regions.iter().map(|r| format!("{} ({})", r.name, r.places.len())).collect::<Vec<_>>(), start.elapsed().as_secs_f32());
    match args.first().map(String::as_str) {
        Some("train") => train::train(&a, &train::Options {
            out: brain, resume: flag("--resume"), millions: number("--millions", 1.0), threads,
            novelty: number("--novelty", 0.3),
            seed: number("--seed", 1.0) as u64,
            moods: !args.iter().any(|a| a == "--even-tempered"),
        }),
        Some("eval") => eval::eval(&a, &train::Brains::load(&brain), threads, flag("--floor").as_deref(), args.iter().any(|a| a == "--moods"), number("--handicap", 1.0), number("--soldiers", 4.0) as usize),
        Some("replay") => {
            let floors = flag("--floor").unwrap_or_else(|| "W5@7m".into());
            let floors: Vec<&str> = floors.split(',').collect();
            let json = eval::replays(&a, &train::Brains::load(&brain), &floors, number("--each", 6.0) as usize, number("--soldiers", 4.0) as usize);
            let plan = fs::read_to_string(format!("{dir}/floorplan.json")).unwrap();
            let page = include_str!("../viewer.html").replace("/*DATA*/ null", &format!("{{\"fights\":{json},\"plan\":{plan}}}"));
            let out = flag("--out").unwrap_or_else(|| format!("{dir}/replays.html"));
            fs::write(&out, page).unwrap();
            eprintln!("open {out}");
        }
        _ => eprintln!("squad-lab train|eval|replay [--brain file] [--millions n] [--even-tempered] [--novelty n] [--soldiers n] [--floor name] [--moods]"),
    }
}

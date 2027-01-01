//! Self-play training (PPO). Squad and player each have a policy; an outcome estimate that may
//! see the truth guides training only.
use crate::arena::Arena;
use crate::net::{Adam, Mlp, MlpTape, Policy, PolicyTape, softmax};
use crate::rng::Rng;
use crate::scripted::Script;
use crate::sim::{Approach, DT, Mood, NCTX, NOPT, NPRIV, PLAYER, SQUAD, Setup, Sim};
use std::{fs, thread, time::Instant};

const DISCOUNT: f32 = 0.98; // per second
const TRACE: f32 = 0.95;
const NVAL: usize = NCTX + NPRIV;

pub struct Brains {
    pub policy: [Policy; 2],
    value: [Mlp; 2],
}
impl Brains {
    pub fn new(seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let r = &mut rng;
        Self {
            policy: [Policy::new(NCTX, NOPT, r), Policy::new(NCTX, NOPT, r)],
            value: [Mlp::new(NVAL, 1, r), Mlp::new(NVAL, 1, r)],
        }
    }
    fn parts(&mut self) -> [&mut Vec<f32>; 4] {
        let [a, b] = &mut self.policy;
        let [c, d] = &mut self.value;
        [&mut a.p, &mut b.p, &mut c.p, &mut d.p]
    }
    pub fn save(&mut self, path: &str) {
        let bytes: Vec<u8> = self.parts().iter().flat_map(|p| p.iter().flat_map(|v| v.to_le_bytes())).collect();
        fs::write(path, bytes).unwrap();
    }
    pub fn load(path: &str) -> Self {
        let mut b = Self::new(0);
        let bytes = fs::read(path).unwrap();
        let mut values = bytes.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap()));
        for p in b.parts() {
            p.iter_mut().for_each(|v| *v = values.next().expect("checkpoint is too short"));
        }
        assert!(values.next().is_none(), "checkpoint is too long");
        b
    }
}

/// Sample a choice for unit `i` after `think`. Returns its index and log-probability.
pub fn choose(policy: &Policy, sim: &mut Sim, t: &mut PolicyTape, p: &mut Vec<f32>) -> (usize, f32) {
    policy.forward(&sim.ctx, &sim.opts, t);
    softmax(&t.score, p);
    let mut x = sim.rng.f();
    let k = p.iter().position(|&q| { x -= q; x < 0.0 }).unwrap_or(p.len() - 1);
    (k, p[k].max(1e-8).ln())
}

#[derive(Default)]
struct Batch {
    ctx: Vec<f32>,
    priv_: Vec<f32>,
    opts: Vec<f32>,
    from: Vec<usize>,
    act: Vec<usize>,
    logp: Vec<f32>,
    value: Vec<f32>,
    adv: Vec<f32>,
    ret: Vec<f32>,
}
impl Batch {
    fn len(&self) -> usize {
        self.act.len()
    }
    fn join(&mut self, o: Batch) {
        let base = self.opts.len();
        self.from.extend(o.from.iter().map(|f| f + base));
        self.ctx.extend(o.ctx);
        self.priv_.extend(o.priv_);
        self.opts.extend(o.opts);
        self.act.extend(o.act);
        self.logp.extend(o.logp);
        self.value.extend(o.value);
        self.adv.extend(o.adv);
        self.ret.extend(o.ret);
    }
    fn options(&self, i: usize) -> &[f32] {
        &self.opts[self.from[i]..self.from.get(i + 1).copied().unwrap_or(self.opts.len())]
    }
    fn view(&self, i: usize, out: &mut Vec<f32>) {
        out.clear();
        out.extend_from_slice(&self.ctx[i * NCTX..(i + 1) * NCTX]);
        out.extend_from_slice(&self.priv_[i * NPRIV..(i + 1) * NPRIV]);
    }
}

#[derive(Default, Clone, Copy)]
pub struct Tally {
    pub fights: f32,
    pub wins: f32,
    pub timeouts: f32,
    pub losses: f32,
    pub seconds: f32,
    pub toll: [u32; 3],
}
impl Tally {
    fn add(&mut self, o: &Tally) {
        self.fights += o.fights;
        self.wins += o.wins;
        self.timeouts += o.timeouts;
        self.losses += o.losses;
        self.seconds += o.seconds;
        self.toll.iter_mut().zip(o.toll).for_each(|(a, b)| *a += b);
    }
    pub fn text(&self) -> String {
        let n = self.fights.max(1.0);
        let all = self.toll.iter().sum::<u32>().max(1) as f32;
        format!("win {:3.0}% timeout {:3.0}% lost {:.1} ({:.0}% grenade {:.0}% missile) {:4.1}s", 100.0 * self.wins / n, 100.0 * self.timeouts / n, self.losses / n, 100.0 * self.toll[1] as f32 / all, 100.0 * self.toll[2] as f32 / all, self.seconds / n)
    }
}

/// How common each approach has been lately, per camping spot (the last row is open play).
struct Habits {
    share: Vec<[f32; Approach::KINDS]>,
    pay: f32,
}
impl Habits {
    fn new(places: usize, pay: f32) -> Self {
        Self { share: vec![[1.0 / Approach::KINDS as f32; Approach::KINDS]; places], pay }
    }
    /// Rare approaches earn, common ones cost, and the average fight gets nothing.
    fn bonus(&self, place: usize, kind: usize) -> f32 {
        let s = &self.share[place];
        let usual: f32 = -s.iter().map(|p| p * p.ln()).sum::<f32>();
        self.pay * (-s[kind].ln() - usual).clamp(-2.0, 2.0)
    }
    fn note(&mut self, seen: &[(usize, usize)]) {
        for (place, share) in self.share.iter_mut().enumerate() {
            let n = seen.iter().filter(|s| s.0 == place).count() as f32;
            let keep = 0.995f32.powf(n);
            share.iter_mut().for_each(|p| *p *= keep);
            for s in seen.iter().filter(|s| s.0 == place) {
                share[s.1] += (1.0 - keep) / n;
            }
            let floor = 0.002;
            share.iter_mut().for_each(|p| *p = p.max(floor));
            let sum: f32 = share.iter().sum();
            share.iter_mut().for_each(|p| *p /= sum);
        }
    }
}

/// Play whole fights until enough decisions are collected.
fn collect(a: &Arena, b: &Brains, past: &[Policy], seed: u64, want: usize, moods: bool, habits: &Habits) -> ([Batch; 2], [Tally; 4], Vec<(usize, usize)>) {
    let mut seen = Vec::new();
    let mut rng = Rng::new(seed);
    let mut out = [Batch::default(), Batch::default()];
    let mut tally = [Tally::default(); 4];
    let (mut tape, mut vt, mut probs, mut x) = (PolicyTape::default(), MlpTape::default(), Vec::new(), Vec::new());
    while out[SQUAD].len() < want {
        let camp = (rng.f() < 0.6).then(|| rng.below(a.regions.len()));
        let mut script = (rng.f() < 0.15).then(Script::default);
        let setup = Setup {
            soldiers: if script.is_some() { 2 + rng.below(3) } else { [1, 1, 2, 2, 3, 3, 4, 4, 5, 6][rng.below(10)] }, camp,
            mood: (!moods).then(Mood::default), player_start: None, squad_start: None, handicap: rng.range(0.6, 1.5),
        };
        let old = (script.is_none() && !past.is_empty() && rng.f() < 0.35).then(|| &past[rng.below(past.len())]);
        let mut sim = Sim::new(a, rng.u64(), &setup);
        let n = sim.units.len();
        // Each unit's decisions: record index, reward so far and seconds covered.
        let mut runs: Vec<Vec<(usize, f32, f32)>> = vec![Vec::new(); n];
        while !sim.over {
            if let Some(s) = &mut script {
                s.watch(&sim);
            }
            for i in 0..n {
                if !sim.due(i) {
                    continue;
                }
                let s = sim.units[i].side;
                if s == SQUAD && let Some(script) = &mut script {
                    script.decide(&mut sim, i);
                    sim.units[i].decide_at = sim.t + 1.0;
                    continue;
                }
                sim.think(i);
                if s == PLAYER && let Some(old) = old {
                    let (k, _) = choose(old, &mut sim, &mut tape, &mut probs);
                    let c = sim.choices[k];
                    sim.act(i, c);
                    continue;
                }
                let (k, logp) = choose(&b.policy[s], &mut sim, &mut tape, &mut probs);
                x.clear();
                x.extend_from_slice(&sim.ctx);
                x.extend_from_slice(&sim.priv_);
                b.value[s].forward(&x, &mut vt);
                let o = &mut out[s];
                o.from.push(o.opts.len());
                o.ctx.extend_from_slice(&sim.ctx);
                o.priv_.extend_from_slice(&sim.priv_);
                o.opts.extend_from_slice(&sim.opts);
                o.act.push(k);
                o.logp.push(logp);
                o.value.push(vt.out[0]);
                o.adv.push(0.0);
                o.ret.push(0.0);
                runs[i].push((o.act.len() - 1, 0.0, 0.0));
                let c = sim.choices[k];
                sim.act(i, c);
            }
            sim.step();
            if sim.over && script.is_none() {
                let at = (camp.unwrap_or(a.regions.len()), sim.approach.kind());
                let bonus = habits.bonus(at.0, at.1);
                sim.units[..n - 1].iter_mut().for_each(|u| u.reward += bonus);
                seen.push(at);
            }
            // Rewards go on after death: a useful sacrifice still pays.
            for i in 0..n {
                let r = std::mem::take(&mut sim.units[i].reward);
                if let Some(last) = runs[i].last_mut() {
                    last.1 += r * DISCOUNT.powf(last.2);
                    last.2 += DT;
                }
            }
        }
        for (i, run) in runs.iter().enumerate() {
            let o = &mut out[sim.units[i].side];
            let (mut next, mut adv) = (0.0, 0.0);
            for &(k, r, seconds) in run.iter().rev() {
                let g = DISCOUNT.powf(seconds);
                let delta = r + g * next - o.value[k];
                adv = delta + g * TRACE.powf(seconds) * adv;
                next = o.value[k];
                o.adv[k] = adv;
                o.ret[k] = adv + next;
            }
        }
        let t = &mut tally[if script.is_some() { 3 } else { ((setup.soldiers - 1) / 4).min(2) }];
        t.fights += 1.0;
        t.wins += !sim.player().alive() as u32 as f32;
        t.timeouts += (sim.player().alive() && sim.squad_alive() > 0) as u32 as f32;
        t.losses += (setup.soldiers - sim.squad_alive()) as f32;
        t.seconds += sim.t;
        t.toll.iter_mut().zip(sim.toll).for_each(|(a, b)| *a += b);
    }
    (out, tally, seen)
}

/// Add up per-sample gradients on several threads.
fn gradient(threads: usize, size: usize, ids: &[usize], work: impl Fn(&[usize], &mut [f32]) -> f32 + Sync) -> (Vec<f32>, f32) {
    let parts: Vec<(Vec<f32>, f32)> = thread::scope(|s| {
        let work = &work;
        let jobs: Vec<_> = ids.chunks(ids.len().div_ceil(threads)).map(|c| s.spawn(move || {
            let mut g = vec![0.0; size];
            let l = work(c, &mut g);
            (g, l)
        })).collect();
        jobs.into_iter().map(|j| j.join().unwrap()).collect()
    });
    let (mut g, mut l) = (vec![0.0; size], 0.0);
    for (pg, pl) in parts {
        g.iter_mut().zip(pg).for_each(|(g, p)| *g += p / ids.len() as f32);
        l += pl / ids.len() as f32;
    }
    (g, l)
}

struct Rates {
    lr: f32,
    entropy: f32,
    threads: usize,
}

/// Returns mean entropy and value error.
fn learn(policy: &mut Policy, value: &mut Mlp, opt: &mut [Adam; 2], b: &Batch, rng: &mut Rng, r: &Rates) -> (f32, f32) {
    let n = b.len();
    let mean = b.adv.iter().sum::<f32>() / n as f32;
    let dev = (b.adv.iter().map(|a| (a - mean).powi(2)).sum::<f32>() / n as f32).sqrt() + 1e-6;
    let mut ids: Vec<usize> = (0..n).collect();
    let (mut entropy, mut error, mut steps) = (0.0, 0.0, 0.0);
    for _ in 0..2 {
        for i in (1..n).rev() {
            ids.swap(i, rng.below(i + 1));
        }
        for batch in ids.chunks(6144) {
            if batch.len() < 1024 {
                continue;
            }
            let (g, e) = gradient(r.threads, policy.p.len(), batch, |ids, g| {
                let (mut t, mut p, mut d, mut sum) = (PolicyTape::default(), Vec::new(), Vec::new(), 0.0);
                for &i in ids {
                    let (ctx, opts) = (&b.ctx[i * NCTX..(i + 1) * NCTX], b.options(i));
                    policy.forward(ctx, opts, &mut t);
                    softmax(&t.score, &mut p);
                    let adv = (b.adv[i] - mean) / dev;
                    let ratio = (p[b.act[i]].max(1e-8).ln() - b.logp[i]).exp();
                    let clipped = (adv > 0.0 && ratio > 1.2) || (adv < 0.0 && ratio < 0.8);
                    let push = if clipped { 0.0 } else { adv * ratio };
                    let h: f32 = -p.iter().map(|p| p * p.max(1e-8).ln()).sum::<f32>();
                    sum += h;
                    d.clear();
                    d.extend(p.iter().enumerate().map(|(j, &q)| {
                        push * (q - (j == b.act[i]) as u32 as f32) + r.entropy * q * (q.max(1e-8).ln() + h)
                    }));
                    policy.backward(ctx, opts, &t, &d, g);
                }
                sum
            });
            opt[0].step(&mut policy.p, &g, r.lr, 0.5);
            let (g, l) = gradient(r.threads, value.p.len(), batch, |ids, g| {
                let (mut t, mut x, mut sum) = (MlpTape::default(), Vec::new(), 0.0);
                for &i in ids {
                    b.view(i, &mut x);
                    value.forward(&x, &mut t);
                    let d = t.out[0] - b.ret[i];
                    sum += d * d;
                    value.backward(&x, &t, &[d], g);
                }
                sum
            });
            opt[1].step(&mut value.p, &g, r.lr * 2.0, 1.0);
            entropy += e;
            error += l;
            steps += 1.0;
        }
    }
    (entropy / steps, error / steps)
}

pub struct Options {
    pub out: String,
    pub resume: Option<String>,
    /// Stop after this many million decisions.
    pub millions: f32,
    pub threads: usize,
    pub seed: u64,
    /// Reward for approaches the squads have not used much lately.
    pub novelty: f32,
    /// Give soldiers different temperaments.
    pub moods: bool,
}

pub fn train(a: &Arena, o: &Options) {
    let mut b = o.resume.as_ref().map_or_else(|| Brains::new(o.seed), |p| Brains::load(p));
    let mut rng = Rng::new(o.seed + 77);
    let mut opt = [0, 1].map(|s| [Adam::new(b.policy[s].p.len()), Adam::new(b.value[s].p.len())]);
    let mut past: Vec<Policy> = Vec::new();
    let (start, mut it, mut decisions) = (Instant::now(), 0, 0usize);
    let mut habits = Habits::new(a.regions.len() + 1, o.novelty);
    loop {
        let lap = Instant::now();
        let done = decisions as f32 / 1e6 / o.millions;
        let per = 48_000 / o.threads;
        let seeds: Vec<u64> = (0..o.threads).map(|_| rng.u64()).collect();
        let parts: Vec<_> = thread::scope(|s| {
            let (b, past, habits) = (&b, &past, &habits);
            let jobs: Vec<_> = seeds.iter().map(|&seed| s.spawn(move || collect(a, b, past, seed, per, o.moods, habits))).collect();
            jobs.into_iter().map(|j| j.join().unwrap()).collect()
        });
        let played = lap.elapsed().as_secs_f32();
        let mut all = [Batch::default(), Batch::default()];
        let mut tally = [Tally::default(); 4];
        let mut seen = Vec::new();
        for (batch, t, s) in parts {
            seen.extend(s);
            let [x, y] = batch;
            all[0].join(x);
            all[1].join(y);
            tally.iter_mut().zip(&t).for_each(|(a, b)| a.add(b));
        }
        habits.note(&seen);
        decisions += all[0].len() + all[1].len();
        let r = Rates { lr: 6e-4 * (1.0 - 0.8 * done.min(1.0)), entropy: 0.01 * (1.0 - 0.8 * done.min(1.0)), threads: o.threads };
        let mut info = [(0.0, 0.0); 2];
        for s in 0..2 {
            info[s] = learn(&mut b.policy[s], &mut b.value[s], &mut opt[s], &all[s], &mut rng, &r);
        }
        if it % 15 == 0 {
            // Keep a spread of earlier player habits, so squads do not overfit to the latest one.
            let mut copy = Policy::new(NCTX, NOPT, &mut Rng::new(0));
            copy.p.clone_from(&b.policy[PLAYER].p);
            if past.len() == 12 {
                past.remove(rng.below(11));
            }
            past.push(copy);
        }
        let variety = habits.share.iter().map(|s| (-s.iter().map(|p| p * p.ln()).sum::<f32>()).exp()).sum::<f32>() / habits.share.len() as f32;
        if it % 10 == 0 || it == 1 || done >= 1.0 {
            println!(
                "{:4} {:5.0}s {:5.1}M | up to 4 {} | 5-8 {} | 9+ {} | current-AI {} | choice {:.2}/{:.2} value {:.3}/{:.3} | approaches {:.1} | play {:.1}s learn {:.1}s",
                it, start.elapsed().as_secs_f32(), decisions as f32 / 1e6, tally[0].text(), tally[1].text(), tally[2].text(), tally[3].text(),
                info[0].0, info[1].0, info[0].1, info[1].1, variety, played, lap.elapsed().as_secs_f32() - played
            );
            b.save(&o.out);
        }
        if done >= 1.0 {
            return;
        }
        it += 1;
    }
}

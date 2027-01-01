//! Two small networks with hand-written gradients: one scores options, one predicts the outcome.
use crate::rng::Rng;

pub const HIDDEN: usize = 64;

/// Weights are stored per input, so every product is a vectorisable add.
#[derive(Clone, Copy)]
struct Layer {
    at: usize,
    ni: usize,
    no: usize,
}
impl Layer {
    fn size(&self) -> usize {
        (self.ni + 1) * self.no
    }
    fn forward(&self, p: &[f32], x: &[f32], out: &mut [f32]) {
        let w = &p[self.at..self.at + self.size()];
        out.copy_from_slice(&w[self.ni * self.no..]);
        self.accumulate(p, x, out);
    }
    fn accumulate(&self, p: &[f32], x: &[f32], out: &mut [f32]) {
        for (i, &v) in x.iter().enumerate() {
            if v != 0.0 {
                let w = &p[self.at + i * self.no..][..self.no];
                out.iter_mut().zip(w).for_each(|(o, w)| *o += v * w);
            }
        }
    }
    fn backward(&self, p: &[f32], g: &mut [f32], x: &[f32], d: &[f32], back: Option<&mut [f32]>) {
        for (i, &v) in x.iter().enumerate() {
            if v != 0.0 {
                let w = &mut g[self.at + i * self.no..][..self.no];
                w.iter_mut().zip(d).for_each(|(w, d)| *w += v * d);
            }
        }
        let b = &mut g[self.at + self.ni * self.no..][..self.no];
        b.iter_mut().zip(d).for_each(|(b, d)| *b += d);
        if let Some(back) = back {
            for (i, o) in back.iter_mut().enumerate() {
                *o += dot(&p[self.at + i * self.no..][..self.no], d);
            }
        }
    }
}
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut lanes = [0.0f32; 16];
    let (ca, cb) = (a.chunks_exact(16), b.chunks_exact(16));
    let rest: f32 = ca.remainder().iter().zip(cb.remainder()).map(|(a, b)| a * b).sum();
    for (a, b) in ca.zip(cb) {
        for i in 0..16 {
            lanes[i] += a[i] * b[i];
        }
    }
    lanes.iter().sum::<f32>() + rest
}
fn relu(v: &mut [f32]) {
    v.iter_mut().for_each(|v| *v = v.max(0.0));
}
/// Block the gradient where the unit was off.
fn gate(d: &mut [f32], on: &[f32]) {
    d.iter_mut().zip(on).for_each(|(d, &h)| if h <= 0.0 { *d = 0.0 });
}

fn init(layers: &[(Layer, f32)], rng: &mut Rng) -> Vec<f32> {
    let mut p = vec![0.0; layers.iter().map(|l| l.0.size()).sum()];
    for (l, gain) in layers {
        let s = gain * (2.0 / l.ni as f32).sqrt();
        p[l.at..l.at + l.ni * l.no].iter_mut().for_each(|w| *w = rng.gauss() * s);
    }
    p
}

/// Scores each option given the situation: situation -> embedding, option + embedding -> score.
pub struct Policy {
    pub p: Vec<f32>,
    no: usize,
    l: [Layer; 5],
}
#[derive(Default)]
pub struct PolicyTape {
    c1: Vec<f32>,
    c2: Vec<f32>,
    h1: Vec<f32>,
    h2: Vec<f32>,
    pub score: Vec<f32>,
}
impl Policy {
    pub fn new(nc: usize, no: usize, rng: &mut Rng) -> Self {
        let mut at = 0;
        let l = [(nc, HIDDEN), (HIDDEN, HIDDEN), (no, HIDDEN), (HIDDEN, HIDDEN), (HIDDEN, 1)].map(|(ni, no)| {
            let l = Layer { at, ni, no };
            at += l.size();
            l
        });
        let p = init(&[(l[0], 1.0), (l[1], 1.0), (l[2], 1.0), (l[3], 1.0), (l[4], 0.05)], rng);
        Self { p, no, l }
    }
    pub fn forward(&self, ctx: &[f32], opts: &[f32], t: &mut PolicyTape) {
        const H: usize = HIDDEN;
        let k = opts.len() / self.no;
        t.c1.resize(H, 0.0);
        t.c2.resize(H, 0.0);
        t.h1.resize(k * H, 0.0);
        t.h2.resize(k * H, 0.0);
        t.score.resize(k, 0.0);
        self.l[0].forward(&self.p, ctx, &mut t.c1);
        relu(&mut t.c1);
        self.l[1].forward(&self.p, &t.c1, &mut t.c2);
        for i in 0..k {
            let h1 = &mut t.h1[i * H..][..H];
            self.l[2].forward(&self.p, &opts[i * self.no..][..self.no], h1);
            h1.iter_mut().zip(&t.c2).for_each(|(h, c)| *h += c);
            relu(h1);
            let h2 = &mut t.h2[i * H..][..H];
            self.l[3].forward(&self.p, h1, h2);
            relu(h2);
            self.l[4].forward(&self.p, h2, &mut t.score[i..i + 1]);
        }
    }
    /// `d` is the loss gradient of every score.
    pub fn backward(&self, ctx: &[f32], opts: &[f32], t: &PolicyTape, d: &[f32], g: &mut [f32]) {
        const H: usize = HIDDEN;
        let mut dc2 = [0.0; H];
        for (i, &ds) in d.iter().enumerate() {
            let (h1, h2) = (&t.h1[i * H..][..H], &t.h2[i * H..][..H]);
            let (mut d2, mut d1) = ([0.0; H], [0.0; H]);
            self.l[4].backward(&self.p, g, h2, &[ds], Some(&mut d2));
            gate(&mut d2, h2);
            self.l[3].backward(&self.p, g, h1, &d2, Some(&mut d1));
            gate(&mut d1, h1);
            self.l[2].backward(&self.p, g, &opts[i * self.no..][..self.no], &d1, None);
            dc2.iter_mut().zip(&d1).for_each(|(c, d)| *c += d);
        }
        let mut dc1 = [0.0; H];
        self.l[1].backward(&self.p, g, &t.c1, &dc2, Some(&mut dc1));
        gate(&mut dc1, &t.c1);
        self.l[0].backward(&self.p, g, ctx, &dc1, None);
    }
}

/// Plain two-layer network, for the outcome estimate and the style guesser.
pub struct Mlp {
    pub p: Vec<f32>,
    l: [Layer; 3],
}
#[derive(Default)]
pub struct MlpTape {
    h1: Vec<f32>,
    h2: Vec<f32>,
    pub out: Vec<f32>,
}
impl Mlp {
    pub fn new(ni: usize, no: usize, rng: &mut Rng) -> Self {
        let mut at = 0;
        let l = [(ni, HIDDEN), (HIDDEN, HIDDEN), (HIDDEN, no)].map(|(ni, no)| {
            let l = Layer { at, ni, no };
            at += l.size();
            l
        });
        Self { p: init(&[(l[0], 1.0), (l[1], 1.0), (l[2], 0.1)], rng), l }
    }
    pub fn forward(&self, x: &[f32], t: &mut MlpTape) {
        t.h1.resize(HIDDEN, 0.0);
        t.h2.resize(HIDDEN, 0.0);
        t.out.resize(self.l[2].no, 0.0);
        self.l[0].forward(&self.p, x, &mut t.h1);
        relu(&mut t.h1);
        self.l[1].forward(&self.p, &t.h1, &mut t.h2);
        relu(&mut t.h2);
        self.l[2].forward(&self.p, &t.h2, &mut t.out);
    }
    pub fn backward(&self, x: &[f32], t: &MlpTape, d: &[f32], g: &mut [f32]) {
        let (mut d2, mut d1) = ([0.0; HIDDEN], [0.0; HIDDEN]);
        self.l[2].backward(&self.p, g, &t.h2, d, Some(&mut d2));
        gate(&mut d2, &t.h2);
        self.l[1].backward(&self.p, g, &t.h1, &d2, Some(&mut d1));
        gate(&mut d1, &t.h1);
        self.l[0].backward(&self.p, g, x, &d1, None);
    }
}

pub struct Adam {
    m: Vec<f32>,
    v: Vec<f32>,
    t: i32,
}
impl Adam {
    pub fn new(n: usize) -> Self {
        Self { m: vec![0.0; n], v: vec![0.0; n], t: 0 }
    }
    /// One step on a mean gradient, clipped to a total length of `clip`.
    pub fn step(&mut self, p: &mut [f32], g: &[f32], lr: f32, clip: f32) {
        self.t += 1;
        let norm = dot(g, g).sqrt();
        let scale = if norm > clip { clip / norm } else { 1.0 };
        let (c1, c2) = (1.0 - 0.9f32.powi(self.t), 1.0 - 0.999f32.powi(self.t));
        for i in 0..p.len() {
            let g = g[i] * scale;
            self.m[i] = 0.9 * self.m[i] + 0.1 * g;
            self.v[i] = 0.999 * self.v[i] + 0.001 * g * g;
            p[i] -= lr * (self.m[i] / c1) / ((self.v[i] / c2).sqrt() + 1e-5);
        }
    }
}

pub fn softmax(score: &[f32], out: &mut Vec<f32>) {
    let top = score.iter().copied().fold(f32::MIN, f32::max);
    out.clear();
    out.extend(score.iter().map(|s| (s - top).exp()));
    let sum: f32 = out.iter().sum();
    out.iter_mut().for_each(|p| *p /= sum);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Hand-written gradients must agree with finite differences.
    #[test]
    fn gradients_match() {
        let mut rng = Rng::new(3);
        let mut net = Policy::new(5, 4, &mut rng);
        let ctx: Vec<f32> = (0..5).map(|_| rng.gauss()).collect();
        let opts: Vec<f32> = (0..12).map(|_| rng.gauss()).collect();
        let d = [0.7, -1.1, 0.4];
        let mut t = PolicyTape::default();
        let mut g = vec![0.0; net.p.len()];
        net.forward(&ctx, &opts, &mut t);
        net.backward(&ctx, &opts, &t, &d, &mut g);
        let mut loss = |net: &Policy| -> f32 {
            net.forward(&ctx, &opts, &mut t);
            t.score.iter().zip(d).map(|(s, d)| s * d).sum()
        };
        for _ in 0..300 {
            let i = rng.below(net.p.len());
            let w = net.p[i];
            net.p[i] = w + 2e-3;
            let up = loss(&net);
            net.p[i] = w - 2e-3;
            let down = loss(&net);
            net.p[i] = w;
            assert!(((up - down) / 4e-3 - g[i]).abs() < 0.02, "{i}: {} vs {}", (up - down) / 4e-3, g[i]);
        }
        let mut net = Mlp::new(5, 3, &mut rng);
        let mut t = MlpTape::default();
        let mut g = vec![0.0; net.p.len()];
        net.forward(&ctx, &mut t);
        net.backward(&ctx, &t, &d, &mut g);
        for _ in 0..300 {
            let i = rng.below(net.p.len());
            let w = net.p[i];
            let mut at = |v: f32| -> f32 {
                net.p[i] = v;
                net.forward(&ctx, &mut t);
                t.out.iter().zip(d).map(|(s, d)| s * d).sum()
            };
            let slope = (at(w + 2e-3) - at(w - 2e-3)) / 4e-3;
            at(w);
            assert!((slope - g[i]).abs() < 0.02);
        }
    }
}

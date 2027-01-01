//! The exported map: places to stand, travel between them and who can see whom.
use std::{cmp::Ordering, collections::BinaryHeap, fs};

pub const RUN: f32 = 4.4;
const LADDER_SPEED: f32 = 2.2;
/// Visible places that count as fully open, whatever the size of the map.
const OPEN_PLACES: f32 = 1500.0;

#[derive(Clone, Copy)]
pub struct Edge {
    pub to: u16,
    /// Seconds at running speed (ladders at climbing speed).
    pub time: f32,
    pub ladder: bool,
}

pub struct Region {
    pub name: String,
    pub places: Vec<u16>,
}

pub struct Arena {
    pub n: usize,
    pub pos: Vec<[f32; 3]>,
    pub building: Vec<u32>,
    pub adj: Vec<Vec<Edge>>,
    /// Exposed share of a body, [eye stance * 2 + body stance][from * n + to], 0..=255.
    seen: [Vec<u8>; 4],
    /// `seen` weakened by distance: how dangerous a shooter at `from` is.
    threat: [Vec<u8>; 4],
    pub time: Vec<f32>,
    next: Vec<u16>,
    pub near: Vec<Vec<u16>>,
    /// Places that can be seen from here, in `OPEN_PLACES`.
    pub open: Vec<f32>,
    /// Nothing to stand on above: a missile can come down here.
    pub sky: Vec<bool>,
    pub regions: Vec<Region>,
}

#[derive(PartialEq)]
struct Item(f32, u16);
impl Eq for Item {}
impl Ord for Item {
    fn cmp(&self, o: &Self) -> Ordering {
        o.0.total_cmp(&self.0)
    }
}
impl PartialOrd for Item {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

/// Cheapest routes from one place under a per-place cost, reusing its buffers.
#[derive(Default)]
pub struct Routes {
    cost: Vec<f32>,
    pub prev: Vec<u16>,
    heap: BinaryHeap<Item>,
}
pub const NONE: u16 = u16::MAX;

impl Routes {
    /// `danger` multiplies the time spent reaching a place. Stops once every place in `goals`
    /// is reached; no goals means everywhere.
    pub fn solve(&mut self, a: &Arena, from: u16, danger: impl Fn(usize) -> f32, goals: &[u16]) {
        self.cost.clear();
        self.cost.resize(a.n, f32::INFINITY);
        self.prev.clear();
        self.prev.resize(a.n, NONE);
        self.heap.clear();
        self.cost[from as usize] = 0.0;
        self.heap.push(Item(0.0, from));
        let mut left = goals.len();
        while let Some(Item(c, p)) = self.heap.pop() {
            if c > self.cost[p as usize] {
                continue;
            }
            left -= goals.iter().filter(|&&g| g == p).count();
            if left == 0 && !goals.is_empty() {
                return;
            }
            for e in &a.adj[p as usize] {
                let q = e.to as usize;
                let next = c + e.time * (1.0 + danger(q));
                if next < self.cost[q] {
                    self.cost[q] = next;
                    self.prev[q] = p;
                    self.heap.push(Item(next, e.to));
                }
            }
        }
    }
    /// Places after the start, last first; false when out of reach.
    pub fn path(&self, from: u16, to: u16, out: &mut Vec<u16>) -> bool {
        out.clear();
        let mut p = to;
        while p != from {
            out.push(p);
            p = self.prev[p as usize];
            if p == NONE {
                out.clear();
                return false;
            }
        }
        true
    }
}

pub fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

impl Arena {
    pub fn load(dir: &str) -> Self {
        let b = fs::read(format!("{dir}/arena.bin")).expect("run tools/export-squad-arena.ts first");
        let plan = fs::read_to_string(format!("{dir}/floorplan.json")).unwrap();
        let names: Vec<String> = plan.split("\"buildings\":[").nth(1).unwrap().split(']').next().unwrap()
            .split(',').map(|s| s.trim_matches('"').to_string()).collect();
        let u = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
        let f = |o: usize| f32::from_bits(u(o));
        let (n, m) = (u(0) as usize, u(4) as usize);
        let mut pos = Vec::new();
        let mut building = Vec::new();
        for i in 0..n {
            let o = 8 + i * 16;
            pos.push([f(o), f(o + 4), f(o + 8)]);
            building.push(u(o + 12));
        }
        let mut adj = vec![Vec::new(); n];
        for i in 0..m {
            let o = 8 + n * 16 + i * 16;
            let ladder = u(o + 12) == 1;
            // Getting on and off a ladder takes about a second.
            let time = if ladder { f(o + 8) / LADDER_SPEED + 1.0 } else { f(o + 8) / RUN };
            let (p, q) = (u(o), u(o + 4));
            adj[p as usize].push(Edge { to: q as u16, time, ladder });
            adj[q as usize].push(Edge { to: p as u16, time, ladder });
        }
        let raw = &b[8 + n * 16 + m * 16..];
        let table = |k: usize, fall: bool| -> Vec<u8> {
            let parts = if k % 2 == 0 { 3.0 } else { 2.0 };
            (0..n * n).map(|i| {
                let e = raw[k * n * n + i] as f32 / parts;
                let r = dist(pos[i / n], pos[i % n]) / 25.0;
                (e * if fall { 255.0 / (1.0 + r * r) } else { 255.0 }).round() as u8
            }).collect()
        };
        let seen = [0, 1, 2, 3].map(|k| table(k, false));
        let threat = [0, 1, 2, 3].map(|k| table(k, true));
        let open = (0..n).map(|p| {
            seen[0][p * n..(p + 1) * n].iter().filter(|&&s| s > 0).count() as f32 / OPEN_PLACES
        }).collect();
        let sky = pos.iter().map(|p: &[f32; 3]| !pos.iter().any(|q: &[f32; 3]| q[1] > p[1] + 2.0 && (q[0] - p[0]).hypot(q[2] - p[2]) < 1.3)).collect();
        let mut a = Self {
            sky, n, pos, building, adj, seen, threat, open,
            time: vec![0.0; n * n], next: vec![NONE; n * n], near: Vec::new(), regions: Vec::new(),
        };
        let mut routes = Routes::default();
        for p in 0..n {
            routes.solve(&a, p as u16, |_| 0.0, &[]);
            // Undirected graph: the tree from p gives every place's next step towards p.
            for q in 0..n {
                a.time[q * n + p] = routes.cost[q];
                a.next[q * n + p] = routes.prev[q];
            }
        }
        a.near = (0..n).map(|p| {
            (0..n as u16).filter(|&q| q as usize != p && a.time[p * n + q as usize] < 2.2).collect()
        }).collect();
        a.find_regions(&names);
        a
    }

    /// Upper floors and roofs big enough to camp on.
    fn find_regions(&mut self, names: &[String]) {
        let mut done = vec![false; self.n];
        for s in 0..self.n {
            if done[s] || self.building[s] == 0 || self.pos[s][1] < 2.8 {
                continue;
            }
            let (mut group, mut i) = (vec![s as u16], 0);
            done[s] = true;
            while i < group.len() {
                for e in &self.adj[group[i] as usize] {
                    let q = e.to as usize;
                    if !done[q] && self.building[q] == self.building[s] && (self.pos[q][1] - self.pos[s][1]).abs() < 0.8 {
                        done[q] = true;
                        group.push(e.to);
                    }
                }
                i += 1;
            }
            if group.len() >= 12 {
                let name = format!("{}@{:.0}m", names[self.building[s] as usize - 1], self.pos[s][1]);
                self.regions.push(Region { name, places: group });
            }
        }
    }

    pub fn seen(&self, eye: usize, body: usize, from: u16, to: u16) -> f32 {
        self.seen[eye * 2 + body][from as usize * self.n + to as usize] as f32 / 255.0
    }
    pub fn seen_row(&self, eye: usize, from: u16) -> &[u8] {
        &self.seen[eye * 2][from as usize * self.n..][..self.n]
    }
    pub fn threat(&self, eye: usize, body: usize, from: u16, to: u16) -> f32 {
        self.threat[eye * 2 + body][from as usize * self.n + to as usize] as f32 / 255.0
    }
    pub fn threat_row(&self, body: usize, from: u16) -> &[u8] {
        &self.threat[body][from as usize * self.n..][..self.n]
    }
    pub fn travel(&self, p: u16, q: u16) -> f32 {
        self.time[p as usize * self.n + q as usize]
    }
    pub fn step(&self, p: u16, goal: u16) -> u16 {
        self.next[p as usize * self.n + goal as usize]
    }
    pub fn edge(&self, p: u16, q: u16) -> Edge {
        *self.adj[p as usize].iter().find(|e| e.to == q).unwrap()
    }
}

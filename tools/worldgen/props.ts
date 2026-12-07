import * as THREE from 'three';

import { WORLD_BATCH_TINT } from '../../src/core/model-metadata.ts';
import type { Rng } from '../../src/core/rng.ts';
import type { Assembler, PrototypeSpec } from './builder.ts';
import { mergeSimple, pockGeometry } from './kit.ts';
import {
  chamferBox,
  rockGeometry,
  sackGeometry,
  polyPrism,
  paintMasks,
  fillMasks,
  fbm3,
  warpGeometry,
  keyedRng,
} from './util.ts';

interface PartOptions {
  ry?: number;
  rx?: number;
  rz?: number;
  sx?: number;
  sy?: number;
  sz?: number;
  wear?: number;
  grime?: number;
  ao?: number;
  bevel?: number;
  taper?: number;
  radial?: number;
  seg?: number;
  open?: boolean;
  margin?: number;
  autoWear?: boolean;
}

/**
 * WORLD — the prop library.
 *
 * Every prop is a small assembly of chamfered boxes, tubes, cloth grids and
 * noise-deformed rocks, merged into ONE geometry and registered as an
 * InstancedMesh prototype. Placement (rotation/scale/tint variation) lives in
 * dressing.ts — this file only decides what things look like.
 *
 * Mask convention as everywhere else: r = edge wear, g = grime, b = extra AO,
 * multiplied per instance by instanceColor so no two crates weather alike.
 */

const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();

function mat(
  x: number,
  y: number,
  z: number,
  ry = 0,
  rx = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 {
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(sx, sy, sz);
  return _m.compose(_p, _q, _s);
}

/** Generic convex-edge detector: verts near two or more bounding faces. */
function autoEdgeWear(geo: THREE.BufferGeometry, margin = 0.02, amount = 1): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const sx = bb.max.x - bb.min.x;
  const sy = bb.max.y - bb.min.y;
  const sz = bb.max.z - bb.min.z;
  return paintMasks(geo, ({ x, y, z, out }): void => {
    let near = 0;
    if (sx > margin * 3 && (x - bb.min.x < margin || bb.max.x - x < margin)) near++;
    if (sy > margin * 3 && (y - bb.min.y < margin || bb.max.y - y < margin)) near++;
    if (sz > margin * 3 && (z - bb.min.z < margin || bb.max.z - z < margin)) near++;
    if (near >= 2) out[0] = Math.max(out[0], amount);
  });
}

/** Part accumulator for one prop. */
class PB {
  declare list: THREE.BufferGeometry[];
  constructor() {
    this.list = [];
  }

  _push<T extends THREE.BufferGeometry>(g: T, wear: number, grime: number, ao: number): T {
    if (!g.getAttribute('color')) fillMasks(g, 0.2, 0, 0);
    if (wear !== 1 || grime > 0 || ao > 0) {
      const c = g.getAttribute('color');
      for (let i = 0; i < c.count; i++) {
        c.setXYZ(
          i,
          Math.min(1, c.getX(i) * wear),
          Math.min(1, Math.max(c.getY(i), grime)),
          Math.min(1, Math.max(c.getZ(i), ao))
        );
      }
    }
    this.list.push(g);
    return g;
  }

  box(
    sx: number,
    sy: number,
    sz: number,
    x = 0,
    y = 0,
    z = 0,
    o: PartOptions = {}
  ): THREE.BufferGeometry {
    const g = chamferBox(sx, sy, sz, o.bevel ?? 0.008);
    g.applyMatrix4(mat(x, y, z, o.ry ?? 0, o.rx ?? 0, o.rz ?? 0));
    return this._push(g, o.wear ?? 1, o.grime ?? 0, o.ao ?? 0);
  }

  cyl(r: number, h: number, x = 0, y = 0, z = 0, o: PartOptions = {}): THREE.CylinderGeometry {
    const g = new THREE.CylinderGeometry(
      (o.taper ?? 1) * r,
      r,
      h,
      o.radial ?? 12,
      o.seg ?? 1,
      o.open ?? false
    );
    autoEdgeWear(g, o.margin ?? Math.min(r, h) * 0.12, 0.9);
    g.applyMatrix4(mat(x, y, z, o.ry ?? 0, o.rx ?? 0, o.rz ?? 0));
    return this._push(g, o.wear ?? 1, o.grime ?? 0, o.ao ?? 0);
  }

  geo<T extends THREE.BufferGeometry>(g: T, x = 0, y = 0, z = 0, o: PartOptions = {}): T {
    if (o.autoWear !== false && !g.getAttribute('color')) autoEdgeWear(g, o.margin ?? 0.02);
    g.applyMatrix4(mat(x, y, z, o.ry ?? 0, o.rx ?? 0, o.rz ?? 0, o.sx ?? 1, o.sy ?? 1, o.sz ?? 1));
    return this._push(g, o.wear ?? 1, o.grime ?? 0, o.ao ?? 0);
  }

  build(): THREE.BufferGeometry {
    const g = mergeSimple(this.list);
    for (const p of this.list) p.dispose();
    this.list.length = 0;
    return g;
  }
}

// ============================================================== containers ==
function crate(rng: Rng, s = 0.62, slats = true): THREE.BufferGeometry {
  const p = new PB();
  p.box(s, s * 0.85, s * 0.92, 0, 0, 0, { bevel: 0.012, grime: 0.12 });
  if (slats) {
    // plank slats standing proud of the body, with one board sprung loose
    const n = 3;
    for (let i = 0; i < n; i++) {
      const y = -s * 0.32 + (i / (n - 1)) * s * 0.64;
      const loose = rng.float() < 0.18;
      p.box(s * 1.01, s * 0.14, 0.016, 0, y, s * 0.46, {
        bevel: 0.004,
        rz: loose ? rng.range(-0.12, 0.12) : 0,
        wear: 1,
      });
      p.box(s * 1.01, s * 0.14, 0.016, 0, y, -s * 0.46, { bevel: 0.004 });
      p.box(0.016, s * 0.14, s * 0.94, s * 0.5, y, 0, { bevel: 0.004 });
      p.box(0.016, s * 0.14, s * 0.94, -s * 0.5, y, 0, { bevel: 0.004 });
    }
    // corner posts
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        p.box(0.05, s * 0.86, 0.05, sx * (s * 0.48), 0, sz * (s * 0.44), { bevel: 0.006 });
    // lid boards with real gaps: the top face is what the player looks down on,
    // and one unbroken panel there is what makes a crate read as a solid block
    const lid = 4;
    for (let i = 0; i < lid; i++) {
      const z = -s * 0.46 + ((i + 0.5) / lid) * s * 0.92;
      p.box(s * 1.0, 0.02, (s * 0.92) / lid - 0.012, 0, s * 0.425 + 0.012, z, {
        bevel: 0.004,
        rz: rng.range(-0.006, 0.006),
        wear: 1,
      });
    }
    // a cross batten and a couple of nail heads' worth of relief
    p.box(s * 1.02, 0.022, 0.055, 0, s * 0.44, s * 0.2, { bevel: 0.004, wear: 1 });
  }
  const g = p.build();
  g.translate(0, s * 0.425, 0);
  return g;
}

function cardboardBox(rng: Rng, s = 0.45): THREE.BufferGeometry {
  const p = new PB();
  const h = s * rng.range(0.6, 0.9);
  p.box(s, h, s * rng.range(0.8, 1.1), 0, 0, 0, { bevel: 0.006, grime: 0.25 });
  // flaps, one folded up
  p.box(s * 0.48, 0.012, s * 0.9, -s * 0.25, h / 2 + 0.006, 0, { bevel: 0.003, wear: 1 });
  p.box(s * 0.48, 0.012, s * 0.9, s * 0.25, h / 2 + 0.09, 0, { bevel: 0.003, rz: -0.9 });
  const g = p.build();
  g.translate(0, h / 2, 0);
  return g;
}

function barrel(rng: Rng, r = 0.29, h = 0.88, ribs = 3): THREE.BufferGeometry {
  const p = new PB();
  p.cyl(r, h, 0, 0, 0, { radial: 16, grime: 0.15 });
  for (let i = 0; i < ribs; i++) {
    const y = -h / 2 + ((i + 1) / (ribs + 1)) * h;
    p.cyl(r * 1.045, h * 0.055, 0, y, 0, { radial: 16, wear: 1, grime: 0.3 });
  }
  p.cyl(r * 1.02, 0.03, 0, h / 2 - 0.015, 0, { radial: 16, wear: 1 });
  p.cyl(r * 1.02, 0.03, 0, -h / 2 + 0.015, 0, { radial: 16, wear: 1, grime: 0.5 });
  // bung
  p.cyl(0.05, 0.02, r * 0.45, h / 2 + 0.008, 0, { radial: 8, wear: 1 });
  const g = p.build();
  g.translate(0, h / 2, 0);
  warpGeometry(g, 0.008, 2.2, rng.float() * 10);
  return g;
}

function gasBottle(): THREE.BufferGeometry {
  const p = new PB();
  const h = 0.58;
  p.cyl(0.155, h, 0, 0, 0, { radial: 14, grime: 0.2 });
  p.cyl(0.15, 0.06, 0, h / 2 + 0.02, 0, { radial: 14, taper: 0.75, wear: 1 });
  p.cyl(0.032, 0.09, 0, h / 2 + 0.09, 0, { radial: 8, wear: 1 });
  p.cyl(0.075, 0.035, 0, h / 2 + 0.14, 0, { radial: 10, wear: 1 });
  p.cyl(0.16, 0.02, 0, -h / 2 + 0.01, 0, { radial: 14, grime: 0.6 });
  const g = p.build();
  g.translate(0, h / 2, 0);
  return g;
}

function bucket(): THREE.BufferGeometry {
  const p = new PB();
  p.cyl(0.145, 0.28, 0, 0, 0, { radial: 14, taper: 1.24, grime: 0.4, open: true });
  p.cyl(0.145, 0.02, 0, -0.13, 0, { radial: 14, grime: 0.6 });
  p.cyl(0.185, 0.018, 0, 0.14, 0, { radial: 14, wear: 1 });
  const g = p.build();
  g.translate(0, 0.14, 0);
  return g;
}

function jerryCan(): THREE.BufferGeometry {
  const p = new PB();
  p.box(0.34, 0.44, 0.17, 0, 0, 0, { bevel: 0.02, grime: 0.2 });
  p.box(0.3, 0.06, 0.05, 0, 0.24, 0, { bevel: 0.01, wear: 1 });
  p.cyl(0.035, 0.05, 0.11, 0.25, 0, { radial: 8, wear: 1 });
  const g = p.build();
  g.translate(0, 0.22, 0);
  return g;
}

// ================================================================== cover ==
/**
 * A filled bag: ~0.5 m long, 0.17 m tall once it has settled under its stack.
 * Three genuinely different silhouettes, because a wall built from one bag is a
 * lattice of identical lozenges no matter how it is stacked.
 */
function sandbag(rng: Rng, i = 0): THREE.BufferGeometry {
  const dims = [
    [0.49, 0.175, 0.33],
    [0.45, 0.16, 0.35],
    [0.47, 0.15, 0.3],
  ][i % 3];
  const g = sackGeometry(rng, dims[0], dims[1], dims[2], {
    variant: i % 3,
    box: 4.6 - (i % 3) * 0.5,
    lump: 1.2,
  });
  const bb = g.boundingBox!;
  paintMasks(g, ({ x, y, z, ny, out }): void => {
    const n = fbm3(x * 12, y * 12, z * 12, 2);
    // creases and the underside of the bag: where dust and shadow collect
    const crease = Math.max(0, 1 - Math.abs(ny) * 3.2);
    const low = Math.max(0, 1 - (y - bb.min.y) / (dims[1] * 0.55));
    // the tied ends are the darkest part of a bag, and they are what draws the
    // seam between one bag and the next in a stack
    const end = Math.max(0, Math.abs(x) / (dims[0] * 0.5) - 0.62) / 0.38;
    // Bags weather hard: sun-bleached on top, filthy where they touch.
    out[0] = 0.3 + n * 0.45 + Math.max(0, ny) * 0.2;
    // Keep the hessian pale: bags are only filthy where they touch, and burying
    // the weave under grime is what makes sandbags read as beanbags.
    out[1] = 0.16 + Math.max(0, -ny) * 0.45 + n * 0.14 + low * low * 0.3 + end * 0.25;
    out[2] = 0.1 + Math.max(0, -ny) * 0.45 + crease * 0.22 + low * low * 0.35 + end * end * 0.5;
  });
  g.translate(0, dims[1] * 0.5, 0);
  return g;
}

function jerseyBarrier(): THREE.BufferGeometry {
  // Proper jersey profile: wide splayed foot, sloped face, narrow top.
  const prof = [
    [-0.3, 0],
    [0.3, 0],
    [0.3, 0.09],
    [0.16, 0.24],
    [0.09, 0.72],
    [0.09, 0.92],
    [-0.09, 0.92],
    [-0.09, 0.72],
    [-0.16, 0.24],
    [-0.3, 0.09],
  ];
  const shape = new THREE.Shape();
  shape.moveTo(prof[0][0], prof[0][1]);
  for (let i = 1; i < prof.length; i++) shape.lineTo(prof[i][0], prof[i][1]);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: 1.9,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.015,
    bevelSegments: 1,
    steps: 1,
  });
  g.translate(0, 0, -0.95);
  g.computeVertexNormals();
  autoEdgeWear(g, 0.035, 1);
  const p = new PB();
  p.geo(g, 0, 0, 0, { autoWear: false, grime: 0.15 });
  // lifting eyes and a scuffed reflector
  p.cyl(0.035, 0.1, 0, 0.95, -0.55, { radial: 8, rx: Math.PI / 2, wear: 1 });
  p.cyl(0.035, 0.1, 0, 0.95, 0.55, { radial: 8, rx: Math.PI / 2, wear: 1 });
  const barrier = p.build();
  paintMasks(barrier, ({ y, ny, out }): void => {
    out[1] = Math.min(1, out[1] + Math.max(0, 1 - y / 0.35) ** 2 * 0.6 + Math.max(0, -ny) * 0.4);
    out[2] = Math.min(1, out[2] + Math.max(0, 1 - y / 0.3) ** 2 * 0.45);
  });
  return barrier;
}

function concreteBlock(rng: Rng, w = 1.2, h = 0.9, d = 0.8): THREE.BufferGeometry {
  const p = new PB();
  p.box(w, h, d, 0, 0, 0, { bevel: 0.03, grime: 0.2 });
  // chipped corner
  const chip = rockGeometry(rng, 0.34, 0, 0.8);
  p.geo(chip, w / 2 - 0.06, h / 2 - 0.05, d / 2 - 0.08, { grime: 0.4 });
  const g = p.build();
  g.translate(0, h / 2, 0);
  return g;
}

/**
 * A tyre. A smooth torus is the giveaway: real rubber has a tread band with
 * discrete blocks and grooves, a shoulder radius, and raised lettering on the
 * sidewall. The tread count is deliberately low (14 blocks) so it resolves as
 * blocks at 3 m instead of aliasing into a hum like a 34-cycle ripple does.
 */
function tyre(stagger: number, r = 0.33, visualOnly = false): THREE.BufferGeometry {
  const BLOCKS = 17;
  // 5 columns per block (block x3 / shoulder / groove). At 3 columns the groove
  // was a third of the pitch and the crown read as a ring of beads rather than
  // as tread; the extra segments also kill the faceting on the shoulder.
  // The visual derivative keeps the full bead/shoulder profile, but trades fine
  // tread sampling and raised lettering for 60% fewer triangles. Canonical
  // collision/support geometry still uses all five columns per block.
  const radial = BLOCKS * (visualOnly ? 2 : 5);
  const HW = r * 0.3; // half the section width
  // A real tyre section: flat-ish sidewalls at the widest point, a distinct
  // shoulder, a flat crown, and a bead that leaves a proper hole in the middle.
  // Revolving this instead of a circle is the difference between a tyre and an
  // inflatable ring.
  const prof = [
    [0.52, 0.45],
    [0.66, 0.88],
    [0.82, 1.0],
    [0.94, 0.92],
    [0.995, 0.62],
    [1.0, 0.35],
    [1.0, -0.35],
    [0.995, -0.62],
    [0.94, -0.92],
    [0.82, -1.0],
    [0.66, -0.88],
    [0.52, -0.45],
    [0.5, -0.18],
    [0.505, 0.18],
    [0.52, 0.45],
  ].map(([pr, py]): THREE.Vector2 => new THREE.Vector2(pr * r, py * HW));
  // Lathe expects a bottom-to-top profile for outward-facing triangles.
  // Correct the rendered derivative without changing the canonical cook.
  const g = new THREE.LatheGeometry(visualOnly ? prof.reverse() : prof, radial);
  const pa = g.getAttribute('position');
  for (let i = 0; i < pa.count; i++) {
    const x = pa.getX(i);
    const y = pa.getY(i);
    const z = pa.getZ(i);
    const a = Math.atan2(z, x);
    const rr = Math.hypot(x, z);
    // tread blocks: a square wave round the crown, split by a centre groove
    const ph = (a * BLOCKS) / (Math.PI * 2) + stagger;
    const blkT = ((ph % 1) + 1) % 1;
    // A block that occupies 62% of the pitch with a chamfered leading and
    // trailing edge. A square pulse over 3 coarse columns made the crown read as
    // a ring of beads; a real tread block has a sloped shoulder into the groove.
    const blk = Math.max(0, Math.min(1, blkT / 0.075, (0.62 - blkT) / 0.075));
    const centre = Math.exp(-((y / (HW * 0.22)) ** 2) * 3); // circumferential groove
    const treadBand =
      Math.max(0, (rr / r - 0.9) / 0.1) * Math.max(0, 1 - Math.abs(y) / (HW * 0.72));
    // 9 mm of tread relief: enough to read as blocks at 3 m, not a monster truck
    const grow = treadBand * (blk * 0.0062 - 0.0018 - centre * 0.0045) * (r / 0.33);
    const f = 1 + grow / Math.max(1e-4, rr);
    // sidewall lettering / brand ring relief, pushed along the sidewall normal
    const band = Math.exp(-(((rr / r - 0.76) / 0.11) ** 2));
    const letter = visualOnly
      ? 0
      : band * ((Math.sin(a * 23 + stagger * 3) > 0.4 ? 0.006 : 0) + 0.0022) * (r / 0.33);
    pa.setXYZ(i, x * f, y * 0.94 + Math.sign(y) * letter, z * f);
  }
  g.computeVertexNormals();
  paintMasks(g, ({ x, y, z, ny, out }): void => {
    const rr = Math.hypot(x, z);
    const crown = Math.min(1, Math.max(0, (rr / r - 0.88) / 0.12));
    const hole = Math.max(0, 1 - (rr / r - 0.5) / 0.12); // inside the bead
    const n = fbm3(x * 9, y * 9, z * 9, 2);
    // the crown is scrubbed clean-ish, the sidewalls and grooves hold dust
    out[0] = 0.25 + crown * 0.4 + n * 0.25;
    out[1] = 0.3 + (1 - crown) * 0.35 + Math.max(0, -ny) * 0.3;
    out[2] = 0.12 + (1 - crown) * 0.25 + Math.max(0, -ny) * 0.3 + hole * 0.5;
  });
  g.translate(0, HW * 0.95, 0);
  return g;
}

function pallet(rng: Rng): THREE.BufferGeometry {
  const p = new PB();
  const w = 1.16;
  const d = 0.98;
  for (let i = 0; i < 3; i++) {
    const z = -d / 2 + 0.06 + (i / 2) * (d - 0.12);
    p.box(w, 0.075, 0.11, 0, 0.04, z, { bevel: 0.006, grime: 0.3 });
  }
  const boards = 6;
  for (let i = 0; i < boards; i++) {
    const z = -d / 2 + 0.05 + (i / (boards - 1)) * (d - 0.1);
    p.box(w, 0.018, 0.1, 0, 0.088, z, { bevel: 0.004, rz: rng.range(-0.004, 0.004) });
  }
  for (let i = 0; i < 3; i++) {
    const z = -d / 2 + 0.06 + (i / 2) * (d - 0.12);
    p.box(w, 0.018, 0.1, 0, -0.008, z, { bevel: 0.004 });
  }
  return p.build();
}

// ============================================================== furniture ==
function table(w = 1.5, h = 0.78, d = 0.8): THREE.BufferGeometry {
  const p = new PB();
  p.box(w, 0.045, d, 0, h - 0.02, 0, { bevel: 0.008, wear: 1 });
  p.box(w - 0.1, 0.05, d - 0.1, 0, h - 0.075, 0, { bevel: 0.006, grime: 0.3 });
  for (const sx of [-1, 1])
    for (const sz of [-1, 1])
      p.box(0.07, h - 0.1, 0.07, sx * (w / 2 - 0.09), (h - 0.1) / 2, sz * (d / 2 - 0.09), {
        bevel: 0.005,
        grime: 0.25,
      });
  return p.build();
}

function stall(w = 2.3): THREE.BufferGeometry {
  // Market stall: trestle table, back board, cloth over the top, poles.
  const p = new PB();
  const h = 0.84;
  const d = 1.05;
  p.box(w, 0.05, d, 0, h, 0, { bevel: 0.008 });
  p.box(w - 0.06, 0.09, d - 0.08, 0, h - 0.07, 0, { bevel: 0.006, grime: 0.35 });
  for (const sx of [-1, 1]) {
    p.box(0.08, h - 0.05, 0.08, sx * (w / 2 - 0.1), (h - 0.05) / 2, d / 2 - 0.1, { grime: 0.3 });
    p.box(0.08, h - 0.05, 0.08, sx * (w / 2 - 0.1), (h - 0.05) / 2, -d / 2 + 0.1, { grime: 0.3 });
    // corner posts carrying the canopy
    p.box(0.06, 2.0, 0.06, sx * (w / 2 - 0.05), 1.0, -d / 2 + 0.06, { grime: 0.2 });
    p.box(0.06, 2.0, 0.06, sx * (w / 2 - 0.05), 1.0, d / 2 - 0.06, { grime: 0.2 });
  }
  p.box(w, 0.06, 0.06, 0, 1.98, -d / 2 + 0.06, {});
  p.box(w, 0.06, 0.06, 0, 1.98, d / 2 - 0.06, {});
  // shelf under the table
  p.box(w - 0.3, 0.03, d - 0.3, 0, 0.24, 0, { bevel: 0.004, grime: 0.45 });
  return p.build();
}

function shelfUnit(w = 1.1, h = 1.9, d = 0.35): THREE.BufferGeometry {
  const p = new PB();
  for (const sx of [-1, 1]) p.box(0.05, h, d, sx * (w / 2 - 0.025), h / 2, 0, { grime: 0.2 });
  const n = 4;
  for (let i = 0; i < n; i++) {
    const y = 0.22 + (i / (n - 1)) * (h - 0.4);
    p.box(w - 0.06, 0.03, d, 0, y, 0, { bevel: 0.005, grime: 0.25 });
  }
  p.box(w, 0.03, 0.02, 0, h - 0.02, -d / 2 + 0.01, {});
  return p.build();
}

function mattress(): THREE.BufferGeometry {
  const g = chamferBox(1.85, 0.16, 0.85, 0.05);
  paintMasks(g, ({ x, y, z, ny, out }): void => {
    const n = fbm3(x * 3 + 4, y * 3, z * 3, 2);
    out[0] = 0.2;
    out[1] = 0.45 + n * 0.4;
    out[2] = Math.max(0, -ny) * 0.4;
  });
  // sag in the middle
  const pa = g.getAttribute('position');
  for (let i = 0; i < pa.count; i++) {
    const x = pa.getX(i);
    const y = pa.getY(i);
    const z = pa.getZ(i);
    if (y > 0)
      pa.setY(i, y - 0.035 * Math.cos((x / 1.85) * Math.PI) * Math.cos((z / 0.85) * Math.PI));
  }
  g.computeVertexNormals();
  g.translate(0, 0.08, 0);
  return g;
}

function chair(): THREE.BufferGeometry {
  const p = new PB();
  const sh = 0.46;
  p.box(0.42, 0.04, 0.4, 0, sh, 0, { bevel: 0.006, wear: 1 });
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) p.box(0.04, sh, 0.04, sx * 0.18, sh / 2, sz * 0.17, { grime: 0.2 });
  p.box(0.42, 0.5, 0.035, 0, sh + 0.27, -0.18, { bevel: 0.005, rx: -0.08 });
  p.box(0.42, 0.06, 0.05, 0, sh + 0.48, -0.2, { bevel: 0.005 });
  return p.build();
}

function hessianMasks(g: THREE.BufferGeometry, h: number): void {
  const bb = g.boundingBox!;
  paintMasks(g, ({ x, y, z, ny, out }): void => {
    const n = fbm3(x * 10, y * 10, z * 10, 2);
    const low = Math.max(0, 1 - (y - bb.min.y) / (h * 0.45));
    const top = Math.max(0, (y - bb.min.y) / h - 0.7) / 0.3;
    out[0] = 0.32 + n * 0.42 + Math.max(0, ny) * 0.15;
    out[1] = 0.12 + Math.max(0, -ny) * 0.38 + n * 0.14 + low * low * 0.28 + top * 0.18;
    out[2] = 0.1 + Math.max(0, -ny) * 0.38 + low * low * 0.28 + top * top * 0.4;
  });
}

function tiedBunch(): THREE.BufferGeometry {
  // A short gathered tail of excess fabric. The loft keeps the crown as one
  // continuous piece, with a buried base, a full wrinkle zone and a floppy,
  // leaning tip instead of a pair of flat scraps.
  const rings = [
    { y: -0.035, rx: 0.045, rz: 0.035, cx: 0.0 },
    { y: 0.015, rx: 0.072, rz: 0.052, cx: 0.006 },
    { y: 0.07, rx: 0.068, rz: 0.047, cx: 0.03 },
    { y: 0.12, rx: 0.052, rz: 0.036, cx: 0.085 },
    { y: 0.14, rx: 0.038, rz: 0.028, cx: 0.14 },
    { y: 0.105, rx: 0.022, rz: 0.019, cx: 0.185 },
  ];
  const segments = 10;
  const positions = [];
  const indices = [];
  for (const ring of rings) {
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const n = fbm3(Math.cos(a) * 3 + 4.2, Math.sin(a) * 3 + 4.2, ring.y * 8, 2) - 0.5;
      const fold = 1 + n * 0.18 + Math.cos(a * 3 + ring.y * 20) * 0.035;
      positions.push(
        ring.cx + Math.cos(a) * ring.rx * fold,
        ring.y + Math.sin(a * 2 + ring.y * 12) * 0.004,
        Math.sin(a) * ring.rz * fold
      );
    }
  }
  const bottom = positions.length / 3;
  positions.push(0, rings[0].y, 0);
  const top = positions.length / 3;
  positions.push(rings[rings.length - 1].cx, rings[rings.length - 1].y, 0);
  for (let j = 0; j < rings.length - 1; j++) {
    const a = j * segments;
    const b = (j + 1) * segments;
    for (let i = 0; i < segments; i++) {
      const ni = (i + 1) % segments;
      indices.push(a + i, b + i, b + ni, a + i, b + ni, a + ni);
    }
  }
  for (let i = 0; i < segments; i++) {
    const ni = (i + 1) % segments;
    indices.push(bottom, ni, i);
    const a = (rings.length - 1) * segments;
    indices.push(top, a + i, a + ni);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingBox();
  hessianMasks(g, 0.24);
  return g;
}

function grainSack(): THREE.BufferGeometry {
  // Standing hessian sack with a gathered, tied-off neck. Profile: fat slumped
  // belly low, tapering shoulder, cinched neck, twine ring, floppy crown.
  const w = 0.42,
    h = 0.54,
    d = 0.34;
  const tieUy = 0.45;
  const tieY = tieUy * h * 0.5;
  const g = new THREE.SphereGeometry(0.5, 28, 20);
  const pa = g.getAttribute('position');
  const v = new THREE.Vector3();
  const seed = 11.4;
  const box = 2.5;
  for (let i = 0; i < pa.count; i++) {
    v.fromBufferAttribute(pa, i);
    let ux = v.x * 2,
      uy = v.y * 2,
      uz = v.z * 2;
    const q = Math.abs(ux) ** box + Math.abs(uy) ** box + Math.abs(uz) ** box;
    const f = q > 1e-6 ? 1 / q ** (1 / box) : 1;
    ux *= f;
    uy *= f;
    uz *= f;
    const n = fbm3(ux * 3.4 + seed, uy * 3.4 + seed, uz * 3.4 + seed, 3) - 0.5;
    const n2 = fbm3(ux * 9 + seed, uy * 8 + seed, uz * 9 + seed, 2) - 0.5;
    const ang = Math.atan2(uz, ux);
    const belly = 1 + 0.13 * Math.max(0, 0.55 - uy) - 0.04 * Math.max(0, uy - 0.3);
    let x = ux * w * 0.5 * belly * (1 + n * 0.1 + n2 * 0.05);
    let z = uz * d * 0.5 * belly * (1 + n * 0.16 + n2 * 0.08);
    let y = uy * h * 0.5 * (1 + n * 0.07);
    // Soft plant: flatten and flare the foot over a wide zone, no crease ring.
    if (uy < -0.1) {
      const sit = (-0.1 - uy) / 0.9;
      const s = sit * sit * (3 - 2 * sit);
      y = -h * 0.47 + (y + h * 0.47) * (1 - s * 0.92);
      x *= 1 + s * 0.1;
      z *= 1 + s * 0.1;
    }
    // Gathered neck: hold the belly full, then cinch fast into the tie,
    // with folds that radiate and deepen toward the knot.
    const tg = Math.min(1, Math.max(0, (uy - 0.1) / 0.4));
    const pinch = tg * tg * (3 - 2 * tg);
    const fold =
      Math.cos(ang * 5 + seed) * (0.02 + pinch * 0.09) + Math.cos(ang * 3 - seed * 0.7) * 0.02;
    x *= 1 - pinch * 0.62 + fold;
    z *= 1 - pinch * 0.62 + fold;
    // Collapse the dome into a low nub above the tie line.
    if (uy > tieUy) {
      const k = (uy - tieUy) / (1 - tieUy);
      y = tieY + (y - tieY) * (1 - k * 0.92);
      x *= 1 - k * 0.45;
      z *= 1 - k * 0.45;
    }
    // Faint lean so it slumps instead of standing at attention.
    x += uy * 0.018;
    pa.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  g.computeBoundingBox();
  hessianMasks(g, h);
  const p = new PB();
  p.geo(g, 0, 0, 0, { autoWear: false });
  // Twine ring seated on the neck at the tie line (neck is wider in x).
  p.geo(new THREE.TorusGeometry(0.078, 0.012, 6, 16), 0.008, tieY, 0, {
    rx: Math.PI / 2,
    sx: 1.06,
    sz: 0.9,
    autoWear: false,
    grime: 0.55,
  });
  // Crown rooted below the tie so it grows out of the neck, flopping over.
  p.geo(tiedBunch(), 0.012, tieY + 0.015, 0.0, { rz: 0.55, ry: 0.3, autoWear: false });
  const built = p.build();
  built.computeBoundingBox();
  built.translate(0, -built.boundingBox!.min.y, 0);
  return built;
}

function fanBlade(): THREE.BufferGeometry {
  // One swept, tapered blade in the local XY fan plane. Keeping this as a
  // single reusable outline makes all three blades identical and keeps their
  // roots embedded in the hub instead of reading as loose boxes.
  const outline = [
    [-0.026, 0.022],
    [0.03, 0.022],
    [0.065, 0.095],
    [0.04, 0.165],
    [-0.018, 0.155],
    [-0.05, 0.09],
  ];
  const thickness = 0.007;
  const positions = [];
  const uvs = [];
  const indices = [];
  const n = outline.length;
  for (const z of [-thickness / 2, thickness / 2]) {
    for (const [x, y] of outline) {
      positions.push(x, y, z);
      uvs.push(x / 0.2 + 0.5, y / 0.2);
    }
  }
  for (let i = 1; i < n - 1; i++) {
    indices.push(0, i, i + 1);
    indices.push(n, n + i + 1, n + i);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  fillMasks(g, 0.8, 0.05, 0);
  return g;
}

function pedestalFan(): THREE.BufferGeometry {
  const p = new PB();
  const hy = 1.02;
  const face = 0.11;
  p.cyl(0.18, 0.028, 0, 0.015, 0, { radial: 16, grime: 0.5 });
  p.cyl(0.1, 0.022, 0, 0.034, 0, { radial: 12, grime: 0.4 });
  p.cyl(0.011, 0.86, 0, 0.47, 0, { radial: 8, grime: 0.12 });
  p.box(0.04, 0.038, 0.048, 0, 0.93, 0.012, { bevel: 0.006, grime: 0.28 });
  p.cyl(0.052, 0.1, 0, hy, face - 0.05, { radial: 12, rx: Math.PI / 2, grime: 0.28 });
  p.cyl(0.028, 0.035, 0, hy, face + 0.02, { radial: 10, rx: Math.PI / 2, wear: 1 });
  const bladeZ = face + 0.015;
  for (let i = 0; i < 3; i++) {
    const a = i * ((Math.PI * 2) / 3) + 0.35;
    p.geo(fanBlade(), 0, hy, bladeZ, { rz: a, autoWear: false, wear: 1 });
  }
  // Keep the blades between a rear guard and the front rim. The spokes and
  // inner ring are behind the blades, so they frame rather than cut them up.
  const frontCageZ = face + 0.055;
  const rearCageZ = face - 0.055;
  p.geo(new THREE.TorusGeometry(0.205, 0.007, 5, 24), 0, hy, frontCageZ, { autoWear: false });
  p.geo(new THREE.TorusGeometry(0.205, 0.007, 5, 24), 0, hy, rearCageZ, { autoWear: false });
  p.geo(new THREE.TorusGeometry(0.12, 0.005, 5, 18), 0, hy, rearCageZ, { autoWear: false });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI;
    p.box(0.41, 0.0045, 0.0045, 0, hy, rearCageZ, { rz: a, wear: 1 });
    p.box(
      0.0045,
      0.0045,
      frontCageZ - rearCageZ,
      Math.sin(a) * 0.205,
      hy + Math.cos(a) * 0.205,
      (frontCageZ + rearCageZ) / 2,
      { wear: 1 }
    );
  }
  return p.build();
}

function cabinet(w = 0.9, h = 1.15, d = 0.44): THREE.BufferGeometry {
  const p = new PB();
  p.box(w, h, d, 0, h / 2, 0, { bevel: 0.01, grime: 0.2 });
  for (const sx of [-1, 1]) {
    p.box(w / 2 - 0.03, h - 0.12, 0.03, sx * (w / 4), h / 2, d / 2 + 0.01, {
      bevel: 0.005,
      wear: 1,
    });
    p.box(0.03, 0.1, 0.03, sx * 0.06, h / 2, d / 2 + 0.03, { wear: 1 });
  }
  p.box(w + 0.04, 0.04, d + 0.04, 0, h + 0.02, 0, { bevel: 0.008, wear: 1, grime: 0.3 });
  return p.build();
}

// ================================================================ services ==
function acUnit(): THREE.BufferGeometry {
  const p = new PB();
  const w = 0.78;
  const h = 0.55;
  const d = 0.34;
  p.box(w, h, d, 0, 0, 0, { bevel: 0.012, grime: 0.35 });
  // louvre grille on the face
  for (let i = 0; i < 7; i++) {
    p.box(w - 0.1, 0.035, 0.02, 0, -h / 2 + 0.08 + i * 0.06, d / 2 + 0.005, {
      bevel: 0.003,
      rx: 0.35,
      wear: 1,
    });
  }
  // fan ring
  p.cyl(0.19, 0.03, 0, 0.02, d / 2 + 0.02, { radial: 16, rx: Math.PI / 2, wear: 1 });
  // wall brackets
  for (const sx of [-1, 1]) {
    p.box(0.05, 0.05, 0.5, sx * (w / 2 - 0.05), -h / 2 + 0.03, -d / 2 - 0.16, { grime: 0.5 });
    p.box(0.05, 0.34, 0.05, sx * (w / 2 - 0.05), -h / 2 - 0.14, -d / 2 - 0.36, {
      grime: 0.5,
      rz: 0.5,
    });
  }
  // condensate drip stain hanger
  p.cyl(0.012, 0.5, w / 2 - 0.12, -h / 2 - 0.24, 0, { radial: 6, grime: 0.6 });
  const g = p.build();
  return g;
}

function satDish(): THREE.BufferGeometry {
  const p = new PB();
  const dish = new THREE.SphereGeometry(0.42, 16, 10, 0, Math.PI * 2, 0, 0.55);
  dish.scale(1, 0.42, 1);
  dish.rotateX(-2.1);
  autoEdgeWear(dish, 0.03, 0.8);
  p.geo(dish, 0, 0.55, 0.1, { autoWear: false, grime: 0.3 });
  p.cyl(0.03, 0.5, 0, 0.4, -0.12, { radial: 8, rx: 0.5, wear: 1 });
  p.cyl(0.045, 0.55, 0, 0.27, -0.22, { radial: 8, grime: 0.4 });
  p.box(0.24, 0.03, 0.24, 0, 0.02, -0.22, { bevel: 0.005, grime: 0.6 });
  p.cyl(0.028, 0.16, 0, 0.62, 0.34, { radial: 6, rx: 1.1, wear: 1 });
  return p.build();
}

function waterTank(): THREE.BufferGeometry {
  const p = new PB();
  p.cyl(0.55, 1.0, 0, 0.5, 0, { radial: 18, grime: 0.3 });
  p.cyl(0.56, 0.05, 0, 0.99, 0, { radial: 18, wear: 1 });
  p.cyl(0.18, 0.09, 0.16, 1.05, 0, { radial: 12, wear: 1 });
  p.cyl(0.03, 0.5, -0.5, 0.2, 0, { radial: 6, grime: 0.5, rz: 0.3 });
  // cradle
  for (const sz of [-1, 1]) p.box(1.2, 0.09, 0.09, 0, 0.045, sz * 0.36, { grime: 0.5 });
  return p.build();
}

function roofVent(): THREE.BufferGeometry {
  const p = new PB();
  p.box(0.5, 0.3, 0.5, 0, 0.15, 0, { bevel: 0.01, grime: 0.4 });
  p.cyl(0.17, 0.36, 0, 0.48, 0, { radial: 12, grime: 0.3 });
  p.cyl(0.24, 0.06, 0, 0.68, 0, { radial: 12, wear: 1 });
  p.cyl(0.2, 0.05, 0, 0.74, 0, { radial: 12, taper: 0.3, wear: 1 });
  return p.build();
}

function streetLamp(h = 5.4): THREE.BufferGeometry {
  const p = new PB();
  p.cyl(0.13, 0.35, 0, 0.17, 0, { radial: 12, grime: 0.6 });
  p.cyl(0.075, h, 0, h / 2, 0, { radial: 10, taper: 0.7, grime: 0.25 });
  // A single swept tube: independently positioned cylinders left daylight
  // between the bends. Both ends now terminate inside the post/housing.
  const arm = new THREE.CubicBezierCurve3(
    new THREE.Vector3(0, h - 0.16, 0),
    new THREE.Vector3(0, h + 0.28, 0),
    new THREE.Vector3(0.38, h + 0.28, 0),
    new THREE.Vector3(0.78, h + 0.07, 0)
  );
  p.geo(new THREE.TubeGeometry(arm, 16, 0.055, 8, false), 0, 0, 0, { grime: 0.3 });
  const stayFrom = new THREE.Vector3(0.05, h - 0.72, 0);
  const stayTo = arm.getPoint(0.78);
  const stay = stayTo.clone().sub(stayFrom);
  p.cyl(0.028, stay.length() + 0.04, (stayFrom.x + stayTo.x) / 2, (stayFrom.y + stayTo.y) / 2, 0, {
    radial: 6,
    rz: -Math.atan2(stay.x, stay.y),
    grime: 0.4,
  });
  p.box(0.1, 0.16, 0.1, 0.05, h - 0.72, 0, { bevel: 0.01, grime: 0.45 });
  p.box(0.5, 0.13, 0.28, 0.86, h + 0.06, 0, { bevel: 0.02, rz: -0.16, grime: 0.35 });
  p.box(0.42, 0.06, 0.22, 0.88, h - 0.02, 0, { bevel: 0.01, rz: -0.16, wear: 1 });
  return p.build();
}

/** The lamp's diffuser, kept separate so it can use a glassy material. */
function lampGlass(): THREE.BufferGeometry {
  const g = chamferBox(0.4, 0.05, 0.2, 0.01);
  fillMasks(g, 0.2, 0.1, 0);
  return g;
}

// ================================================================== debris ==
function brickChunk(rng: Rng): THREE.BufferGeometry {
  const g = rockGeometry(rng, 0.22, 0, 0.55);
  paintMasks(g, ({ x, y, z, ny, out }): void => {
    out[0] = 0.5 + fbm3(x * 9, y * 9, z * 9, 2) * 0.5;
    out[1] = 0.4 + Math.max(0, -ny) * 0.4;
    out[2] = 0.25;
  });
  return g;
}

function slabShard(rng: Rng): THREE.BufferGeometry {
  const p = new PB();
  const w = rng.range(0.5, 0.95);
  const d = rng.range(0.35, 0.7);
  const pts = [];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const rr = 0.5 * (0.6 + fbm3(Math.cos(t) * 3 + 2, Math.sin(t) * 3, 5, 2) * 0.8);
    pts.push([Math.cos(t) * rr * w, Math.sin(t) * rr * d]);
  }
  const g = polyPrism(pts, rng.range(0.07, 0.13));
  autoEdgeWear(g, 0.02, 1);
  p.geo(g, 0, 0, 0, { autoWear: false, grime: 0.4 });
  // rebar sticking out, bent
  const bars = rng.int(2, 4);
  for (let i = 0; i < bars; i++) {
    const a = rng.float() * Math.PI * 2;
    p.cyl(0.008, rng.range(0.3, 0.7), Math.cos(a) * w * 0.3, 0.06, Math.sin(a) * d * 0.3, {
      radial: 5,
      rz: rng.range(-1.4, 1.4),
      rx: rng.range(-1.2, 1.2),
      grime: 0.5,
    });
  }
  return p.build();
}

function rebarBundle(rng: Rng): THREE.BufferGeometry {
  const p = new PB();
  const n = rng.int(4, 7);
  for (let i = 0; i < n; i++) {
    p.cyl(
      0.009,
      rng.range(1.4, 2.6),
      rng.range(-0.08, 0.08),
      0.012 + i * 0.019,
      rng.range(-0.06, 0.06),
      {
        radial: 5,
        rx: Math.PI / 2,
        ry: rng.range(-0.12, 0.12),
        grime: 0.55,
      }
    );
  }
  return p.build();
}

function plank(rng: Rng): THREE.BufferGeometry {
  const g = chamferBox(rng.range(0.9, 2.1), 0.035, rng.range(0.12, 0.2), 0.005);
  autoEdgeWear(g, 0.012, 1);
  warpGeometry(g, 0.012, 1.4, rng.float() * 9);
  paintMasks(g, ({ ny, out }): void => {
    out[1] = Math.min(1, out[1] + 0.3 + Math.max(0, -ny) * 0.4);
  });
  return g;
}

/**
 * The swept fillet of dust and grit that piles against anything left standing
 * on a street. Unit radius (put() scales it), 2.5 cm proud at the object and
 * feathering to nothing at the rim, with a jagged outline so it never reads as
 * a disc. Grime mask driven hard at the centre so the material's own cavity
 * grime darkens the contact line.
 */
function dustSkirt(): THREE.BufferGeometry {
  const RAD = 4;
  const SEG = 26;
  const g = new THREE.CylinderGeometry(1, 1, 0, SEG, RAD);
  const pa = g.getAttribute('position');
  const col = new Float32Array(pa.count * 3);
  for (let i = 0; i < pa.count; i++) {
    const x = pa.getX(i);
    const z = pa.getZ(i);
    const d = Math.min(1, Math.hypot(x, z));
    const a = Math.atan2(z, x);
    // ragged outline: the rim wanders +/-22%
    const wob = 0.86 + 0.28 * fbm3(Math.cos(a) * 2.2, Math.sin(a) * 2.2, 3.1, 3);
    const dd = d * wob;
    pa.setX(i, x * wob);
    pa.setZ(i, z * wob);
    // (1-d)^2 profile: steep against the object, flat at the edge
    const t = Math.max(0, 1 - dd);
    pa.setY(i, t * t * 0.021 + (fbm3(x * 6, z * 6, 9.4, 3) - 0.5) * 0.004 * (1 - dd));
    col[i * 3] = 0.05;
    col[i * 3 + 1] = 0.35 + 0.6 * t;
    col[i * 3 + 2] = 0.3 + 0.55 * t;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

function litterPaper(rng: Rng): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(rng.range(0.1, 0.22), rng.range(0.1, 0.28), 2, 2);
  const pa = g.getAttribute('position');
  for (let i = 0; i < pa.count; i++) {
    pa.setZ(i, (fbm3(pa.getX(i) * 20, pa.getY(i) * 20, 3, 2) - 0.5) * 0.035);
  }
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  fillMasks(g, 0.3, 0.5, 0.2);
  return g;
}

function bottle(): THREE.BufferGeometry {
  const p = new PB();
  p.cyl(0.038, 0.17, 0, 0.085, 0, { radial: 10, grime: 0.3 });
  p.cyl(0.02, 0.08, 0, 0.2, 0, { radial: 8, taper: 0.8 });
  return p.build();
}

function can(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.033, 0.033, 0.115, 10, 1);
  autoEdgeWear(g, 0.01, 1);
  // crushed
  const pa = g.getAttribute('position');
  for (let i = 0; i < pa.count; i++) {
    const y = pa.getY(i);
    pa.setX(i, pa.getX(i) * (1 - Math.abs(y) * 1.2));
  }
  g.computeVertexNormals();
  g.rotateZ(1.4);
  g.translate(0, 0.033, 0);
  return g;
}

// ============================================================== vegetation ==
function palmTree(rng: Rng, h = 5.2): THREE.BufferGeometry {
  const p = new PB();
  const segs = 9;
  const lean = rng.range(-0.1, 0.1);
  const bend = (geo: THREE.BufferGeometry): THREE.BufferGeometry => {
    const positions = geo.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const t = positions.getY(i) / h;
      positions.setX(i, positions.getX(i) + Math.sin(t * 2.2 + lean * 4) * lean * h * 0.4);
    }
    geo.computeVertexNormals();
    return geo;
  };
  // Shared rings make a continuous tapered trunk, not offset vertical logs.
  const trunk = new THREE.CylinderGeometry(0.19 * 0.58, 0.19, h, 9, segs * 3);
  trunk.translate(0, h / 2, 0);
  p.geo(bend(trunk), 0, 0, 0, { grime: 0.4 });
  for (let i = 0; i < segs; i++) {
    const t = (i + 0.75) / segs;
    const r = 0.19 * (1 - t * 0.42);
    // Scars follow the same bend instead of hovering around an offset section.
    const scar = new THREE.CylinderGeometry(r * 1.13, r * 1.13, 0.045, 9);
    scar.translate(0, t * h, 0);
    p.geo(bend(scar), 0, 0, 0, { grime: 0.4 });
  }
  return p.build();
}

/**
 * One palm frond along +X: a midrib that rises off the crown and then arches
 * down, with paired leaflets swept toward the tip and lifted into a shallow V.
 * Leaflet cards lie roughly along the frond surface, so the crown reads as a
 * canopy from below and above, not as hanging slivers.
 */
function palmFrond(rng: Rng, len = 2.6): THREE.BufferGeometry {
  const list = [];
  const rise = 0.28;
  const sag = 0.62;
  const pos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const up = new THREE.Vector3();
  // Midrib point, tangent and in-plane up at parameter t.
  const frame = (t: number): void => {
    pos.set(t * len, len * (rise * t - sag * t * t), 0);
    tan.set(1, rise - 2 * sag * t, 0).normalize();
    up.set(-tan.y, tan.x, 0);
  };
  const dir = new THREE.Vector3();
  const width = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const n = 30;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    frame(0.16 + u * 0.82);
    const lw = (0.2 + Math.sin(Math.PI * Math.pow(u, 0.75)) * 0.6) * rng.range(0.9, 1.1);
    for (const side of [-1, 1]) {
      // Sweep toward the tip, lift into a V that flattens toward the tip.
      const sweep = 0.5 + u * 0.35 + rng.range(-0.08, 0.08);
      const lift = 0.5 - u * 0.4 + rng.range(-0.06, 0.06);
      dir
        .set(0, 0, side * Math.cos(sweep))
        .addScaledVector(tan, Math.sin(sweep))
        .multiplyScalar(Math.cos(lift))
        .addScaledVector(up, Math.sin(lift))
        .normalize();
      // The blade contains the midrib tangent, then folds slightly along its own rib.
      width
        .copy(tan)
        .projectOnPlane(dir)
        .normalize()
        .applyAxisAngle(dir, side * 0.35);
      normal.crossVectors(dir, width);
      const q = new THREE.PlaneGeometry(lw, 0.19, 2, 1);
      const pa = q.getAttribute('position');
      // The basis is mirrored per side, so its normal flips: keep both tips drooping.
      for (let v = 0; v < pa.count; v++) {
        const x = pa.getX(v) + lw / 2;
        pa.setXYZ(v, x, pa.getY(v), -side * (x / lw) ** 2 * lw * 0.18);
      }
      q.computeVertexNormals();
      basis.makeBasis(dir, width, normal).setPosition(pos);
      q.applyMatrix4(basis);
      fillMasks(q, 0.2, 0.25, 0);
      list.push(q);
    }
  }
  // Midrib: a tapering ribbon from slightly inside the crown to the tip, mapped
  // onto the opaque centre vein of the leaf tile so the cutout keeps it whole.
  const spine = new THREE.PlaneGeometry(1, 1, 12, 1);
  const sa = spine.getAttribute('position');
  const su = spine.getAttribute('uv');
  for (let v = 0; v < sa.count; v++) {
    const s = sa.getX(v) + 0.5;
    const edge = Math.sign(sa.getY(v));
    const t = -0.04 + s * 1.04;
    frame(t);
    // Pitch the ribbon 45 degrees about the midrib so it reads from any side.
    const h = (0.035 - Math.max(t, 0) * 0.028) * edge * 0.7;
    sa.setXYZ(v, pos.x + up.x * h, pos.y + up.y * h, h);
    su.setXY(v, 0.3 + s * 0.4, 0.5 + edge * 0.03);
  }
  spine.computeVertexNormals();
  fillMasks(spine, 0.2, 0.3, 0);
  list.push(spine);
  const g = mergeSimple(list);
  for (const q of list) q.dispose();
  return g;
}

function shrub(r: Rng): THREE.BufferGeometry {
  const positions: number[] = [];
  const tints: number[] = [];
  const indices: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const bark = new THREE.Color(0.48, 0.49, 0.47);
  const twig = new THREE.Color(0.65, 0.66, 0.55);
  const sage = new THREE.Color(0.4, 0.79, 0.78);
  const straw = new THREE.Color(0.88, 0.84, 0.61);
  const vertex = (p: THREE.Vector3, tint: THREE.Color): number => {
    const i = positions.length / 3;
    positions.push(p.x, p.y, p.z);
    tints.push(tint.r, tint.g, tint.b);
    return i;
  };
  const at = (a: number, d: number, y: number): THREE.Vector3 =>
    new THREE.Vector3(Math.cos(a) * d, y, Math.sin(a) * d);

  // Four-sided crooked shoots. The next shoot starts inside the parent, and
  // its last ring tapers to a point rather than leaving a visible open end.
  function shoot(path: THREE.Vector3[], radii: number[], angle: number): void {
    const base = positions.length / 3;
    for (let k = 0; k < radii.length; k++) {
      for (let j = 0; j < 4; j++)
        vertex(path[k].clone().add(at(angle + (j * Math.PI) / 2, radii[k], 0)), k ? twig : bark);
      if (k === 0) continue;
      const prev = base + (k - 1) * 4;
      const ring = prev + 4;
      for (let j = 0; j < 4; j++) {
        const next = (j + 1) % 4;
        indices.push(prev + j, ring + j, prev + next, prev + next, ring + j, ring + next);
      }
    }
    const tip = vertex(path[radii.length], twig);
    for (let j = 0; j < 4; j++) indices.push(tip - 4 + j, tip, tip - 4 + ((j + 1) % 4));
  }

  // An opaque folded blade: its silhouette is the mesh, not a transparent card.
  function leaf(base: THREE.Vector3, angle: number, lift: number, length: number): void {
    const axis = at(angle, 1, lift).normalize();
    const side = new THREE.Vector3().crossVectors(axis, up).normalize();
    side.applyAxisAngle(axis, r.range(-0.65, 0.65));
    const normal = new THREE.Vector3().crossVectors(side, axis);
    const width = length * r.range(0.1, 0.17);
    const mid = base.clone().addScaledVector(axis, length * 0.44);
    const tint = sage
      .clone()
      .lerp(straw, r.float() ** 2)
      .multiplyScalar(r.range(0.8, 1));
    const i = vertex(base, tint);
    vertex(mid.clone().addScaledVector(side, width), tint);
    vertex(
      base
        .clone()
        .addScaledVector(axis, length)
        .addScaledVector(up, -length * 0.22),
      tint.clone().lerp(straw, 0.4)
    );
    vertex(
      mid
        .clone()
        .addScaledVector(axis, length * 0.15)
        .addScaledVector(side, -width * 0.8),
      tint
    );
    const ridge = vertex(mid.clone().addScaledVector(normal, width * 0.21), tint);
    const back = vertex(mid.clone().addScaledVector(normal, -width * 0.13), tint);
    for (let j = 0; j < 4; j++) {
      const next = (j + 1) % 4;
      indices.push(i + j, i + next, ridge, i + next, i + j, back);
    }
  }

  // Leaves alternate sides along a twig, fanned around its heading.
  function leaves(
    from: THREE.Vector3,
    to: THREE.Vector3,
    ts: number[],
    angle: number,
    spread: [number, number],
    lift: [number, number],
    maxLength: number
  ): void {
    for (const [j, t] of ts.entries())
      leaf(
        from.clone().lerp(to, t),
        angle + (j % 2 ? -1 : 1) * r.range(...spread),
        r.range(...lift),
        r.range(0.07, maxLength)
      );
  }

  const crown = new THREE.Vector3(0.017, 0.145, -0.01);
  // Bury the taproot below the lowest ground at the existing placement datums.
  shoot(
    [
      new THREE.Vector3(0, -0.25, 0),
      new THREE.Vector3(0, 0.024, 0),
      crown,
      new THREE.Vector3(0.04, 0.27, 0.013),
    ],
    [0.016, 0.03, 0.021],
    0.3
  );
  for (let i = 0; i < 5; i++) {
    const a = i * 2.4 + r.range(-0.25, 0.25);
    const knee = at(a, r.range(0.08, 0.15), r.range(0.24, 0.34));
    const end = at(a + r.range(-0.4, 0.4), r.range(0.17, 0.3), r.range(0.38, 0.56));
    shoot(
      [crown.clone().lerp(new THREE.Vector3(), r.range(0.05, 0.43)), knee, end],
      [0.019, 0.009],
      a
    );
    // Two small bursts of leaves with a bare interval along the twig.
    leaves(knee, end, [0.27, 0.38, 0.66, 0.76, 0.86], a, [0.8, 1.9], [-0.15, 0.9], 0.145);
    if (i % 2 === 0) {
      const b = a - r.range(0.5, 1.1);
      const fork = at(b, r.range(0.21, 0.31), knee.y + r.range(0.03, 0.12));
      shoot([knee, fork], [0.009], b);
      leaves(knee, fork, [0.4, 0.65, 0.9], b, [0.5, 1.6], [-0.24, 0.6], 0.12);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute(WORLD_BATCH_TINT, new THREE.Float32BufferAttribute(tints, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  fillMasks(g, 0.12, 0.08);
  return g;
}

function weedTuft(r: Rng): THREE.BufferGeometry {
  const list = [];
  const n = 10;
  for (let i = 0; i < n; i++) {
    const len = r.range(0.1, 0.2);
    const q = new THREE.PlaneGeometry(len, r.range(0.035, 0.065), 1, 1);
    q.applyMatrix4(
      mat(
        r.range(-0.05, 0.05),
        len * 0.45,
        r.range(-0.05, 0.05),
        (i / n) * Math.PI * 2 + r.range(-0.4, 0.4),
        r.range(-0.35, 0.35),
        Math.PI / 2 + r.range(-0.25, 0.25)
      )
    );
    fillMasks(q, 0.2, 0.5, 0.3);
    list.push(q);
  }
  const g = mergeSimple(list);
  for (const q of list) q.dispose();
  return g;
}

function planter(): THREE.BufferGeometry {
  const p = new PB();
  p.cyl(0.34, 0.42, 0, 0.21, 0, { radial: 14, taper: 0.78, grime: 0.4 });
  p.cyl(0.36, 0.05, 0, 0.42, 0, { radial: 14, wear: 1 });
  p.cyl(0.3, 0.06, 0, 0.4, 0, { radial: 12, grime: 0.9 });
  return p.build();
}

// ================================================================= signage ==
function signBoard(w = 1.5, h = 0.5): THREE.BufferGeometry {
  const p = new PB();
  p.box(w, h, 0.05, 0, 0, 0, { bevel: 0.008, grime: 0.25 });
  p.box(w + 0.05, 0.045, 0.07, 0, h / 2, 0, { bevel: 0.006, wear: 1 });
  p.box(w + 0.05, 0.045, 0.07, 0, -h / 2, 0, { bevel: 0.006, wear: 1 });
  for (const sx of [-1, 1]) p.box(0.03, 0.24, 0.12, sx * (w / 2 - 0.12), 0, -0.08, { grime: 0.5 });
  return p.build();
}

function signHanging(w = 0.9, h = 0.62): THREE.BufferGeometry {
  const p = new PB();
  p.box(w, h, 0.04, 0, -h / 2 - 0.12, 0, { bevel: 0.006, grime: 0.3 });
  p.cyl(0.014, 0.14, -w / 2 + 0.08, -0.06, 0, { radial: 6, wear: 1 });
  p.cyl(0.014, 0.14, w / 2 - 0.08, -0.06, 0, { radial: 6, wear: 1 });
  p.cyl(0.018, w + 0.14, 0, 0, 0, { radial: 6, rz: Math.PI / 2, wear: 1, grime: 0.4 });
  return p.build();
}

// ================================================================ vehicles ==
/**
 * A burnt-out saloon. Built as one merged geometry per material group and
 * returned so the caller can place one or two — silhouette first: sagging roof,
 * blown glass, missing wheels, doors hanging.
 */
export function burntCar(): THREE.BufferGeometry {
  const body = new PB();
  const L = 4.35;
  const W = 1.78;
  // main body tub
  body.box(W, 0.5, L, 0, 0.62, 0, { bevel: 0.05, grime: 0.5 });
  body.box(W * 0.99, 0.34, L * 0.62, 0, 0.95, -0.15, { bevel: 0.06, grime: 0.5 });
  // bonnet + boot
  body.box(W * 0.94, 0.13, L * 0.3, 0, 0.94, L * 0.33, { bevel: 0.03, rx: 0.06, wear: 1 });
  body.box(W * 0.94, 0.13, L * 0.22, 0, 0.95, -L * 0.38, { bevel: 0.03, rx: -0.08, wear: 1 });
  // cabin: A/B/C pillars and a sagging roof
  const rh = 1.42;
  for (const sx of [-1, 1]) {
    body.box(0.09, 0.55, 0.1, sx * (W / 2 - 0.08), 1.2, L * 0.14, { rx: 0.35, grime: 0.4 });
    body.box(0.09, 0.5, 0.1, sx * (W / 2 - 0.08), 1.22, -L * 0.02, { grime: 0.4 });
    body.box(0.11, 0.52, 0.12, sx * (W / 2 - 0.08), 1.2, -L * 0.2, { rx: -0.3, grime: 0.4 });
    // sills and door skins
    body.box(0.07, 0.42, L * 0.42, sx * (W / 2 - 0.03), 0.68, 0.05, {
      bevel: 0.02,
      wear: 1,
      grime: 0.5,
    });
  }
  body.box(W * 0.86, 0.07, L * 0.36, 0, rh - 0.04, -L * 0.04, { bevel: 0.04, wear: 1, grime: 0.6 });
  // wheel arches
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      body.cyl(0.42, 0.1, sx * (W / 2 - 0.04), 0.5, sz * L * 0.31, {
        radial: 12,
        rz: Math.PI / 2,
        open: true,
        grime: 0.5,
      });
    }
  // bumpers
  body.box(W * 0.98, 0.22, 0.16, 0, 0.5, L / 2 - 0.05, { bevel: 0.03, wear: 1, grime: 0.5 });
  body.box(W * 0.98, 0.22, 0.16, 0, 0.5, -L / 2 + 0.05, {
    bevel: 0.03,
    wear: 1,
    grime: 0.5,
    rz: 0.05,
  });
  const g = body.build();
  paintMasks(g, ({ z, ny, out }): void => {
    // soot: heaviest around the cabin and upward faces
    const soot = 0.45 + 0.5 * Math.max(0, ny) + 0.3 * Math.max(0, 1 - Math.abs(z) / 1.6);
    out[1] = Math.min(1, out[1] + soot * 0.8);
    out[0] = Math.min(1, out[0] * 0.8);
  });
  return g;
}

// =============================================================== registry ==
/**
 * Register every instanced prototype. Called once, before the level is built.
 * Prototype ids are the vocabulary dressing.ts and interiors.ts draw from.
 */
export function registerProps(A: Assembler, batchVisual?: ReadonlySet<string>): Assembler {
  type Options = Omit<PrototypeSpec, 'geo' | 'key' | 'batchVisual'>;
  const P = (id: string, key: string, geo: THREE.BufferGeometry, opts: Options = {}): string =>
    A.proto(id, { geo, key, ...opts, batchVisual: batchVisual?.has(id) ?? false });
  // Each prototype owns its stream: adding or editing one never reshapes another.
  const R = (id: string): Rng => keyedRng('prop', id);

  // containers
  P('crate_a', 'wood_prop', crate(R('crate_a'), 0.64), { skirt: 0.37 });
  P('crate_b', 'wood_prop', crate(R('crate_b'), 0.48));
  P('crate_c', 'wood_prop_dark', crate(R('crate_c'), 0.82), { skirt: 0.45 });
  P('crate_flat', 'wood_prop', crate(R('crate_flat'), 0.55, false));
  P('box_card_a', 'wood_pale', cardboardBox(R('box_card_a'), 0.46));
  P('box_card_b', 'wood_pale', cardboardBox(R('box_card_b'), 0.34));
  P('barrel_rust', 'metal_rust_prop', barrel(R('barrel_rust')), { skirt: 0.28 });
  P('barrel_blue', 'metal_blue', barrel(R('barrel_blue'), 0.28, 0.9, 2), { skirt: 0.26 });
  P('barrel_wood', 'wood_prop_dark', barrel(R('barrel_wood'), 0.31, 0.78, 4), { skirt: 0.28 });
  P('gas_bottle', 'metal_green', gasBottle(), { skirt: 0.18 });
  P('bucket', 'metal_rust_prop', bucket());
  P('jerry_can', 'metal_green', jerryCan());
  P('sack', 'burlap', grainSack(), { skirt: 0.2, ballisticSurface: 'dirt', sheetThickness: 0 });
  P('fan', 'metal_dark', pedestalFan());

  // cover
  // The cloth is the impact finish; the filled volume, not fabric, stops rounds.
  P('sandbag_a', 'burlap', sandbag(R('sandbag_a'), 0), {
    ballisticSurface: 'sand',
    sheetThickness: 0,
  });
  P('sandbag_b', 'burlap', sandbag(R('sandbag_b'), 1), {
    ballisticSurface: 'sand',
    sheetThickness: 0,
  });
  P('sandbag_c', 'burlap', sandbag(R('sandbag_c'), 2), {
    ballisticSurface: 'sand',
    sheetThickness: 0,
  });
  P('jersey', 'concrete_prop', jerseyBarrier(), { skirt: 0.69, maxDist: 0 });
  P('block_big', 'concrete_prop', concreteBlock(R('block_big'), 1.25, 0.95, 0.85), { skirt: 0.63 });
  P('block_small', 'concrete_dark', concreteBlock(R('block_small'), 0.55, 0.42, 0.4), {
    skirt: 0.31,
  });
  const T = (id: string, r: number, opts: Options = {}): void => {
    // Visual and canonical tyres share one stagger so collision matches.
    const stagger = R(id).float() * 6.28;
    P(id, 'rubber', tyre(stagger, r), { visualGeo: tyre(stagger, r, true), ...opts });
  };
  T('tyre', 0.33, { skirt: 0.33 });
  T('tyre_small', 0.26);
  P('pallet', 'wood_prop', pallet(R('pallet')), { skirt: 0.51 });

  // furniture
  P('table', 'wood_prop_dark', table(1.5, 0.78, 0.8), { skirt: 0.57 });
  P('table_small', 'wood_prop', table(0.9, 0.72, 0.7));
  P('stall', 'wood_prop_dark', stall(2.3), { skirt: 0.9, maxDist: 0 });
  P('shelf', 'wood_prop_dark', shelfUnit(), { skirt: 0.42 });
  P('mattress', 'fabric_cream', mattress());
  P('chair', 'wood_prop', chair());
  P('cabinet', 'wood_prop_dark', cabinet(), { skirt: 0.42 });

  // services
  P('ac_unit', 'metal_dark', acUnit());
  P('sat_dish', 'metal_dark', satDish());
  P('water_tank', 'metal_blue', waterTank(), { skirt: 0.48 });
  P('roof_vent', 'metal_rust', roofVent());
  P('lamp_post', 'metal_dark', streetLamp(), { skirt: 0.25, chunk: false });
  P('lamp_glass', 'lamp_lens', lampGlass(), { chunk: false, castShadow: false });

  // debris
  P('brick_a', 'brick', brickChunk(R('brick_a')), { castShadow: false });
  P('brick_b', 'brick', brickChunk(R('brick_b')), { castShadow: false });
  P('rock_a', 'concrete_prop', rockGeometry(R('rock_a'), 0.26, 0, 0.7), {
    maxDist: 90,
    castShadow: false,
  });
  P('rock_b', 'concrete_dark', rockGeometry(R('rock_b'), 0.17, 0, 0.8), {
    maxDist: 70,
    castShadow: false,
  });
  P('slab_shard', 'concrete_prop', slabShard(R('slab_shard')), { castShadow: false });
  P('rebar', 'metal_rust', rebarBundle(R('rebar')));
  P('plank_a', 'wood_prop', plank(R('plank_a')), { maxDist: 90, castShadow: false });
  P('plank_b', 'wood_prop_dark', plank(R('plank_b')), { maxDist: 90, castShadow: false });
  P('litter', 'wood_pale', litterPaper(R('litter')), {
    maxDist: 45,
    castShadow: false,
    visualOnly: true,
  });
  /**
   * Contact fillets. Registered last so `put()` can find it, and never given a
   * skirt of its own. maxDist keeps them off the far half of the map, where
   * the contact line is a pixel wide anyway.
   */
  P('dust_skirt', 'dust_skirt', dustSkirt(), { maxDist: 42, castShadow: false, visualOnly: true });
  P('bottle', 'glass', bottle(), { maxDist: 55, castShadow: false });
  P('can', 'steel', can(), { maxDist: 45, castShadow: false });

  // vegetation
  const palm = palmTree(R('palm_trunk'));
  P('palm_trunk', 'wood_dark', palm, { skirt: 0.57, chunk: false });
  P('palm_frond', 'foliage', palmFrond(R('palm_frond'), 2.7), { chunk: false });
  P('shrub', 'dry_shrub', shrub(R('shrub')));
  P('weeds', 'foliage', weedTuft(R('weeds')), { maxDist: 40 });
  P('planter', 'concrete_prop', planter(), { skirt: 0.33 });

  // signage
  P('sign_board', 'metal_blue', signBoard(1.6, 0.55), { skirt: 0.18 });
  P('sign_hang', 'metal_green', signHanging());

  // damage
  // 3.2 cm base radius: the callers scale it 0.5-1.5x, so pocks land at 3-10 cm
  // across. At the old 5.5 cm base a single rifle strike was 16 cm wide.
  P('pock', 'concrete_dark', pockGeometry(R('pock'), 0.032), {
    maxDist: 65,
    castShadow: false,
    visualOnly: true,
  });
  return A;
}

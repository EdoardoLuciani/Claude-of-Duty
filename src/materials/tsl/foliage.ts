import {
  Fn,
  abs,
  atan,
  clamp,
  float,
  fract,
  length,
  max,
  min,
  mix,
  sin,
  smoothstep,
  vec2,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import type { StructNode } from 'three/webgpu';

import { authoredColor } from '../color-tsl.ts';
import { fbm01, fbm3 } from '../noise-tsl.ts';
import { Surface } from './surface.ts';

// One leaf per tile. Height is a cutout mask, not a parallax field.

export const foliageSurface = Fn<[Node<'vec2'>, Node<'float'>], ReturnType<typeof Surface>>(
  ([coords, seed]): StructNode => {
    const period = vec2(8);
    const p = coords.mul(period).add(seed.mul(5.9));
    const e = coords.sub(0.5).div(vec2(0.42, 0.17));
    const d = length(e);
    const pinch = float(1).sub(abs(e.x).mul(0.275));
    const serr = sin(atan(e.y, e.x).mul(26)).mul(0.03);
    // Reversed smoothstep is undefined in WGSL; its complement is equivalent.
    const cover = smoothstep(float(0.88).add(serr), float(1.02).add(serr), d.div(max(pinch, 0.3)))
      .oneMinus()
      .toVar();
    const inset = min(min(coords.x, coords.x.oneMinus()), min(coords.y, coords.y.oneMinus()));
    cover.mulAssign(smoothstep(0, 0.03, inset));

    const sideV = smoothstep(
      0.75,
      1,
      abs(
        fract(e.x.mul(5).add(e.y.mul(2)))
          .mul(2)
          .sub(1)
      )
    );
    const vein = clamp(
      smoothstep(0, 0.08, abs(e.y)).oneMinus().add(sideV.mul(0.45).mul(cover)),
      0,
      1
    );
    const young = authoredColor(0.2746028, 0.4357419, 0.1427617);
    const old = authoredColor(0.1720597, 0.2672783, 0.1061391);
    const dry = authoredColor(0.596881, 0.494338, 0.1867087);
    const fine = fbm01(fbm3(p.mul(12), period.mul(12), 0.5));
    const spots = fbm01(fbm3(p.mul(22), period.mul(22), 0.5));
    const lc = mix(young, old, 0.4).toVar();
    lc.assign(mix(lc, dry, smoothstep(0.72, 1, spots).mul(0.45)));
    lc.mulAssign(spots.mul(0.3).add(0.85));
    lc.assign(mix(lc, lc.mul(1.35), vein.mul(0.5)));

    const albedo = clamp(lc.mul(fine.mul(0.085).add(0.955)), 0.05, 0.7);
    const rough = clamp(
      float(0.7).add(vein.oneMinus().mul(0.14)).add(fine.sub(0.5).mul(0.1)),
      0.35,
      0.95
    );
    const ao = clamp(float(0.55).add(float(1).sub(d.mul(0.3)).mul(0.45)), 0.3, 1);
    return Surface(albedo, cover, rough, 0, ao);
  }
);

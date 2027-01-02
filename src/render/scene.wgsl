// The whole picture: one light model, one vertex format, one material table.
struct Lamp { at: vec3f, range: f32, color: vec3f, cone: f32, aim: vec3f, ceiling: f32, beam: vec2f, torch: f32, soft: f32 }
struct Frame {
  views: array<mat4x4f, 2>, // world camera, first-person camera
  sunView: mat4x4f, // the whole map
  nearSunView: mat4x4f, // moving casters round the camera
  unproject: mat4x4f,
  probes: mat4x4f,
  torchView: mat4x4f,
  eye: vec3f, exposure: f32, // the exposure is written by the meter
  sun: vec3f, lamps: f32,
  sunColor: vec3f, time: f32,
  size: vec2f, dt: f32, horizon: f32, // lowest elevation in the visible sky map
  lens: vec3f, lensCorner: f32, // the red dot's window, in the world
  lensRight: vec3f, lensWidth: f32,
  lensUp: vec3f, lensHeight: f32,
  scopeAt: vec2f, scopeAlpha: f32, sniper: f32,
  reticleAlpha: f32, chevron: f32, milScale: f32, dim: f32,
  injury: vec3f, mirror: f32, // wounds, heartbeat, hit flash
  hits: vec4f, // screen directions of two recent hits
  lampList: array<Lamp, 24>,
}
struct Material {
  tint: vec3f, scale: f32,
  emissive: vec3f, kind: f32,
  wear: vec3f, metalness: f32,
  dust: vec3f, roughness: f32,
  cutoff: f32, opacity: f32, masks: f32, normal: f32,
  specular: f32, transmit: f32, blood: f32, steady: f32,
}
const PLAIN = 0.0;
const WORLD = 1.0;
const ATLAS = 2.0; // occlusion, roughness, metalness
const MODEL = 3.0; // the same, with glTF normals
const ARMS = 4.0; // glove and sleeve in two layers
const COTTON = 5.0;
const WOUND = 6.0;
struct Object { model: mat4x4f, bind: mat4x4f, material: u32, bone: u32, skinned: u32, view: u32 }

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> materials: array<Material>;
@group(0) @binding(2) var<storage, read> objects: array<Object>;
@group(0) @binding(3) var<storage, read> bones: array<mat4x4f>;
@group(0) @binding(4) var tiled: sampler;
@group(0) @binding(5) var smoothed: sampler;
@group(0) @binding(6) var compare: sampler_comparison;
@group(0) @binding(7) var sunMap: texture_depth_2d;
@group(0) @binding(8) var nearSunMap: texture_depth_2d;
@group(0) @binding(9) var sky: texture_2d<f32>;
@group(0) @binding(10) var probeLight: texture_3d<f32>;
@group(0) @binding(11) var probeReach: texture_3d<u32>;
@group(0) @binding(12) var heavens: texture_2d<f32>;
@group(0) @binding(13) var torchMap: texture_depth_2d;
@group(1) @binding(0) var colorMap: texture_2d_array<f32>;
@group(1) @binding(1) var normalMap: texture_2d_array<f32>;
@group(1) @binding(2) var surfaceMap: texture_2d_array<f32>;
@group(1) @binding(3) var extraMap: texture_2d_array<f32>; // what glows, or blood on a sleeve

struct Vertex {
  @location(0) position: vec3f,
  @location(1) normal: vec4f,
  @location(2) uv: vec2f,
  @location(3) masks: vec4f,
  @location(4) joints: vec4u,
  @location(5) weights: vec4f,
  @builtin(instance_index) object: u32,
}
struct Varyings {
  @builtin(position) @invariant clip: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) masks: vec3f,
  @location(4) @interpolate(flat) material: u32,
  @location(5) @interpolate(flat) layer: u32,
}

fn place(v: Vertex) -> mat4x4f {
  let o = objects[v.object];
  if (o.skinned == 0) { return o.model; }
  let j = v.joints + o.bone;
  let skin = bones[j.x] * v.weights.x + bones[j.y] * v.weights.y + bones[j.z] * v.weights.z + bones[j.w] * v.weights.w;
  return o.model * skin * o.bind;
}
@vertex fn surfaceVertex(v: Vertex) -> Varyings {
  let model = place(v);
  let world = model * vec4f(v.position, 1);
  let o = objects[v.object];
  return Varyings(frame.views[o.view] * world, world.xyz, (model * vec4f(v.normal.xyz, 0)).xyz, v.uv, v.masks.rgb, o.material,
    select(0u, u32(v.uv.x), materials[o.material].kind == ARMS)); // glove and sleeve
}
@vertex fn depthVertex(@location(0) position: vec3f, @builtin(instance_index) object: u32) -> @builtin(position) @invariant vec4f {
  return frame.views[0] * (objects[object].model * vec4f(position, 1));
}
@fragment fn depthFragment() {}
struct ShadowVaryings { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) material: u32 }
@vertex fn sunVertex(v: Vertex) -> ShadowVaryings {
  return ShadowVaryings(frame.sunView * (place(v) * vec4f(v.position, 1)), v.uv, objects[v.object].material);
}
@vertex fn torchVertex(v: Vertex) -> ShadowVaryings {
  return ShadowVaryings(frame.torchView * (place(v) * vec4f(v.position, 1)), v.uv, objects[v.object].material);
}
@vertex fn nearSunVertex(v: Vertex) -> @builtin(position) vec4f {
  return frame.nearSunView * (place(v) * vec4f(v.position, 1));
}
@fragment fn sunCutout(in: ShadowVaryings) {
  let m = materials[in.material];
  if (textureSample(colorMap, tiled, in.uv * m.scale, 0).a <= m.cutoff) { discard; }
}

fn shadowTap(map: texture_depth_2d, at: vec3f) -> f32 {
  let texel = 1 / vec2f(textureDimensions(map));
  var sum = 0.0;
  for (var i = 0; i < 4; i++) {
    let o = vec2f(f32(i & 1), f32(i >> 1)) * 1.5 - 0.75;
    sum += textureSampleCompareLevel(map, compare, at.xy + o * texel, at.z);
  }
  return sum / 4;
}
fn sunlight(world: vec3f, n: vec3f) -> f32 {
  let p = vec4f(world + n * 0.05, 1);
  let far = frame.sunView * p;
  let near = frame.nearSunView * p;
  var lit = 1.0;
  if (all(abs(far.xy) < vec2f(1))) { lit = shadowTap(sunMap, vec3f(far.xy * vec2f(0.5, -0.5) + 0.5, far.z)); }
  if (lit > 0 && all(abs(near.xy) < vec2f(1))) {
    lit *= shadowTap(nearSunMap, vec3f(near.xy * vec2f(0.5, -0.5) + 0.5, near.z));
  }
  return lit;
}

const PI = 3.14159265;
fn skyAt(dir: vec3f, level: f32) -> vec3f {
  let uv = vec2f(atan2(dir.z, dir.x) / (2 * PI) + 0.5, asin(clamp(dir.y, -1, 1)) / PI + 0.5);
  return textureSampleLevel(sky, smoothed, uv, level).rgb;
}
// Lambert plus GGX, times the light's irradiance.
fn shine(n: vec3f, v: vec3f, l: vec3f, albedo: vec3f, f0: vec3f, rough: f32) -> vec3f {
  let ndl = max(dot(n, l), 0);
  let h = normalize(v + l);
  let a = rough * rough;
  let ndh = max(dot(n, h), 0);
  let k = ndh * ndh * (a * a - 1) + 1;
  let ndv = max(dot(n, v), 0.05);
  let g = 0.5 / mix(2 * ndl * ndv, ndl + ndv, a);
  let f = f0 + (1 - f0) * pow(1 - max(dot(v, h), 0), 5);
  return ndl * (albedo / PI + f * min(a * a / (PI * k * k), 200) * g);
}
fn lampLight(p: vec3f, n: vec3f, v: vec3f, albedo: vec3f, f0: vec3f, rough: f32) -> vec3f {
  var sum = vec3f(0);
  for (var i = 0; i < i32(frame.lamps); i++) {
    let lamp = frame.lampList[i];
    let d = lamp.at - p;
    let r2 = dot(d, d);
    if (r2 > lamp.range * lamp.range || p.y > lamp.ceiling) { continue; }
    let l = d * inverseSqrt(r2);
    let q = r2 / (lamp.range * lamp.range);
    let fall = (1 - q * q) * (1 - q * q) / max(r2, 0.01);
    let c = dot(-l, lamp.aim);
    var cone = smoothstep(lamp.cone, lamp.soft, c);
    if (lamp.torch > 0) { // a narrow core over a wide spill
      let x = clamp((c - lamp.cone) / (1 - lamp.cone), 0, 1);
      cone = pow(x, lamp.beam.x) * (1 - lamp.beam.y) + x * x * lamp.beam.y;
      if (cone > 0.001) {
        let at = frame.torchView * vec4f(p + n * 0.02, 1);
        cone *= shadowTap(torchMap, vec3f(at.xy / at.w * vec2f(0.5, -0.5) + 0.5, at.z / at.w - 0.00005));
      }
    }
    sum += fall * cone * lamp.color * shine(n, v, l, albedo, f0, rough);
  }
  return sum;
}
fn haze(color: vec3f, p: vec3f) -> vec3f {
  let d = p - frame.eye;
  let far = length(d);
  let along = d / max(far, 0.001);
  // None nearby: a sky-lit veil would fill dark rooms.
  return mix(skyAt(normalize(vec3f(along.x, max(along.y, 0.03), along.z)), 4), color, exp(-max(far - 25, 0) * 0.0014));
}
fn film(x: vec3f) -> vec3f { return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0), vec3f(1)); }
fn display(scene: vec3f) -> vec3f { // filmic curve, then sRGB
  let x = scene * frame.exposure;
  let peak = max(x.r, max(x.g, x.b));
  // On its own, the curve turns bright orange yellow; half of it keeps the hue.
  let c = mix(film(x), x / max(peak, 1e-6) * film(vec3f(peak)), 0.5);
  return select(1.055 * pow(c, vec3f(1 / 2.4)) - 0.055, c * 12.92, c < vec3f(0.0031308));
}

// Lit displays and lamps dim themselves for a dark-adapted eye.
fn steady(light: vec3f) -> vec3f {
  return light * min(1, 4 / max(max(light.r, max(light.g, light.b)) * frame.exposure, 1e-6));
}

fn bump(n: vec3f, p: vec3f, uv: vec2f, xy: vec2f) -> vec3f {
  let px = dpdx(p); let py = dpdy(p);
  let ux = dpdx(uv); let uy = dpdy(uv);
  let a = cross(py, n); let b = cross(n, px);
  let t = a * ux.x + b * uy.x;
  let s = a * ux.y + b * uy.y;
  let k = inverseSqrt(max(max(dot(t, t), dot(s, s)), 1e-20)) * sign(dot(px, a));
  return normalize(t * k * xy.x + s * k * xy.y + n * sqrt(max(1 - dot(xy, xy), 0.05)));
}
override cutout: bool = false; // discarding would cost solid surfaces their early depth test
fn shade(in: Varyings, front: bool) -> vec4f {
  let m = materials[in.material];
  let n0 = normalize(select(-in.normal, in.normal, front));
  var uv = in.uv * abs(m.scale);
  if (m.scale < 0) { // planar: project along the main axis, in metres
    let a = abs(n0);
    let p = in.world * m.scale;
    uv = select(select(vec2f(-p.x * sign(n0.z), -p.y), vec2f(-p.x, p.z * sign(n0.y)), a.y > a.z), vec2f(p.z * sign(n0.x), -p.y), a.x > a.y && a.x > a.z);
  }
  let c = textureSample(colorMap, tiled, uv, in.layer);
  var xy = (textureSample(normalMap, tiled, uv, in.layer).xy * 2 - 1) * m.normal;
  if (m.kind > ATLAS) { xy.y = -xy.y; } // glTF normals point up the page
  let s = textureSample(surfaceMap, tiled, uv, in.layer);
  if (cutout && c.a <= m.cutoff) { discard; }
  var albedo = c.rgb * m.tint;
  var rough = m.roughness;
  var metal = m.metalness;
  var open = 1.0;
  var alpha = m.opacity;
  if (m.kind == WORLD) { // normal xy, roughness, occlusion
    rough *= s.z;
    if (metal < 0) { metal = s.w; } else { open = s.w; }
  } else if (m.kind == ARMS) { // occlusion, roughness, fabric
    rough *= s.y; open = s.x; metal = 0;
  } else if (m.kind != PLAIN) {
    rough *= s.y; metal *= s.z; open = s.x;
  }
  if (m.masks == 1) {
    let wear = clamp(in.masks.r * (0.55 + 0.45 * c.a), 0, 1);
    albedo = mix(albedo, m.wear, wear * 0.6);
    metal *= 1 - wear;
    albedo = mix(albedo, m.dust * 0.45, clamp(in.masks.g * (1.3 - c.a), 0, 1) * 0.55);
    open *= 1 - 0.7 * in.masks.b;
  } else if (m.masks == 2) {
    albedo *= in.masks;
  }
  if (m.kind == ARMS && m.blood > 0 && in.layer == u32(m.steady)) {
    let p = in.masks - vec3f(0.5, 0.5, 0);
    let stain = textureSampleLevel(extraMap, tiled, vec2f(atan2(p.y, p.x) / (2 * PI) + 0.5, p.z), 0, 0);
    let soaked = smoothstep(max(0.02, 0.82 - m.blood), max(0.08, 1.08 - m.blood), stain.r) * smoothstep(0, 0.2, m.blood);
    let wet = smoothstep(1 - m.blood, 1.12 - m.blood, stain.r);
    albedo = mix(albedo, albedo * vec3f(0.32, 0.1, 0.08), soaked * 0.65);
    albedo = mix(albedo, mix(vec3f(0.004, 0.0003, 0.00035), vec3f(0.018, 0.0007, 0.0012), stain.g), wet);
    rough = mix(rough, mix(0.88, 0.6, stain.b), wet);
  } else if (m.kind == COTTON) { // blood creeps along the wrap; masks hold when it arrives
    open = 1;
    let front = m.blood * 1.75 - in.masks.r * 9 - (c.g - 0.5) * 0.2;
    let heart = smoothstep(0.08, 0.75, front);
    albedo = mix(albedo, albedo * mix(vec3f(0.36, 0.04, 0.028), vec3f(0.105, 0.0045, 0.005), heart) * 1.5, smoothstep(-0.02, 0.1, front));
    rough = mix(rough, 0.42, heart * 0.85);
  } else if (m.kind == WOUND) {
    open = 1;
    alpha = c.a * smoothstep(s.x - 0.05, s.x + 0.03, m.blood);
  }
  rough = clamp(rough, 0.08, 1);
  let n = bump(n0, in.world, uv, xy);
  let v = normalize(frame.eye - in.world);
  let f0 = mix(vec3f(0.04 * m.specular), albedo, metal);
  let diffuse = albedo * (1 - metal);
  let probe = volumeLight(probeLight, smoothed, probeReach, (frame.probes * vec4f(in.world, 1)).xyz,
    (frame.probes * vec4f(n, 0)).xyz, skyAt(vec3f(0, 1, 0), 6) * PI * 0.6);
  var light = vec3f(0);
  let ndl = dot(n0, frame.sun);
  if (ndl > 0) { light += sunlight(in.world, n0) * frame.sunColor * shine(n, v, frame.sun, diffuse, f0, rough); }
  else if (m.transmit > 0) { light += sunlight(in.world, -n0) * frame.sunColor * -ndl * diffuse / PI * m.transmit * 4; }
  light += lampLight(in.world, n, v, diffuse, f0, rough);
  light += open * probe.rgb * diffuse / PI;
  let edge = pow(1 - max(dot(n, v), 0), 5) * (1 - rough);
  // A mirror sees the sky as far as it is open, and lit surroundings in the rest.
  let around = mix(probe.rgb / PI, skyAt(reflect(-v, n), 2 + rough * 6), probe.w);
  light += open * (f0 + (1 - f0) * edge) * around * (1 - 0.5 * rough);
  if (m.kind != ARMS) { light += steady(m.emissive) * textureSampleLevel(extraMap, tiled, uv, 0, 0).rgb; }
  var seen = display(haze(light, in.world));
  if (m.kind == WORLD && alpha < 1) { // glass is as solid as what it reflects
    alpha = max(alpha, max(seen.r, max(seen.g, seen.b)));
    seen /= alpha;
  }
  return vec4f(seen, alpha);
}
@fragment fn surface(in: Varyings, @builtin(front_facing) front: bool) -> @location(0) vec4f { return shade(in, front); }

// Unlit marks: LEDs, lasers, blob shadows and the red dot.
fn mark(in: Varyings) -> vec4f {
  let m = materials[in.material];
  let c = textureSample(colorMap, tiled, in.uv, 0);
  var color = c.rgb * m.tint * select(vec3f(1), in.masks, m.masks == 2);
  var alpha = c.a * m.opacity;
  if (m.steady > 0) { // a collimated dot shows at one brightness, and only through its window
    let d = in.world - frame.lens;
    let q = abs(vec2f(dot(d, frame.lensRight), dot(d, frame.lensUp))) - vec2f(frame.lensWidth, frame.lensHeight) + frame.lensCorner;
    let edge = length(max(q, vec2f(0))) + min(max(q.x, q.y), 0) - frame.lensCorner;
    return vec4f(color, alpha * smoothstep(0, -0.0003, edge));
  }
  return vec4f(display(steady(color)), alpha);
}
@fragment fn markFragment(in: Varyings) -> @location(0) vec4f { return mark(in); }
@fragment fn glowMark(in: Varyings) -> @location(0) vec4f { let c = mark(in); return vec4f(c.rgb * c.a, 0); }

struct Ray { @builtin(position) clip: vec4f, @location(0) world: vec4f }
@vertex fn skyVertex(@builtin(vertex_index) i: u32) -> Ray {
  let p = vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1);
  return Ray(p, frame.unproject * vec4f(p.xy, 1, 1));
}
@fragment fn skyFragment(in: Ray) -> @location(0) vec4f {
  let dir = normalize(in.world.xyz / in.world.w - frame.eye);
  // The sharp map holds the upper sky; below the horizon the small one is enough.
  let up = asin(clamp(dir.y, -1, 1));
  let uv = vec2f(atan2(dir.z, dir.x) / (2 * PI) + 0.5, (up - frame.horizon) / (PI / 2 - frame.horizon));
  let high = textureSampleLevel(heavens, smoothed, uv, 0).rgb;
  return vec4f(display(select(skyAt(dir, 0), high, uv.y > 0)), 1);
}

// Bullet holes and blood: already clipped to the walls on the CPU.
struct Decal { @builtin(position) clip: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) uv: vec2f, @location(3) alpha: f32 }
@vertex fn decalVertex(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) life: vec4f) -> Decal {
  let age = (frame.time - life.x) * life.y;
  let alpha = select(0.0, life.w * (1 - smoothstep(life.z, 1, age)), age >= 0 && age <= 1);
  // Collision walls are plainer than what is drawn: lift the mark towards the eye.
  return Decal(frame.views[0] * vec4f(mix(p, frame.eye, 0.01), 1), p, n, uv, alpha);
}
@fragment fn decalFragment(in: Decal) -> @location(0) vec4f {
  let c = textureSample(colorMap, tiled, in.uv, 0);
  let alpha = c.a * in.alpha;
  if (alpha < 0.004) { discard; }
  let n = normalize(in.normal);
  let probe = volumeLight(probeLight, smoothed, probeReach, (frame.probes * vec4f(in.world, 1)).xyz, (frame.probes * vec4f(n, 0)).xyz, vec3f(0.5));
  let light = sunlight(in.world, n) * frame.sunColor * max(dot(n, frame.sun), 0) + probe.rgb;
  return vec4f(display(c.rgb * light / PI), alpha);
}

// Sprites fly along a closed-form path, so the CPU writes each one once.
struct Sprite {
  @location(0) start: vec4f, @location(1) velocity: vec4f, @location(2) life: vec4f, @location(3) turn: vec4f,
  @location(4) first: vec4f, @location(5) last: vec4f, @location(6) look: vec4f, @location(7) noise: vec4f,
}
struct SpriteVaryings { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) color: vec4f, @location(2) world: vec3f }
fn sprite(i: u32, s: Sprite, view: mat4x4f) -> SpriteVaryings {
  let t = frame.time - s.life.x;
  let n = t * s.life.y + select(0.0, 0.06, s.noise.w >= 3.5);
  if (t < 0 || n >= 1) { return SpriteVaryings(vec4f(0, 0, -1, 1), vec2f(0), vec4f(0), vec3f(0)); }
  let k = max(s.life.z, 0.02);
  let e = exp(-t * k);
  let fall = vec3f(0, s.life.w, 0) / k;
  let phase = s.noise.z * 2 * PI;
  let w = vec3f(1.13, 0.79, 1.31) * t * s.noise.y + phase * vec3f(1, 2.1, 1.7);
  let p = s.start.xyz + (s.velocity.xyz - fall) * (1 - e) / k + fall * t
    + vec3f(sin(w.x), sin(w.y), cos(w.z)) * s.noise.x * smoothstep(0, 0.4, n);
  let velocity = s.velocity.xyz * e + fall * (1 - e);
  let size = mix(s.start.w, s.velocity.w, pow(n, max(s.turn.w, 0.02)));
  let c = vec2f(f32(i & 1), f32(i >> 1)) - 0.5;
  let forward = normalize(p - frame.eye);
  let right = normalize(cross(forward, vec3f(0, 1, 0)));
  let up = cross(right, forward);
  let angle = s.turn.x + s.turn.y * t;
  var off = (right * (c.x * cos(angle) - c.y * sin(angle)) + up * (c.x * sin(angle) + c.y * cos(angle))) * size;
  if (s.turn.z > 0.001) {
    let along = normalize(velocity - forward * dot(velocity, forward) + up * 1e-5);
    off = along * c.y * size * (1 + s.turn.z * length(velocity)) + cross(forward, along) * c.x * size;
  }
  let tile = vec2f(s.look.x % 4, floor(s.look.x / 4));
  let glow = mix(s.first.w, s.last.w, n * n);
  let alpha = s.look.z * pow(1 - n, max(s.look.w, 0.02)) * smoothstep(0, 0.045, n)
    * clamp((distance(p, frame.eye) - 0.05) / 0.2, 0, 1); // never smear across the lens
  return SpriteVaryings(view * vec4f(p + off, 1), (c + 0.5 + tile) / 4, vec4f(mix(s.first.rgb, s.last.rgb, n) * glow, alpha), p);
}
@vertex fn spriteVertex(@builtin(vertex_index) i: u32, s: Sprite) -> SpriteVaryings { return sprite(i, s, frame.views[0]); }
@vertex fn viewSpriteVertex(@builtin(vertex_index) i: u32, s: Sprite) -> SpriteVaryings { return sprite(i, s, frame.views[1]); }
@fragment fn smoke(in: SpriteVaryings) -> @location(0) vec4f {
  let c = textureSample(colorMap, tiled, in.uv, 0);
  let lit = (sunlight(in.world, vec3f(0)) * frame.sunColor * 0.5 + skyAt(vec3f(0, 1, 0), 6) * 2) / PI;
  return vec4f(display(c.rgb * in.color.rgb * lit), c.a * in.color.a);
}
override glowUnit: f32 = 1;
@fragment fn glow(in: SpriteVaryings) -> @location(0) vec4f {
  let c = textureSample(colorMap, tiled, in.uv, 0);
  return vec4f(display(c.rgb * in.color.rgb * glowUnit) * c.a * in.color.a, 0);
}

// Drawn over the finished picture: the scope's tube and its reticle.
struct Screen { @builtin(position) clip: vec4f, @location(0) at: vec2f }
@vertex fn screenVertex(@builtin(vertex_index) i: u32) -> Screen {
  let p = vec2f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1);
  return Screen(vec4f(p, 1, 1), p);
}
fn stroke(p: vec2f, a: vec2f, b: vec2f, width: f32) -> f32 {
  let d = b - a;
  return 1 - smoothstep(0, width, length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0, 1)));
}
fn tick(along: f32, across: f32, lower: bool, fine: f32) -> f32 {
  let near = round(along / MINOR) * MINOR;
  let reach = select(1.0, 2.0, abs(near % 5) < 0.01) / 2;
  if (abs(near) < 5 || select(abs(near), near, lower) >= POST) { return 1e6; }
  return max(abs(along - near) - fine, abs(across) - max(reach, fine));
}
const MINOR = 2.5; // milliradians between marks
const POST = 25.0; // where the heavy posts start
fn milReticle(p: vec2f, pixel: f32) -> f32 {
  let fine = max(0.1, pixel * 0.55);
  let post = max(1.0, fine);
  let a = abs(p);
  let bars = min(a.y - select(fine, post, a.x >= POST), a.x - select(fine, post, p.y >= POST));
  return 1 - smoothstep(-0.5 * pixel, 0.5 * pixel, min(bars, min(tick(p.x, p.y, false, fine), tick(p.y, p.x, true, fine))));
}
@fragment fn scopeFragment(in: Screen) -> @location(0) vec4f {
  let aspect = vec2f(frame.size.x / frame.size.y, 1);
  let p = (in.at - frame.scopeAt) * aspect;
  let pixel = 2 / frame.size.y;
  let radius = length(p);
  const HOLE = 0.72;
  var tube = smoothstep(HOLE, HOLE + 0.08, radius);
  let rim = smoothstep(HOLE - 0.012, HOLE, radius) * (1 - smoothstep(HOLE, HOLE + 0.018, radius));
  if (frame.sniper > 0) {
    tube = max(smoothstep(HOLE - pixel / 2, HOLE + pixel / 2, radius), smoothstep(HOLE - 0.045, HOLE, radius) * 0.18);
  }
  var color = vec3f(0.1, 0.1, 0.09) * rim * 0.35;
  var line = 0.0;
  if (frame.chevron > 0) {
    let q = p / 0.55;
    let arrow = clamp(stroke(q, vec2f(-0.07), vec2f(0), 0.012) + stroke(q, vec2f(0), vec2f(0.07, -0.07), 0.012), 0, 1);
    line = arrow + stroke(q, vec2f(0, -0.13), vec2f(0, -0.63), 0.006);
    for (var i = 1.0; i <= 4; i += 1) {
      let w = 0.12 - i * 0.018;
      line += stroke(q, vec2f(-w, -0.14 - i * 0.1), vec2f(w, -0.14 - i * 0.1), 0.006);
    }
    color = mix(color, mix(vec3f(0.12), vec3f(0.93, 0.22, 0.11), arrow), clamp(line, 0, 1));
  } else if (frame.sniper > 0) {
    line = milReticle(p / frame.milScale, pixel / frame.milScale) * (1 - smoothstep(HOLE - pixel, HOLE, radius));
  }
  line = clamp(line, 0, 1) * frame.reticleAlpha;
  tube *= frame.scopeAlpha;
  return vec4f(color, max(tube, line));
}
// Everything that happens to the eye only takes light away, so one multiply draws it all.
@fragment fn eyeFragment(in: Screen) -> @location(0) vec4f {
  let screen = in.at * vec2f(1, -1);
  let blood = textureSampleLevel(colorMap, tiled, vec2f(screen.x * frame.mirror, screen.y) * 0.5 + 0.5, 0, 0);
  let radius = length(screen);
  let toward = screen / max(radius, 0.001);
  let edge = smoothstep(0.35, 1.3, radius);
  let side = clamp(max(dot(toward, frame.hits.xy), dot(toward, frame.hits.zw)), 0, 1) * edge;
  let wet = frame.injury.x * 1.05 + side * 1.1;
  let thickness = blood.b * smoothstep(blood.a, blood.a + 0.06, wet);
  let closing = smoothstep(0.3, 1.35, radius) * (frame.injury.x * 0.85 + frame.injury.y * 0.55) * 1.2;
  let sting = frame.injury.z * (edge * 0.4 + side * 1.3 + 0.03);
  // Sums of absorption; the factor softens it for a picture that is already display-encoded.
  let dark = vec3f(0.82, 1.12, 1.14) * closing + vec3f(0.55, 2, 2) * sting + vec3f(1.25, 5, 5.2) * thickness * 2.6;
  return vec4f(exp(-0.5 * dark) * (1 - 0.55 * frame.dim), 1);
}

// Meter 64 points of the picture and walk the exposure there, as an eye adapts.
struct Meter { exposure: f32, ready: f32 }
@group(1) @binding(4) var<storage, read_write> meter: Meter;
@group(1) @binding(5) var depthMap: texture_depth_multisampled_2d;
@compute @workgroup_size(1) fn measure() {
  var sum = 0.0;
  var weight = 0.0;
  let up = skyAt(vec3f(0, 1, 0), 6) * PI * 0.6;
  for (var i = 0u; i < 64; i++) {
    let uv = (vec2f(vec2u(i % 8, i / 8)) + 0.5) / 8;
    let depth = textureLoad(depthMap, vec2u(uv * frame.size), 0);
    if (depth >= 0.9) { continue; } // the weapon
    let ndc = uv * vec2f(2, -2) + vec2f(-1, 1);
    let h = frame.unproject * vec4f(ndc, max(depth / 0.9, 1e-5), 1);
    let p = h.xyz / h.w;
    let back = normalize(frame.eye - p);
    var light = skyAt(-back, 3);
    if (depth > 0) {
      let n = normalize(back + vec3f(0, 0.5, 0));
      let probe = volumeLight(probeLight, smoothed, probeReach, (frame.probes * vec4f(p, 1)).xyz, (frame.probes * vec4f(n, 0)).xyz, up);
      let q = p + back * 0.1;
      light = 0.3 * (probe.rgb + sunlight(q, n) * frame.sunColor * max(dot(n, frame.sun), 0)) / PI
        + lampLight(q, n, back, vec3f(0.3), vec3f(0), 1);
    }
    let w = 1.2 - length(ndc) * 0.6;
    sum += w * log2(max(dot(light, vec3f(0.2126, 0.7152, 0.0722)), 1e-7));
    weight += w;
  }
  let seen = exp2(sum / max(weight, 0.001));
  // Dim places should still look dim: let the target fall with the light.
  let low = clamp(-log2(seen * SCENE_LUX / 250) / 12, 0, 1);
  let goal = clamp(0.145 * exp2(-3.5 * low) / seen, 0.003, 100000);
  let stops = log2(goal / meter.exposure);
  // A new session or a jump in time starts adapted.
  if (meter.ready == 0 || abs(stops) > 6) { meter = Meter(goal, 1); return; }
  let pace = select(4.0, 2.0, stops > 0) * frame.dt;
  meter.exposure *= exp2(clamp(stops * (1 - exp(-2 * frame.dt)), -pace, pace));
}

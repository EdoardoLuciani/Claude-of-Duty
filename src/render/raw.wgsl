// The whole raw renderer: one light model, one vertex format, one material table.
struct Lamp { at: vec3f, range: f32, color: vec3f, cone: f32, aim: vec3f, ceiling: f32 }
struct Frame {
  views: array<mat4x4f, 2>, // world camera, first-person camera
  sunView: mat4x4f, // the whole map
  nearSunView: mat4x4f, // moving casters round the camera
  unproject: mat4x4f,
  probes: mat4x4f,
  eye: vec3f, exposure: f32,
  sun: vec3f, lamps: f32,
  sunColor: vec3f, time: f32,
  lampList: array<Lamp, 24>,
}
struct Material {
  tint: vec3f, scale: f32,
  emissive: vec3f, kind: f32, // 0 plain, 1 world layer, 2 prop atlas, 3 glTF model, 4 arms
  wear: vec3f, metalness: f32,
  dust: vec3f, roughness: f32,
  cutoff: f32, opacity: f32, masks: f32, normal: f32,
}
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
@group(1) @binding(0) var colorMap: texture_2d_array<f32>;
@group(1) @binding(1) var normalMap: texture_2d_array<f32>;
@group(1) @binding(2) var surfaceMap: texture_2d_array<f32>;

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
    select(0u, u32(v.uv.x), materials[o.material].kind == 4)); // glove and sleeve
}
@vertex fn depthVertex(@location(0) position: vec3f, @builtin(instance_index) object: u32) -> @builtin(position) @invariant vec4f {
  return frame.views[0] * (objects[object].model * vec4f(position, 1));
}
@fragment fn depthFragment() {}
struct ShadowVaryings { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) material: u32 }
@vertex fn sunVertex(v: Vertex) -> ShadowVaryings {
  return ShadowVaryings(frame.sunView * (place(v) * vec4f(v.position, 1)), v.uv, objects[v.object].material);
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
    let fall = (1 - q * q) * (1 - q * q) / max(r2, 0.01) * smoothstep(lamp.cone, mix(lamp.cone, 1, 0.3), dot(-l, lamp.aim));
    sum += fall * lamp.color * shine(n, v, l, albedo, f0, rough);
  }
  return sum;
}
fn haze(color: vec3f, p: vec3f) -> vec3f {
  let d = p - frame.eye;
  let far = length(d);
  let along = d / max(far, 0.001);
  return mix(skyAt(normalize(vec3f(along.x, max(along.y, 0.03), along.z)), 4), color, exp(-far * 0.0011));
}
fn display(scene: vec3f) -> vec3f { // filmic curve, then sRGB
  let x = scene * frame.exposure;
  let c = clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0), vec3f(1));
  return select(1.055 * pow(c, vec3f(1 / 2.4)) - 0.055, c * 12.92, c < vec3f(0.0031308));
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
  if (m.kind > 2) { xy.y = -xy.y; } // glTF normals point up the page
  let s = textureSample(surfaceMap, tiled, uv, in.layer);
  if (cutout && c.a <= m.cutoff) { discard; }
  var albedo = c.rgb * m.tint;
  var rough = m.roughness;
  var metal = m.metalness;
  var open = 1.0;
  if (m.kind == 1) { // normal xy, roughness, occlusion
    rough *= s.z; open = s.w;
  } else if (m.kind > 1) { // occlusion, roughness, metalness
    rough *= s.y; metal *= s.z; open = s.x;
  }
  if (m.masks > 0) {
    let wear = clamp(in.masks.r * (0.55 + 0.45 * c.a), 0, 1);
    albedo = mix(albedo, m.wear, wear * 0.6);
    metal *= 1 - wear;
    albedo = mix(albedo, m.dust * 0.45, clamp(in.masks.g * (1.3 - c.a), 0, 1) * 0.55);
    open *= 1 - 0.7 * in.masks.b;
  }
  rough = clamp(rough, 0.08, 1);
  let n = bump(n0, in.world, uv, xy);
  let v = normalize(frame.eye - in.world);
  let f0 = mix(vec3f(0.04), albedo, metal);
  let diffuse = albedo * (1 - metal);
  let probe = volumeLight(probeLight, smoothed, probeReach, (frame.probes * vec4f(in.world, 1)).xyz,
    (frame.probes * vec4f(n, 0)).xyz, skyAt(vec3f(0, 1, 0), 6) * PI * 0.6);
  var light = vec3f(0);
  let ndl = dot(n0, frame.sun);
  if (ndl > 0) { light += sunlight(in.world, n0) * frame.sunColor * shine(n, v, frame.sun, diffuse, f0, rough); }
  light += lampLight(in.world, n, v, diffuse, f0, rough);
  light += open * probe.rgb * diffuse / PI;
  let edge = pow(1 - max(dot(n, v), 0), 5) * (1 - rough);
  light += open * probe.w * (f0 + (1 - f0) * edge) * skyAt(reflect(-v, n), 2 + rough * 6) * (1 - 0.5 * rough);
  light += m.emissive * c.rgb;
  return vec4f(display(haze(light, in.world)), m.opacity);
}
@fragment fn surface(in: Varyings, @builtin(front_facing) front: bool) -> @location(0) vec4f { return shade(in, front); }

struct Ray { @builtin(position) clip: vec4f, @location(0) world: vec4f }
@vertex fn skyVertex(@builtin(vertex_index) i: u32) -> Ray {
  let p = vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1);
  return Ray(p, frame.unproject * vec4f(p.xy, 1, 1));
}
@fragment fn skyFragment(in: Ray) -> @location(0) vec4f {
  let dir = normalize(in.world.xyz / in.world.w - frame.eye);
  let disc = smoothstep(0.99992, 0.99997, dot(dir, frame.sun)) * 40.0;
  return vec4f(display(skyAt(dir, 0) + disc * frame.sunColor), 1);
}

// Bullet holes and blood: already clipped to the walls on the CPU.
struct Decal { @builtin(position) clip: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) uv: vec2f, @location(3) alpha: f32 }
@vertex fn decalVertex(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) life: vec4f) -> Decal {
  let age = (frame.time - life.x) * life.y;
  let alpha = select(0.0, life.w * (1 - smoothstep(life.z, 1, age)), age >= 0 && age <= 1);
  return Decal(frame.views[0] * vec4f(p + n * 0.004, 1), p, n, uv, alpha);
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

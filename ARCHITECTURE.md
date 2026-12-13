# Engine contract

Browser FPS: Three.js r187 (`0.187.0`) + WebGPU only. Assets and WASM are local.
Static runtime asset URLs are relative to the game page so the same build works at
an origin root or a project subdirectory. Bundled workers and worklets resolve
relative to their importing chunk in production.
Read this before changing a subsystem. Workflow and validation: [AGENTS.md](AGENTS.md).
Gameplay numbers (timings, distances, rewards) live in code: `src/*/tuning.ts`,
`src/weapons/defs.ts` and subsystem constants, not in this document.

## Subsystems

Subsystems reach live instances through `ctx.get(id)`. `src/core/`, `src/main.ts`,
`src/dev/`, `tools/` and `build/` are shared infrastructure used by every subsystem.
A leading `_` marks a member internal to its subsystem: files in the same directory,
`src/dev/`, `tools/` and `tests/` may use it; other subsystems use public members only.

- **Live instances and types:** `src/main.ts` registers subsystem implementations.
  Market may `import type { WeaponSystem }` but uses `ctx.get('weapons')` for the
  live instance; it must not import and construct a `WeaponSystem` itself.
- **Shared data and rules:** `src/ui/market-stats.ts` computes stats using
  `src/weapons/defs.ts` and `buildDef()` from `src/weapons/attachment-rules.ts`.
  Lint rejects runtime imports of `src/weapons/attachments.ts` and
  `src/weapons/asset-loader.ts` from that file.
- **Worker-owned algorithms:** `src/ai/attachment-worker.ts` restores its own
  `StaticWorld` through `src/physics/query-snapshot.ts` and constructs its own
  `CharacterController` from `src/physics/character.ts`. The local skylight worker
  also restores its own query world. These copies never access live physics buffers.

| id / directory                                     | responsibility                                              |
| -------------------------------------------------- | ----------------------------------------------------------- |
| `models` (core/models.ts + tools/export-models.ts) | GLB export/loading                                          |
| `render`                                           | WebGPU renderer, TSL frame graph, CSM, composite            |
| `materials`                                        | Procedural PBR texture forge, detail/triplanar materials    |
| `sky`                                              | Atmosphere, day/night, environment, volumetric fog          |
| `world` + tools/worldgen                           | Level meshes, metadata, props, spawns                       |
| `physics`                                          | Collision, controllers, rigid bodies, ragdolls, penetration |
| `player`                                           | Movement, camera, health, armour, healing                   |
| `weapons`                                          | Definitions, GLB adapters, viewmodel, handling, ballistics  |
| `fx`                                               | Particles, impacts, decals, tracers, blood, shells          |
| `ai`                                               | Soldiers, squads, navigation, perception, waves             |
| `game`                                             | Survival state, score/rewards, HUD threat cues              |
| `market`                                           | Loadout catalog, between-wave shop/economy                  |
| `intel`                                            | Cache spawning, interaction and credits                     |
| `range`                                            | Practice counter and parkour circuit                        |
| `radio`                                            | Strike, bomber, bombs, blast chain                          |
| `ui`                                               | HUD, menus, overlays                                        |
| `audio`                                            | Recordings/synthesis, spatialization, occlusion             |

Training Grounds loads a separate authored world. Its session registers the same player, physics,
weapons, FX, radio and market systems, without the Survival director or intel. The firing-line
counter opens the same Supply Market with an unlimited session balance. In both modes the
market overlay suspends gameplay and waits for pointer lock before resuming it.
Target marks keep the primary resolved world-impact decals. Grenades and radio strikes use the
shared blast damage, cover, armour and healing rules in both modes. The range system enables
counter and circuit interactions in any session mode when the manifest includes those markers.
It tracks movement and player bullet impacts on labeled faces and publishes prompts to the HUD,
independently of free practice and Survival scoring.

Each system declares `static id`, `static deps`, and implements needed hooks:
`async init(ctx)`, `fixedUpdate(h, ctx)` (120 Hz), `update(dt, ctx)`,
`lateUpdate(dt, ctx)`, `resize(w, h, ctx)`, `async dispose()`.
Init runs in dependency order; `engine.onSystemInit(id)` fires before each system's
`init` (boot maps it to loading-screen stages). Teardown is reverse-order and
failure-isolated.

`ctx`: `scene/camera` (world), `viewScene/viewCamera` (separate first person),
`canvas`, `config`, `events`, `input`, `time`, `rng`, `get/peek/has(id)`.
`src/core/context.ts` owns the provider-keyed `EngineContext`; subsystem types come
from their implementations, not handwritten consumer APIs. `Engine.add()` and
`registry.add(id, instance)` check the ID/instance pairing against that map.

The Start menu selects a map from `src/core/playable-maps.ts` before the engine
initializes. Its Settings dialog and the pause menu share `src/ui/settings.ts`; before a
session it edits saved preferences and volumes, which the next boot loads. The entry's session mode sets `config.mode`; read mode differences from
`SESSION_MODE_POLICY` (Survival systems, starting credits, fixed clock), never from
the mode name. Map-specific behavior follows the loaded manifest's markers. The
exporter validates the manifest against the selected map. Each entry creates an
independent session; returning from Pause tears down its engine, input, renderer
and HUD, releases its browser input locks and exits session-requested fullscreen before exposing the map choices again. Menu settings persist in local storage
(`src/core/preferences.ts`, volumes in `src/audio/settings.ts`), independent of gameplay
state; captures ignore them and take their preset from `?q=`. With no saved
preset, boot waits for `suggestQuality()` (adapter vendor/architecture) and saves its
suggestion as if the player had chosen it; Reset Graphics returns to that suggestion.
Only settings the player changes are saved, one volume at a time, so the rest follow later defaults.
The selected map's Start handoff
can show a short orientation. Maps with a catalog night hour offer a Day or Night preview:
the briefing sets the sky and refreshes the manifest practicals while gameplay is suspended.
The clock advances only if the session mode allows it. The handoff waits for a rendered frame and an explicit
pointer-lock gesture before unfreezing gameplay. Capture bypasses the menu and
handoff and defaults to Survival; `?capture=1&map=training-grounds` selects the range.

`src/core/bindings.ts` owns default bindings, action IDs and labels. Input snapshots
actions; gameplay consumers own their state machines. `src/ui/controls.ts` builds the
pause-menu reference from the binding labels. F toggles the mounted TLR flashlight; L
independently toggles the TLR or TOR Mini laser. Tab and wheel are cycle requests, not guaranteed swaps.

Time contains `elapsed, raw, dt, fixed, alpha, scale, frame`; interpolate with
`alpha`. Respect `config.q` feature flags and particle/decal/shadow budgets.
Use `ctx.rng` or a retained fork, never `Math.random()`. Preallocate hot-path
state; dispose owned resources, not borrowed textures/geometry.

## Cross-subsystem events

[src/core/events.ts](src/core/events.ts) owns event names and typed plain-object
payloads for `ctx.events`. Change a type together with its producers/consumers.
Weapon identities are `WeaponId | 'ai_rifle'`; free-form external names belong at the
input/audio adapter boundary, not on gameplay events. When dispatching unions, pass a
correlated name/payload tuple. Semantics the types don't capture:

- `bullet:segment` is reached free flight, clipped to collisions/range, excluding
  material interiors. Audio/suppression/tracers consume it rather than rebuilding
  rays from `weapon:fire`. Deduplicate near misses by shot; copy pooled vectors.
  `shot:resolved` is telemetry, not another damage path.
- `damage:dealt` means damage **to** target; exclude player targets from hitmarkers.
  Targets alone apply health damage. Physics emits once per actor/round using the
  highest reached region, with range/penetration/region scaling already applied.
  `from` is the muzzle; `source` is the shooter.
- `damage:taken.amount` is health damage; plates halve incoming damage and absorb
  the remainder first. `armourAbsorbed` records absorption; `plateBreak` records a
  consumed plate. Healing applies only on `complete`, never on cancellation. One
  player-owned heartbeat clock drives low-health audio/HUD.
- Each new run starts with a scaled-time countdown to wave 1. Waiting at Start
  and pausing freeze it. The opening countdown does not emit `wave:complete`.
- A wave clear starts an ammo-looting grace period. The shop opens halfway through
  the wave countdown and suspends gameplay until dismissed; the remaining countdown
  gives players time to prepare for the next wave.
- `ai:footstep` is one boot per animated stride plant; cull by distance.
  `ai:bark` requests contact on visual acquisition, reload on reload start, or a
  grenade announcement after a successful launch. `voice` is the actor's immutable
  sequential ID (audio maps it to a fixed identity); `position` is retained, not
  pooled scratch. Speech has one spatial slot, cooldowns and no queue; grenade
  announcements preempt. Pause/shop/death/error stop speech; restart clears it.
  Intents without recordings stay silent.
- `hud:search` is a coarse last-enemy sector; pause/shop freeze its timer.
- Intel picks unused sites by player/case spacing and recency, relaxing recency
  before spacing and never reusing a consumed site. Interrupting a claim closes the
  lid and stops alarm/sparks; shop/pause/death/restart/error also stop its audio.
  The siren is AI hearing evidence; detector pings are not. Securing pays shop
  credits independently of score. Intel yields to busy hands and has aimed-visible
  priority over ammo. Prompts use `ui.setPrompt(p, owner)` / `ui.clearPrompt(owner)`.
- The first `engine:error` is terminal: abort the failed synchronous dispatch,
  skip gameplay hooks, freeze input/gameplay and require reload. Rendering
  continues unless it failed. Capture pumps reject `engine.error`. Only error
  listeners are individually isolated so UI/recorder retain the original error.
- `weapon:shell` uses pooled world casings; shotgun FX uses the offline spent hull.
  Player case origins and launch directions are mapped from the animated ejection
  port through the first-person and world projections. AI cases already use world space.

## Physics and world

`src/physics/surfaces.ts` owns `SurfaceName`; carry it through physics results,
events, FX and audio. Explicit collision/ballistic metadata is validated, never
guessed or replaced. Only unlabelled mesh/material names use `guessSurface`; world
query/visual authoring labels are a separate vocabulary.

`physics.fireBullet({ origin, dir, shooter, damage, penetration, maxDist,
maxRange?, travelled?, from?, dropoff?, weapon?, shot?, mask?, emit? })` returns
pooled `{ impacts, segments, origin, end, shooter, weapon, shot, stopReason }`,
valid until the next call. Player flight and instantaneous AI rounds share this
resolver. Player callers use `stopAtExit`, `deferActorDamage`, `ignoreActors` and
prior `layers` to resume from the pooled `continuation` (position/direction,
cumulative distance, damage and penetration). Charge material transit time and
retain actor/layer budgets across fixed ticks; terminal interiors resolve atomically.
Include PLAYER in bullet masks; exclude the shooter by owner, not layer.
Resolve geometry before damage dispatch. `emit: false` defers all effects/damage;
`physics.publishBullet(result)` publishes that exact pooled result before the next
shot. AI rejects a resolved teammate contact before committing firing state.
Select actor regions only along reached free-flight/interior paths, including
penetration deflection. Timed player rounds copy actor contacts before publishing,
withholding only actor damage. `emitBulletDamage` publishes each contact once after
the round crosses that actor's forward capsule extent; moving hitboxes may extend,
never shrink, that frontier. World effects and free flight do not wait. Terminal
stops, expiry, recycling and clear flush remaining reached contacts. AI damage
publishes immediately. Targets own health; scaling is already applied.

AI states use `AiState` from `agent.ts`; player locomotion uses `PlayerMoveState`,
with presentation-only `lean` added by `PlayerState`. `WeaponMode` stays semantic
through HUD polling (uppercase only for display); `BusName` is mixer-owned.

Collision `surface` is the impact finish; optional `ballisticSurface` determines
penetration. Preserve cooked `_solid` IDs; unlabelled geometry uses connected
components and instances stay distinct. Exits must match object/component. Only
explicit `sheetThickness` authorizes single-sided penetration; missing exits stop
as `unknown-thickness`, overlapping solids as `overlapping-solids`.

Checked TypeScript in `tools/worldgen/` is the world source. Map layout,
configuration, intel sites and prop transforms live in `level/`; `level/placements/`
is data-only and `placement.ts` owns validation, placement and clutter clearance.
Playable frontage openings, balconies, fixed route obstacles, street surfaces and
fixtures, furnished rooms, and roof fixtures have authored layouts. Goods on
shelves, counters, and workbenches use offsets from their support. See the
[world editing map](tools/worldgen/README.md). `bun tools/export-world.ts` builds meshes
and cooks collision with meshoptimizer from canonical instance buckets. Visual-only
coalescing may join whole non-distance-LOD buckets within a bounded X/Z span
independent of the canonical grid. Authored prop prototypes can also opt into
their palette's static visual batch. Prop placements carry transforms only. Appearance comes
from the palette and geometry, including vertex color masks for wear, grime and AO; neither
instancing nor folding adds an RGB multiplier. A prototype that needs a second material names
a companion prototype, which receives the same transform for every instance. Both forms of
batching leave collision and navigation inputs unchanged.
Pieces marked visual-only at assembly do not enter the collision or navigation bake,
including when they share a material batch with solid pieces.
A prototype's optional `visualGeo` is visual only; support, collision and navigation
use canonical `geo`, topology and RNG/instance inputs. Paint-only batches do not contribute
collision. Map builders return authored metadata; the exporter adds the common manifest
header and validates the content-hashed products for each playable map. Survival keeps the
root `public/models/world/` bundle and Training Grounds uses `public/models/world/training/`.
Every map bakes a north-up
minimap PNG from the cooked collision BVH. The image covers the manifest's world bounds, and
the manifest's `minimap` entry supplies any building labels. `ModelSystem` starts the download alongside the other world assets; only the
HUD awaits it. Pixi draws the labels and dynamic markers over the image. Survival-mode bundles
also bake navigation from the same BVH, and `ModelSystem` includes it in the prefetched world
when the manifest lists it. The game trusts this first-party bake: it decodes walking components
and cover records, binds live Detour ground links, and joins the walking groups connected by
ladders. The offline world validator checks provenance, the content-hashed filename, the manifest's
navigation digest, format, records and imported links. Baked walking components must match the
imported mesh.

Both bundles publish `assets.sky`, an offline diffuse-transfer field on sided surface charts.
Each receiver stores direct-sky cones, sector weights for reflected sky, and a compressed solar-bounce day.
The exporter trains a local autoencoder on peak-normalized root irradiance. Its analysis filter encodes
each tile to a centre; a ReLU network predicts Haar detail from neighbouring centres. The encoder spends
a map-wide correction budget on the largest missed irradiance differences, with a floor on the importance
of dim days. It calibrates each receiver's gain against the rounded output to preserve daily energy.
The file carries synthesis weights, centre deltas from a prediction clamped between the previous tile
and the previous receiver's tile, correction masks and their marked values, and receiver gains.
The first lighting update expands the whole day to immutable RGBA8 tiles
(one normalized knot per channel) before any consumer reads it, then releases the expansion input.
A clock seek selects knots and nonuniform monotone Hermite weights; it does not run the network.
The day sampler applies the receiver's squared gain independently of the sky. Training and export
use Bun without an ML runtime.
The trace cache binds the cooked collision, level transform, chart
selection, sampling sources, celestial site and sampled solar path. Changing the codec reuses
the traced fields, not the encoded asset. The bake estimates incident light first. Every primary hit consults that field within a harmonic-distance radius. Open receivers subsample continuing paths; enclosed receivers continue every cache miss on the first bounce, with a separate direction stream per address so neighbouring receivers do not all miss the same small opening. The pilot rays contribute to refined estimates and select the second-pass budget. Exact small-aperture moments feed both the incident cache and the published sky cones. Incomplete stencils alone get a centre receiver. In refined regions, a facet missed by the lattice that shares a shallow, same-surface edge with a charted facet seeds its own clipped receivers; these trace on the missed facet instead of copying the neighbour's irradiance. Other missed facets still interpolate from nearby receivers. Tangent clearance clips interpolation at perpendicular walls. Collision-surface albedos are linear visible diffuse estimates for representative finishes, shared by the offline gather and runtime local probes. Asphalt has its own albedo and retains the hard-pavement response. The transfer does not model specular return or transmission; render materials retain their own RGB texture, finish tint and wear. For small sky apertures the bake clips blocker triangles out of convex sky polygons before integrating the openings; a blocker removes its angular footprint rather than voting an entire sky texel dark. Symmetric same-sheet samples reduce variance in the reflected terms; direct visibility is not pooled, and contacts stop reconstruction.

On native WebGPU, `bun tests/e2e/sky-reference.ts` compares scene-linear indirect lux to independent, converged diffuse paths through the cooked collision. The reference reads the live lighting sky and beam, not the bake's charts, shadow atlas or clock. The same gate checks both sides of live clock knots and indirect-only scans across the shaded barrier, narrow gate pillar and target boards. In the Survival interior it also compares indirect lux across a solid wall, measures scene-linear luminance on shaded and sunlit surfaces, and checks both moving plaster in the composited frame and solid pier depth across temporal jitter. The gate also checks foreground and skinned receiver error against those paths in a room, on the street and at a threshold, and verifies that a muzzle drawn through a solid wall doesn't acquire outdoor light. For visual sweeps, `tools/capture.ts --indirect=<white lux>` shows incident RGB at a fixed scale, bypassing albedo, direct lights, AO, view materials, exposure and post.

Optional world-space range station and target-face markers come from the loaded manifest via
`WorldQueries`; runtime range and FX code do not import
authoring coordinates. Preserve instancing/masks; never author separate collision
geometry. Validate with `bun tools/export-world.ts --check`, world/physics tests and screenshots.

## AI physical planning

Constructing the AI system starts Recast initialization alongside world loading. The nav loader
awaits it before importing Detour data. Training has no AI system and does not initialize Recast.

`src/ai/attachment.ts` owns the shared native attachment oracle; authoring and
runtime use the same controller/BVH algorithm. Physics builds immutable collision
snapshots and restores them as worker query worlds in `src/physics/query-snapshot.ts`.
AI owns one module worker, its scratch/controller, revisions, bounded queues and
lifetime. Initialize before AI readiness; transfer copies, never live collision buffers.

`src/ai/attachment-*.ts` owns the caller map, proof/pending/cancellation semantics,
bounded native budgets and tactical revalidation. Unknown is never provisional
success or unreachable; failures are terminal, with no main-thread fallback. Async
admission is not same-tick seeded replay determinism.

`AiSystem.requestPath()` returns a completion in caller-owned storage or an
explicit budget, worker-pending or superseded deferral. Deferral leaves the
active route and resolved floor/surface diagnostics intact; only completed
attempts spend the frame's solve budget.

## Render

Public render surface:

- `renderer`: initialized strict-WebGPU renderer.
- `registerPass({ order, asNode(color, exposure), resize, dispose })`.
- `warmGraph()`: boot prewarm warms the actual graph once through it.
- `screenSize`; `depthTexture` (positive view-space metres).

Post passes normally consume textures through `asNode`; optional
`asColorNode(color, exposure)` must not sample displaced/neighbouring pixels.
The graph owns RTTs it creates, not borrowed outputs. Pipeline disposal is not recursive.

Graph order: opaque depth/normal/velocity → GTAO/world lighting → temporal world resolve →
fog/haze → separate transparent-black, non-MSAA first-person pass → low-health
effects → exposure → veiling glare → AgX → optional LUT. Glare redistributes a fraction of linear HDR radiance from the sharp image into a normalized, angular straylight PSF. A downsampled Gaussian pyramid approximates the Stiles–Holladay wing in screen space; the vertical projection sets its angular scale. No highlight threshold, clamp, exposure-dependent strength or additive energy is applied. The approximation uses the rendered field only, with edge-clamped filtering and no off-screen emitter contribution. Exposure works without a LUT.
First-person depth/history never merges with world depth/history or world haze.
View-pass context identity prevents camera-specialized environment cache sharing.
Only world beauty uses clustered point lighting. The graph sizes its clustered node
from the **world target** before rendering and disposes it explicitly. Active point
lights must fit the light pool/cluster capacity and have positive cutoff ranges.
First-person RGB is premultiplied; additive FX/optics preserve destination alpha,
ordinary translucency uses source-over. Injury effects include the viewmodel.

Layer 1 contains lights and the meshes whose materials are all opaque and write
depth, so not the sky or transparent FX. It is both the prepass set and the sun
shadow-caster set; meshes opt out of shadows with native `castShadow = false`.
Schedule the prepass exactly once before world rendering at every quality, even
without AO. The prepass packs positive view metres (red, for every depth consumer) and,
only when AO needs them, signed view normals into one target; temporal velocity is a
separate attachment. World beauty loads the prepass depth and uses the materials' normal
depth tests. The resolve reads positive view metres and unjittered NDC velocity
from the same prepass; parallax-occluded surfaces project their displaced virtual hit rather
than the flat proxy polygon, and sky uses camera rotation, not the geometry motion field.
`afterDepth` draws haze against current-frame depth; soft particles borrow it.

On temporal presets, World Resolution changes the input lattice, not the preset's
drawing buffer. Opaque guides, AO/blur, world beauty, clusters and the fog march
follow world size. First-party surface maps and parallax-occluded shaders in the TSR
world passes select mipmaps for the output pixel footprint; shadow/view passes keep their
own footprint.
`TemporalResolve` integrates jittered observations into a pair of display-size HDR storage
textures and a companion packed luma-gradient (1-jet) history in two compute dispatches.
History is rescaled to the current gain and reprojected via bicubic Hermite. An
input-resolution pass evaluates that history at each sample's exact jittered locus; each
display pixel then back-projects the residuals of its 2×2 nearest samples, depth-gated and
agreement-weighted, into both RGB and gradients. High-intensity HDR emitters fall back to the
1× cubic path to conserve glare flux. Smooth guide cells interpolate planar depth; on depth
discontinuities, display pixels no sample hit take the foreground-most corner surface that
the previous display-resolution depth history confirms instead of the nearest low-res texel.
RGB is pre-exposed; point-sampled alpha is correspondence depth and history confidence,
not opacity. Jitter walks a centred, digitally shifted fixed-length 2-D Sobol net,
offset modulo one input pixel by camera rotation during pans so motion cannot alias
the sub-lattice while holds and sway keep the plain net.
Resizing either lattice, a camera cut or an explicit reset seeds from current beauty
instead of blending stale history. Fog composites at display resolution (decoding TSR's
packed display-res surface depth when active), then haze warps that result. Foreground
and HUD never enter the history. Low has no velocity/resolve and keeps its preset canvas
scale.

Ammo pickups share one Blender-authored opaque instanced case and a separate
runtime-owned glow ring. Instances keep stable slots; the world camera's layer-1
prepass callback validates their birth/reuse history.
Refresh CSM frustums when the unjittered projection changes. After boot, redraw the nearest
sun cascade each frame and rotate through the distant cascades. A lens change or abrupt
change in key-light direction refreshes them together. Skipped cascades retain the matrix
that produced their depth, and redraw as soon as that matrix no longer covers their current
view slice. Bias depends on slope/cascade texels. The first-person key samples those
depth/matrix pairs per fragment on every quality, without a second shadow draw. Fog
shares the receiver when enabled.
Concrete and plaster casters store the sun-facing surface so the receiver bias on
shaded trim cannot skip the thickness of its blocker.
World meshes cast sun shadows through a raw WebGPU depth pass
(`src/render/static-shadows-webgpu.ts`), not Three's per-draw path: Three clears each
cascade and draws the dynamic casters with the static ones hidden, then the raw pass
loads that depth and draws the static casters. It mirrors Three's caster rules
(visibility, `castShadow`, layer 1, `intersectsFrustum`, shadow side); world prop batches
override `intersectsFrustum` to skip draws whose occupied cells are all out of view; materials report
their caster coverage via `shadowCutout()`. The boot graph warm installs it: it binds
Three's uploaded geometry buffers and captures transforms, instances and cutout
parameters once, so world meshes stay static after load. Without that warm, Three draws
every caster. Surfaces whose mask needs their node graph stay in Three's pass. `tests/e2e/world-smoke.ts` checks
cascade depth parity against Three.
Ground mist uses Beer extinction and normalized Henyey–Greenstein single scattering, treating visible water droplets as non-absorbing. The fog uses the same camera-smoothed cloud dimming of the key as lit surfaces. The half-resolution march integrates Beer weights over complete segments and samples geometric key visibility at their midpoints. Skylight uses an isotropized upper-hemisphere radiance proxy, not the key's shadow mask. A continuous depth footprint uses its centre; at depth edges neighbouring texels represent near and far geometry for depth-aware upsampling. Transmittance and the composite stay per pixel. Haze keeps a private RG target for transient,
source-local refraction.

Three hashes visible light **IDs** and shadow state. World owns the unshadowed practicals used for first-person light selection. Keep practicals and
FX pools visible with stable identities; dim via `intensity = 0`, not visibility.
Zero intensity is not zero shader work. One stable, render-private directional light carries the brighter of the sun and moon
without changing shader IDs/CSM ownership; the celestial sources are data, not scene lights.
Sky is required: render borrows its pre-init direction and renders only after sky
initialization; a zero-intensity sky stays dark. Borrow `sky.keyDirection` for
lighting; FX read key color and intensity directly from `sky.keyLight`. Cloth and cutout leaves scatter light from the incident side through a Lambertian thin-sheet BSDF. Its direct term consumes the same shadow-tested irradiance as reflection; it is not emission or scene-colour refraction. The clock (`src/sky/tuning.ts`) freezes in Training, in deterministic captures, on
death and with paused time; `sky.setTimeOfDay()` sets it. Sun/moon changes
invalidate environment bakes. World and view PMREM share the atmosphere with the
visible dome but exclude its resolved discs and point stars. Dome radiance goes through the same exposure, glare and AgX as the rest of the frame. Aerosol forward scattering belongs to the shared atmospheric LUT, not a separate painted aureole or horizon veil.
World diffuse uses the map's sided transfer, not additive PMREM diffuse or authored room bounds. At sky rebakes compute integrates the upper-sky cones and scattered solid-angle sectors against the disc-free lighting equirect; the solar clock selects predecoded multi-bounce knots. At the live hour, compute evaluates the monotone clock and multiplies only that term by solar beam colour and intensity. World shading interpolates the combined irradiance from compatible receivers in level space using geometric normals and depth. The solar term is zero outside the baked path; the sky term continues at night.
Specular and clearcoat blend the PMREM with local indirect irradiance divided by π using baked sky accessibility. Chart interpolation fades incompatible depth, normal and tangent support. The bake clips boundary-cell corners to the cooked triangle sheet. A clear nearby sample on that sheet can share its transport; other supported corners gather at the physical clipped site. Interior triangle diagonals are not edges. These addresses use ordinary chart taps, not fragment-time patches. Overlapping sheets in one lattice layer resolve by plane depth. Fully supported cells retain the bilinear sheet; refinement centres reconstruct incomplete stencils, not four facets on continuous plaster. Where a visual surface has insufficient coverage, shading blends into a trilinear air lattice sampled on its outward side. Each lattice site binds the floor below and ceiling above once. Chart crossings bound the reach of adjacent probes, so interpolation near a wall or slab favours probes on the receiving side; unobstructed cells still use hardware filtering. The surface rows and air lobes share a sampled texture. Changes in sky, beam or clock basis recombine surface irradiance; the air pass reads those same lit receivers from a separate compute plane rather than evaluating the clock again. A zero beam needs no hour-only refresh. The frame graph submits dirty world and local lighting dispatches together after depth, with no intermediate mip chains or readback.

Foreground and skinned characters are air receivers, not extensions of static charts. Each uses one world-aligned irradiance cube, at the midpoint between the eye and the muzzle (or held-object hand), or at the animated chest. The foreground probe stops short of a solid hit along its segment from the eye, even when the view mesh draws through that solid. The whole receiver shares its probe; it does not resolve a gradient across a doorway. A render-owned worker traces a fixed set of directions against the session's cooked collision snapshot. Compute integrates escaped upper sky and outgoing Lambertian radiance from hits (sided world transfer plus shadow-tested beam). PMREM/clearcoat use the same sky accessibility blend; direct lighting and material AO are unchanged. The probes do not trace against dynamic meshes. Characters keep a stable slot until they leave the scene. Only one batch can be in flight, with round-robin character refreshes; older poses do not queue. The main thread and worker transfer the same hit buffer back and forth. Small pose changes reuse the intersections, and a change in sun direction rechecks only the reflected beam when the origin hasn't moved. Missing or outdated samples use baked air irradiance, never a static surface chart; the foreground samples it at its clamped site. The foreground cube eases over time toward each new trace or sky change in scene-linear light, including sky accessibility; while gameplay time is frozen, as in the briefing, sky changes apply at once. A teleport, a step through solid geometry, or a trace origin hidden from the eye drops the foreground cube until the next trace, so it never blends across a wall. Character cubes take each trace directly.

The ambient LUT stores mean radiance (cosine-weighted sky and uniform horizon band) for clouds, ground/horizon and fog. The Survival-only streetlight outage (`src/world/lighting.ts`)
spares interiors and resets on restart; deterministic captures use
`world.setStreetlightPower()`.

Lighting is scene-linear: one illuminance unit is `SCENE_LUX` lux and one radiance
unit is `SCENE_LUX` cd/m² (`src/sky/atmosphere.ts`). Directional intensity times
linear light colour is normal-incidence illuminance. World practicals are authored in photopic candela; at load, divide by `SCENE_LUX`
and normalize the linear colour to unit Rec.709 Y. Inverse-square falloff uses metres
and Three's finite range attenuation. Bulbs and streetlights use physical fixture intensities. Their visible lenses remain authored: the shared street diffuser is not a measured emitter, and its apparent area changes with view direction. No lens factor feeds back into illumination. For a neutral Lambert card with linear reflectance ρ and zero
specular, incident lux = π × unexposed world-beauty luminance (linear Rec.709 Y) ×
`SCENE_LUX` / ρ. In a capture (`?capture=1`), call `await window.__MEASURE_LUX__({
position: [x, y, z] })` after applying a shot.
Leave free space immediately in front of the card for the measuring camera.

The first-person muzzle effect derives equivalent spill candela from published flash illuminance scaled by weapon class and normalizes sprite luminance across the emitted flame layers' projected luminous area (`src/fx/muzzle.ts`). A judged flash-hider factor scales both; the sprites, seen from behind the bore, take a further judged fraction of that intensity. These are rendering approximations, not measured emitter ratings. The flame and its two spill copies use the same frame-averaged pulse before HDR storage. For photosensitive safety, that pulse is also capped against the metered camera gain, so a dark-adapted frame never floods; open daylight is unaffected.

World and foreground HDR store linear RGB multiplied by the previous frame's camera gain, clamped to finite half-float headroom before storage and glare compositing; alpha, depth, material parameters and SI source ratings are unchanged. Fog and translucent FX use the same storage scale. The lux card and camera meter undo that gain before interpreting radiance.

HDR exposure asynchronously samples world beauty with at most one readback
pending, excluding fog, TAA, viewmodel and post effects. Meter taps touching saturated beauty texels carry zero weight; an entirely saturated read leaves the target alone. The camera meters log luminance. Its dark midtone sits below its daylight midtone, and the sensor gain limit is independent of the sun outside the room. Adaptation is bounded in stops per second in either direction and freezes with paused time.

Weapons owns the TLR beam (`src/weapons/flashlight.ts`): one retained shadowed
spotlight. Its light node evaluates the continuous beam from the angle to the emitter axis, independently of shadow-map projection. The core and broad spill integrate to the source flux before distance cutoff. The profile uses the published [Partner A2 photometry](https://shop7222.hstatic.dk/upload_dir/docs/Partner_v3_en.pdf) as an optical reference, not a measured scan of the TLR housing. F, like L, toggles only with live
controls and a held TLR. Weapons samples the mounted emitter after the final
viewmodel pose and maps it into world space; there is no camera fallback. If the
lens crosses a world surface or the beam hits inside its shadow near plane, the
light goes dark without changing its switch. Only actual emission requests shadow updates. The switch belongs to the
installed TLR and starts off; only the player changes it. Holstering, swapping,
busy hands, vaulting and death suppress emission without changing the switch.
Removing the combo or starting a new run discards the switch with the build.
Pause and the shop freeze the current beam without updating shadows.

Unexpected GPU loss is terminal and stops the loop; intentional destruction is not
a gameplay failure. Init/prewarm must not publish readiness after loss. Detach owned
callbacks/lights and finish failure-isolated teardown. Builder-local WGSL buffer names
let compatible instanced meshes share shader-builder state and pipelines, never
object buffers; object-specific builds stay uncached. On a Three upgrade, keep the
temporal lifetime and pixel-level buffer isolation/reuse regressions passing.

Bakes use native top-left texture UVs and shared `QuadMesh` geometry: no extra Y
flip or disposal of borrowed geometry. Gameplay readback uses its explicit
display-transform path. First-person refraction uses world coordinates.

## Gameplay HUD

The HUD is `ui/pixi-hud.ts` (`PixiHud`): one passive WebGPU canvas that borrows
Three's GPUDevice through `ui/pixi-device.ts`, below the native centre/chrome/menu
layers. Only Three destroys the device; Pixi owns its stage, geometry, shaders,
textures and canvas. Gameplay snapshots/events are the authority; controllers own
prompts, progress, banners and status priority, and presenters redraw only changed
visible values. HUD initialization failure goes to the native reload dialog; the
game never starts without a HUD. Start/error controls, menus, shop and game-over
are native DOM; their colours, fonts and shapes come from the `--ui-*` theme tokens
on `:root` in `index.html`. Their fonts are Latin subsets bundled in `public/fonts/`
(SIL OFL, licenses alongside), so every OS and browser renders the same type. Details: [docs/hud.md](docs/hud.md).

## Models

The [asset/world editing map](docs/assets.md) connects authoring tools, products
and runtime consumers. Each weapon's authoring lives in `tools/blender/<weapon>/`
(`build.py`, `check.py`). Weapon and attachment lettering uses checked-in
[marking fonts](tools/blender/marking_fonts/README.md) for reproducible offline
bakes, with no dependency on system fonts.

`build/models.ts` owns gltfpack runtime cooking and per-model profiles
(`bun build/models.ts`); `tools/build-assets.ts` rebuilds stale models during
dev/build. New profiles need adapter, animation and visual validation. The
[intel case](tools/blender/intel_case/README.md) has a standalone Blender recipe;
IntelSystem loads and owns one shared GLB kit, moves its named hinge, pulses the
beacon and emits sparks at the effect socket during the pooled interaction.
All seven weapons (M4, MCX, P320, EVOLYS, MPX, AX338, M590) use generated GLBs with
weapon-owned adapters in `src/weapons/`. M4/MCX adapters decode packed finish
metadata. Rigid assemblies use ordinary meshes (EVOLYS skins only its belt);
keep moving controls and magazines independent. The M590 is a provisional review
prototype; its event-only clips share one mixer and shell insertion uses adapter-owned
visibility, while damage and ammunition accounting stay in the common weapon system.
All seven weapons export Blender-authored wrist/finger controls and sample them
through the shared authored rig; upper/forearm IK remains runtime-owned. Editable
weapon scenes include review-only arm skins, never duplicate weapon-GLB arms.
Explicit hand-calibration tools update checked-in authoring data; normal builds
consume that data without executing gameplay or rewriting calibration.

`src/weapons/defs.ts` owns the tuning schema, IDs, slots and fire modes; check data
against the schema. Key internal state by `WeaponId`; narrow DOM/URL/debug strings
with `isWeaponId`. Adapter IDs and the loader table check complete per-ID coverage.
`weapons.ammo` always returns a complete snapshot; `mag` includes
the chamber, `inMag` excludes it. Reserve rounds are derived from per-weapon
spares sorted fullest first. A magazine or belt swap commits
at `magin` and retains the old one if it still holds rounds. Shotguns consume shells
from the least-full bundle at `shellin`. Field boxes supply one full spare to the
equipped weapon, replacing the least-full spare at capacity. The `ammo:pickup`
event reports net added rounds, pack type and whether a spare was replaced.
Market refills restore full reserve capacity, which can exceed starting stock. Preserve
shared IK, ADS/sway/recoil and pooled casings.
Weapons adapt glTF materials to physical node materials. Arms use one opaque
material per skeleton with packed texture arrays.
See [Blender finish authoring](tools/blender/README.md#scene-linear-finishes).

`src/weapons/asset-loader.ts` fetches models concurrently, bounds parsing memory and
shares one Basis transcoder per renderer during boot, released at boot end, failure
or teardown. Static map clones are shared only when source, UV, color space and
sampler match. The Blender-authored grenade is a required boot asset owned by
weapons. `weapons.createGrenade()` gives AI and player throws independent transforms
that borrow the same geometry, material and maps as the held prop. Weapons warm
both render passes. AI and weapons retain their own launch logic and tick their
own live lists with `src/core/grenades.ts` on scaled time. It emits a blast with a
position snapshot and the source captured at spawn, then removes the body and mesh.
Restart and disposal clear live grenades without detonating them. Teardown releases
the shared asset after AI and the viewmodel have detached their visuals.

`src/weapons/hand-equipment.ts` owns the mutually exclusive gameplay hand states:
weapon, bandage, radio, and a grenade from free equip through cooking, commitment,
and release. Weapon actions keep their own clip gates; the viewmodel plays clips and
reports the release beat, but only the hand state can authorize a launch. Death drops
a cooking grenade; death or an immediate weapon swap releases an already committed
throw once. A swap while cooking leaves the grenade in hand and the new gun hidden.
Restart discards held equipment without launching it. The player owns
heal timing and effects, and radio owns strike execution.

The held field radio is a standalone authored GLB. `radio-mesh.ts` loads it during
weapons boot and binds one retained canvas emissive texture to `SCREEN_radio`.
The viewmodel mounts it at `GRIP_radio`, owns the asset lifetime, and keeps the
same model through stow, pause and restart. Equipping raises it into a
camera-space close-up with gentle idle sway and turn lag. The LCD is the only
radio interface, showing the select, send and stow bindings, charges or the empty
state, request locks and the request cursor. Weapon keys stow the radio. Neither
radio nor grenade equip interrupts a bolt cycle.
Once equipped, the equip key does not consume the accessory's other inputs.
Request state does not depend on the model. [Radio asset contract](tools/blender/field_radio/README.md).

`weapons.createInspectionModel(id, config)` returns an independent rest-pose clone
with `dispose()` for the market's demand-rendered WebGPU studio. Inspection owns
transforms, skeletons and mixers; geometry, materials and maps are borrowed.
UI releases clones on selection, close/restart/error, preserves the inspection
angle on attachment changes and disposes stale async results. Inspection resolves
omitted configs to the stored build and deduplicates by weapon ID and attachment
values. DOM controls work while simulation is paused. Model failures affect only
that selection; renderer failures disable 3D inspection, never purchases. Supply
artwork is mapped in `src/ui/market-art.ts`; its provenance lives in
[`docs/provenance/market-art.md`](docs/provenance/market-art.md).

`WeaponState.attachments` is the gun's one stored build, an immutable
`{ optic, muzzle, rail, foregrip }` snapshot; null slots retain the base weapon, and
`optic: null` uses irons. Viewmodel entries hold the mounted instances and their
resolved data, never a copy of the build.
`src/weapons/attachment-rules.ts` owns the finite catalog (`railway | acog | scope | exps3`
optics, TOR Mini `laser` or TLR RM 1 `tlr_rm1` for the rail, `suppressor | m4_72` for the muzzle,
and `dd_vertical | afg2` for support),
compatibility and effective-definition resolution without importing weapon loading or mounting.
`src/weapons/attachments.ts` owns asset loading and the shared gameplay/inspection mount solver.
`src/market/attachments.ts` owns prices, not compatibility. Market holds one
unconfirmed build; selecting, inspecting or editing never changes gameplay or credits.
Confirmation rechecks credits, shop state and asset readiness, applies
`weapons.applyBuild()` and charges the quoted total only after the build succeeds. New weapons are configured before replacing
ownership, so a rejected build never drops the old gun.

`WeaponDef.fits` is a per-slot partial record keyed by attachment ID: each entry
enables a verified fit and holds its data (`fits.optic[id].eyeRelief`,
`fits.muzzle[id].model`, the foregrip hold). Placement follows one rule for every slot:
the asset's `SOCKET_mount` (an optic's `MOUNT_base`) seats on the weapon's
`MOUNT_<slot>`, moved forward only by its rail slot in `src/weapons/authored/rail-slots.json`
(`railOffset()`): whole Picatinny grooves. The Blender fit checks read the same table.
How an asset sits in its groove (contact depth, a rib pushed forward) lives in its own
`SOCKET_mount`. Each weapon module exports an `AuthoredWeaponSpec` (asset, rig, clip
aliases, hands, shell data) that `authored-weapon.ts` turns into its model, and
`createAuthoredRig()` supplies scale-driven part visibility and disposal, so a weapon
module holds only its mechanisms.
TOR Mini and TLR share one rail slot and the same mount; confirming
replacement discards the old module without refund. The
TLR supplies both emitters in gameplay. Market inspection clones never emit light or a laser.
Mounting, loading and switch defaults read `RAIL_MODULES` and `suppresses()`, never
attachment IDs.
The suppressor shares a catalog ID across its can models. The M4-72 Brake shares
one model across its verified fits. Stock, suppressor and brake are mutually exclusive.
`isAttachmentConfig()` is the shared compatibility rule for gameplay, URL/debug input
(narrowed once in `src/dev/attachments.ts` before prewarm) and `tools/capture.ts`, which
share its per-slot parsing; reject
unverified fits, never silently change them. `removableIrons` swaps required `IRON_sights`
for optional `IRON_sights_removed` with any optic; fixed irons stay and must clear it.
`removableMuzzleDevice` hides required `MUZZLE_device` for any muzzle attachment;
only a suppressor reveals optional `MUZZLE_device_removed` geometry. On the P320
Full-Size this swaps the inset stock crown for the cosmetic threaded extension.
Permanent hardware stays when fitted. Missing required nodes fail loading.

`loadAttachments()` returns assets keyed by attachment ID or muzzle model. A failed
asset disables only that key, never the base weapon. Weapons own shared assets;
mounts and inspection clones own transforms only. `weapons.setAttachments(id, config)`
changes an owned, loaded weapon synchronously outside the frame loop.
`mountAttachments()` validates all assets/datums before attaching groups under
`MOUNT_optic`/`MOUNT_rail`/`MOUNT_muzzle`/`MOUNT_foregrip` and switching authored hardware
via `slotVisuals()`. Rail hardware remains part of the base model when the module
is removed. The EVOLYS shares its right-side adapter between both rail modules;
their mount is independent of the underside grip rail. The MCX, MPX and AX338
also have baked-in underside rail adapters.
Both grips fit all six long guns and clear either rail module. The active grip
selects its own rest-seat calibration and release/regrip timings, shared with Blender.
Only a mounted foregrip overrides the support hand; weapon tracks, firing hand
and stock contact beats remain authored. The wrist follows the animated mount,
including the M590 forend. The M590's AFG-2 inspect eases the authored forward
travel in camera space so the support arm can reach the grip. Both grips reduce
recoil and slow aiming through
the same build resolver the market uses; AFG-2 has the smaller trade-off.
Instances follow authored parents/animation, never a baked live pose;
ADS uses the rest-pose optic datum in the weapon frame, while the reticle
follows the live mount. The mount commit resolves the sight datum, eye relief,
`OpticData`, rail emitter datums and muzzle socket on the viewmodel entry. Separately,
`buildDef(id, config)` resolves suppression, optic ADS FOV/sensitivity (undefined
defers to player config), ADS time and recoil from the authored `WeaponDef`.
Attachment multipliers multiply across slots from the authored definition, never onto a
previous build, and never change ballistics. Only the suppressor changes shot report/FX.
`WeaponSystem` updates the gun's private definition in place (the viewmodel shares it)
and rebuilds its recoil pattern. The market compares owned and draft definitions from
the same resolver against the authored base.
Frame-time reticle, ADS, laser and fire consumers allocate nothing.

Optics define `MOUNT_base` and `SOCKET_sight`; rigid attachments define
`SOCKET_mount` plus their output datums (`SOCKET_laser`, `SOCKET_flashlight` or
`SOCKET_muzzle`), in metres, -Z forward, +Y up, unit scale. Catalog `OpticData` owns magnification, sensitivity, reticle,
glass and scope presentation, not weapon class. Mounting resolves the active bore
exit (fitted device, else the weapon's `SOCKET_muzzle`) once; `viewmodel.muzzleWorld()`
reads it for ballistics/FX; ejection stays at `SOCKET_ejection`. Fitted exits share
the `SOCKET_muzzle` name, so the weapon's own socket is held from load as
`baseMuzzleSocket`, never looked up by name on a mounted rig.
Prewarm covers every loaded attachment and both iron/muzzle hardware states.

Per-weapon and per-attachment datums/clearances live in each recipe's
`tools/blender/*/README.md`. Blender fit checks load built attachments through
`attachment_source.py`; cans share `can.py`. `picatinny.py` owns common rail
geometry, and `check_picatinny.py` checks actual rails/clamps against a slotted gauge.

The laser owns one retained beam/dot mesh, no light/decal or per-frame allocation;
boot warms it even without a module. One pooled bullet-mask query clips the rigid
-Z emitter ray without damage/effects. Origin and direction share the first-person/world
FOV mapping (`viewRayToWorld`) and are sampled after firing vibration, without
camera-crosshair convergence. Hip shots leave the muzzle along the same mapped bore
(sampled before firing vibration), so sway, bob, lag and kick move them; they blend onto
the zeroed sight line with the viewmodel's ADS weight. Hip poses rest on that zero.
Hip aim error is therefore sway: `HIP_SWAY` times the stance/movement `steadiness`
(`SPREAD_MODS`, also applied to the cone) that `ViewState` carries to the viewmodel.
The HUD has no screen-centre crosshair; grenades are thrown along the view direction.
L toggles a per-weapon switch across swaps and pause/shop. A new TOR Mini starts on;
a new TLR starts off. Removal/drop/restart/death switch it off. Holstering, drawing
and busy hands hide the beam and block L. If the lens has clipped through world
geometry, the beam stays hidden until clear. The weapon HUD reports the held
module’s output; neither emitter changes AI perception.

`tools/blender/soldiers/` builds seeded parametric soldiers; a Bun GLTFExporter cook
preserves the runtime joint/attribute format. `tools/export-models.ts` validates and
stages them; missing/stale/corrupt products fail rather than triggering Blender or a
fallback. `tools/blender/spent_hull/` authors and validates one native spent hull GLB
for the FX casing pool. `models.getSoldier(name)` returns
`{ name, geometry, slots, weapon, stats, variant }` as one skinned geometry
with slot groups. The soldier cook uses `RIG.createSkeleton()`; runtime consumes that bone order.
AI owns the soldier texture arrays and finish lookup textures. See the
[soldier material contract](tools/blender/soldiers/README.md#inspect-the-intermediate-authoring-payload).

FX atlases (`tools/lib/fx-atlas.ts`) and recorded audio are required: missing
atlases reject FX init, and failures loading a session's required recordings disable its audio graph.
Enemy callout recordings are loaded only when the session enables enemy AI. The same shop
music plays at practice counters and between waves. Gameplay sound (firearms, impacts, foley,
explosions, aircraft, callouts) is recorded;
synthesis is only UI/electronic feedback, healing cues, tinnitus and shop music.
Requests without a matching recording stay silent. Explosions carry optional
`kind: 'grenade' | 'bomb'` (default grenade). Radio owns aircraft lifetime; audio
owns source cleanup. Empty triggers click without a shot, flash or AI hearing
evidence. A successful fire-mode change plays a recorded mechanical detent on the
foley bus, without a shot event. Player firearm reports select explicit
suppressed/unsuppressed banks from the effective firing definition, never a
fixed profile or another weapon's bank.
Donor/calibre decisions live in `src/audio/samples/weapon-reports-provenance.json`.
Callout provenance is `src/audio/samples/callouts/provenance.json`; there
is no runtime TTS or credential access.

Gain staging has one owner per stage: each recording/profile owns its authored
level (weapon reports use only their fixed bank reference), each mixer bus owns its
category trim and compressor, the shared reverb return and energy limiter own
summation headroom and peak safety, and the player's master gain follows the
limiter. Dry output and reverb send use the same trim, player volume, supply-tent
dip and ducking. Only the dry path passes through the optional compressor before its gain. Buses are the
player-facing categories: `weapons` (all firearm reports, dry fire, distant
volleys), `explosions` (grenades, bombs, distant booms, tinnitus), `foley`
(movement, reloads, casings, impacts, near misses), `voice`, `ambience`
(environment events, aircraft), `ui` (feedback, heartbeat, radio/intel cues) and
`music`. New sounds join an existing bus rather than bypassing one. Gunfire and
explosion ducking scale with their own category's volume. `src/audio/settings.ts`
owns the validated, locally persisted percentages and their loudness curve; audio
keeps them across graph start, pause, shop and restart.

## Prewarm

`src/core/prewarm.ts` awaits subsystem `prewarmMaterials(ctx)` before gameplay.
Each hook stages hidden variants and returns their cleanup; prewarm then runs one
`warmGraph()` and cleans up in reverse order, also after failure. Staging never
spawns gameplay entities, advances clock/RNG or draws gameplay geometry. Restore
spawn camera state before hooks and bind the actual target (tone mapping/output
color space affect keys). `compileAsync` alone does not warm CSM, MRT or the post
graph; render warms world/view through the actual graph.

- Warm actual native graph variants with zero draw ranges over two frames at
  visible rAF (120 s deadline; hidden/stalled tabs fail visibly). Every additional
  graph warm costs another pass, so hooks only stage. The warm
  also redraws on-demand shadow maps (e.g. the flashlight), so every staged
  caster, including AI skinned meshes, gets each light's shadow variants.
- Native pipelines compile asynchronously during the warm; the warm awaits them
  all before gameplay. Draws skip pipelines that are not ready, so gameplay frames
  keep Three's synchronous creation.
- One failure-safe cleanup restores visibility, ranges/counts, shadow schedules,
  camera layers/projection, MRT/lighting/context, scene overrides and clear/target state. Failure
  is terminal.
- Weapons await deferred models and reveal hidden parts and a temporary ammo
  visual. Calls before viewmodel readiness reject.
- AI temporary meshes borrow real geometry and cast/receive shadows; cleanup
  disposes only their skeletons.
- Radio stages borrowed bomber/bomb visuals; intel stages a pooled cache.
- Haze stages its private RG context with zero vertices and restores its state.

Diagnostic counters/readback live in `src/dev/render-info.ts`. Opt-in telemetry
times wall-clock gaps between render calls, including while gameplay is suspended.

## Type contracts

Optional patch fields mean omission, not an explicit `undefined`
(`exactOptionalPropertyTypes`). Config, material/bake and weather patches skip
undefined values from untyped callers via `applyDefinedPatch`. Snapshots, telemetry
and defaulted inputs may use `undefined` for unavailable/default. Material authoring
options are closed and use native Three parameter types; physical-only values need
`physical: true`. Keep finite catalogs exhaustive and sparse maps sparse.

## Quality

Aim for rich, physically plausible materials/lighting and convincing motion, not
flat colours or uniform light. Respect albedo/metalness conventions, detail maps,
contact shadows, irregularity and weapon feedback. Smoke tests are correctness
gates, not visual or performance acceptance.

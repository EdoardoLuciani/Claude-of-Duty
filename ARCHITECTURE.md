# Engine contract

Browser FPS on Three.js r188 and WebGPU only. Assets and WASM are local; runtime asset URLs
are relative to the page, so a build works at an origin root or a subdirectory. Gameplay
numbers live in code (`src/*/tuning.ts`, `src/weapons/defs.ts`), not here.

## Subsystems

| id / directory                                     | responsibility                                              |
| -------------------------------------------------- | ----------------------------------------------------------- |
| `models` (core/models.ts + tools/export-models.ts) | GLB export/loading                                          |
| `render`                                           | WebGPU renderer, TSL frame graph, CSM, composite            |
| `materials`                                        | Procedural PBR texture forge, prop atlas, surface materials |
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
| `radio`                                            | Missile strike: approach, flight, impact                    |
| `ui`                                               | HUD, menus, overlays                                        |
| `audio`                                            | Recordings/synthesis, spatialization, occlusion             |

`src/core/`, `src/main.ts`, `src/dev/`, `tools/` and `build/` are shared infrastructure.

- Reach live instances through `ctx.get(id)`; `src/main.ts` registers implementations.
  Subsystem types come from implementations, not handwritten APIs.
- A leading `_` marks a member internal to its subsystem; only the same directory,
  `src/dev/`, `tools/` and `tests/` may use it.
- Systems declare `static id`/`static deps` and implement `init`, `fixedUpdate` (120 Hz),
  `update`, `lateUpdate`, `resize`, `dispose` as needed. Init runs in dependency order;
  teardown is reverse-order and failure-isolated.
- Market uses `ctx.get('weapons')`, never its own `WeaponSystem`.
- Workers (AI attachment, local skylight) restore their own query worlds from snapshots
  and never touch live physics buffers.
- Use `ctx.rng` or a retained fork, never `Math.random()`. Interpolate with `time.alpha`.
  Preallocate hot-path state; dispose owned resources, not borrowed ones.

### Sessions and modes

The Start menu picks a map from `src/core/playable-maps.ts` before the engine boots. Read
mode differences from `SESSION_MODE_POLICY`, never the mode name; map-specific behavior
follows the manifest's markers. Training Grounds loads its own world and registers the
same player, physics, weapons, FX, radio and market systems, without the Survival director
or intel. Each entry is an independent session; Quit to Menu tears down engine, input,
renderer and HUD and releases input locks and fullscreen.

Preferences (`src/core/preferences.ts`) and volumes (`src/audio/settings.ts`) persist in
local storage; only changed values are saved. With no saved preset, boot saves the
`suggestQuality()` result as if the player chose it. Captures ignore preferences and use
`?q=`. `?capture=1` bypasses the menu and handoff (Survival by default;
`&map=training-grounds` for the range).

The Start handoff waits for a rendered frame and an answered pointer-lock request before
unfreezing. The market overlay also suspends gameplay until that answer. A denied lock never
blocks play: the mouse still looks around, and each click on the canvas asks again.

`src/core/bindings.ts` owns bindings and labels; input snapshots actions and consumers own
their state machines. Mouse wheel is a cycle request, not a guaranteed swap.

## Cross-subsystem events

`src/core/events.ts` owns event names and payloads; change a type together with its
producers and consumers. Weapon IDs are `WeaponId | 'ai_rifle'`. Semantics the types don't
capture:

- `bullet:segment` is reached free flight, clipped to collisions and range. Audio,
  suppression and tracers consume it instead of rebuilding rays from `weapon:fire`. Copy
  pooled vectors. `shot:resolved` is telemetry, not a damage path.
- `damage:dealt` is damage **to** a target; exclude player targets from hitmarkers. Targets
  alone apply health damage. Physics emits once per actor and round with scaling applied.
  `from` is the muzzle; `source` is the shooter.
- `damage:taken.amount` is health damage after armour. Healing applies only on `complete`.
  One player-owned heartbeat clock drives low-health audio and HUD.
- Pausing and waiting at Start freeze the wave countdown. The opening countdown does not
  emit `wave:complete`. A wave clear starts an ammo-looting grace period; the shop opens
  halfway through the countdown.
- `ai:bark`: `voice` is the actor's immutable ID; `position` is retained, not scratch. One
  speech slot, no queue; grenade announcements preempt. Pause, shop, death and errors stop
  speech.
- Intel never reuses a consumed site. Interrupting a claim stops its audio and FX. The
  siren is AI hearing evidence; detector pings are not. Intel credits are independent of
  score. Prompts use `ui.setPrompt(p, owner)` / `ui.clearPrompt(owner)`.
- The first `engine:error` is terminal: input and gameplay freeze and the player must
  reload. Only error listeners are individually isolated, so UI keeps the original error.

## Physics and world

`src/physics/surfaces.ts` owns `SurfaceName`; carry it through physics, events, FX and
audio. Explicit collision/ballistic metadata is validated, never guessed; only unlabelled
meshes use `guessSurface`.

`physics.fireBullet()` returns a pooled result valid until the next call. Player and AI
rounds share this resolver with no separate range dropoff curve: quadratic air drag slows
them, and kinetic energy damage (`v^2`) and penetration (`v`) follow that speed. A wall
uses a share of the depth its surface lets the round defeat and costs that share of its
speed, so layers add up like one wall of their total depth. Player rounds are timed: they
resume from the pooled
`continuation` across fixed ticks and publish each actor contact once the round passes it.
AI damage publishes immediately. Include PLAYER in bullet masks and exclude the shooter by
owner, not layer. `emit: false` defers effects; `physics.publishBullet(result)` publishes
that result before the next shot.

Collision `surface` is the impact finish; optional `ballisticSurface` sets penetration.
Only explicit `sheetThickness` allows single-sided penetration; a missing exit stops the
round.

### World source

Checked TypeScript in `tools/worldgen/` is the world source; see its
[README](tools/worldgen/README.md). `bun tools/export-world.ts` builds meshes, collision,
minimap and (Survival) navigation, then validates the content-hashed products. Survival
uses `public/models/world/`, Training Grounds `public/models/world/training/`.
Each map's `level.json` names its hashed products; `public/_headers` serves everything
else under `models/world/` and the hashed `assets/` as immutable.

- `tools/worldgen/` builds the buildings and streets; props are modelled in
  [`tools/blender/world_props/`](tools/blender/world_props/README.md) and share one baked
  atlas, which the `prop` palettes sample through mesh UVs.
- Bundles ship props instanced. `src/world/prop-merge.ts` merges them at load into one mesh
  per material, draw distance and map cell; collision and navigation never see the merge.
- The game trusts first-party navigation and lighting bakes; the offline validator checks
  them.
- Range stations and target faces come from manifest markers via `WorldQueries`; runtime
  code never imports authoring coordinates.

### Baked sky transfer

Each bundle publishes `assets.sky`: diffuse sky and solar-bounce transfer on surface
charts, compressed with a small learned codec trained offline in Bun. The first lighting
update expands it to immutable tiles; clock changes only select knots. The
transfer does not model specular or transmission.
`tools/capture.ts --indirect=<lux>` visualizes incident light.

## AI physical planning

Recast initializes alongside world loading; Training has no AI and skips it.
`src/ai/attachment.ts` is the shared attachment oracle for authoring and runtime. AI owns
one worker that queries a transferred collision snapshot. Unknown results are never
treated as success or unreachable; failures are terminal, with no main-thread fallback.
`AiSystem.requestPath()` either completes or returns an explicit deferral that leaves the
active route intact.

## Render

Public surface: `renderer`, `registerPass({ order, asNode, resize, dispose })`,
`warmGraph()`, `screenSize`, `depthTexture` (positive view-space metres). Post passes take
textures through `asNode`; `asColorNode` must not sample neighbouring pixels. The graph
owns only the render targets it creates.

Graph order: depth/normal/velocity prepass → GTAO and world lighting → temporal resolve →
fog/haze → first-person pass → low-health effects → exposure → glare → AgX → optional dithered LUT.

- First-person depth and history never merge with world depth, history or haze; foreground
  and HUD never enter temporal history. First-person RGB is premultiplied.
- Layer 1 holds lights and fully opaque depth-writing meshes; it is both the prepass set
  and the sun shadow-caster set. Opt out of shadows with `castShadow = false`. Run the
  prepass exactly once per frame at every quality.
- On temporal presets, World Resolution scales the world input lattice, not the drawing
  buffer. Low has no
  temporal resolve.
- Static world shadow casters draw through a raw WebGPU pass
  (`src/render/static-shadows-webgpu.ts`) installed by the boot graph warm; world meshes
  stay static after load. `tests/e2e/world-smoke.ts` checks parity with Three. Materials report caster
  coverage via `shadowCutout()`; surfaces whose mask needs their node graph stay in Three's
  pass.
- Surface materials (`src/materials/shader-tsl.ts`) pass authored numbers and colours as
  uniforms so palettes share pipelines; only feature switches may change shader code.
- Three hashes light IDs and shadow state into shaders. Keep practicals and FX pools
  visible with stable identities and dim with `intensity = 0`. Active point lights must fit the light pool/cluster capacity
  and have positive cutoff ranges. One render-private
  directional light carries the brighter of sun and moon.
- Sky is required. Borrow `sky.keyDirection` for lighting; FX read `sky.keyLight`. The
  clock (`src/sky/tuning.ts`) freezes in Training, captures, on death and while paused.
- World diffuse comes from the baked transfer, not PMREM diffuse. Foreground and skinned
  characters sample worker-traced irradiance probes, falling back to baked air irradiance.
- Lighting is scene-linear in `SCENE_LUX` units (`src/sky/atmosphere.ts`). Practicals are
  authored in candela. In a capture, `window.__MEASURE_LUX__({ position })` measures lux
  after applying a shot.
- The muzzle flash pulse is capped against camera gain for photosensitive safety.
- Indicator LEDs and handheld displays self-dim against camera gain (`autoDimmer` in
  `src/render/pre-gain.ts`); light sources keep their authored luminance.
- HDR targets store radiance pre-multiplied by the previous frame's camera gain; meters
  undo it. Exposure meters world beauty only, with at most one readback pending.
- Weapons owns the TLR beam (`src/weapons/flashlight.ts`), one retained shadowed
  spotlight sampled from the mounted emitter after the final pose. Holstering, busy hands, vaulting and death suppress emission without changing the flashlight switch.
- Unexpected GPU loss is terminal; intentional destruction (teardown) is not a failure. Init and prewarm must not publish readiness after loss. Compatible
  instanced meshes may share shader-builder state, never object buffers.
- Bakes use native top-left UVs and shared `QuadMesh` geometry.

## Gameplay HUD

See [docs/hud.md](docs/hud.md). Native DOM UI is themed by the `--ui-*` tokens in
`index.html`.

## Models

[docs/assets.md](docs/assets.md) maps authoring tools to products and runtime consumers.
Each weapon's recipe lives in `tools/blender/<weapon>/`; `build/models.ts` cooks runtime
GLBs and `tools/build-assets.ts` rebuilds stale ones during dev and build.

### Weapons

- `src/weapons/defs.ts` owns the tuning schema, IDs, slots and fire modes. Key state by
  `WeaponId`; narrow external strings with `isWeaponId`.
- All seven weapons use generated GLBs with adapters in `src/weapons/`, Blender-authored
  wrist and finger controls, and runtime upper-arm IK.
- `weapons.ammo` returns a complete snapshot: `mag` includes the chamber, `inMag` excludes
  it. Reloads commit at `magin` and keep a non-empty old magazine; shotguns load at
  `shellin`.
- `src/weapons/hand-equipment.ts` owns exclusive hand states (weapon, bandage, radio,
  grenade). Only the hand state can authorize a grenade launch. Restart discards held
  equipment without launching it.
- Grenades share one boot asset; AI and weapons tick their own live lists with
  `src/core/grenades.ts`. Restart clears them without detonating.
- Weapons owns the strike charge, the designator laser and the mark; Radio owns the missile
  from launch to impact. The target is fixed at launch, and a mark no clear approach reaches
  is refused without spending the charge.
- Strike dust blocks sight: `src/fx/strike.ts` draws it and `ai.dustBlocks()` hides the player
  from soldiers and soldiers from HUD contacts. Keep `STRIKE_DUST` matched to the visible cloud.
- `weapons.createInspectionModel()` returns a clone for the market preview that borrows
  geometry, materials and maps; `createSupplyInspection()` does the same for ammo, grenades
  and bandages. Model failures affect only that selection; renderer
  failures disable 3D inspection, never purchases.

### Attachments

- `WeaponState.attachments` is the gun's one immutable build
  `{ optic, muzzle, rail, foregrip }`; null keeps the base part.
- `src/weapons/attachment-rules.ts` owns the catalog, compatibility and
  `buildDef(id, config)`; `src/weapons/attachments.ts` owns loading and mounting;
  `src/market/attachments.ts` owns prices only.
- `isAttachmentConfig()` is the one compatibility rule for gameplay, URLs and
  `tools/capture.ts`. Reject unverified fits; never silently change them.
- `WeaponDef.fits` enables each verified fit per slot. Seating follows the
  [Picatinny interface](tools/blender/README.md#common-picatinny-interface).
- With `removableIrons`, any optic swaps `IRON_sights` for optional `IRON_sights_removed`;
  fixed irons must clear the optic. With `removableMuzzleDevice`, any muzzle attachment
  hides `MUZZLE_device`, and only a suppressor shows `MUZZLE_device_removed`. Missing
  required nodes fail loading.
- Market edits one unconfirmed build, opening on the held gun; buying a supply keeps it and
  selecting another item drops it. Confirmation applies `weapons.applyBuild()` and
  charges only after it succeeds; a rejected build never drops the old gun.
- `buildDef` resolves a build from the authored definition, never a previous build, and
  never changes ballistics. Each part's mass sits along the weapon (`mass`, `length`,
  `reach`). Handling and base ballistics are derived from physics: ADS time and swing
  follow `√inertia`, sway follows `inertia^0.25` and hand-spacing leverage, bob
  follows `mass^0.25`, damage scales linearly with kinetic energy deposited across a torso
  using the shared flesh penetration depth, penetration with velocity × sectional density,
  and quadratic drag from air density, bullet `cd`, area and mass; shot pellets are lead
  spheres of the bore diameter. Attachments sit at each model's measured `MOUNT_*` offsets
  plus their `rail-slots.json` groove offsets. On top of mass, optics set how fast the sight
  picture comes up, and devices and grips reshape recoil and hold leverage.
- Recoil has no authored pattern. Each shot's conserved momentum (projectile plus vented
  powder gas at its exit speed) splits between linear shove and pitch torque by the hold's
  control (shaped by ADS, stance brace and airborne looseness); muzzle brakes counter pitch
  using intercepted gas at the brake's lever arm. Support-hand spacing reduces torque and
  speeds rotational return. Attachment effects separate absorption from restabilization on
  both translation and rotation. Rotation drains through a rate-limited viewmodel pool while
  linear travel applies directly (clamped ahead of the view camera's near plane), and both
  axes decay exponentially in closed form without overshoot so rapid fire stacks climb
  consistently across frame rates. The camera stays steady except during magnified scope ADS
  (where the zoomed view rotates with scope recoil so the bore stays inside the aperture),
  and shots follow the bore with fixed mechanical dispersion (no ADS tightening or per-shot
  spread bloom; stance and movement move the barrel through sway and recoil). Side swing is
  random around a right-handed bias, and roll follows it.
- Only muzzle devices change the report, blast shake and FX: base firing shake scales with
  the cube root of leftover powder energy (blast scaling), a suppressor softens it and swaps
  the recorded report and flash, and a brake sharpens it with intercepted gas and vents its
  flash through side ports.
- AI soldiers hear a shot two ways, both fading with spreading plus a fixed loss per metre to
  one heard level. The muzzle blast (Hopkinson-Cranz) carries to the build's `reportRange` and
  gives away roughly where the shooter is; a suppressor attenuates only this, and a brake's side
  blast grows it with intercepted gas. A supersonic round's crack (Whitham N-wave) carries
  `crackRange` from the flown `bullet:segment` path at the Mach angle, so it alerts soldiers
  downrange to a point on the path, never the shooter. It is the weakest evidence: any fresh
  contact outranks it, and a blast, hit or squad report replaces it. Subsonic rounds have no
  crack.
- Read `RAIL_MODULES` and `suppresses()`, never attachment IDs. Stock, suppressor and
  brake are mutually exclusive. A failed asset disables only its own key.
- The bore exit is the fitted device's socket, else the weapon's; keep the base socket as
  `baseMuzzleSocket`. ADS uses the rest-pose optic datum; the reticle follows the live
  mount and is clipped per pixel to the optic's clear window. A scope's overlay is offset
  to where its own mount points; shots follow only the bore.
- Laser and flashlight switches belong to the weapon and persist across swaps, pause and
  shop. Changing the rail module resets them (laser on only for the TOR Mini, flashlight
  off); dropping the gun or restarting clears both, and death turns the laser off.
  Neither emitter affects AI perception. There is no screen-centre crosshair; hip and
  ADS shots leave along the swaying bore.
- Frame-time reticle, ADS, laser and fire consumers allocate nothing.

### Characters, FX and audio

- `tools/blender/soldiers/` builds seeded skinned soldiers; `models.getSoldier(name)` returns
  one geometry with slot groups.
- FX atlases and recorded audio are required. Gameplay sound is recorded; synthesis is only
  for UI, healing, tinnitus and shop music. Requests without a recording stay silent.
  Provenance: [docs/provenance/](docs/provenance/).
- Each gain stage has one owner. New sounds join an existing mixer bus. Player firearm
  reports pick suppressed or unsuppressed banks from the effective definition.

## Prewarm

`src/core/prewarm.ts` awaits each subsystem's `prewarmMaterials(ctx)` before gameplay. Hooks
only stage hidden variants and return a cleanup; prewarm runs one `warmGraph()` and cleans up
in reverse order, also on failure. Staging never spawns gameplay entities, advances the clock
or RNG, or draws gameplay geometry. `compileAsync` alone does not warm CSM, MRT or post;
the warm awaits every native pipeline. Failure is terminal.

## Type contracts

Optional fields mean omission, not `undefined` (`exactOptionalPropertyTypes`); untyped
patches go through `applyDefinedPatch`. Keep finite catalogs exhaustive.

## Quality

Aim for physically plausible materials, lighting and motion. Smoke tests are correctness
gates, not visual or performance acceptance.

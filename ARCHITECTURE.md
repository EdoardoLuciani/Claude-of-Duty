# Engine contract

Browser FPS on Three.js r188 and WebGPU only. Assets and WASM are local; runtime asset URLs
are relative to the page, so a build works at an origin root or a subdirectory. Gameplay
numbers live in code (`src/*/tuning.ts`, `src/weapons/defs.ts`), not here. This file holds the
rules that span subsystems; how one module works is documented beside its code.

## Subsystems

| id / directory             | responsibility                                              |
| -------------------------- | ----------------------------------------------------------- |
| `models` (core/models.ts)  | Cooked world loading                                        |
| `render`                   | WebGPU renderer, TSL frame graph, CSM, composite            |
| `materials`                | Baked surface library, prop atlas, surface materials        |
| `sky`                      | Atmosphere, day/night, environment, volumetric fog          |
| `world` + tools/worldgen   | Level meshes, metadata, props, spawns                       |
| `physics`                  | Collision, controllers, rigid bodies, ragdolls, penetration |
| `player`                   | Movement, camera, health, armour, healing                   |
| `soldiers` (ai/soldier.ts) | Enemy meshes, materials, levels of detail                   |
| `weapons`                  | Definitions, GLB adapters, viewmodel, handling, ballistics  |
| `fx`                       | Particles, impacts, decals, blood, shells                   |
| `ai`                       | Soldiers, navigation, perception, waves                     |
| `game`                     | Survival state, score/rewards, HUD threat cues              |
| `market`                   | Loadout catalog, between-wave shop/economy                  |
| `intel`                    | Cache spawning, interaction and credits                     |
| `range`                    | Practice counter and parkour circuit                        |
| `radio`                    | Missile strike: approach, flight, impact                    |
| `ui`                       | HUD, menus, overlays                                        |
| `audio`                    | Recordings/synthesis, spatialization, occlusion             |

`src/core/`, `src/main.ts`, `src/dev/`, `tools/` and `build/` are shared infrastructure.

- Reach live instances through `ctx.get(id)`; `src/main.ts` registers implementations.
  `ctx.peek(id)` is only for the systems a session may leave out (`OptionalSystemId`).
  Subsystem types come from implementations, not handwritten APIs.
- A leading `_` marks a member internal to its subsystem; only the same directory,
  `src/dev/`, `tools/` and `tests/` may use it.
- `Agent`, `WeaponSystem` and `Viewmodel` keep the state their behaviours share. Each
  behaviour is a component in its own file that owns the rest (`agent.travel`,
  `weapons.trigger`, `viewmodel.sway`). Put new state in the component that decides it, and
  drive components through their public members, in tests too.
- Systems declare `static id`/`static deps` and implement `init`, `fixedUpdate` (120 Hz),
  `update`, `lateUpdate`, `resize`, `dispose` as needed. Init runs in dependency order;
  teardown is reverse-order and failure-isolated.
- Teardown first clears the event bus, so listeners need no unsubscribing. Rendering ends
  last and destroys the GPU device with every texture, buffer and pipeline on it. A `dispose`
  hook releases only what outlives both: workers, WASM memory, audio, DOM elements and
  listeners, other renderers, and module-level references to the session.
- Market uses `ctx.get('weapons')`, never its own `WeaponSystem`.
- The AI attachment worker restores its own query world from a snapshot and never touches live
  physics buffers.
- Use `ctx.rng` or a retained fork, never `Math.random()`. Interpolate with `time.alpha`.
  Preallocate hot-path state. Dispose GPU resources that are replaced or dropped while a
  session runs, never borrowed ones.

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
`&map=training-grounds` for the range). In Survival, `?telemetry=1` records the session
and `?enemies=0` keeps waves from spawning.

Telemetry (`src/dev/telemetry/`) keeps one recording per run. F7 marks a moment with a note and a
screenshot; F8 downloads every run so far without stopping, and so does leaving for the Start menu.
`format.ts` is the contract: event rows derive their types from `src/core/events.ts`, and readers go
through `readTelemetry()`, which rejects other format versions. `tools/telemetry.ts` reports on an
archive or compares several.

A trained network (`src/ai/squad-brain.ts`) gives soldiers every order from the moment they appear:
each picks where to go and how to shoot. They share what they have seen and heard, never the
player's real position, and search the whole map until there is a sign of the player. The network is trained offline in
[tools/squad-lab](tools/squad-lab/README.md), where soldiers think with the same modules
(`src/ai/squad-belief.ts`, `squad-options.ts`, `squad-policy.ts`, `squad-map.ts`) and the numbers in
`src/ai/tuning.ts`; retrain after changing what they describe to the network. The asset build writes
the network and the map's sightlines and routes to `public/models/squads/`; Survival does not start
without them.

The Start handoff and the market overlay keep gameplay suspended until the browser answers the
pointer-lock request (`src/ui/mouse-capture.ts`). A denied lock never blocks play.

`src/core/bindings.ts` owns bindings and labels; input snapshots actions and consumers own
their state machines. Mouse wheel is a cycle request, not a guaranteed swap.

## Cross-subsystem events

`src/core/events.ts` owns event names and payloads; change a type together with its
producers and consumers. Weapon IDs are `WeaponId | 'ai_rifle'`; damage
may instead name an explosive. Semantics the types don't
capture:

- `bullet:segment` is reached free flight, clipped to collisions and range. Audio
  and suppression consume it instead of rebuilding rays from `weapon:fire`. Copy
  pooled vectors. `shot:fired` and `shot:resolved` are telemetry, not a damage path. A `shot` id
  names one round, throw or strike, and follows it to its `explosion` and the damage it does.
- `damage:dealt` is damage **to** a target; exclude player targets from hitmarkers. Targets
  alone apply health damage. Physics emits once per actor and round with scaling applied.
  `from` is the muzzle; `source` is the shooter.
- `damage:taken.amount` is health damage after armour. Healing applies only on `complete`.
  One player-owned heartbeat clock drives low-health audio and the lens effect.
- Pausing and waiting at Start freeze the wave countdown. The opening countdown does not
  emit `wave:complete`; the shop opens once at its start, and the player enters it empty-handed.
  Supplies cannot use up the price of a gun, and leaving unarmed buys the pistol. A wave clear starts an ammo-looting
  grace period; the shop opens halfway through the countdown.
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
audio. Collision/ballistic metadata is validated, never guessed.

Static collision is final once the world has loaded: navigation, cached AI proofs and the
attachment worker's snapshot rely on it and never check for changes.

The game and the sky bake each build a kd-tree with `src/physics/ray-tree.ts`: the game's loads
quickly, and the bake's traces quickly. Editing that file traces the sky again, so code which only
the game needs belongs in `static-world.ts`. Box queries list triangles in ascending order, since
contact ties go to the first, so movement does not depend on the tree. The attachment worker's
snapshot answers capsule queries only.

`physics.fireBullet()` returns a pooled result valid until the next call. Player and AI
rounds share this resolver with no separate range dropoff curve: quadratic air drag slows
them, and kinetic energy damage (`v^2`) and penetration (`v`) follow that speed. A wall
uses a share of the depth its surface lets the round defeat and costs that share of its
speed, so layers add up like one wall of their total depth. Player rounds are timed: they
resume from the pooled `continuation` across fixed ticks and publish each actor contact once
the round passes it.
Include PLAYER in bullet masks and exclude the shooter by owner, not layer. Nothing is
emitted until `physics.publishBullet(result)`, which must run before the next shot and also
publishes AI damage.

Collision `surface` is the impact finish; optional `ballisticSurface` sets penetration.
Only explicit `sheetThickness` allows single-sided penetration; a missing exit stops the
round.

### World source

Checked TypeScript in `tools/worldgen/` is the world source; see its
[README](tools/worldgen/README.md). `bun tools/export-world.ts` builds meshes, collision,
minimap and (Survival) navigation, then validates the content-hashed products. Survival
uses `public/models/world/`, Training Grounds `public/models/world/training/`.
Each map's `level.json` names its hashed products. `public/404.html` makes Cloudflare Pages
answer a missing file with a 404 instead of the start page. Don't serve hashed files as
immutable: a browser could keep a miss from the middle of a deploy.

- `tools/worldgen/` lays out the buildings and streets from modules modelled in
  [`world_architecture/`](tools/blender/world_architecture/README.md). Props come from
  [`world_props/`](tools/blender/world_props/README.md) and share one baked atlas, which the
  `prop` palettes sample through mesh UVs.
- Visual meshes are packed (byte normals and colors, no UVs on world-projected finishes) and
  large ones split into cells for culling. Collision keeps its own full-precision geometry.
- Bundles ship props instanced and `src/world/prop-merge.ts` merges them at load; collision and
  navigation never see the merge.
- The game trusts first-party navigation and lighting bakes; the offline validator checks
  them.
- Range stations and target faces come from manifest markers via `WorldQueries`; runtime
  code never imports authoring coordinates.

### Baked sky transfer

Each bundle publishes `assets.sky`: one volume of irradiance probes on a one-metre lattice,
path traced in Bun against the collision mesh. Each probe holds the light on six axis faces as a
linear response to sectors of the sky and to the sun through the day, so the runtime relights it
with a small compute pass when either changes. It does not model specular or transmission.

- Only probes in free space that something visible from the map's playable bounds would
  read are stored. Open air higher up reads the nearest probes below it.
- A probe face with a wall within a metre behind it gathers its light just in front of that wall,
  which is what mostly reads it. Gaps much narrower than the lattice still blur.
- Probes also store how far they see along each axis. A receiver ignores the probes behind a
  wall, at any strip width, so geometry needs no lightmap charts and no alignment. Light can
  still leak at the edge of a room from a probe diagonally outside it.
- `probeLookup` in `tools/worldgen/transfer-trace.ts` and `volumeLight` in
  `src/render/sky-transfer.ts` weigh probes alike: change them together.

`tools/capture.ts --indirect=<lux>` visualizes incident light.

## AI physical planning

Recast initializes alongside world loading; Training has no AI and skips it.
`src/ai/attachment.ts` is the shared attachment oracle for authoring and runtime. AI owns
one worker that queries a transferred collision snapshot. Unknown results are never
treated as success or unreachable; failures are terminal, with no main-thread fallback.
`AiSystem.requestPath()` either completes or returns an explicit deferral that leaves the
active route intact.

## Render

Public surface: `renderer`, `registerPass({ asColorNode })`,
`warmGraph()`, `blur`, `screenSize`, `depthTexture` (positive view-space metres). There is
one post pass; it reads the exposed image through the glare's `LensImage`, sharp or out of
focus at any position, and adds no render target. The graph owns only the targets it creates.
`ui` writes `blur` for open menus and nearby blasts; never put a CSS filter over the canvas.

Graph order: depth/normal/velocity prepass → GTAO and world lighting → temporal resolve →
fog/haze → first-person pass → exposure → glare → low-health lens effect → AgX → optional dithered LUT.

- First-person depth and history never merge with world depth, history or haze; foreground
  and HUD never enter temporal history. First-person RGB is premultiplied.
- Building a shader rebuilds every `rtt()` pass whose node it contains. Give each pass's node to
  one reader; the others sample `texture(pass.value)` and must run after it.
- Layer 1 holds fully opaque depth-writing meshes; it is both the prepass set
  and the sun shadow-caster set. Opt out of shadows with `castShadow = false`. Run the
  prepass exactly once per frame at every quality.
- On temporal presets, World Resolution scales the world input lattice, not the drawing
  buffer. Low has no temporal resolve.
- The temporal resolve runs `src/render/jetsr.wgsl`, a verbatim copy from the
  [jetsr](https://github.com/EdoardoLuciani/jetsr) repository; change the algorithm there. It sees no
  camera matrices, so everything visible, sky included, must write its motion in the prepass.
- World meshes stay static after load: their shadows draw through a raw WebGPU pass
  (`src/render/static-shadows-webgpu.ts`), which `tests/e2e/world-smoke.ts` compares with
  Three's. Materials report caster coverage via `shadowCutout()`; surfaces whose mask needs
  their node graph stay in Three's pass.
- World materials skip Three's per-draw refresh. Any node they reach, lighting and shadows
  included, must keep its changing uniforms in `renderGroup` and never swap its texture.
- Opaque world meshes also skip Three's per-object work (`src/render/world-drawing-pipeline.ts`):
  Three prepares each draw once per pass, then the prepared draw is replayed. Their material
  properties must not change either; emissive and transparent ones stay with Three.
  `tests/e2e/world-smoke.ts` compares the result with Three's own drawing.
- Surface materials (`src/materials/shader-tsl.ts`) pass authored numbers and colours as
  uniforms so palettes share pipelines; only feature switches may change shader code.
- A surface is two maps from [`world_surfaces/`](tools/blender/world_surfaces/README.md):
  albedo with height, and normal, roughness and occlusion or metalness. A finish may name an
  `under` surface that shows where world-position noise, height, wear and grime break the top coat. Detail and macro
  noise share one array texture; Ultra has no spare texture slots for another map.
- Three hashes light IDs and shadow state into shaders. Keep practicals and FX pools
  visible with stable identities and dim with `intensity = 0`. Active point lights must fit
  the light pool/cluster capacity and have positive cutoff ranges. One render-private
  directional light carries the brighter of sun and moon.
- Sky is required. Borrow `sky.keyDirection` for lighting; FX read `sky.keyLight`. The
  clock (`src/sky/tuning.ts`) runs at separate day and night rates and freezes in Training,
  captures, on death and while paused.
- Street lamps are downward spotlights with no shadow maps. `src/render/lamp-shadows.ts`
  traces how far each lamp reaches across the lower hemisphere at load and attaches a
  storage-backed `light.shadow.shadowNode`; interior point lights stay clustered and ignore
  walls and floors, but stop at their room's ceiling (`src/render/room-lights.ts`).
- World diffuse comes from the baked transfer, not PMREM diffuse. World, characters and weapon
  read the same probe volume; the weapon reads it at the eye, as it can poke through walls.
- Lighting is scene-linear in `SCENE_LUX` units (`src/sky/atmosphere.ts`). Practicals are
  authored in candela. In a capture, `window.__MEASURE_LUX__({ position })` measures lux
  after applying a shot.
- The muzzle flash pulse is capped against camera gain for photosensitive safety.
- Indicator LEDs and handheld displays self-dim against camera gain (`autoDimmer` in
  `src/render/pre-gain.ts`); light sources keep their authored luminance.
- HDR targets store radiance pre-multiplied by the previous frame's camera gain; meters
  undo it. Exposure meters world beauty only, with at most one readback pending.
- Weapons owns the flashlight beam (`src/weapons/flashlight.ts`), one retained spotlight.
- Unexpected GPU loss is terminal; intentional destruction (teardown) is not a failure. Init
  and prewarm must not publish readiness after loss.
- Compatible instanced meshes may share shader-builder state, never object buffers.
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
- `WeaponState.mag` excludes the chambered round. Reloads commit at `magin` and keep a
  non-empty old magazine; shotguns load at `shellin`.
- `src/weapons/hand-equipment.ts` owns exclusive hand states (weapon, bandage, radio,
  grenade). Only the hand state can authorize a grenade launch. Restart discards held
  equipment without launching it.
- The gun stays in hand while a heal lowers it and is back in hand before it is raised: hand state
  and shots never wait for the bandaging animation. A finished bandage stays on the left arm until
  the next heal or restart.
- Grenades share one boot asset; AI and weapons tick their own live lists with
  `src/core/grenades.ts`. Restart clears them without detonating.
- Weapons owns the strike charge, the designator laser and the mark; Radio owns the missile
  from launch to impact. The target is fixed at launch, and a mark no clear approach reaches
  is refused without spending the charge.
- Strike dust blocks sight: `src/core/strike-dust.ts` defines the cloud, `src/fx/strike.ts` draws
  it, and `ai.dustBlocks()` hides the player from soldiers and soldiers from HUD contacts.
- `weapons.createInspectionModel()` returns a clone for the market preview that borrows
  geometry, materials and maps; `createSupplyInspection()` does the same for ammo, grenades
  and bandages. A failed model or renderer never blocks a purchase.

### Attachments

- `WeaponState.attachments` is the gun's one immutable build
  `{ optic, muzzle, rail, foregrip }`; null keeps the base part.
- `src/weapons/attachment-rules.ts` owns the catalog, compatibility and
  `buildDef(id, config)`; `src/weapons/attachments.ts` owns loading and mounting;
  `src/market/attachments.ts` owns prices only.
- `isAttachmentConfig()` is the one compatibility rule for gameplay and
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
  never changes ballistics. It derives handling, recoil, damage, penetration, drag and
  hearing ranges from mass, hold and cartridge; the model is documented there and at
  `RECOIL` in `defs.ts`. The bore height, hands and `MOUNT_*` offsets come from each gun's
  manifest, measured on the exported model; only the pistol's bore height is authored.
  Attachments sit at those mounts plus their `rail-slots.json` groove offsets.
- Recoil has no authored pattern and stays on the weapon rig; the view rotates with it only in
  magnified scope ADS, so the bore stays inside the aperture. Shots follow the bore with fixed
  mechanical dispersion: stance and movement move the barrel, never widen the cone.
- Only muzzle devices change the report, blast shake and flash.
- AI soldiers hear a shot two ways. The muzzle blast carries to the build's `reportRange` and
  gives away roughly where the shooter is; only muzzle devices change it. A supersonic round's
  crack carries `crackRange` from the flown `bullet:segment` path and points at the path,
  never the shooter. It is the weakest evidence: any fresh contact outranks it, and a blast or
  hit replaces it.
- Read `RAIL_MODULES` and `suppresses()`, never attachment IDs. Stock, suppressor and
  brake are mutually exclusive. A failed asset disables only its own key.
- The bore exit is the fitted device's socket, else the weapon's; keep the base socket as
  `baseMuzzleSocket`. ADS uses the rest-pose optic datum; the reticle follows the live
  mount and is clipped per pixel to the optic's clear window. A scope's overlay is offset
  to where its own mount points; shots follow only the bore.
- Laser and flashlight switches belong to the weapon and persist across swaps, pause and
  shop. Neither emitter affects AI perception. There is no screen-centre crosshair.
- Frame-time reticle, ADS, laser and fire consumers allocate nothing.

### Characters, FX and audio

- `tools/blender/soldiers/` authors one GLB per enemy variant. `soldiers` owns its geometry,
  material and textures; agents borrow them and own a skeleton. Each soldier is one draw with
  one material. `ai` swaps the mesh's level of detail by the actor's height on screen, for
  the shadow passes too. Joints match `RIG` by name, and empties mark the rifle's sockets.
- Soldiers are animated in code, from the ground up. `ai/footwork.ts` plants each boot in the
  world and steps it from the ground travel it measures, so a boot never slides and the strides
  follow any direction or speed. `ai/locomotion.ts` gives the body momentum to match: soldiers
  take time to set off, turn and stop, and slow toward their destination. `ai/animator.ts` then solves the pelvis, torso, rifle and arms,
  in the body's space; `ai/poses.ts` holds the stances, carries and whole-body moves. Shots leave
  from the animated muzzle, but the AI plans fire lanes from `muzzlePlanned`, where the muzzle
  will be once the rifle is up. A thrown grenade leaves the hand partway through the throw.
- FX atlases and recorded audio are required. Gameplay sound is recorded; synthesis is only
  for UI and tinnitus. Shop music is offline-synthesized and baked into
  `public/audio/market-music.opus` (`tools/export-market-music.ts`). Requests without a
  recording stay silent. Provenance: [docs/provenance/](docs/provenance/).
- Each gain stage has one owner. New sounds join an existing mixer bus. Enemies firing at once
  share one rifle's loudness and give way to a suppressed player gun and to hits on the
  player. Player firearm reports pick suppressed or unsuppressed banks from the
  effective definition.

## Prewarm

`src/core/prewarm.ts` awaits each subsystem's `prewarmMaterials(ctx)` before gameplay. Hooks
only stage hidden variants and return a cleanup; prewarm runs one `warmGraph()` and cleans up
in reverse order, also on failure. Staging never spawns gameplay entities, advances the clock
or RNG, or draws gameplay geometry. Failure is terminal. Three compiles no pipeline in the first
gameplay frames.

## Type contracts

Optional fields mean omission, not `undefined` (`exactOptionalPropertyTypes`); untyped
patches go through `applyDefinedPatch`. Keep finite catalogs exhaustive.

## Quality

Aim for physically plausible materials, lighting and motion. Smoke tests are correctness
gates, not visual or performance acceptance.

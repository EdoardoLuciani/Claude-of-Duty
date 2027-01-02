# Claude of Duty

**The streets are quiet. They won't stay that way.**

**[▶ Play free in your browser](https://claudeofduty.dev/)**: no download, no account.

![Enemy soldiers firing from doorways in a narrow alley, seen over an MCX with an ACOG and suppressor](docs/screenshots/firefight-2k.webp)

A tactical first-person survival shooter that runs entirely in your browser. Scout a
sun-baked market district, dig in, and hold out against enemies that grow in number with every wave.
The sun sets while you fight. Survive into the night and the streets go dark, apart from
streetlights, muzzle flashes and whatever you light yourself.

| Night falls, grenades don't care                                                                                                            | Clear rooms by the beam of your weapon light                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| ![A rooftop view of a grenade fireball lighting up the market at night, over an MPX with a red dot](docs/screenshots/night-grenade-2k.webp) | ![An M4 with a holographic sight and weapon light throwing a beam across a dark doorway at night](docs/screenshots/weapon-light-2k.webp) |

## What's in the box

- **Enemies that learned to fight.** No scripted tactics: a small neural network, trained over
  millions of simulated fights, picks where each soldier goes and how it shoots. They share what
  they see and hear, come at you from different angles, and call out reloads and grenades.
- **Gunplay with weight.** Rounds have travel time and punch through thin cover. Recoil, sway
  and aim speed change with every part you fit. Spent cases fly, impacts kick up dust and
  sparks, and bodies fall as ragdolls.
- **Seven weapons, endless builds.** Earn credits from kills and intel caches and spend them
  between waves. Pick from the P320, M-590 shotgun, M4A1, MCX VIRTUS, SIG MPX, EVOLYS-7.62
  LMG and AX-338 sniper. Then add optics, suppressors, brakes, foregrips, lasers and weapon
  lights, and inspect every build in 3D before you pay.
- **Call in the big one.** Pick up the field radio, put its laser on a target and a Hellfire
  missile lands on the mark. Then hope you're not standing too close.
- **Move like a soldier.** Sprint, slide, vault, climb ladders, lean around corners and go
  prone. Bandage wounds mid-fight and buy armour plates between waves.
- **Light that behaves.** A physically based sky, volumetric fog and a clock that runs from
  late afternoon into night. Recorded weapon audio echoes off the walls and is muffled by them.

## Two ways to play

**Survival.** You start empty-handed in the shop, with enough credits for a gun and a few
supplies. Waves get bigger, the clock keeps running, and death ends the run. How long
can you hold?

**Training Grounds.** A firing range with unlimited credits. Try any build on marked lanes,
run the parkour circuit, practise throws in the grenade bay, and call strikes on the range.
Choose day, dusk or full night before you start.

## Get in

Open **[claudeofduty.dev](https://claudeofduty.dev/)** in an up-to-date desktop browser with
**WebGPU** support.
Pick a mode, click **Start** and the game captures your mouse. Graphics, controls and
volume live in **Settings**, and on your first visit the game suggests a preset for your GPU.
If you need more frame rate, lower **World Resolution** in the pause menu.

| Controls                  | Action                                  |
| ------------------------- | --------------------------------------- |
| WASD, mouse               | Move and look                           |
| Space, Shift, Ctrl or C   | Jump/vault, sprint, crouch/slide        |
| Z, Q / E                  | Go prone, lean                          |
| Left / right mouse button | Fire / hold to aim                      |
| R, 1 / 2                  | Reload, switch weapons                  |
| Hold T, hold H            | Collect ammo or intel, bandage          |
| G, X                      | Grenade, field radio                    |
| Radio out: left / right   | Send request, then launch / cancel      |
| F, L                      | Toggle mounted flashlight, toggle laser |
| Esc                       | Pause or close the market               |

The full reference is under **Esc → Controls**.

## Built from scratch for the web

Everything runs locally in the browser on Three.js and WebGPU, with no game engine and no
plugins. The city, the weapons and the soldiers are generated or modelled in this
repository and baked offline with Blender. Read [ARCHITECTURE.md](ARCHITECTURE.md) for how
the engine fits together.

### Run it yourself

Install the Bun version in [`package.json`](package.json), **Blender 5.3.1** and
[**gltfpack 1.3 with BasisU support**](build/README.md). The first build generates assets
and can take several minutes.

```sh
bun ci
bun run dev    # http://127.0.0.1:5173/
bun run verify # contributor checks; Blender runs only for changed world recipes
bun test --parallel # tests only
bun test ai-fire -t 'clear shot' # one test
bun run test:e2e # plays the game on your GPU and compares screenshots; --update accepts changes
bun tools/capture.ts --shot=hero --out=/tmp/hero.png # one staged screenshot
bun tools/telemetry.ts ~/Downloads/cod-telemetry-*.tgz # report on recorded runs (?telemetry=1)
bun tools/profile.ts # combat frame times on your GPU; report in /tmp/combat-profile.json
```

Run only one asset-producing command at a time per worktree. The dev server generates assets
only at startup, so it can stay open while you work. For a static build, run `bun run build`
and serve `dist/` over HTTP locally or HTTPS online.

`main` deploys to [claudeofduty.dev](https://claudeofduty.dev/), `develop` to
[dev.claudeofduty.dev](https://dev.claudeofduty.dev/), and each same-repository PR gets a
preview link.

[Contributor guide](AGENTS.md) · [Engine architecture](ARCHITECTURE.md) ·
[Asset and map editing](docs/assets.md)

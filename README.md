# Claude of Duty

![Claude of Duty start menu over a painted night view of the market street](docs/screenshots/start-menu.webp)

<p align="center"><b>The streets are quiet. They won't stay that way.</b></p>

<p align="center"><a href="https://claudeofduty.dev/"><b>▶ Play free in your browser</b></a> · no download, no account</p>

Claude of Duty is a tactical first-person survival shooter that runs entirely in your browser.
Scout a sun-baked market district, dig in, and hold out against enemy squads that grow larger
with each wave. The sun sets as you fight. Survive into the night and the streets go dark
except for streetlights and your weapon light.

![First-person view down a sunlit market street as an enemy soldier takes cover behind sandbags](docs/screenshots/firefight.webp)

## Why you'll keep playing

- **Enemies that fight as a team.** Squads share contact reports, peek from cover, call out
  reloads and grenades, and send a flanker around you while the rest keep you pinned.
- **Gunplay with weight.** Rounds have travel time and punch through thin cover. Recoil, sway
  and aim speed change with every part you fit. Spent cases fly, impacts kick up dust and
  sparks, and bodies fall as ragdolls.
- **Build your loadout between waves.** Earn credits from kills and intel caches, then spend
  them in the Supply Market. Pick from seven weapons, from the P320 sidearm and M-590 shotgun
  to the EVOLYS-7.62 light machine gun and the AX-338 sniper rifle. Fit optics, suppressors,
  muzzle brakes, foregrips and light/laser modules, and preview every build in 3D with stats
  side by side before you pay.
- **Call in the big one.** Pick up the field radio and order a carpet-bombing run on the
  street ahead. Then hope you're not standing under it.
- **Move like a soldier.** Sprint, slide, vault, climb ladders, lean around corners and go
  prone. Bandage wounds mid-fight and buy armour plates between waves.
- **A living battlefield.** A physically based sky, volumetric light and fog, and a clock
  that runs from late afternoon into night. Recorded weapon audio echoes off the walls and is muffled by them.

| Last light                                                                                      | After dark                                                                                            |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| ![The market street at sunset with long shadows and warm light](docs/screenshots/sunset.webp)   | ![The market street at night lit by sodium streetlights](docs/screenshots/night.webp)                 |
| **Danger close**                                                                                | **Every shot leaves a mark**                                                                          |
| ![Dust and smoke rising over the market after a bombing run](docs/screenshots/bombing-run.webp) | ![Fresh bullet holes and dust on a plaster wall beside a market stall](docs/screenshots/impacts.webp) |

## Two ways to play

**Survival.** You start with a rifle, a sidearm and no credits. Waves get bigger, the clock
keeps running, and death ends the run. How long can you hold?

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
| G, X, Enter               | Grenade, field radio, call strike       |
| F, L                      | Toggle mounted flashlight, toggle laser |
| Esc                       | Pause or close the market               |

The full reference is under **Esc → Controls**.

## Built from scratch for the web

Everything runs locally in the browser on Three.js and WebGPU, with no game engine and no
plugins. The city, the weapons and the soldiers are generated or modelled in this
repository and baked offline with Blender. Read [ARCHITECTURE.md](ARCHITECTURE.md) for how
the engine fits together.

### Run it yourself

Install the Bun version in [`package.json`](package.json), **Blender 5.3.0** and
[**gltfpack 1.3 with BasisU support**](build/README.md). The first build generates assets
and can take several minutes.

```sh
bun ci
bun run dev    # http://127.0.0.1:5173/
bun run verify # contributor checks; no Blender bake required
```

Run only one asset-producing command at a time per worktree. The dev server generates assets
only at startup, so it can stay open while you work. For a static build, run `bun run build`
and serve `dist/` over HTTP locally or HTTPS online.

`main` deploys to [claudeofduty.dev](https://claudeofduty.dev/), `develop` to
[dev.claudeofduty.dev](https://dev.claudeofduty.dev/), and each same-repository PR gets a
preview link.

[Contributor guide](AGENTS.md) · [Engine architecture](ARCHITECTURE.md) ·
[Asset and map editing](docs/assets.md)

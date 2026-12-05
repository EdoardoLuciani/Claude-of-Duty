# Claude of Duty

**[Play Claude of Duty in your browser](https://claudeofduty.dev/)**

**The streets are quiet. They won't stay that way.**

Claude of Duty is a first-person survival shooter. Scout the market district before the first
wave, then hold out as enemy waves grow larger. Spend the credits you earn between waves on
supplies, new weapons, and attachments. Each weapon can carry either the TOR Mini laser
or the TLR RM 1 flashlight/laser combo. Each combo remembers its flashlight switch;
putting the weapon away hides the beam without changing the switch. Or choose
**Training Grounds** to try a build for free.

Every player weapon except the P320 Full-Size can fit the M4-72 Brake. It reduces upward kick at
the cost of slower aiming and keeps the normal shot sound. Preview the fitted model and compare
handling in the market before confirming. Long guns can also fit the DD Vertical or AFG-2.
Both reduce recoil at the cost of slower aiming; the AFG-2 has a smaller effect on both.
Choose **None** to remove either grip without
changing the optic, muzzle device, or light/laser module.

![First-person view of the player firing a rifle down a sunlit market street](docs/screenshots/market-firefight.webp)

| The streets after dark                                                                                    | Build your loadout                                                                                              |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| ![The market district at night, with warm streetlights and dark alleys](docs/screenshots/after-dark.webp) | ![A rifle with an optic, suppressor, and laser shown in the market's 3D preview](docs/screenshots/loadout.webp) |

## How to play

Use an up-to-date desktop browser and device with **WebGPU** support. No installation is needed.
Choose **Survival** or **Training Grounds** from the Start menu. Once the level loads, click
**Start** to capture your mouse. If capture is denied, click **Retry Start**. The **Start** and
**Resume** buttons also request fullscreen with keyboard lock where supported; fullscreen is not
required to play.

In the Training briefing, choose **Day** or **Night** to preview the range before starting. The selected time stays fixed. At night the firing line and ladder have work lights; the distant targets are unlit.

At the Training Grounds firing line, press **T** to open the Supply Market at the
issue counter. Unlimited training credits buy builds, supplies and strike charges at normal market
prices; you can also clear all impact marks. The marked firing lanes run straight ahead from the
pavilion. In the yard on the left, vault the start hurdle to begin a parkour circuit; an on-screen
prompt shows each next move, and vaulting the hurdle again restarts it. The grenade bay is on the
right: hold and release the left button for a long throw or the right for a short one. With the
field radio equipped, press **Enter** to request the selected strike. Grenades and bombing runs can
wound or kill you here just as in Survival; after a lethal hit, choose **New Game** to return to the
firing line.

Use **Esc → Return to Start Menu** to choose another session without reloading. Look sensitivity,
field of view, invert Y, and firing shake carry over; range builds and charges never carry over to
Survival.

| Controls                  | Action                                  |
| ------------------------- | --------------------------------------- |
| WASD, mouse               | Move and look                           |
| Space, Shift, Ctrl or C   | Jump/vault, sprint, crouch/slide        |
| Z, Q / E                  | Go prone, lean                          |
| Left / right mouse button | Fire / hold to aim                      |
| R, 1 / 2                  | Reload, switch weapons                  |
| Hold T, hold H            | Collect ammo or intel, bandage          |
| G, X                      | Equip grenade, equip field radio        |
| F, L                      | Toggle mounted flashlight, toggle laser |
| Esc                       | Pause or close the market               |

Open **Esc → Controls** for the full reference. If you die, choose **New Game** to try again.

The ammo HUD shows approximate fill for
loaded and spare ammo. Reloading selects the fullest spare magazine or belt even if it holds less
than the one in use, and keeps the old one if it still has rounds. The tube-fed shotgun loads
shells individually from spare bundles. A field ammo box gives the equipped weapon one full spare
and replaces its emptiest spare if no slots are free. The pickup prompt tells you when it will
replace a spare. The market refills all owned weapons' spare stock to capacity.

## Run locally

Install the Bun version in [`package.json`](package.json), **Blender 5.3.0** and
[**gltfpack 1.3 with BasisU support**](build/README.md). The first build generates assets
and can take several minutes.

```sh
bun ci
bun run dev    # http://127.0.0.1:5173/
bun run verify # contributor checks; no Blender bake required
```

Run only one asset-producing command at a time per worktree. Let builds, tests, and manual
exports finish before starting another. The dev server only generates assets at startup;
once it is serving, it can stay open. Use separate worktrees for concurrent builds.

For a static build, run `bun run build` and serve `dist/` over HTTP locally or HTTPS online.
The **Build playable artifact** workflow deploys `main` to Cloudflare Pages, keeps the latest
`develop` at [dev.claudeofduty.dev](https://dev.claudeofduty.dev/), and gives each
same-repository PR a preview deployment, linked from the PR. Run manually, it builds a
downloadable copy without publishing.

Production records two first-party analytics events: `landing_viewed` when the map chooser
first opens in a browser tab session, and `game_started` each time the player takes control of a
new run, including restarts. Local, preview and capture runs do not report. The request carries
only the event name and sends no cookies. Analytics failures don’t interrupt play.

Enable [Workers Analytics Engine](https://dash.cloudflare.com/?to=/:account/workers/analytics-engine)
for the hosting account before deploying to production. Preview builds do not bind the dataset.
Query the `game_analytics` dataset for landing and run totals (not unique players):

```sql
SELECT blob1 AS event, sum(_sample_interval) AS events
FROM game_analytics
WHERE timestamp >= NOW() - INTERVAL '1' DAY
GROUP BY blob1
```

[Contributor guide](AGENTS.md) · [Engine architecture](ARCHITECTURE.md) ·
[Asset and map editing](docs/assets.md)

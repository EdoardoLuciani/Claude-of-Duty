# Gameplay HUD

PixiJS draws the gameplay HUD on WebGPU: ammo, vitals, minimap, compass, hitmarkers,
inventory, FPS, score, killfeed, prompts and banners. Native HTML owns startup and error
controls, menus, the Supply Market and game-over. The market's 3D preview uses its own
Three WebGPU renderer.

- Three owns the shared GPUDevice. Pixi owns one passive canvas and its resources: no
  WebGL, no extra device, no render ticker.
- Gameplay snapshots and events are authoritative; HUD models own only derived animation
  and pools. Unchanged content does not redraw.
- Bitmap text comes from two resident glyph atlases, so changing labels never uploads a
  text texture.
- The minimap is the map's baked PNG with labels and live markers drawn over it.
- The held radio's LCD is its only interface; the HUD has no radio panel.
- HUD init failure goes to the native reload dialog with the original error; the game
  never runs without a HUD. Teardown never destroys Three's device.

Checks: `smoke-pixi-ui.ts` and `smoke-hud-redraw.ts` in `bun run test`;
`bun tests/e2e/world-smoke.ts` checks that text changes don't upload textures.

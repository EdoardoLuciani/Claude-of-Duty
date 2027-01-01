#!/usr/bin/env bun
/** Plays a real-time Survival session the way a player does: every action is a browser click,
 * key or mouse move. Only the enemy is placed by hand, so the fight does not wait for a wave, and
 * the player is kept alive until it drops. */
import assert from 'node:assert/strict';

import { DEFAULT_PLAYABLE_MAP } from '../../src/core/playable-maps.ts';
import {
  collectBrowserErrors,
  ensureDevServer,
  launchChromium,
  stopDevServer,
} from '../../tools/lib/browser-harness.ts';
import { captureFrame, waitForGame } from '../../tools/lib/native-render.ts';

const OUT = 'shots/e2e';
const { port, server } = await ensureDevServer();
const browser = await launchChromium();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(20000);
  const errors: string[] = [];
  collectBrowserErrors(page, errors);
  const save = async (name: string): Promise<void> => {
    await Bun.write(`${OUT}/${name}.png`, await captureFrame(page));
  };
  const mag = (): Promise<number> =>
    page.evaluate((): number => window.__ENGINE__!.ctx.get('weapons').state.mag);

  // Start menu, loading and the briefing.
  await page.route('**/api/analytics*', (route): Promise<void> => route.fulfill({ status: 204 }));
  await page.goto(`http://127.0.0.1:${port}/?enemies=0`);
  await page.locator('.start-mode').first().click();
  await waitForGame(page);
  // The loading bar fills by this estimate, so it must follow the real download.
  const downloadedMB = await page.evaluate((): number =>
    performance
      .getEntriesByType('resource')
      .reduce(
        (sum, entry): number =>
          sum + (entry instanceof PerformanceResourceTiming ? entry.encodedBodySize / 1e6 : 0),
        0
      )
  );
  const { downloadMB } = DEFAULT_PLAYABLE_MAP;
  assert(
    Math.abs(downloadedMB / downloadMB - 1) < 0.15,
    `Survival downloads ${downloadedMB.toFixed()} MB; update its downloadMB (${downloadMB})`
  );
  await page.locator('#run-start .start-button').click();

  // The shop before the first wave: buy supplies and leave without a gun, which buys the pistol.
  const starting = await page.evaluate((): number => window.__ENGINE__!.ctx.get('market').credits);
  await page.getByRole('button', { name: /^Purchase Armour/ }).click();
  await page.getByRole('button', { name: /^Purchase Bandage/ }).click();
  await page.waitForFunction(
    (before): boolean => window.__ENGINE__!.ctx.get('market').credits < before,
    starting
  );
  await save('shop');
  await page.locator('.ow-market .ow-market-skip').click();
  await page.waitForFunction((): boolean => {
    const ui = window.__ENGINE__!.ctx.get('ui');
    return !document.querySelector('dialog[open]') && !!ui.pixiHud?.draws && ui.hudVisible > 0.95;
  });

  // Walk forward.
  const [x, , z] = await page.evaluate((): number[] =>
    window.__ENGINE__!.ctx.get('player').movement.position.toArray()
  );
  await page.keyboard.down('KeyW');
  await page.waitForFunction(
    ([fromX, fromZ]): boolean => {
      const { position } = window.__ENGINE__!.ctx.get('player').movement;
      return Math.hypot(position.x - fromX, position.z - fromZ) > 1.5;
    },
    [x, z]
  );
  await page.keyboard.up('KeyW');
  await save('walk');

  // Put one enemy in the open ahead, then turn, aim and shoot until it drops.
  const loaded = await mag();
  await page.evaluate((): void => {
    const { ctx } = window.__ENGINE__!;
    const ai = ctx.get('ai'),
      player = ctx.get('player'),
      physics = ctx.get('physics');
    const { position, yaw } = player.movement;
    const spot = position.clone(),
      chest = position.clone();
    for (let distance = 9; distance >= 5; distance--)
      for (const turn of [0, 0.15, -0.15, 0.3, -0.3]) {
        const at = yaw + turn;
        const sx = position.x - Math.sin(at) * distance,
          sz = position.z - Math.cos(at) * distance;
        if (!ai.grid.sampleGround(sx, sz, position.y, spot)) continue;
        chest.copy(spot).y += 1.25;
        if (!physics.lineOfSight(player.eyePosition, chest)) continue;
        ai.spawn('vanguard', spot, at + Math.PI);
        return;
      }
    throw Error('no open ground ahead of the player');
  });
  const mouse = { x: 640, y: 360 };
  await page.mouse.move(mouse.x, mouse.y);
  await page.mouse.down({ button: 'right' });
  await page.waitForFunction(
    (): boolean => window.__ENGINE__!.ctx.get('player').movement.adsAmount > 0.95
  );
  /** Mouse pixels from the barrel's line to the enemy's torso, or null once it is dead. */
  const offset = (): Promise<{ x: number; y: number } | null> =>
    page.evaluate((): { x: number; y: number } | null => {
      const { ctx, camera } = window.__ENGINE__!;
      const player = ctx.get('player'),
        enemy = ctx.get('ai').agents[0];
      if (player.dead) throw Error('the player died');
      if (!enemy.alive) return null;
      // At this range soldiers often win against a pistol; who wins is not what this checks.
      player.health.value = 100;
      // The live hitbox: a leaning or peeking body is not above its feet.
      const torso = enemy.colliders.find((c): boolean => c.part === 'torso')!;
      const to = camera.position
        .clone()
        .set(torso.ax + torso.bx, torso.ay + torso.by, torso.az + torso.bz)
        .multiplyScalar(0.5)
        .sub(camera.position);
      // Shots follow the bore, which recoil lifts off the view until the sights settle.
      const bore = ctx.get('weapons').viewmodel.aimDir(to.clone());
      const yaw = Math.atan2(-to.x, -to.z) - Math.atan2(-bore.x, -bore.z);
      const pitch =
        Math.atan2(to.y, Math.hypot(to.x, to.z)) - Math.atan2(bore.y, Math.hypot(bore.x, bore.z));
      const perPixel = ctx.config.sensitivity * (player.rig.adsFovScale ?? ctx.config.adsSensScale);
      return { x: -Math.atan2(Math.sin(yaw), Math.cos(yaw)) / perPixel, y: -pitch / perPixel };
    });
  const deadline = performance.now() + 20000;
  let shotSaved = false;
  for (;;) {
    const aim = await offset();
    if (!aim) break;
    assert(performance.now() < deadline, 'the enemy survived 20 s of aimed fire');
    if (Math.hypot(aim.x, aim.y) > 5) {
      mouse.x += aim.x;
      mouse.y += aim.y;
      await page.mouse.move(mouse.x, mouse.y);
      await page.waitForTimeout(30); // Let a frame apply the look before measuring again.
      continue;
    }
    if (!shotSaved) await save('aim');
    shotSaved = true;
    await page.mouse.down();
    await page.waitForTimeout(30);
    await page.mouse.up();
  }
  await page.mouse.up({ button: 'right' });
  const spent = await mag();
  assert(spent < loaded, 'firing used no ammunition');
  const { kills, score } = await page.evaluate((): { kills: number; score: number } => {
    const game = window.__ENGINE__!.ctx.get('game');
    return { kills: game.kills, score: game.score };
  });
  assert.equal(kills, 1, 'the kill was not counted');
  assert(score > 0, 'the kill scored nothing');
  await save('kill');

  // Reload.
  await page.keyboard.press('KeyR');
  await page.waitForFunction(
    (before): boolean => window.__ENGINE__!.ctx.get('weapons').state.mag > before,
    spent
  );

  // Pause, hide the FPS counter, resume, then quit to the start menu.
  const menuIs = async (open: boolean): Promise<void> => {
    await page.waitForFunction((want): boolean => {
      const { menu } = window.__ENGINE__!.ctx.get('ui');
      return menu.open === want && (want ? menu.shown > 0.95 : menu.shown < 0.05);
    }, open);
  };
  await page.keyboard.press('Escape');
  await menuIs(true);
  await save('pause');
  await page
    .locator('dialog[open] .ow-row', { hasText: 'SHOW FPS' })
    .getByRole('button', { name: 'off' })
    .click();
  await page.waitForFunction((): boolean => window.__ENGINE__!.ctx.get('ui').fpsText === '');
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await menuIs(false);
  await page.keyboard.press('Escape');
  await menuIs(true);
  await page.getByRole('button', { name: 'Quit to Menu' }).click();
  await page.waitForFunction((): boolean => !window.__ENGINE__);
  await page.locator('#start-menu .start-mode').first().waitFor();

  assert.deepEqual(errors, [], 'the browser reported errors');
  console.log(JSON.stringify({ ok: true, kills, score, shots: OUT }));
} finally {
  await browser.close();
  stopDevServer(server);
}

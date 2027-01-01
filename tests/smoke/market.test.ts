/**
 * The market and armour systems.
 * Exercises the credits mirror (score:change), the post-wave grace period,
 * opening/closing, purchasing rules and reset.
 */
import { spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { AiSystem } from '../../src/ai/index.ts';
import { createConfig } from '../../src/core/config.ts';
import { ATTACHMENT_OFFERS } from '../../src/market/attachments.ts';
import { MarketSystem } from '../../src/market/index.ts';
import { Health } from '../../src/player/health.ts';
import {
  BASE_ATTACHMENTS,
  buildDef,
  OPTIC_IDS,
  resolveShotRecoil,
} from '../../src/weapons/attachment-rules.ts';
import { WEAPON_DEFS, WEAPON_IDS } from '../../src/weapons/defs.ts';
import type { WeaponId } from '../../src/weapons/defs.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponEntry } from '../../src/weapons/runtime-types.ts';
import type { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { createTestContext } from '../lib/context.ts';
import type { TestProviders } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { flatWorld, initializePlayer } from '../lib/player-fixture.ts';
import {
  laserLightAsset,
  mountableWeapon,
  opticAsset,
  rigidAsset,
} from '../lib/weapon-attachment-fixture.ts';

test('market purchases, credits, grace period and armour', async (): Promise<void> => {
  const check = (name: string, cond: unknown): void => assert(cond, name);

  // ---- real providers -------------------------------------------------------
  const providers: TestProviders = { world: flatWorld() };
  // Live play: captures (`deterministic`) skip the opening shop.
  const context = createTestContext({
    providers,
    config: createConfig({ deterministic: false }),
  });
  const player = initializePlayer(context);
  const weapons = new WeaponSystem();
  weapons.ctx = context;
  weapons.player = player;
  weapons.viewmodel = fixture<Viewmodel>({ anchor: new THREE.Object3D() });
  weapons.setWeaponImmediate = (): void => {};
  providers.weapons = weapons;
  providers.player = player;

  const market = new MarketSystem();
  const buyGun = (id: WeaponId): boolean => market.beginBuild(id) && market.confirmBuild();
  await market.init(context);
  const marketIn = (): number => {
    const hud = { credits: 0, marketIn: 0 };
    market.fillHud(hud);
    return hud.marketIn;
  };
  type MarketItem = ReturnType<MarketSystem['getHudState']>['items'][number];
  const item = (id: MarketItem['id']): MarketItem => {
    const found = market.getHudState().items.find((it): boolean => it.id === id);
    assert(found);
    return found;
  };
  const weaponState = (id: WeaponId): ReturnType<WeaponSystem['_makeState']> => {
    const state = weapons.states.get(id);
    assert(state);
    return state;
  };
  check(
    'catalog is resupply / secondary / primary / ordnance',
    market
      .getHudState()
      .items.map((it): MarketItem['id'] => it.id)
      .join() === 'ammo,grenade,armour,bandage,pistol,smg,shotgun,rifle,mcx,lmg,sniper,strike'
  );
  check(
    'every row has a blurb and slot',
    market.getHudState().items.every((it): boolean => Boolean(it.blurb && it.slot && it.action))
  );
  check('bandage card advertises H hold-to-heal', item('bandage').blurb.includes('hold H'));
  check(
    'a run starts with empty hands and every gun for sale',
    weapons.owned.size === 0 &&
      weapons.grenade.count === 0 &&
      player.bandages === 0 &&
      player.health.armour === 0 &&
      item('rifle').action === 'buy' &&
      item('pistol').action === 'buy' &&
      item('smg').action === 'buy' &&
      item('lmg').action === 'buy' &&
      item('shotgun').action === 'buy' &&
      item('sniper').action === 'buy'
  );

  // ---- the opening shop ----------------------------------------------------
  check('survival starts with 1200 credits', market.credits === 1200);
  check('opening shop waits for play to begin', !market.open && marketIn() === 1);
  context.time.elapsed += 1;
  market.update();
  check('shop opens before the first wave', market.open);
  while (market.buy('armour') || market.buy('grenade') || market.buy('bandage'));
  check('supplies leave enough for a gun', market.credits === 350 && !weapons.owned.size);
  market.closeShop();
  check('leaving unarmed buys the pistol', weapons.owns('pistol') && market.credits === 0);
  player.health.armour = 0;
  player.healCtrl.bandages = weapons.grenade.count = 0;
  market.update();
  check('opening shop opens once', !market.open);
  market.credits = 0;

  // ---- credits mirror score:change 1:1 ------------------------------------
  const earn = (delta: number): void =>
    context.events.emit('score:change', { score: 0, delta, reason: 'test', kills: 0 });
  earn(100);
  earn(150);
  earn(0);
  earn(-10);
  check('credits mirror positive score deltas', market.credits === 250);

  // ---- wave clear arms the grace period, then opens the shop ---------------
  earn(250);
  const ai = new AiSystem();
  ai.ctx = context;
  ai._wave = 1;
  ai._updateWaves(context);
  check('wave bonus +250 (via score:change)', market.credits === 500);
  check('shop NOT open yet (grace period)', market.open === false);
  check('time still running during grace', context.time.scale === 1);
  check('shop countdown shows 15s', marketIn() === 15);
  context.time.elapsed += 14;
  market.update();
  check('still closed at 14s', market.open === false);
  context.time.elapsed += 1;
  market.update();
  check('shop opens when the window elapses', market.open === true);
  check('countdown cleared once open', marketIn() === 0);
  const waveHud = { wave: 0, enemiesRemaining: 0, waveIncoming: false, nextWaveIn: 0 };
  ai.fillHud(waveHud);
  check('next wave countdown is paused at 15s', waveHud.nextWaveIn === 15);

  // ---- purchasing ----------------------------------------------------------
  check(
    'buy armour applies +50 for 150 credits',
    market.buy('armour') && player.health.armour === 50 && market.credits === 350
  );
  check(
    'buy bandage adds inventory and does not heal',
    market.buy('bandage') &&
      player.bandages === 1 &&
      market.credits === 250 &&
      player.health.armour === 50
  );
  earn(150);
  check(
    'buy grenade applies +1 for 200 credits',
    market.buy('grenade') && weapons.grenade.count === 1 && market.credits === 200
  );
  market.credits = 140;
  check('unaffordable purchase is unchanged', !market.buy('armour') && player.health.armour === 50);

  // ---- ammo refill ---------------------------------------------------------
  check(
    'two starting spares report half capacity and reject insufficient credits',
    item('ammo').level === 50 && !market.buy('ammo') && market.credits === 140
  );
  market.credits = 99999;
  check(
    'half an ammo refill costs half the full price',
    item('ammo').cost === 150 &&
      item('ammo').affordable &&
      market.buy('ammo') &&
      market.credits === 99849
  );
  check(
    'refill tops reserves and disables itself',
    weaponState('pistol').spares.length === 4 &&
      !item('ammo').affordable &&
      !market.buy('ammo') &&
      item('ammo').action === 'max'
  );
  market.closeShop();
  check('closed purchases fail', !market.buy('grenade'));

  // ---- dead player blocks the auto-open ------------------------------------
  context.events.emit('wave:complete', { wave: 2, nextWave: 3, delay: ai.waveDelay }); // arm the timer
  player.health.dead = true;
  context.time.elapsed += marketIn();
  market.update();
  check('no open over the death screen', market.open === false);
  player.health.dead = false;
  market.update();
  check('opens once alive again', market.open === true);
  market.closeShop();
  context.events.emit('game:restart', {});
  check('restart queues the opening shop again', marketIn() === 1 && market.open === false);
  check('restart empties the hands again', !weapons.owned.size && market.credits === 1200);

  // ---- caps ----------------------------------------------------------------
  market.credits = 99999;
  market.openShop(2);
  check('the pistol is for sale like any gun', buyGun('pistol') && market.credits === 99649);
  for (let i = 0; i < 3; i++) market.buy('armour');
  check('armour caps at 150', player.health.armour === 150);
  check('buy at cap rejected', market.buy('armour') === false);
  for (let i = 0; i < 6; i++) market.buy('grenade');
  check('grenades cap at 6', weapons.grenade.count === 6);
  check('buy at cap rejected', market.buy('grenade') === false);
  const bandageCredits = market.credits;
  while (player.bandages < 4) {
    if (!market.buy('bandage')) break;
  }
  check('bandages cap at 4', player.bandages === 4);
  check(
    'bandage buy at cap rejected without charging',
    market.buy('bandage') === false && market.credits === bandageCredits - 400
  );

  // ---- primary weapon purchases (buy M4, swap to LMG, and back) ------------
  market.credits = 99999;
  check('spawn loadout: no primary owned', !weapons.owns('rifle') && !weapons.owns('lmg'));
  check('M4 buyable at spawn', item('rifle').affordable && item('rifle').action === 'buy');
  check(
    'buy M4 equips it and deducts 1150',
    buyGun('rifle') && weapons.owns('rifle') && market.credits === 99999 - 1150
  );
  check('LMG buyable while M4 equipped', item('lmg').affordable && item('lmg').action === 'buy');
  check(
    'M4 not buyable while equipped',
    item('rifle').affordable === false && item('rifle').action === 'equipped'
  );
  check(
    'buy LMG replaces M4 and deducts 2400',
    buyGun('lmg') &&
      weapons.owns('lmg') &&
      !weapons.owns('rifle') &&
      market.credits === 99999 - 1150 - 2400
  );
  check('cannot buy a weapon already equipped', !buyGun('lmg') && !item('lmg').affordable);
  check(
    'M4 becomes buyable with LMG equipped',
    item('rifle').affordable && item('rifle').action === 'buy'
  );
  check('buy M4 replaces LMG', buyGun('rifle') && weapons.owns('rifle') && !weapons.owns('lmg'));
  check('M4 purchase rejected when equipped again', !buyGun('rifle'));
  check(
    'buy AX-338 replaces M4 and deducts 1550',
    buyGun('sniper') &&
      weapons.owns('sniper') &&
      !weapons.owns('rifle') &&
      !weapons.owns('lmg') &&
      market.credits === 99999 - 1150 - 2400 - 1150 - 1550
  );
  check('buy LMG replaces AX-338', buyGun('lmg') && weapons.owns('lmg') && !weapons.owns('sniper'));

  const beforeMCX = market.credits;
  check(
    'buy MCX replaces LMG and deducts 650',
    buyGun('mcx') &&
      weapons.owns('mcx') &&
      !weapons.owns('lmg') &&
      market.credits === beforeMCX - 650
  );
  check(
    'MCX remains a separate primary, M4 still offered',
    item('mcx').slot === 'primary' && item('rifle').action === 'buy'
  );
  check('cannot buy MCX twice', !buyGun('mcx'));
  check('M4 can replace MCX', buyGun('rifle') && weapons.owns('rifle') && !weapons.owns('mcx'));
  {
    const applyBuild = spyOn(weapons, 'applyBuild').mockReturnValue(false);
    const credits = market.credits;
    check('failed gun buy does not charge', !buyGun('lmg') && market.credits === credits);
    check('failed gun buy leaves ownership', weapons.owns('rifle') && !weapons.owns('lmg'));
    applyBuild.mockRestore();
  }

  // ---- secondary weapon purchases replace the equipped secondary -----------
  check(
    'spawn loadout: pistol owned, SMG and shotgun not',
    weapons.owns('pistol') && !weapons.owns('smg') && !weapons.owns('shotgun')
  );
  check(
    'P320 offered as a 350-credit secondary',
    item('pistol').label === 'P320 Full-Size' &&
      item('pistol').cost === 350 &&
      item('pistol').slot === 'secondary'
  );
  const beforeOwnedPistol = market.credits;
  check(
    'starting pistol is equipped and cannot be repurchased',
    item('pistol').action === 'equipped' &&
      !item('pistol').affordable &&
      !buyGun('pistol') &&
      market.credits === beforeOwnedPistol
  );
  check(
    'MPX buyable while pistol equipped',
    item('smg').affordable && item('smg').action === 'buy'
  );
  const beforeSmg = market.credits;
  check(
    'buy MPX replaces pistol and deducts 850',
    buyGun('smg') &&
      weapons.owns('smg') &&
      !weapons.owns('pistol') &&
      market.credits === beforeSmg - 850
  );
  check('cannot rebuy the equipped MPX', !buyGun('smg'));
  check('shotgun buyable while MPX equipped', item('shotgun').affordable);
  const beforeShotgun = market.credits;
  check(
    'buy shotgun replaces MPX and deducts 550',
    buyGun('shotgun') &&
      weapons.owns('shotgun') &&
      !weapons.owns('smg') &&
      !weapons.owns('pistol') &&
      market.credits === beforeShotgun - 550
  );
  check('cannot rebuy the shotgun', !buyGun('shotgun'));
  check('MPX becomes buyable with shotgun equipped', item('smg').affordable);
  check(
    'buy MPX replaces shotgun',
    buyGun('smg') && weapons.owns('smg') && !weapons.owns('shotgun')
  );

  // ---- pistol can be bought back after either secondary upgrade ------------
  for (const previous of ['smg', 'shotgun'] as const) {
    if (!weapons.owns(previous)) weapons.applyBuild(previous, BASE_ATTACHMENTS);
    const primary = WEAPON_IDS.find(
      (id): boolean => WEAPON_DEFS[id].slot === 'primary' && weapons.owns(id)
    );
    assert(primary);
    const pistol = weaponState('pistol');
    pistol.mag = 0;
    pistol.chambered = false;
    pistol.spares.length = 0;
    market.credits = 349;
    check(
      'P320 unaffordable below 350 without charging or swapping',
      item('pistol').action === 'buy' &&
        !item('pistol').affordable &&
        !buyGun('pistol') &&
        market.credits === 349 &&
        weapons.owns(previous) &&
        !weapons.owns('pistol')
    );
    market.credits = 350;
    check('P320 buyable at exactly 350', item('pistol').affordable);
    check(
      `buy P320 replaces ${previous}, preserves primary, and deducts 350`,
      buyGun('pistol') &&
        weapons.owns('pistol') &&
        !weapons.owns('smg') &&
        !weapons.owns('shotgun') &&
        weapons.owns(primary) &&
        market.credits === 0
    );
    check(
      'P320 purchase refreshes ammo and disables duplicate purchase',
      pistol.mag === pistol.def.magSize &&
        pistol.chambered &&
        pistol.reserve === 2 * pistol.def.magSize &&
        item('pistol').action === 'equipped' &&
        !item('pistol').affordable &&
        !buyGun('pistol')
    );
  }
  weapons.applyBuild('smg', BASE_ATTACHMENTS);
  market.credits = 350;
  market.closeShop();
  check(
    'pistol cannot be bought with the market closed',
    !buyGun('pistol') && market.credits === 350
  );
  market.openShop(2);

  // ---- missile strike charges (radio request 1) ------------------------
  check('strike sits in ordnance, last in the catalog', item('strike').slot === 'strike');
  check('spawns with 0 strikes, caps at 3', item('strike').level === 0 && item('strike').max === 3);
  market.credits = 99999;
  check('strike buyable for 600', item('strike').affordable);
  check(
    'buy adds a charge and deducts 600',
    market.buy('strike') && weapons.radio.strikes === 1 && market.credits === 99999 - 600
  );
  market.buy('strike');
  market.buy('strike');
  check('charges cap at 3', weapons.radio.strikes === 3);
  check('buy at cap rejected', market.buy('strike') === false);
  market.closeShop();
  market.credits = 99999;
  check('strike unbuyable with the shop closed', market.buy('strike') === false);

  // ---- attachment builds: real mounting, no GPU or asset fetch ----------------
  const entries = new Map<WeaponId, WeaponEntry>();
  for (const id of ['rifle', 'lmg'] as const)
    entries.set(id, fixture<WeaponEntry>({ def: weaponState(id).def, ...mountableWeapon(id) }));
  weapons.viewmodel = fixture<Viewmodel>({ weapons: entries, anchor: new THREE.Object3D() });
  const attachmentAssets = {
    railway: opticAsset(),
    acog: opticAsset(),
    laser: rigidAsset('SOCKET_laser'),
    srd762ti: rigidAsset('SOCKET_muzzle'),
    m4_72: rigidAsset('SOCKET_muzzle'),
    dd_vertical: rigidAsset(),
    afg2: rigidAsset(),
    tlr_rm1: laserLightAsset(),
  };
  Object.assign(weapons, { _attachments: attachmentAssets });
  market.openShop();
  market.credits = 1350;
  assert(market.beginBuild('pistol'));
  assert(
    market
      .getHudState()
      .attachments.filter((offer): boolean => offer.slot === 'optic')
      .every((offer): boolean => !offer.compatible),
    'pistol offers no optic customization'
  );
  for (const optic of OPTIC_IDS)
    assert(
      !market.setBuild({ ...BASE_ATTACHMENTS, optic }),
      `${optic} cannot replace pistol irons`
    );
  assert(
    market.setBuild({ ...BASE_ATTACHMENTS, rail: 'laser', muzzle: 'suppressor' }),
    'pistol laser and suppressor remain compatible together'
  );
  assert.deepEqual(
    weapons.getAttachments('pistol'),
    BASE_ATTACHMENTS,
    'draft preserves pistol irons'
  );
  market.cancelBuild();
  const redDotLaser = { ...BASE_ATTACHMENTS, optic: 'railway', rail: 'laser' } as const;
  assert(market.beginBuild('rifle') && market.setBuild(redDotLaser));
  assert.equal(market.getHudState().build?.total, 450, 'owned gun charges attachments only');
  assert.equal(weapons.getAttachments('rifle'), BASE_ATTACHMENTS, 'draft does not equip');
  market.cancelBuild();
  assert.equal(market.credits, 1350);
  assert.equal(weapons.getAttachments('rifle'), BASE_ATTACHMENTS);
  assert(!market.confirmBuild());

  // The grip is a separate slot. Preview math and the live build agree, while
  // removing it leaves the selected rail module in place and does not refund it.
  const gripBuild = { ...BASE_ATTACHMENTS, foregrip: 'dd_vertical' } as const;
  assert(market.beginBuild('pistol'));
  assert(!market.setBuild(gripBuild), 'P320 rejects a foregrip draft');
  assert.equal(market.getHudState().build?.config.foregrip, null);
  assert(!weapons.applyBuild('pistol', gripBuild));
  assert.equal(market.credits, 1350);
  assert(market.beginBuild('rifle'));
  const { dd_vertical: gripAsset, ...withoutGrip } = attachmentAssets;
  Object.assign(weapons, { _attachments: withoutGrip });
  assert(market.setBuild(gripBuild));
  assert(!market.confirmBuild(), 'an unavailable grip must not charge');
  assert.equal(market.credits, 1350);
  Object.assign(weapons, { _attachments: attachmentAssets });
  const gripOffer = market
    .getHudState()
    .attachments.find((offer): boolean => offer.id === 'dd_vertical');
  assert(gripOffer?.compatible && gripOffer.available);
  const rifleEntryForGrip = entries.get('rifle');
  assert(rifleEntryForGrip);
  const b = buildDef('rifle', BASE_ATTACHMENTS);
  // The mass model anchors a bare M4 on its reference handling; a can trades swing for less climb.
  assert(Math.abs(b.adsTime - 0.22) < 1e-6);
  assert(
    buildDef('smg', BASE_ATTACHMENTS).damage > buildDef('pistol', BASE_ATTACHMENTS).damage,
    'faster 9 mm MPX barrel deals more damage than P320'
  );
  assert(
    buildDef('sniper', BASE_ATTACHMENTS).penetration >
      buildDef('lmg', BASE_ATTACHMENTS).penetration &&
      buildDef('lmg', BASE_ATTACHMENTS).penetration > b.penetration &&
      b.penetration > buildDef('pistol', BASE_ATTACHMENTS).penetration &&
      buildDef('smg', BASE_ATTACHMENTS).dragK === buildDef('pistol', BASE_ATTACHMENTS).dragK,
    'penetration and drag derive from sectional density and velocity'
  );
  assert(
    buildDef('shotgun', BASE_ATTACHMENTS).damage * (WEAPON_DEFS.shotgun.pellets ?? 1) > 100,
    'point-blank 12 ga 00 buckshot can one-shot a 100 HP target'
  );
  assert.equal(WEAPON_DEFS.smg.fits?.muzzle?.suppressor?.model, 'suppressor9mm');
  assert.equal(b.swingInertia, 1);
  assert.equal(b.swingRate, 1);
  assert.equal(b.clipRate, 1);
  assert(
    buildDef('pistol', BASE_ATTACHMENTS).swayScale > b.swayScale &&
      buildDef('pistol', BASE_ATTACHMENTS).swingInertia < b.swingInertia &&
      buildDef('sniper', BASE_ATTACHMENTS).swingInertia > b.swingInertia,
    'unstocked pistol sways more and swings lighter than rifles; heavy sniper swings slower'
  );
  const can = buildDef('rifle', { ...BASE_ATTACHMENTS, muzzle: 'suppressor' });
  assert(
    can.swingInertia > 1.15 && can.swingRate < 1 && can.clipRate < 1 && can.swayScale > b.swayScale
  );
  assert(can.recoil.rise < b.recoil.rise && can.adsTime > b.adsTime && can.balance > b.balance);
  const g = buildDef('rifle', gripBuild);
  assert(g.recoil.rise < b.recoil.rise && g.recoil.sideways < 1 && g.adsTime > b.adsTime);
  assert.equal(g.damage, b.damage);
  assert.equal(g.muzzleVelocity, b.muzzleVelocity);
  assert.equal(rifleEntryForGrip.slotGroups.foregrip.parent, null, 'draft does not mount the grip');
  assert(market.setBuild({ ...gripBuild, rail: 'laser' }) && market.confirmBuild());
  const mountedGrip = rifleEntryForGrip.slotGroups.foregrip;
  assert.equal(mountedGrip.parent?.name, 'MOUNT_foregrip');
  assert.equal(gripAsset.scene.parent, null, 'the mount owns a clone, not the shared asset');
  assert.equal(market.credits, 1350 - gripOffer.cost - 200);
  const gripLaser = buildDef('rifle', { ...gripBuild, rail: 'laser' });
  assert.deepEqual(weaponState('rifle').def, gripLaser);
  assert(
    gripLaser.mass > g.mass && gripLaser.recoil.rise / g.recoil.rise > 0.97,
    'a laser adds only mass'
  );
  const angledBuild = { ...BASE_ATTACHMENTS, rail: 'laser', foregrip: 'afg2' } as const;
  assert(market.beginBuild('pistol') && !market.setBuild(angledBuild));
  for (const id of ['lmg', 'mcx', 'smg', 'sniper'] as const) {
    assert(market.beginBuild(id));
    assert(market.setBuild(angledBuild), `${id}: AFG-2 clears the TOR Mini`);
    assert(
      market.setBuild({ ...angledBuild, rail: 'tlr_rm1' }),
      `${id}: AFG-2 clears the TLR RM 1`
    );
  }
  assert(market.beginBuild('rifle') && market.setBuild(angledBuild));
  const angledPrice = market.getHudState().build?.total;
  assert(angledPrice);
  assert.equal(
    rifleEntryForGrip.slotGroups.foregrip,
    mountedGrip,
    'the draft does not replace the grip'
  );
  assert(market.confirmBuild());
  const angledMount = rifleEntryForGrip.slotGroups.foregrip;
  assert.equal(mountedGrip.parent, null);
  assert.equal(angledMount.parent?.name, 'MOUNT_foregrip');
  assert.notEqual(
    angledMount.position.z,
    mountedGrip.position.z,
    'the new grip uses its own groove'
  );
  const angledStats = buildDef('rifle', angledBuild);
  assert.deepEqual(weaponState('rifle').def, angledStats);
  assert(g.recoil.rise < angledStats.recoil.rise && angledStats.recoil.rise < b.recoil.rise);
  // The grips reshape recoil differently: vertical cuts side wander and twist, angled stiffens
  // the shoulder hold (shorter rearward travel and faster return on both axes); both move the
  // support hand forward (including per-weapon rail groove offsets), beating bare recovery
  // despite the added mass.
  const shotRecoil = (def: ReturnType<typeof buildDef>): { push: number; travel: number } => {
    const out = { push: 0, travel: 0, rise: 0 };
    resolveShotRecoil(def.recoil, 1, out);
    return out;
  };
  const shotPush = (def: ReturnType<typeof buildDef>): number => shotRecoil(def).push;
  assert(
    g.recoil.sideways < angledStats.recoil.sideways &&
      shotRecoil(angledStats).travel < shotRecoil(g).travel
  );
  assert(angledStats.recoil.freq > g.recoil.freq && g.recoil.freq > b.recoil.freq);
  assert(angledStats.recoil.pushFreq > b.recoil.pushFreq);
  // The pricier 1× sight must earn its price: the EXPS3 ring picks up faster than the Railway.
  assert(
    ATTACHMENT_OFFERS.exps3.cost > ATTACHMENT_OFFERS.railway.cost &&
      buildDef('rifle', { ...BASE_ATTACHMENTS, optic: 'exps3' }).adsTime <
        buildDef('rifle', { ...BASE_ATTACHMENTS, optic: 'railway' }).adsTime
  );
  assert.equal(angledStats.damage, b.damage);
  assert.equal(angledStats.muzzleVelocity, b.muzzleVelocity);
  assert.equal(weapons.getAttachments('rifle').rail, 'laser');
  assert(market.setBuild({ ...BASE_ATTACHMENTS, rail: 'laser' }));
  assert(market.confirmBuild() && angledMount.parent === null);
  assert.equal(weapons.getAttachments('rifle').rail, 'laser');
  assert.equal(
    market.credits,
    1350 - gripOffer.cost - 200 - angledPrice,
    'removal gives no refund'
  );
  assert.deepEqual(
    weaponState('rifle').def,
    buildDef('rifle', { ...BASE_ATTACHMENTS, rail: 'laser' })
  );
  assert(market.setBuild(BASE_ATTACHMENTS) && market.confirmBuild());
  market.credits = 1350;

  const rifle = weaponState('rifle');
  const rifleBase = buildDef('rifle', BASE_ATTACHMENTS);
  const rifleScene = entries.get('rifle')?.model.scene;
  const rifleMount = rifleScene?.getObjectByName('MOUNT_muzzle');
  const rifleStock = rifleScene?.getObjectByName('MUZZLE_device');
  assert(rifleScene && rifleMount && rifleStock);
  const adapter = Object.assign(new THREE.Object3D(), { name: 'MUZZLE_device_removed' });
  adapter.visible = false;
  rifleScene.add(adapter);

  const brake = { ...BASE_ATTACHMENTS, muzzle: 'm4_72' } as const;
  assert(market.beginBuild('pistol') && !market.setBuild(brake), 'no unverified brake fits');
  assert(market.beginBuild('rifle') && market.setBuild(brake));
  assert.equal(rifle.attachments.muzzle, null, 'draft never equips');
  const preview = buildDef('rifle', brake);
  assert(preview.recoil.rise < rifleBase.recoil.rise);
  assert(shotPush(preview) < shotPush(rifleBase) * 0.8, 'a brake cuts the push');
  const mcxPush = (muzzle: 'm4_72' | null): number =>
    shotPush(buildDef('mcx', { ...BASE_ATTACHMENTS, muzzle }));
  const mcxRise = (muzzle: 'm4_72' | null): number =>
    buildDef('mcx', { ...BASE_ATTACHMENTS, muzzle }).recoil.rise;
  assert(mcxPush('m4_72') / mcxPush(null) > 0.95, 'a subsonic round leaves a brake little gas');
  assert(
    mcxRise('m4_72') / mcxRise(null) > 0.9 && preview.recoil.rise / rifleBase.recoil.rise < 0.7,
    'upward brake ports scale with intercepted gas'
  );
  assert(
    preview.fireVibeAmp > rifleBase.fireVibeAmp &&
      buildDef('rifle', { ...BASE_ATTACHMENTS, muzzle: 'suppressor' }).fireVibeAmp <
        rifleBase.fireVibeAmp &&
      buildDef('sniper', BASE_ATTACHMENTS).fireVibeAmp > rifleBase.fireVibeAmp &&
      buildDef('mcx', brake).fireVibeAmp / buildDef('mcx', BASE_ATTACHMENTS).fireVibeAmp < 1.15,
    'blast shake scales with muzzle gas energy and muzzle device'
  );
  const heardAt = (id: WeaponId, muzzle: 'suppressor' | 'm4_72' | null): number =>
    buildDef(id, { ...BASE_ATTACHMENTS, muzzle }).reportRange;
  assert(
    heardAt('sniper', null) > heardAt('rifle', null) &&
      heardAt('rifle', null) > heardAt('mcx', null),
    'the report carries with muzzle blast energy'
  );
  assert(
    (['rifle', 'sniper'] as const).every(
      (id): boolean =>
        heardAt(id, 'm4_72') - heardAt(id, null) >
        3 * (heardAt('mcx', 'm4_72') - heardAt('mcx', null))
    ),
    'brake side blast carries with intercepted muzzle gas'
  );
  for (const id of WEAPON_IDS) {
    const bare = buildDef(id, BASE_ATTACHMENTS);
    const quiet = buildDef(id, { ...BASE_ATTACHMENTS, muzzle: 'suppressor' });
    assert(
      quiet.reportRange > 0.1 * bare.reportRange && quiet.reportRange < 0.4 * bare.reportRange,
      `a suppressor shortens the ${id}'s blast without silencing it`
    );
    assert.equal(quiet.crackRange, bare.crackRange, 'a suppressor cannot quiet the projectile');
    assert.equal(bare.crackRange > 0, id !== 'mcx', 'only a supersonic round cracks');
  }
  const coldShot = { push: 0, travel: 0, rise: 0 };
  resolveShotRecoil(rifleBase.recoil, 1, coldShot);
  const proneShot = { push: 0, travel: 0, rise: 0 };
  resolveShotRecoil(rifleBase.recoil, 1, proneShot, 0.7);
  assert(
    proneShot.push > coldShot.push && proneShot.rise < coldShot.rise,
    'bracing shifts momentum from pitch into linear hold'
  );
  assert(preview.adsTime > rifleBase.adsTime);
  assert.equal(preview.damage, rifleBase.damage);
  assert.equal(preview.muzzleVelocity, rifleBase.muzzleVelocity);
  assert.equal(preview.muzzleGas, 'ported');
  assert(market.confirmBuild());
  assert.equal(market.credits, 1050);
  assert.deepEqual(rifle.def, preview, 'market draft and gameplay share tuning');
  assert.equal(rifleMount.children.length, 1);
  assert(!rifleStock.visible && !adapter.visible, 'the brake does not use the can adapter');

  assert(market.setBuild({ ...BASE_ATTACHMENTS, muzzle: 'suppressor' }) && market.confirmBuild());
  assert.equal(rifleMount.children.length, 1, 'switching replaces rather than stacking a muzzle');
  assert(!rifleStock.visible && adapter.visible, 'the suppressor still uses its adapter');
  assert(market.setBuild(BASE_ATTACHMENTS) && market.confirmBuild());
  assert(rifleStock.visible && !adapter.visible);
  assert.deepEqual(rifle.def, rifleBase);
  assert.equal(rifleMount.children.length, 0);
  market.credits = 1350;

  assert(market.beginBuild('lmg') && market.setBuild(redDotLaser));
  const hudBuild = market.getHudState().build;
  assert(hudBuild);
  assert.equal(hudBuild.total, 2850, 'new gun includes its base price');
  assert(!hudBuild.canConfirm && !market.confirmBuild());
  assert(weapons.owns('rifle') && !weapons.owns('lmg'));
  assert.equal(market.credits, 1350);
  market.credits = 2850;
  assert.equal(market.getHudState().build, hudBuild, 'quote reuses its snapshot');
  assert(market.confirmBuild());
  assert.equal(market.credits, 0);
  assert(weapons.owns('lmg') && !weapons.owns('rifle'));
  assert.deepEqual(weapons.getAttachments('lmg'), redDotLaser);
  assert.equal(market.getHudState().build?.total, 0, 'unchanged attachments are not charged twice');
  assert(!market.confirmBuild(), 'unchanged build cannot be purchased twice');
  market.credits = 400;
  assert(market.setBuild({ ...redDotLaser, optic: 'acog' }));
  assert.equal(market.getHudState().build?.total, 400);
  market.cancelBuild();
  assert.equal(
    weapons.getAttachments('lmg').optic,
    'railway',
    'cancel preserves replaced attachment'
  );
  assert(market.beginBuild('lmg') && market.setBuild({ ...redDotLaser, optic: 'acog' }));
  assert(market.confirmBuild());
  assert.equal(market.credits, 0, 'replacement gives no refund');
  assert(market.setBuild(BASE_ATTACHMENTS) && market.confirmBuild(), 'removal costs nothing');
  assert.equal(weapons.getAttachments('lmg').optic, null);
  market.credits = 350;
  assert(market.setBuild({ ...BASE_ATTACHMENTS, muzzle: 'suppressor' }));
  assert.equal(market.getHudState().build?.total, 350);
  assert(market.confirmBuild(), 'suppressor purchase resolves the weapon-specific can asset');
  assert.equal(market.credits, 0);
  assert.equal(
    weaponState('lmg').def.muzzleGas,
    'trapped',
    'a mounted can suppresses fire audio/FX'
  );
  assert(market.setBuild(BASE_ATTACHMENTS) && market.confirmBuild());
  assert.equal(weaponState('lmg').def.muzzleGas, 'open', 'removal restores the unsuppressed gun');

  // Both modules use one shared side seat on the EVOLYS.
  const lmgEntry = entries.get('lmg');
  assert(lmgEntry);
  const side = lmgEntry.model.root.getObjectByName('MOUNT_rail');
  assert(side);
  market.credits = 800;
  assert(market.setBuild(angledBuild) && market.confirmBuild());
  const tor = lmgEntry.slotGroups.rail;
  assert.equal(tor.parent, side);
  assert.equal(lmgEntry.slotGroups.foregrip.parent?.name, 'MOUNT_foregrip');
  assert(lmgEntry.laserEmitter && weaponState('lmg').laserEnabled);
  const combo = { ...angledBuild, rail: 'tlr_rm1' } as const;
  assert(market.setBuild(combo));
  assert.equal(market.credits, 400);
  assert.equal(lmgEntry.slotGroups.rail, tor, 'preview does not replace the active module');
  market.credits = 399;
  assert(!market.confirmBuild());
  assert.equal(market.credits, 399);
  assert.equal(weapons.getAttachments('lmg').rail, 'laser');
  market.credits = 400;
  assert(market.confirmBuild());
  assert.equal(market.credits, 0, 'no refund for the replaced TOR Mini');
  assert.equal(tor.parent, null);
  assert.equal(lmgEntry.slotGroups.rail.parent, side);
  assert.equal(lmgEntry.slotGroups.foregrip.parent?.name, 'MOUNT_foregrip');
  assert.equal(weapons.getAttachments('lmg').foregrip, 'afg2');
  assert(
    lmgEntry.laserEmitter && lmgEntry.flashlightEmitter,
    'the purchased combo mounts both emitters'
  );
  assert(!weaponState('lmg').laserEnabled, 'the combo starts with its laser off');
  assert(market.setBuild(BASE_ATTACHMENTS) && market.confirmBuild());
  assert.equal(side.children.length, 0);
  assert.equal(market.credits, 0);
  // Confirming changes handling; removal restores the same live definition in place.
  const authoredLmg = structuredClone(WEAPON_DEFS.lmg);
  const liveDef = weaponState('lmg').def;
  const baseDef = structuredClone(liveDef);
  const fullBuild = {
    ...BASE_ATTACHMENTS,
    optic: 'acog',
    muzzle: 'suppressor',
    rail: 'laser',
  } as const;
  market.credits = 950;
  assert(market.setBuild(fullBuild) && market.confirmBuild());
  assert(liveDef.adsTime > baseDef.adsTime, 'fitted build takes longer to aim');
  assert(liveDef.recoil.rise < baseDef.recoil.rise);
  assert(market.setBuild(BASE_ATTACHMENTS) && market.confirmBuild());
  assert.deepEqual(liveDef, baseDef, 'removal restores the base definition');
  assert.deepEqual(WEAPON_DEFS.lmg, authoredLmg, 'builds never mutate shared definitions');
  assert(market.setBuild(redDotLaser));
  assert.equal(
    market.getHudState().build?.total,
    450,
    'discarded attachments must be bought again'
  );
  assert(market.setBuild({ ...BASE_ATTACHMENTS, optic: 'scope' }));
  market.credits = 9999;
  assert(!market.confirmBuild(), 'missing attachment asset cannot be purchased');
  assert.equal(market.credits, 9999);
  assert.equal(weapons.getAttachments('lmg').optic, null);
  assert(market.beginBuild('rifle') && market.setBuild(redDotLaser));
  const rifleEntry = entries.get('rifle');
  assert(rifleEntry);
  entries.delete('rifle');
  assert(!market.confirmBuild(), 'unloaded new weapon cannot replace the owned gun');
  assert(weapons.owns('lmg') && !weapons.owns('rifle'));
  assert.equal(market.credits, 9999);
  entries.set('rifle', rifleEntry);
  assert(market.confirmBuild());
  assert.equal(weapons.getAttachments('lmg'), BASE_ATTACHMENTS, 'swap discards the old build');
  assert(market.beginBuild('lmg'));
  assert.deepEqual(market.getHudState().build?.config, BASE_ATTACHMENTS, 'rebuy starts at base');
  assert.equal(market.getHudState().build?.total, 2400);
  assert(market.confirmBuild());
  assert.equal(weapons.getAttachments('rifle'), BASE_ATTACHMENTS);
  assert(market.beginBuild('rifle') && market.setBuild(redDotLaser));
  market.closeShop();
  assert.equal(market.getHudState().build, null, 'closing drops unconfirmed build');
  assert(!market.confirmBuild() && !market.beginBuild('rifle'));
  market.openShop();
  assert(market.beginBuild('rifle'));
  context.events.emit('game:restart', {});
  assert.equal(market.getHudState().build, null, 'restart drops unconfirmed build');
  assert.equal(market.credits, 1200);

  // ---- armour damage -------------------------------------------------------
  let damage: import('../../src/core/events.ts').EngineEventMap['damage:taken'] | undefined;
  const healthContext = createTestContext();
  healthContext.events.on('damage:taken', (payload): void => {
    damage = { ...payload };
  });
  const health = new Health(healthContext, null);
  const lastDamage = (): NonNullable<typeof damage> => {
    assert(damage);
    return damage;
  };
  health.addArmour(50);
  health.damage(20, null);
  const absorbed =
    health.armour === 35 &&
    health.value === 100 &&
    lastDamage().amount === 0 &&
    lastDamage().armourAbsorbed === 15 &&
    health.hitFlash === 0;
  health.damage(80, null);
  check(
    'armour strips 25% then buffers, overflow breaks a plate',
    absorbed &&
      health.armour === 0 &&
      health.value === 75 &&
      lastDamage().amount === 25 &&
      lastDamage().plateBreak
  );
  health.damage(20, null);
  check(
    'bare health takes full damage after plates are gone',
    health.armour === 0 &&
      health.value === 55 &&
      lastDamage().amount === 20 &&
      !lastDamage().plateBreak
  );

  // ---- restart -------------------------------------------------------------
  market.openShop(3);
  context.events.emit('game:restart', {});
  check('restart restores the starting credits', market.credits === 1200);
  check('restart force-closes an open shop', market.open === false);
  earn(100);
  check('earns again after restart', market.credits === 1300);
});

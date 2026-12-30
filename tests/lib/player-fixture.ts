import { Box3, Vector3 } from 'three';

import { AudioSystem } from '../../src/audio/index.ts';
import type { EngineContext, EngineSystems, SystemId } from '../../src/core/context.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { RadioSystem } from '../../src/radio/index.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import type { UiSystem } from '../../src/ui/index.ts';
import type { ArmAsset } from '../../src/weapons/arm-asset.ts';
import { ProjectileSim } from '../../src/weapons/ballistics.ts';
import { Clip } from '../../src/weapons/clips.ts';
import { WEAPON_IDS } from '../../src/weapons/defs.ts';
import type { WeaponDef } from '../../src/weapons/defs.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { ReticleMaterials } from '../../src/weapons/materials-tsl.ts';
import { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { createTestContext, type TestProviders } from './context.ts';
import { fixture } from './fixture.ts';
import { addTriangles, FLOOR } from './static-world.ts';

/** Real viewmodel state, with rendering/hand presentation held inert by each test. */
export function presentationViewmodel(ctx: EngineContext, calls: string[] = []): Viewmodel {
  const vm = new Viewmodel(ctx, new ReticleMaterials());
  // Arms load asynchronously in init; presentation tests only touch the blood overlay.
  vm.armAsset = fixture<ArmAsset>({
    blood: fixture<ArmAsset['blood']>({ setHealthFraction(): void {} }),
  });
  vm.play = (name: string): number => {
    vm.clip = new Clip(name, 1, []);
    vm.clipT = 0;
    return 1;
  };
  vm.stopClip = (): void => {
    vm.clip = null;
    vm.clipT = 0;
  };
  vm.setActive = (): null => null;
  vm.heldGrenade.hold = (): void => {
    calls.push('hold');
  };
  vm.heldGrenade.cook = (type): void => {
    calls.push(`cook:${type}`);
  };
  vm.heldGrenade.throw = (type): void => {
    calls.push(`throw:${type}`);
  };
  vm.heldGrenade.end = (): void => {
    calls.push('end');
  };
  vm.heldRadio.hold = (): void => {
    calls.push('holdRadio');
  };
  vm.heldRadio.end = (): void => {
    calls.push('endRadio');
  };
  vm.heldRadio.setScreen = (): void => {};
  vm.heldBandage.hold = (): void => {
    vm.heldBandage.state = 1;
  };
  vm.heldBandage.end = (): void => {
    vm.heldBandage.state = 0;
  };
  vm.heldBandage.setProgress = (progress): void => {
    vm.heldBandage.progress = progress;
  };
  vm.addRecoil = (): void => {};
  vm.heldGrenade.releasePoint = (out): Vector3 => out.set(0, 1.6, 0);
  vm.muzzleWorld = (out): Vector3 => out.set(0, 0, 0);
  return vm;
}

interface WeaponSetup {
  player: PlayerSystem;
  viewmodel?: Viewmodel;
  /** Applied to every weapon definition. */
  patch?: Partial<WeaponDef>;
}

/** Start `weapons` with its real links and listeners, but no authored model assets. */
export function initializeWeapons(
  weapons: WeaponSystem,
  ctx: EngineContext,
  { player, viewmodel = presentationViewmodel(ctx), patch = {} }: WeaponSetup
): void {
  const defaults: TestProviders = {
    player,
    physics: new PhysicsSystem(),
    // Silent until a test supplies its own.
    audio: new AudioSystem(),
    ui: fixture<UiSystem>({ setPrompt(): void {}, clearPrompt(): void {} }),
    radio: new RadioSystem(),
  };
  withDefaults(ctx, defaults, (): void => weapons._connect(ctx));
  weapons.sim = inertProjectileSim();
  weapons.viewmodel = viewmodel;
  weapons._hasMesh = (): boolean => true;
  for (const id of WEAPON_IDS) {
    const state = weapons._makeState(id);
    Object.assign(state.def, patch);
    weapons['resetWeaponAmmo'](state);
    state.mode = state.def.modes[0];
    weapons.states.set(id, state);
  }
  weapons._listen();
}

/** A sim that never spawns, so its physics is never queried. */
function inertProjectileSim(): ProjectileSim {
  const sim = new ProjectileSim(createTestContext({ providers: { physics: new PhysicsSystem() } }));
  sim.spawn = (): ReturnType<ProjectileSim['spawn']> => fixture({});
  sim.clear = (): void => {};
  return sim;
}

/** Run `start` with `defaults` standing in for providers `ctx` lacks. Only `start` sees them, so
 * a missing provider still fails at its first later use. */
function withDefaults(ctx: EngineContext, defaults: TestProviders, start: () => void): void {
  const { get } = ctx;
  ctx.get = <K extends SystemId>(id: K): EngineSystems[K] =>
    (ctx.has(id) ? undefined : defaults[id]) ?? get(id);
  start();
  ctx.get = get;
}

/** A 6 m square with one spawn at its centre and no ladders. */
export function flatWorld(): WorldSystem {
  const world = new WorldSystem();
  world.bounds = new Box3(new Vector3(-3, -5, -3), new Vector3(3, 5, 3));
  world.spawnPoints = [{ position: new Vector3(), yaw: 0, tag: 'test' }];
  world.ladderAt = (): null => null;
  return world;
}

/** A player started by its real `init`, on a flat floor unless `ctx` provides a world. */
export function initializePlayer(ctx: EngineContext): PlayerSystem {
  const physics = new PhysicsSystem();
  addTriangles(physics.staticWorld, FLOOR, 'concrete');
  physics.rebuildStatic();
  const render = fixture<RenderSystem>({ registerPass: (): (() => void) => (): void => {} });
  const player = new PlayerSystem();
  withDefaults(ctx, { physics, world: flatWorld(), render }, (): void => player.init(ctx));
  return player;
}

export type TestMotion = 'sprinting' | 'sliding' | 'mantling' | 'airborne';
export function setPlayerMotion(player: PlayerSystem, motion: TestMotion, active: boolean): void {
  if (motion === 'mantling') player.movement.mantleMotion.active = active;
  else if (motion === 'airborne') player.movement.grounded = !active;
  else player.movement[motion] = active;
}

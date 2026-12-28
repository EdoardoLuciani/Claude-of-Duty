import { Vector3 } from 'three';

import { AudioSystem } from '../../src/audio/index.ts';
import type { EngineContext } from '../../src/core/context.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { CameraRig } from '../../src/player/camera.ts';
import { HealController } from '../../src/player/heal.ts';
import { Health } from '../../src/player/health.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { Movement } from '../../src/player/movement.ts';
import type { UiSystem } from '../../src/ui/index.ts';
import type { ArmAsset } from '../../src/weapons/arm-asset.ts';
import { ProjectileSim } from '../../src/weapons/ballistics.ts';
import { Clip } from '../../src/weapons/clips.ts';
import { WEAPON_IDS } from '../../src/weapons/defs.ts';
import type { WeaponDef } from '../../src/weapons/defs.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { ReticleMaterials } from '../../src/weapons/materials-tsl.ts';
import { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { createTestContext } from './context.ts';
import { fixture } from './fixture.ts';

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

export function initializeWeaponStates(
  weapons: WeaponSystem,
  patch: Partial<WeaponDef> = {}
): void {
  // Silent until a test supplies its own.
  weapons.audio = new AudioSystem();
  weapons.ui = fixture<UiSystem>({ setPrompt(): void {}, clearPrompt(): void {} });
  // These state-machine tests intentionally do not load authored model assets.
  weapons._hasMesh = (): boolean => true;
  for (const id of WEAPON_IDS) {
    const state = weapons._makeState(id);
    Object.assign(state.def, patch);
    weapons['resetWeaponAmmo'](state);
    state.mode = state.def.modes[0];
    weapons.states.set(id, state);
  }
}

/** A sim that never spawns, so its physics is never queried. */
export function inertProjectileSim(): ProjectileSim {
  const sim = new ProjectileSim(createTestContext({ providers: { physics: new PhysicsSystem() } }));
  sim.spawn = (): ReturnType<ProjectileSim['spawn']> => fixture({});
  sim.clear = (): void => {};
  return sim;
}

export function initializePlayer(ctx: EngineContext): PlayerSystem {
  const player = new PlayerSystem();
  player.ctx = ctx;
  player.movement = new Movement(ctx, player);
  player.rig = new CameraRig(ctx);
  player.health = new Health(ctx, player.rig);
  player.healCtrl = new HealController(player);
  return player;
}

export type TestMotion = 'sprinting' | 'sliding' | 'mantling' | 'airborne';
export function setPlayerMotion(player: PlayerSystem, motion: TestMotion, active: boolean): void {
  if (motion === 'mantling') player.movement.mantleMotion.active = active;
  else if (motion === 'airborne') player.movement.grounded = !active;
  else player.movement[motion] = active;
}

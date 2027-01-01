import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { Animator } from '../../src/ai/animator.ts';
import type { LadderDirection, LadderPhase } from '../../src/ai/ladder.ts';
import { RIG } from '../../src/ai/rig.ts';

test('ladder bones follow travel, freeze on pause and reset to normal animation', (): void => {
  let probes = 0;
  function actor(): Animator {
    const { bones } = RIG.createSkeleton();
    const root = new THREE.Group();
    root.add(bones[0]);
    root.updateMatrixWorld(true);
    const a = new Animator(RIG, bones, {
      probe(): false {
        probes++;
        return false;
      },
    });
    return a;
  }
  const pose = (a: Animator): number[] =>
    a.bones.flatMap((b): number[] => [...b.position.toArray(), ...b.quaternion.toArray()]);
  const near = (a: number[], b: number[]): void =>
    a.forEach((n, i): void => assert.ok(Math.abs(n - b[i]) < 1e-7, `${i}: ${n} != ${b[i]}`));
  const at = (
    a: Animator,
    travel: number,
    direction: LadderDirection = 'up',
    phase: LadderPhase = 'shaft',
    dt = 1 / 60
  ): number[] => {
    a.setClimb(true, travel, direction, phase);
    a.update(dt);
    return pose(a);
  };
  const a = actor(),
    control = actor();
  const normal = {
    aimTarget: new THREE.Vector3(0, 1.5, 10),
    lookTarget: new THREE.Vector3(1, 2, 10),
    aimWeight: 0.8,
    suppress: 0,
  };
  a.setState(normal);
  for (let i = 0; i < 30; i++) a.update(1 / 60);
  a.fire();
  a.reload();
  a.vault();
  a.throwGrenade();
  a.hit('torso', 0, -1);
  // He takes hold of the ladder over a few frames, then only travel moves him.
  for (let i = 0; i < 120; i++) at(a, 0);
  assert.ok(!a.reloading && !a.vaulting && !a.throwing, 'a climb cancels what he was doing');
  const rest = at(a, 0),
    raised = at(a, 0.2);
  assert.notDeepEqual(rest, raised, 'actual bones follow travelled metres');
  const foot = (name: string): number => a.bonePos(name, new THREE.Vector3()).y;
  assert.ok(foot('FootR') > foot('FootL') + 0.15, 'boots alternate rung-reaching height');
  assert.ok(foot('HandL') > 1.55, 'left hand reaches above shoulder');
  assert.ok(a.muzzleDir.y > 0.95, 'rifle upright in the fist that climbs');
  // A fist or boot on a rung stays there: it sinks past him exactly as fast as he rises.
  for (const names of [
    ['HandR', 'HandL'],
    ['FootR', 'FootL'],
  ])
    for (let travel = 0; travel < 1.2; travel += 0.05) {
      at(a, travel);
      const before = names.map(foot);
      at(a, travel + 0.01);
      const resting = names.filter((n, i): boolean => Math.abs(before[i] - foot(n) - 0.01) < 2e-3);
      assert.ok(resting.length > 0, `${names.join(' or ')} holds the ladder at ${travel} m`);
    }
  near(rest, at(a, 1.2));
  // Going down plays the climb backwards.
  for (const travel of [0.013, 0.173, 0.317, 1.199999]) {
    const sample = at(a, travel);
    near(sample, at(a, travel + 2.4));
    near(sample, at(a, 1.2 - travel, 'down'));
  }
  const held = at(a, 0.15, 'down');
  const beforeProbe = probes;
  a.setState({ crouch: true, aimWeight: 1, suppress: 1 });
  for (const dt of [0, 1 / 120, 0.1, 2]) {
    a.fire();
    a.reload();
    a.vault();
    a.throwGrenade();
    a.hit('head', 0, -1);
    a.update(dt);
    near(pose(a), held);
    assert.equal(a.footfall, false, 'paused/blocked climb never emits steps');
  }
  assert.equal(probes, beforeProbe, 'no ground-foot IK during climb');

  // Off the ladder he stands, aims and steps like anyone else.
  a.setClimb(false, 0, 'up', 'align');
  a.setState({ ...normal, crouch: false });
  control.setState(normal);
  for (let i = 0; i < 240; i++) {
    a.update(1 / 60);
    control.update(1 / 60);
  }
  for (const [i, foot] of a.footwork.feet.entries())
    assert.ok(foot.ground.distanceTo(control.footwork.feet[i].ground) < 0.1, 'he stands at ease');
  const bore = (b: Animator): THREE.Vector3 =>
    normal.aimTarget.clone().sub(b.muzzleWorld).normalize();
  assert.ok(Math.abs(a.muzzleDir.dot(bore(a)) - control.muzzleDir.dot(bore(control))) < 1e-3);
  a.reload();
  assert.equal(a.reloading, true, 'normal triggers work again');
});

test('a target behind a soldier never bends the head or gun to the floor', (): void => {
  for (const crouch of [true, false])
    for (const degrees of [90, 150, 179, 180]) {
      const { bones } = RIG.createSkeleton();
      new THREE.Group().add(bones[0]);
      const a = new Animator(RIG, bones);
      const angle = THREE.MathUtils.degToRad(degrees);
      const target = new THREE.Vector3(Math.sin(angle) * 40, 1.2, Math.cos(angle) * 40);
      a.setState({ crouch, aimTarget: target, lookTarget: target, aimWeight: 1 });
      a.update(1 / 60);
      const head = new THREE.Vector3().setFromMatrixColumn(bones[RIG.index('Head')].matrixWorld, 2);
      const at = `${crouch ? 'crouched' : 'standing'}, target ${degrees} degrees from the front`;
      assert.ok(head.y > -0.25, `${at}: head dips ${head.y}`);
      assert.ok(a.muzzleDir.y > -0.25, `${at}: gun dips ${a.muzzleDir.y}`);
    }
});

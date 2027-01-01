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
  a.setState({ clip: 'run', speed: 4.3 });
  control.setState({ clip: 'run', speed: 4.3 });
  a.update(0.2);
  control.update(0.2);
  near(pose(a), pose(control));
  const gaitPhase = a.phase,
    gaitClock = a._stepClock;
  a.fire();
  a.reload();
  a.turn(1);
  a.vault();
  a.hit();
  at(a, 0);
  assert.equal(a.reloading, false);
  assert.equal(a.vaulting, false);
  for (const timer of ['recoilT', 'reloadT', 'turnT', 'vaultT', 'hitT'] as const)
    assert.equal(a[timer], -1);
  const rest = at(a, 0),
    raised = at(a, 0.15);
  assert.notDeepEqual(rest, raised, 'actual bones follow travelled metres');
  const rightHigh = a.bonePos('FootR', new THREE.Vector3()).y;
  const leftLow = a.bonePos('FootL', new THREE.Vector3()).y;
  assert.ok(rightHigh > leftLow + 0.15, 'boots alternate rung-reaching height');
  assert.ok(a.bonePos('HandL', new THREE.Vector3()).y > 1.6, 'left hand reaches above shoulder');
  const carry = a.bonePos('HandR', new THREE.Vector3());
  assert.ok(
    carry.x < -0.28 && carry.y < 1.1 && a.muzzleDir.y < -0.95,
    'rifle carried low beside body, muzzle down'
  );
  near(rest, at(a, 0.6));
  near(raised, at(a, 0.45, 'down'));
  // Whole-pose periodicity/reversal must also hold between the old sine extrema.
  for (const phase of ['align', 'shaft', 'dismount'] as const)
    for (const travel of [0.013, 0.173, 0.317, 0.599999]) {
      const sample = at(a, travel, 'up', phase);
      near(sample, at(a, travel + 1.2, 'up', phase));
      near(sample, at(a, 0.6 - travel, 'down', phase));
    }
  at(a, 0.15, 'down');
  assert.ok(
    a.bonePos('FootL', new THREE.Vector3()).y > a.bonePos('FootR', new THREE.Vector3()).y + 0.15
  );
  for (const phase of ['align', 'shaft', 'dismount'] as const)
    for (const direction of ['up', 'down'] as const) {
      const held = at(a, 0.15, direction, phase);
      const beforeProbe = probes;
      a.setState({
        clip: 'crouchWalk',
        speed: 8,
        aimWeight: 1,
        suppress: 1,
        aimTarget: new THREE.Vector3(10, 4, -5),
        lookTarget: new THREE.Vector3(-10, 0, -5),
      });
      for (const dt of [0, 1 / 120, 0.1, 2]) {
        a.fire();
        a.reload();
        a.turn(-1);
        a.vault();
        a.hit();
        a.update(dt);
        near(pose(a), held);
        assert.equal(a.footfall, false, 'paused/blocked climb never emits steps');
      }
      assert.equal(probes, beforeProbe, 'no ground-foot IK during climb');
      assert.equal(a.phase, gaitPhase);
      assert.equal(a._stepClock, gaitClock);
    }
  a.setClimb(true, 0.42, 'up', 'shaft');
  control.setState(a.state); // match normal state changes retained while climbing
  // The control has not evaluated any of the time spent climbing.
  a.update(0);
  near(pose(a), at(control, 0.42));
  control.setClimb(false, 0, 'up', 'align');
  a.setClimb(false, 0, 'up', 'align');
  assert.equal(a.climbing, false);
  assert.equal(a.climbTravel, 0);
  assert.equal(a.climbDirection, 'up');
  assert.equal(a.climbPhase, 'align');
  // Same retained normal state and clock: exit/reset restores the existing path,
  // including aim/look, foot probes, support IK, muzzle outputs and step cadence.
  const normal = {
    clip: 'walk' as const,
    speed: 1.42,
    aimTarget: new THREE.Vector3(0, 1.5, 10),
    lookTarget: new THREE.Vector3(1, 2, 10),
    aimWeight: 0.8,
    suppress: 0,
  };
  a.setState(normal);
  control.setState(normal);
  for (let i = 0; i < 30; i++) {
    a.update(1 / 60);
    control.update(1 / 60);
    near(pose(a), pose(control));
    near(a.muzzleWorld.toArray(), control.muzzleWorld.toArray());
    near(a.ejectWorld.toArray(), control.ejectWorld.toArray());
    near(a.muzzleDir.toArray(), control.muzzleDir.toArray());
    assert.equal(a.footfall, control.footfall);
  }
  a.reload();
  assert.equal(a.reloading, true, 'normal triggers work again');
});

test('a target behind a soldier never bends the head or gun to the floor', (): void => {
  for (const clip of ['crouchIdle', 'idle', 'run'] as const)
    for (const degrees of [90, 150, 179, 180]) {
      const { bones } = RIG.createSkeleton();
      new THREE.Group().add(bones[0]);
      const a = new Animator(RIG, bones);
      const angle = THREE.MathUtils.degToRad(degrees);
      const target = new THREE.Vector3(Math.sin(angle) * 40, 1.2, Math.cos(angle) * 40);
      a.setState({ clip, speed: 0, aimTarget: target, lookTarget: target, aimWeight: 0.55 });
      a.update(1 / 60);
      const head = new THREE.Vector3().setFromMatrixColumn(bones[RIG.index('Head')].matrixWorld, 2);
      const at = `${clip}, target ${degrees} degrees from the front`;
      assert.ok(head.y > -0.25, `${at}: head dips ${head.y}`);
      assert.ok(a.muzzleDir.y > -0.25, `${at}: gun dips ${a.muzzleDir.y}`);
    }
});

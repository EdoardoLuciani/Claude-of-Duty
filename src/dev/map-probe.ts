import * as THREE from 'three';

import type { EngineContext, EngineSystems } from '../core/context.ts';
import { isInstancedMesh } from '../core/three-guards.ts';
import { STANCE } from '../player/tuning.ts';
import { field, n3, type RecordedVector, stringField, vec } from './diagnostic-values.ts';

type Physics = EngineSystems['physics'];
type World = EngineSystems['world'];

const AIM_RANGE = 24;
const FIT_RANGE = 3.2;
const NEAR_RADIUS = 4;
const MAX_NEAR = 16;

const raycaster = new THREE.Raycaster();
const v = new THREE.Vector3();
const box = new THREE.Box3();
const matrix = new THREE.Matrix4();

/** Describe the map around an F7 mark: what the player looks at, fits through and stands near. */
export function probeMap(ctx: EngineContext): Record<string, unknown> {
  const player = ctx.get('player');
  const physics = ctx.get('physics');
  const world = ctx.get('world');
  const feet = player.feetPosition;
  const eye = ctx.camera.position;
  const forward = player.forward.clone().normalize();
  const { character } = player.movement;
  if (!character) throw new Error('[telemetry] player character is unavailable');

  const visual = aimVisual(world, eye, forward);
  const hit = physics.raycast(eye, forward, AIM_RANGE, physics.MASK.WORLD);
  // Hits are pooled; copy before the probes below reuse them.
  const physical = hit.hit
    ? {
        mesh: stringField(hit.object, 'name'),
        surface: hit.surface,
        distance: hit.distance,
        point: hit.point.clone(),
        normal: vec(hit.normal),
      }
    : null;
  const target = visual?.point ?? physical?.point;
  const look = target ?? eye.clone().addScaledVector(forward, 4);
  return {
    pose: {
      feet: vec(feet),
      eye: vec(eye),
      forward: vec(forward),
      yaw: n3(player.yaw),
      pitch: n3(player.pitch),
      fov: n3(ctx.camera.fov),
      stance: player.stance,
      height: n3(player.height),
      radius: n3(character.radius),
    },
    aim: {
      visual: visual && { ...visual, distance: n3(visual.distance), point: vec(visual.point) },
      physics: physical && {
        ...physical,
        distance: n3(physical.distance),
        point: vec(physical.point),
      },
      gap: visual && physical ? n3(physical.distance - visual.distance) : null,
    },
    fit: fitProbe(physics, feet, forward, character.radius),
    near: {
      building: buildingId(world, feet),
      buildingLook: buildingId(world, look),
      groundFeet: n3(physics.groundHeight(feet.x, feet.z, feet.y + 2)),
      groundHit: target ? n3(physics.groundHeight(target.x, target.z, target.y + 2)) : null,
      instances: nearbyInstances(world, target ?? feet),
    },
  };
}

function buildingId(world: World, point: THREE.Vector3): string | null {
  const p = world.worldToLevel(point.x, 0, point.z, v);
  for (const { spec: b } of world.buildings ?? []) {
    if (Math.abs(p.x - b.x) < b.w / 2 && Math.abs(p.z - b.z) < b.d / 2) return stringField(b, 'id');
  }
  return null;
}

interface AimVisual {
  mesh: string;
  palette: unknown;
  instanceGroup: unknown;
  instanceIndex: number | null;
  distance: number;
  point: THREE.Vector3;
  normal: RecordedVector | null;
}

function aimVisual(world: World, origin: THREE.Vector3, dir: THREE.Vector3): AimVisual | null {
  raycaster.far = AIM_RANGE;
  raycaster.set(origin, dir);
  const hit = raycaster.intersectObjects(world.meshes ?? [], false).at(0);
  if (!hit) return null;
  const mesh = hit.object;
  const instanced = isInstancedMesh(mesh);
  let normal = null;
  if (hit.face) {
    if (instanced && hit.instanceId !== undefined) mesh.getMatrixAt(hit.instanceId, matrix);
    else matrix.copy(mesh.matrixWorld);
    normal = vec(v.copy(hit.face.normal).transformDirection(matrix));
  }
  return {
    mesh: mesh.name,
    palette: field(mesh.userData, 'palette') ?? null,
    instanceGroup: instanced ? instanceGroup(mesh) : null,
    instanceIndex: hit.instanceId ?? null,
    distance: hit.distance,
    point: hit.point,
    normal,
  };
}

/** Which stances pass ahead, and the lowest vertical opening in front of the player. */
function fitProbe(
  physics: Physics,
  feet: THREE.Vector3,
  forward: THREE.Vector3,
  radius: number
): Record<string, unknown> {
  const ahead = new THREE.Vector3(forward.x, 0, forward.z).normalize();
  const fit: Record<string, unknown> = {};
  for (const stance of ['stand', 'crouch', 'prone'] as const) {
    const hit = physics.capsuleCast(
      { x: feet.x, y: feet.y + radius, z: feet.z },
      { x: feet.x, y: feet.y + STANCE[stance].height - radius, z: feet.z },
      radius,
      ahead,
      FIT_RANGE,
      physics.MASK.CHARACTER
    );
    fit[stance] = {
      pass: !hit.hit || hit.distance > 0.45,
      distance: hit.hit ? n3(hit.distance) : null,
      surface: hit.hit ? hit.surface : null,
    };
  }
  const top = 2.24;
  let low: number | null = null;
  let high = top;
  for (let h = 0.2; h <= top; h += 0.08) {
    const hit = physics.raycast(
      v.set(feet.x, feet.y + h, feet.z),
      ahead,
      FIT_RANGE,
      physics.MASK.WORLD
    );
    const blocked = hit.hit && hit.distance < 2.6;
    if (!blocked) low ??= h;
    else if (low !== null) {
      high = h;
      break;
    }
  }
  fit.opening = {
    lintelY: low === null ? null : n3(feet.y + high),
    openLowY: low === null ? null : n3(feet.y + low),
  };
  return fit;
}

const instanceGroup = (mesh: THREE.InstancedMesh): unknown =>
  field(mesh.userData, 'cod_instance_group') ?? mesh.name;

/** The closest props to a point, nearest first. */
function nearbyInstances(world: World, from: THREE.Vector3): Array<Record<string, unknown>> {
  const near: Array<{ mesh: THREE.InstancedMesh; index: number; distance: number }> = [];
  for (const mesh of world.meshes ?? []) {
    if (!isInstancedMesh(mesh)) continue;
    for (let index = 0; index < mesh.count; index++) {
      mesh.getMatrixAt(index, matrix);
      const distance = v.setFromMatrixPosition(matrix).distanceTo(from);
      if (distance <= NEAR_RADIUS) near.push({ mesh, index, distance });
    }
  }
  near.sort((a, b): number => a.distance - b.distance);
  return near.slice(0, MAX_NEAR).map(({ mesh, index, distance }): Record<string, unknown> => {
    mesh.getMatrixAt(index, matrix);
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    if (mesh.geometry.boundingBox) box.copy(mesh.geometry.boundingBox).applyMatrix4(matrix);
    return {
      group: instanceGroup(mesh),
      index,
      palette: field(mesh.userData, 'palette') ?? null,
      distance: n3(distance),
      position: vec(v.setFromMatrixPosition(matrix)),
      bbox: { min: vec(box.min), max: vec(box.max) },
    };
  });
}

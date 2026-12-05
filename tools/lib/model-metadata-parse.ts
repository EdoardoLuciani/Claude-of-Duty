import { isRecord } from '../../src/core/guards.ts';
import type {
  ModelVec3,
  SoldierMetadata,
  WorldBuilding,
  WorldLadder,
  WorldIntelMarker,
  WorldRangeStation,
  CourseGate,
  WorldRangeTarget,
  WorldMarkers,
  WorldMarkerData,
  WorldMinimap,
  WorldManifest,
} from '../../src/core/model-metadata.ts';

/** Exporters check the metadata fields consumed by the game before shipping assets. */
function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('[models] expected metadata object');
  return value;
}
function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('[models] expected metadata string');
  return value;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('[models] expected finite metadata number');
  return value;
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('[models] expected metadata boolean');
  return value;
}
function array<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error('[models] expected metadata array');
  return value.map((item: unknown): T => parse(item));
}
function vec3(value: unknown): ModelVec3 {
  if (!Array.isArray(value) || value.length !== 3)
    throw new Error('[models] expected three metadata coordinates');
  return [number(value[0]), number(value[1]), number(value[2])];
}
function optional<T>(value: unknown, parse: (item: unknown) => T): T | undefined {
  return value === undefined ? undefined : parse(value);
}
export function parseSoldierMetadata(value: unknown): SoldierMetadata {
  const source = object(value),
    weapon = object(source.weapon),
    variant = object(source.variant);
  const stats = source.stats == null ? { vertices: 0, triangles: 0 } : object(source.stats);
  return {
    ...source,
    name: string(source.name),
    slots: array(source.slots, string),
    weapon: {
      ...weapon,
      muzzle: vec3(weapon.muzzle),
      foregrip: vec3(weapon.foregrip),
      magBottom: vec3(weapon.magBottom),
      ejection: vec3(weapon.ejection),
      stockTop: vec3(weapon.stockTop),
    },
    stats: { ...stats, vertices: number(stats.vertices), triangles: number(stats.triangles) },
    variant: {
      ...variant,
      camo: string(variant.camo),
      clothTint: vec3(variant.clothTint),
      gearTint: vec3(variant.gearTint),
      plateTint: vec3(variant.plateTint),
      skinTint: vec3(variant.skinTint),
      helmet: boolean(variant.helmet),
      helmetCover: optional(variant.helmetCover, boolean),
      helmetTint: optional(variant.helmetTint, vec3),
      headWrap: optional(variant.headWrap, boolean),
      goggles: boolean(variant.goggles),
      gogglesDown: optional(variant.gogglesDown, boolean),
      shades: optional(variant.shades, boolean),
      faceWrap: boolean(variant.faceWrap),
      maskHard: optional(variant.maskHard, boolean),
      beard: boolean(variant.beard),
      kneePads: boolean(variant.kneePads),
      fullCarrier: boolean(variant.fullCarrier),
      weapon: string(variant.weapon),
      bulk: number(variant.bulk),
      scale: number(variant.scale),
    },
  };
}
function parseWorldAssets(value: unknown): WorldManifest['assets'] {
  const source = object(value);
  if (source.version !== 2)
    throw new Error(`[models] unsupported world manifest version ${String(source.version)}`);
  const assets = object(source.assets);
  return {
    ...assets,
    visual: string(assets.visual),
    collision: string(assets.collision),
    minimap: string(assets.minimap),
    nav: optional(assets.nav, string),
  };
}
function parseWorldMarkers(value: unknown): WorldMarkers {
  const markers = object(value);
  return {
    ...markers,
    INTEL: optional(markers.INTEL, (value): WorldIntelMarker[] =>
      array(value, (value): WorldIntelMarker => {
        const marker = object(value);
        return {
          ...marker,
          id: string(marker.id),
          tag: optional(marker.tag, string),
          position: vec3(marker.position),
        };
      })
    ),
    COURSE: optional(markers.COURSE, (value): CourseGate[] =>
      array(value, (value): CourseGate => {
        const gate = object(value);
        return {
          action: string(gate.action),
          position: vec3(gate.position),
          radius: number(gate.radius),
          hint: string(gate.hint),
        };
      })
    ),
    RANGE_STATION: optional(markers.RANGE_STATION, (value): WorldRangeStation => {
      const marker = object(value);
      return { x: number(marker.x), z: number(marker.z) };
    }),
    RANGE_TARGETS: optional(markers.RANGE_TARGETS, (value): WorldRangeTarget[] =>
      array(value, (value): WorldRangeTarget => {
        const marker = object(value);
        const width = number(marker.width);
        const height = number(marker.height);
        if (width <= 0 || height <= 0) throw new Error('[models] invalid range target size');
        return {
          x: number(marker.x),
          y: number(marker.y),
          z: number(marker.z),
          label: optional(marker.label, string),
          width,
          height,
        };
      })
    ),
  };
}
function parseMinimap(value: unknown): WorldMinimap {
  const source = object(value);
  return {
    labels: array(source.labels, (value): WorldMinimap['labels'][number] => {
      const label = object(value);
      return {
        x: number(label.x),
        z: number(label.z),
        w: number(label.w),
        code: string(label.code),
        text: label.text === null ? null : string(label.text),
      };
    }),
  };
}
export function parseWorldManifest(value: unknown): WorldManifest {
  const source = object(value),
    assets = parseWorldAssets(source);
  const bounds = object(source.bounds),
    stats = object(source.stats);
  const transform = array(source.transform, number);
  if (transform.length !== 16) throw new Error('[models] expected world transform matrix');
  return {
    ...source,
    version: 2,
    mapId: string(source.mapId),
    sourceHash: string(source.sourceHash),
    navigation: optional(source.navigation, (value): NonNullable<WorldManifest['navigation']> => {
      const navigation = object(value);
      return {
        ...navigation,
        version: number(navigation.version),
        sha256: string(navigation.sha256),
        polygons: optional(navigation.polygons, number),
        components: optional(navigation.components, number),
        coverPoints: optional(navigation.coverPoints, number),
      };
    }),
    assets,
    minimap: parseMinimap(source.minimap),
    transform,
    bounds: { ...bounds, min: vec3(bounds.min), max: vec3(bounds.max) },
    stats: {
      ...stats,
      staticTris: number(stats.staticTris),
      instTris: number(stats.instTris),
      instances: number(stats.instances),
      drawCalls: number(stats.drawCalls),
      collideTris: number(stats.collideTris),
    },
    spawns: array(source.spawns, (value): WorldManifest['spawns'][number] => {
      const spawn = object(value);
      return {
        ...spawn,
        position: vec3(spawn.position),
        forward: optional(spawn.forward, vec3),
        yaw: number(spawn.yaw),
        tag: string(spawn.tag),
      };
    }),
    streetLens: {
      areaM2: number(object(source.streetLens).areaM2),
      faceFraction: number(object(source.streetLens).faceFraction),
    },
    lights: array(source.lights, (value): WorldManifest['lights'][number] => {
      const light = object(value);
      return {
        ...light,
        kind: string(light.kind),
        position: vec3(light.position),
        color: vec3(light.color),
        range: number(light.range),
        dayCd: number(light.dayCd),
        nightCd: number(light.nightCd),
      };
    }),
    buildings: optional(source.buildings, (value): WorldBuilding[] =>
      array(value, (value): WorldBuilding => {
        const building = object(value),
          spec = object(building.spec);
        return {
          ...building,
          spec: {
            ...spec,
            x: number(spec.x),
            z: number(spec.z),
            w: number(spec.w),
            d: number(spec.d),
            enterable: optional(spec.enterable, boolean),
            collapse: optional(spec.collapse, boolean),
            ruin: optional(spec.ruin, boolean),
            setback: optional(spec.setback, (value): { from: number | undefined } => {
              const setback = object(value);
              return { ...setback, from: optional(setback.from, number) };
            }),
          },
          floorY: optional(building.floorY, (value): number[] => array(value, number)),
          roofY: optional(building.roofY, number),
        };
      })
    ),
    volumes: optional(source.volumes, (value): WorldLadder[] =>
      array(value, (value): WorldLadder => {
        const volume = object(value);
        if (volume.kind !== 'ladder') throw new Error('[models] unsupported world volume');
        return {
          ...volume,
          kind: 'ladder',
          x: number(volume.x),
          z: number(volume.z),
          y0: number(volume.y0),
          y1: number(volume.y1),
          radius: number(volume.radius),
          nx: optional(volume.nx, number),
          nz: optional(volume.nz, number),
        };
      })
    ),
    WORLD: optional(source.WORLD, (value): WorldMarkerData => {
      const world = object(value);
      return { ...world, MARKERS: optional(world.MARKERS, parseWorldMarkers) };
    }),
    query: optional(source.query, (value): NonNullable<WorldManifest['query']> => {
      const query = object(value);
      return {
        ...query,
        street: optional(
          query.street,
          (value): NonNullable<NonNullable<WorldManifest['query']>['street']> => {
            const street = object(value);
            return {
              ...street,
              halfWidth: number(street.halfWidth),
              kerb: number(street.kerb),
              walkH: number(street.walkH),
              zMin: number(street.zMin),
              zMax: number(street.zMax),
            };
          }
        ),
        alleys: optional(
          query.alleys,
          (value): { rect: [number, number, number, number]; surface: string }[] =>
            array(value, (value): { rect: [number, number, number, number]; surface: string } => {
              const alley = object(value),
                rect = array(alley.rect, number);
              if (rect.length !== 4) throw new Error('[models] expected alley rectangle');
              return {
                ...alley,
                rect: [rect[0], rect[1], rect[2], rect[3]] as [number, number, number, number],
                surface: string(alley.surface),
              };
            })
        ),
      };
    }),
  };
}

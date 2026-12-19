// Query-only collision snapshots: copy used geometry, never live buffers or
// unused BVH capacity. Scratch remains worker-owned.
import { overlapsBounds, StaticWorld } from './bvh.ts';

const BUFFER_KEYS = [
  'pos',
  'nrm',
  'surface',
  'mask',
  'object',
  'triIndex',
  'nodeBounds',
  'nodeMeta',
  'triBounds',
] as const;
type BufferKey = (typeof BUFFER_KEYS)[number];

/** Query-only copy of a StaticWorld, sent to the AI attachment worker. */
export type QuerySnapshot = Pick<
  StaticWorld,
  BufferKey | 'version' | 'dirty' | 'nodeCount' | 'triCount'
> & { stackSize: number };

type SnapshotBuffer = QuerySnapshot[BufferKey];

function sameBuffer<T extends SnapshotBuffer>(value: unknown, source: T): value is T {
  return ArrayBuffer.isView(value) && value.constructor === source.constructor;
}

export async function querySnapshot(
  world: StaticWorld,
  current: () => boolean = (): boolean => true
): Promise<{ snapshot: QuerySnapshot; transfer: ArrayBuffer[]; bytes: number } | null> {
  const { version, nodeCount, triCount } = world;
  const valid = (): boolean =>
    current() &&
    !world.dirty &&
    world.version === version &&
    world.nodeCount === nodeCount &&
    world.triCount === triCount;
  const snapshot: QuerySnapshot = {
    version,
    dirty: false,
    nodeCount,
    triCount,
    stackSize: world._stackNode.length,
    // Private until all borrowed buffers have been replaced with copies.
    pos: world.pos,
    nrm: world.nrm,
    surface: world.surface,
    mask: world.mask,
    object: world.object,
    triIndex: world.triIndex,
    nodeBounds: world.nodeBounds,
    nodeMeta: world.nodeMeta,
    triBounds: world.triBounds,
  };
  const lengths = {
    pos: triCount * 9,
    nrm: triCount * 3,
    surface: triCount,
    mask: triCount,
    object: triCount,
    triIndex: triCount,
    nodeBounds: nodeCount * 6,
    nodeMeta: nodeCount * 2,
    triBounds: triCount * 6,
  };
  const transfer: ArrayBuffer[] = [];
  let bytes = 0;
  // Cooperative target, not a hard bound on allocation/GC or one copy chunk.
  let yieldAt = performance.now() + 2;
  function storeBuffer<K extends BufferKey>(name: K, copy: QuerySnapshot[K]): void {
    snapshot[name] = copy;
  }
  for (const name of BUFFER_KEYS) {
    const length = lengths[name];
    if (!valid()) return null;
    const source = world[name];
    const copy: unknown = Reflect.construct(source.constructor, [length]);
    if (!sameBuffer(copy, source)) throw new TypeError('invalid snapshot buffer constructor');
    for (let offset = 0; offset < length; offset += 65536) {
      if (!valid()) return null;
      copy.set(source.subarray(offset, Math.min(length, offset + 65536)), offset);
      if (performance.now() >= yieldAt) {
        await new Promise((resolve): ReturnType<typeof setTimeout> => setTimeout(resolve, 0));
        yieldAt = performance.now() + 2;
      }
    }
    storeBuffer(name, copy);
    if (!(copy.buffer instanceof ArrayBuffer))
      throw new TypeError('invalid snapshot transfer buffer');
    transfer.push(copy.buffer);
    bytes += copy.byteLength;
  }
  if (!valid()) return null;
  return { snapshot, transfer, bytes };
}

// A motor walk issues many overlapping sweeps and ground probes. Reuse the
// broad phase on the immutable snapshot, not the contacts or motor results.
class SnapshotWorld extends StaticWorld {
  private readonly nearby = new Int32Array(512);
  private readonly bounds = new Float64Array(6);
  private cachedMask: number | undefined;
  private count = 0;

  override queryAabb(
    minx: number,
    miny: number,
    minz: number,
    maxx: number,
    maxy: number,
    maxz: number,
    mask: number
  ): number {
    const b = this.bounds;
    let list: Int32Array = this.nearby;
    if (
      mask !== this.cachedMask ||
      minx < b[0] ||
      miny < b[1] ||
      minz < b[2] ||
      maxx > b[3] ||
      maxy > b[4] ||
      maxz > b[5]
    ) {
      // Leave room for the next few strides and their vertical step lift/drop.
      b[0] = minx - 0.25;
      b[1] = miny - 0.6;
      b[2] = minz - 0.25;
      b[3] = maxx + 0.25;
      b[4] = maxy + 0.6;
      b[5] = maxz + 0.25;
      this.cachedMask = mask;
      this.count = super.queryAabb(b[0], b[1], b[2], b[3], b[4], b[5], mask);
      if (this.count <= this.nearby.length)
        for (let i = 0; i < this.count; i++) this.nearby[i] = this._cand[i];
      // Filter this traversal in place; the write index never passes the read index.
      list = this._cand;
    } else if (this.count > this.nearby.length) {
      // In dense patches let the tree prune, rather than scanning a large list per probe.
      return super.queryAabb(minx, miny, minz, maxx, maxy, maxz, mask);
    }
    // Filter in BVH traversal order: equal-time sweeps and contact resolution depend on it.
    const cand = this._cand;
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      const tri = list[i];
      if (overlapsBounds(this.triBounds, tri * 6, minx, miny, minz, maxx, maxy, maxz))
        cand[n++] = tri;
    }
    return n;
  }
}

/** Rebuild a query-only world from a snapshot; its traversal scratch is the caller's own. */
export function restoreSnapshot(snapshot: QuerySnapshot): StaticWorld {
  const world = new SnapshotWorld();
  world.version = snapshot.version;
  world.dirty = snapshot.dirty;
  world.nodeCount = snapshot.nodeCount;
  world.triCount = snapshot.triCount;
  world.pos = snapshot.pos;
  world.nrm = snapshot.nrm;
  world.surface = snapshot.surface;
  world.mask = snapshot.mask;
  world.object = snapshot.object;
  world.triIndex = snapshot.triIndex;
  world.nodeBounds = snapshot.nodeBounds;
  world.nodeMeta = snapshot.nodeMeta;
  world.triBounds = snapshot.triBounds;
  world._stackNode = new Int32Array(snapshot.stackSize);
  world._stackT = new Float32Array(snapshot.stackSize);
  return world;
}

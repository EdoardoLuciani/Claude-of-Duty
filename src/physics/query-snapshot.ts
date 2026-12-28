// Query-only collision snapshots: copy used geometry, never live buffers or
// unused BVH capacity. Scratch remains worker-owned.
import { overlapsBounds, StaticWorld } from './bvh.ts';

type BufferKey =
  | 'pos'
  | 'nrm'
  | 'surface'
  | 'mask'
  | 'object'
  | 'triIndex'
  | 'nodeBounds'
  | 'nodeMeta'
  | 'triBounds';

/** Query-only copy of a StaticWorld, sent to the AI attachment worker. */
export type QuerySnapshot = Pick<
  StaticWorld,
  BufferKey | 'version' | 'dirty' | 'nodeCount' | 'triCount'
> & { stackSize: number };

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
  const transfer: ArrayBuffer[] = [];
  let bytes = 0;
  // Cooperative target, not a hard bound on allocation/GC or one copy chunk.
  let yieldAt = performance.now() + 2;
  async function copyArray<
    T extends
      | Float32Array<ArrayBuffer>
      | Uint8Array<ArrayBuffer>
      | Uint16Array<ArrayBuffer>
      | Int32Array<ArrayBuffer>
      | Uint32Array<ArrayBuffer>,
  >(
    source: { subarray(start: number, end: number): ArrayLike<number> },
    copy: T
  ): Promise<T | null> {
    if (!valid()) return null;
    for (let offset = 0; offset < copy.length; offset += 65536) {
      if (!valid()) return null;
      copy.set(source.subarray(offset, Math.min(copy.length, offset + 65536)), offset);
      if (performance.now() >= yieldAt) {
        await new Promise((resolve): ReturnType<typeof setTimeout> => setTimeout(resolve, 0));
        yieldAt = performance.now() + 2;
      }
    }
    transfer.push(copy.buffer);
    bytes += copy.byteLength;
    return copy;
  }

  const pos = await copyArray(world.pos, new Float32Array(triCount * 9));
  if (!pos) return null;
  const nrm = await copyArray(world.nrm, new Float32Array(triCount * 3));
  if (!nrm) return null;
  const surface = await copyArray(world.surface, new Uint8Array(triCount));
  if (!surface) return null;
  const mask = await copyArray(world.mask, new Uint16Array(triCount));
  if (!mask) return null;
  const object = await copyArray(world.object, new Int32Array(triCount));
  if (!object) return null;
  const triIndex = await copyArray(world.triIndex, new Uint32Array(triCount));
  if (!triIndex) return null;
  const nodeBounds = await copyArray(world.nodeBounds, new Float32Array(nodeCount * 6));
  if (!nodeBounds) return null;
  const nodeMeta = await copyArray(world.nodeMeta, new Int32Array(nodeCount * 2));
  if (!nodeMeta) return null;
  const triBounds = await copyArray(world.triBounds, new Float32Array(triCount * 6));
  if (!triBounds || !valid()) return null;

  return {
    snapshot: {
      version,
      dirty: false,
      nodeCount,
      triCount,
      stackSize: world._stackNode.length,
      pos,
      nrm,
      surface,
      mask,
      object,
      triIndex,
      nodeBounds,
      nodeMeta,
      triBounds,
    },
    transfer,
    bytes,
  };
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

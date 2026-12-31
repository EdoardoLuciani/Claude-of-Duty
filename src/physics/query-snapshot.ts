// Capsule-only collision snapshots: copy used geometry, never live buffers. Scratch remains
// worker-owned.
import { StaticWorld } from './static-world.ts';

type BufferKey = 'pos' | 'nrm' | 'surface' | 'mask' | 'object' | 'triBounds' | 'tree';

/** Query-only copy of a StaticWorld, sent to the AI attachment worker. */
export type QuerySnapshot = Pick<StaticWorld, BufferKey | 'triCount'>;

export async function querySnapshot(
  world: StaticWorld,
  current: () => boolean = (): boolean => true
): Promise<{ snapshot: QuerySnapshot; transfer: ArrayBuffer[] } | null> {
  const { triCount, tree } = world;
  const transfer: ArrayBuffer[] = [];
  // Cooperative target, not a hard bound on allocation/GC or one copy chunk.
  let yieldAt = performance.now() + 2;
  async function copyArray<
    T extends
      | Float32Array<ArrayBuffer>
      | Uint8Array<ArrayBuffer>
      | Uint16Array<ArrayBuffer>
      | Int32Array<ArrayBuffer>,
  >(
    source: { subarray(start: number, end: number): ArrayLike<number> },
    ArrayType: new (length: number) => T,
    length: number
  ): Promise<T> {
    // Once cancelled, the remaining arrays are never used: do not allocate them.
    const copy = new ArrayType(current() ? length : 0);
    for (let offset = 0; offset < copy.length; offset += 65536) {
      if (!current()) break;
      copy.set(source.subarray(offset, Math.min(copy.length, offset + 65536)), offset);
      if (performance.now() >= yieldAt) {
        await new Promise((resolve): ReturnType<typeof setTimeout> => setTimeout(resolve, 0));
        yieldAt = performance.now() + 2;
      }
    }
    transfer.push(copy.buffer);
    return copy;
  }

  const pos = await copyArray(world.pos, Float32Array, triCount * 9);
  const nrm = await copyArray(world.nrm, Float32Array, triCount * 3);
  const surface = await copyArray(world.surface, Uint8Array, triCount);
  const mask = await copyArray(world.mask, Uint16Array, triCount);
  const object = await copyArray(world.object, Int32Array, triCount);
  const triBounds = await copyArray(world.triBounds, Float32Array, triCount * 6);
  const nodesI32 = await copyArray(tree.nodesI32, Int32Array, tree.nodesI32.length);
  const refs = await copyArray(tree.refs, Int32Array, tree.refs.length);
  const origTri = await copyArray(tree.origTri, Int32Array, tree.origTri.length);
  // Cancelled snapshots stay cancelled, so this also covers copies cut short above.
  if (!current()) return null;

  return {
    snapshot: {
      triCount,
      pos,
      nrm,
      surface,
      mask,
      object,
      triBounds,
      tree: { nodesI32, nodesF32: new Float32Array(nodesI32.buffer), refs, origTri },
    },
    transfer,
  };
}

/** Rebuild a query-only world from a snapshot; its traversal scratch is the caller's own. It has no
 * ray planes, so it cannot trace rays. */
export function restoreSnapshot(
  snapshot: QuerySnapshot
): Omit<StaticWorld, 'raycast' | 'raycastAny'> {
  return Object.assign(new StaticWorld(), snapshot);
}

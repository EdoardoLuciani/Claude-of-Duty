/** The soldiers' map and trained network, as built by tools/build-assets.ts. */
import { claimAsset, prefetchAssets } from '../core/gltf-loader.ts';
import { SquadMap } from './squad-map.ts';

const MAP_URL = 'models/squads/squads.bin.gz';
const BRAIN_URL = 'models/squads/brain.bin';

export interface SquadAssets {
  map: SquadMap;
  /** The network's weights, for `splitLayers`. */
  weights: Float32Array;
}

/** Boot-only: start the downloads that `loadSquad` claims. */
export function prefetchSquad(): void {
  prefetchAssets([MAP_URL, BRAIN_URL]);
}

export async function loadSquad(): Promise<SquadAssets> {
  const [map, brain] = await Promise.all([claimAsset(MAP_URL), claimAsset(BRAIN_URL)]);
  const unzipped = new Blob([map]).stream().pipeThrough(new DecompressionStream('gzip'));
  return {
    map: new SquadMap(await new Response(unzipped).arrayBuffer()),
    weights: new Float32Array(brain),
  };
}

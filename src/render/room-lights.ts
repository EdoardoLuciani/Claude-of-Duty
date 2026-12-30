import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import ClusteredLightsNode from 'three/addons/tsl/lighting/ClusteredLightsNode.js';
import { positionWorld, select, step } from 'three/tsl';
import type { Camera, Light, Node } from 'three/webgpu';

/** Texel row and channel where Three keeps a spot's cone cosine, and -1 for a point light. */
const SPOT_ROW = 2;
const CONE = 3;
/** Above the whole world. */
const OPEN_SKY = 1e4;

/**
 * Clustered point lights that can stop at a ceiling. They cast no shadows, so a bulb would
 * otherwise light the roof and the rooms above it. A light opts in with the world height
 * `userData.ceiling`, at least one metre up: any cone cosine of -1 or below lights all round.
 */
class RoomLightsNode extends ClusteredLightsNode {
  override _updateLightsTexture(camera: Camera): void {
    super._updateLightsTexture(camera);
    const { data, width } = this._lightsTexture.image;
    this._lightSortOrder.forEach((index, i): void => {
      const light = this.clusteredLights[index];
      if ('isPointLight' in light)
        data[(width * SPOT_ROW + i) * 4 + CONE] = -(light.userData.ceiling ?? OPEN_SKY);
    });
  }

  override _getLightData(index: Node<'int'>): ReturnType<ClusteredLightsNode['_getLightData']> {
    const light = super._getLightData(index);
    const { spotOffset } = light;
    // Zero shuts a point light, which lets the light loop skip shading above its ceiling.
    const capped = step(positionWorld.y, spotOffset.negate()).negate();
    return { ...light, spotOffset: select(spotOffset.lessThan(0), capped, spotOffset) };
  }
}

export class RoomLighting extends ClusteredLighting {
  override createNode(lights: Light[] = []): RoomLightsNode {
    const { maxLights, tileSize, zSlices, maxLightsPerCluster } = this;
    return new RoomLightsNode(maxLights, tileSize, zSlices, maxLightsPerCluster).setLights(lights);
  }
}

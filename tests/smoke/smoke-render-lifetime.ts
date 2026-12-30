import assert from 'node:assert/strict';

import { Texture } from 'three';
import { texture, vec3 } from 'three/tsl';
import {
  type Node,
  PerspectiveCamera,
  RedFormat,
  RenderTarget,
  RGBAFormat,
  RGFormat,
  RTTNode,
  Scene,
} from 'three/webgpu';

import { createFogCompute } from '../../src/render/fog-compute-webgpu.ts';
import { createGradeLut } from '../../src/render/lut.ts';
import { createWorldViewPipeline } from '../../src/render/webgpu-pipeline.ts';
import { renderFixture } from '../lib/render-fixture.ts';

const grade = createGradeLut();
for (const effects of [false, true]) {
  const scene = new Scene(),
    view = new Scene(),
    camera = new PerspectiveCamera();
  const borrowed = new RenderTarget(1, 1);
  let borrowedDisposals = 0;
  borrowed.addEventListener('dispose', (): void => {
    borrowedDisposals++;
  });
  let fogged: Node | undefined;
  const graph = createWorldViewPipeline(renderFixture({}), scene, camera, view, camera, {
    effects,
    grade,
    fog: (): Node<'vec3'> => vec3(0),
    warp: (node): Node<'vec4'> => {
      fogged = node;
      return texture(borrowed.texture);
    },
    postPass: { asColorNode: (color): Node<'vec4'> => color, resize(): void {} },
    afterDepth(): void {},
  });
  // Only Low materialises its fog; the compute pass publishes a storage texture.
  assert.equal(fogged instanceof RTTNode, !effects);
  let fogDisposals = 0;
  if (fogged instanceof RTTNode)
    fogged.renderTarget!.addEventListener('dispose', (): void => {
      fogDisposals++;
    });
  assert.deepEqual(
    Object.keys(graph.prePass.getMRT()!.outputNodes).sort(),
    effects ? ['output', 'velocity'] : ['output'],
    'prepass needs no separate normal attachment'
  );
  assert.equal(graph.prePass.renderTarget.textures.length, effects ? 2 : 1);
  assert.equal(graph.linearDepth.value, graph.prePass.renderTarget.texture);
  assert.equal(graph.linearDepth.value.format, effects ? RGBAFormat : RedFormat);
  if (effects) assert.equal(graph.prePass.getTexture('velocity').format, RGFormat);
  assert.equal(
    graph.worldPass.renderTarget.depthTexture,
    graph.prePass.renderTarget.depthTexture!,
    'world lighting loads the opaque prepass depth'
  );
  let worldDisposals = 0;
  graph.worldPass.renderTarget.addEventListener('dispose', (): void => {
    worldDisposals++;
  });
  graph.dispose();
  assert.equal(fogDisposals, effects ? 0 : 1, 'dispose the created RTT exactly once');
  assert.equal(borrowedDisposals, 0, 'do not recursively destroy borrowed textures');
  assert.equal(worldDisposals, 1, 'explicit passes retain their own disposal');
  borrowed.dispose();
}
grade.dispose();

// Exercise the pinned compute API on fog compute nodes.
const fogDepth = new Texture();
const fog = createFogCompute((): Node<'vec3'> => vec3(0), texture(fogDepth), texture(fogDepth));
for (const node of fog.computeNodes) {
  assert.deepEqual(node.workgroupSize, [8, 8, 1]);
  assert.deepEqual(node.dispatchSize, [1, 1, 1]);
  assert.equal(node.count, null);
}
fog.dispose();
fogDepth.dispose();
console.log('frame graph owns converted RTTs, not borrowed textures');

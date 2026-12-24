import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import type { SystemId } from './context.ts';
import type { WorldManifest, WorldPrefetch } from './model-metadata.ts';
import { DEFAULT_PLAYABLE_MAP } from './playable-maps.ts';
import type { PlayableMap } from './playable-maps.ts';
export type { WorldPrefetch } from './model-metadata.ts';

const BASE = 'models';

/** Observe a prefetch so a rejection is not unhandled before the consumer awaits it. */
function watch<T>(promise: Promise<T>): Promise<T> {
  promise.catch((): void => {});
  return promise;
}

/** Loads the cooked world; soldiers and player weapons own their adapters. */
export class ModelSystem {
  declare loader: GLTFLoader;
  declare worldPrefetch: Promise<WorldPrefetch>;

  static readonly id = 'models';
  static readonly deps: SystemId[] = [];

  constructor(private readonly map: PlayableMap = DEFAULT_PLAYABLE_MAP) {}

  async init(): Promise<void> {
    this.loader = new GLTFLoader();
    this.worldPrefetch = watch(this._prefetchWorld());
  }

  async _prefetchWorld(): Promise<WorldPrefetch> {
    const base = [BASE, 'world', this.map.bundleDirectory].filter(Boolean).join('/');
    const manifest = await this._fetch(`${base}/level.json`, { cache: 'no-cache' });
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- exporter validates the selected map bundle.
    const meta: WorldManifest = await manifest.json();
    const { minimap, sky, nav, ...glb } = meta.assets;
    const minimapPng = watch(
      this._fetch(`${base}/${minimap}`).then((r): Promise<Blob> => r.blob())
    );
    const [visual, collision, skyBytes, navBytes] = await Promise.all([
      this._loadWorldGLB(`${base}/${glb.visual}`),
      this._loadWorldGLB(`${base}/${glb.collision}`),
      this._loadWorldBytes(`${base}/${sky}`),
      nav ? this._loadWorldBytes(`${base}/${nav}`) : undefined,
    ]);
    return { meta, visual, collision, skyBytes, navBytes, minimapPng };
  }

  async _fetch(url: string, init?: RequestInit): Promise<Response> {
    const response = await fetch(url, init);
    if (!response.ok) throw new Error(`[models] failed to load ${url}: HTTP ${response.status}`);
    return response;
  }

  async _loadWorldBytes(url: string): Promise<ArrayBuffer> {
    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new Error(`[models] failed to load ${url}: HTTP ${response.status}`);
    }
    const alreadyDecoded = response.headers.get('content-encoding')?.includes('gzip');
    if (!alreadyDecoded && typeof DecompressionStream === 'undefined') {
      throw new Error('[models] this browser cannot decompress world assets');
    }
    return alreadyDecoded
      ? await response.arrayBuffer()
      : await new Response(
          response.body.pipeThrough(new DecompressionStream('gzip'))
        ).arrayBuffer();
  }

  /** Only the scene: the parser would keep the source buffers alive for the whole session. */
  async _loadWorldGLB(url: string): Promise<THREE.Group> {
    const buffer = await this._loadWorldBytes(url);
    const { scene } = await this.loader.parseAsync(buffer, url.slice(0, url.lastIndexOf('/') + 1));
    return scene;
  }
}

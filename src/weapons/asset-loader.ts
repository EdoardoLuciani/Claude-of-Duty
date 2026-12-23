import { type CompressedTexture, LoaderUtils } from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type { Renderer } from 'three/webgpu';

type FeatureRenderer = Pick<Renderer, 'hasFeature'>;
interface LoaderSession {
  decoder: KTX2Loader;
  tail: Promise<void>;
  abort: AbortController;
  disposal: Promise<void> | null;
}
const sessions = new WeakMap<FeatureRenderer, LoaderSession>();
const prefetched = new Map<string, Promise<ArrayBuffer>>();
let prefetchAbort = new AbortController();

function download(url: string, init: RequestInit): Promise<ArrayBuffer> {
  const bytes = fetch(url, init).then(async (response): Promise<ArrayBuffer> => {
    if (!response.ok) throw new Error(`[weapons] failed to load ${url}: HTTP ${response.status}`);
    return response.arrayBuffer();
  });
  // Observed until a load awaits it in the parse queue.
  bytes.catch((): void => {});
  return bytes;
}

/** Start downloads before the weapon system's turn in boot; each URL's next load claims its
 * bytes. Low priority leaves the bandwidth to the world files the earlier systems await. */
export function prefetchWeaponGLTFs(urls: readonly string[]): void {
  prefetchAbort = new AbortController();
  const init: RequestInit = { priority: 'low', signal: prefetchAbort.signal };
  for (const url of urls) prefetched.set(url, download(url, init));
}

function sessionFor(renderer: FeatureRenderer): LoaderSession {
  return sessions.getOrInsertComputed(renderer, createSession);
}

function createSession(renderer: FeatureRenderer): LoaderSession {
  // The build serves three's transcoder files under the site's basis/ directory.
  const decoder = new KTX2Loader().setTranscoderPath('basis/').setWorkerLimit(2);
  // Our strict native Renderer has no isWebGPURenderer flag. Use the public
  // worker config rather than detectSupport()'s WebGL renderer branch.
  decoder.workerConfig = {
    astcSupported: renderer.hasFeature('texture-compression-astc'),
    bptcSupported: renderer.hasFeature('texture-compression-bc'),
    astcHDRSupported: false,
    etc1Supported: false,
    etc2Supported: false,
    dxtSupported: false,
    pvrtcSupported: false,
  };
  const postMessage = decoder.workerPool.postMessage.bind(decoder.workerPool);
  decoder.workerPool.postMessage = (
    message: unknown,
    transfer?: Transferable[]
  ): Promise<MessageEvent<unknown>> =>
    postMessage(message, transfer).then((event: MessageEvent<unknown>): MessageEvent<unknown> => {
      const reply = event.data;
      // The pinned loader reads success data before checking worker errors.
      if (
        typeof reply === 'object' &&
        reply !== null &&
        'type' in reply &&
        reply.type === 'error' &&
        'error' in reply
      )
        throw reply.error;
      return event;
    });
  return {
    decoder,
    tail: Promise.resolve(),
    abort: new AbortController(),
    disposal: null,
  };
}

/** Fetch immediately; only parsing/transcoding is queued to bound peak memory.
 * One renderer-scoped Basis worker pool survives across the whole boot batch.
 */
export function loadWeaponGLTF(renderer: FeatureRenderer, url: string): Promise<GLTF> {
  const session = sessionFor(renderer);
  const bytes = prefetched.get(url) ?? download(url, { signal: session.abort.signal });
  prefetched.delete(url);
  const loaded = session.tail.then(async (): Promise<GLTF> => {
    const data = await bytes;
    if (session.abort.signal.aborted) throw new Error('Weapon loader closed');
    return parseGLTF(session.decoder, data, LoaderUtils.extractUrlBase(url));
  });
  session.tail = loaded.then(
    (): void => {},
    (): void => {}
  );
  return loaded;
}

/** Called after boot loading, or on initialization failure/teardown. */
export function disposeWeaponLoader(renderer: FeatureRenderer): Promise<void> {
  // Boot claims every prefetch; drop and cancel any a failed or closed boot left behind.
  prefetched.clear();
  prefetchAbort.abort();
  const session = sessions.get(renderer);
  if (!session) return Promise.resolve();
  if (session.disposal) return session.disposal;
  session.abort.abort();
  session.disposal = (async (): Promise<void> => {
    await session.tail;
    // Do not decrement Three's active-loader count for PNG-only diagnostic loads.
    if (session.decoder.transcoderPending) {
      await session.decoder.transcoderPending.catch((): void => {});
      session.decoder.dispose();
    }
    sessions.delete(renderer);
  })();
  return session.disposal;
}

async function parseGLTF(decoder: KTX2Loader, data: ArrayBuffer, path: string): Promise<GLTF> {
  // Per-model callback scope only: this facade never initializes a transcoder
  // or starts workers. Late callbacks from a failed GLTF cannot contaminate the
  // next model's errors or enqueue work after this scope has closed.
  const textures = new KTX2Loader();
  textures.workerConfig = decoder.workerConfig;
  let closed = false;
  let completed = false;
  const closedError = new Error('Weapon texture scope closed');
  let textureFailed = false;
  let textureFailure: unknown;
  const pending: Promise<CompressedTexture>[] = [];
  const recordFailure = (error: unknown): void => {
    if (!textureFailed) {
      textureFailed = true;
      textureFailure = error;
    }
  };
  textures.parse = (buffer, onLoad, onError): void => {
    if (closed) {
      onError?.(closedError);
      return;
    }
    const task = new Promise<CompressedTexture>((resolve, reject): void => {
      decoder.parse(buffer, resolve, reject);
    });
    pending.push(task);
    void task.then(
      (texture): void => {
        if (!closed) onLoad?.(texture);
      },
      (error: unknown): void => {
        recordFailure(error);
        onError?.(error);
      }
    );
  };
  const loadTexture = textures.load.bind(textures);
  textures.load = (source, onLoad, onProgress, onError): void => {
    if (closed) {
      onError?.(closedError);
      return;
    }
    loadTexture(source, onLoad, onProgress, (error): void => {
      recordFailure(error);
      onError?.(error);
    });
  };
  try {
    const gltf = await new GLTFLoader()
      .setMeshoptDecoder(MeshoptDecoder)
      .setKTX2Loader(textures)
      .parseAsync(data, path);
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- set by the KTX2 loader callback
    if (textureFailed) throw textureFailure;
    completed = true;
    return gltf;
  } finally {
    closed = true;
    const results = await Promise.allSettled(pending);
    if (!completed)
      for (const result of results) if (result.status === 'fulfilled') result.value.dispose();
  }
}

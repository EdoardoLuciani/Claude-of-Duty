/**
 * Bun bundler and servers: `bun build/bun.ts dev|build|preview [--port N]`.
 * dev and build first run the Bun asset tasks (tools/build-assets.ts, which honours
 * OW_SKIP_ASSETS); preview serves the existing dist/. Dev plugins live in bunfig.toml.
 * Env: OW_NO_HMR=1 disables dev HMR.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import plugin from './bun-plugin.ts';
import { revision } from './revision.ts';

const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const PUBLIC = join(ROOT, 'public');
// KTX2Loader's transcoder, served at /basis/ (src/core/gltf-loader.ts).
const BASIS = join(ROOT, 'node_modules/three/examples/jsm/libs/basis');
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string' } },
});
const [command] = positionals;

function runAssetTasks(): void {
  const { status, error } = spawnSync(process.execPath, ['tools/build-assets.ts'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (status !== 0) {
    console.error(`[assets] build-assets.ts failed (${error?.message ?? `exit ${status}`})`);
    process.exit(1);
  }
}

/** Static file under `dir`; refuses paths that escape it. */
async function serveStatic(dir: string, pathname: string): Promise<Response> {
  let path = '';
  try {
    path = normalize(join(dir, decodeURIComponent(pathname)));
  } catch {
    // Malformed percent-encoding: treat as not found rather than a handler error.
  }
  const file = path.startsWith(dir + sep) ? Bun.file(path) : null;
  return file && (await file.exists())
    ? new Response(file)
    : new Response('Not found', { status: 404 });
}

function listen(
  defaultPort: number,
  options: Pick<Bun.Serve.Options<undefined>, 'development'> & {
    routes: Record<string, Bun.HTMLBundle | Response>;
    fetch: (request: Request) => Promise<Response>;
  }
): void {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: Number(values.port ?? defaultPort),
    ...options,
  });
  console.log(`[${command}] ${server.url.href}`);
}

if (command === 'build') {
  const start = performance.now();
  runAssetTasks();
  rmSync(DIST, { recursive: true, force: true });
  // Bun.build rejects with the build logs on failure, which exits non-zero.
  const result = await Bun.build({
    entrypoints: [join(ROOT, 'index.html')],
    outdir: DIST,
    target: 'browser',
    minify: true,
    splitting: true,
    naming: { chunk: 'assets/[name]-[hash].[ext]', asset: 'assets/[name]-[hash].[ext]' },
    define: { 'import.meta.BUILD_REVISION': JSON.stringify(revision()) },
    plugins: [plugin],
  });
  // Bun has no public/ convention: copy it verbatim, as served in dev.
  cpSync(PUBLIC, DIST, { recursive: true });
  cpSync(BASIS, join(DIST, 'basis'), { recursive: true });
  await Bun.write(join(DIST, 'LICENSE.txt'), Bun.file(join(ROOT, 'LICENSE')));
  const bytes = result.outputs.reduce((sum, output): number => sum + output.size, 0);
  console.log(
    `[build] ${result.outputs.length} files, ${(bytes / 2 ** 20).toFixed(1)} MiB + public/ ` +
      `in ${((performance.now() - start) / 1000).toFixed(1)}s`
  );
} else if (command === 'dev') {
  runAssetTasks();
  const { default: html } = await import('../index.html');
  listen(5173, {
    routes: { '/': html, '/index.html': html },
    development: { hmr: !process.env.OW_NO_HMR },
    fetch: async ({ url }): Promise<Response> => {
      const { pathname } = new URL(url);
      // Asked per page load: the code can change while the server runs.
      if (pathname === '/revision') return new Response(revision());
      return pathname.startsWith('/basis/')
        ? serveStatic(BASIS, pathname.slice('/basis'.length))
        : serveStatic(PUBLIC, pathname);
    },
  });
} else if (command === 'preview') {
  listen(4173, {
    routes: { '/': new Response(Bun.file(join(DIST, 'index.html'))) },
    fetch: ({ url }): Promise<Response> => serveStatic(DIST, new URL(url).pathname),
  });
} else {
  console.error('usage: bun build/bun.ts dev|build|preview [--port N]');
  process.exit(2);
}

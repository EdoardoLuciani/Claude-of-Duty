/**
 * Bundles `new URL('<file>.ts', import.meta.url)` targets (workers and the energy
 * worklet) into one hashed ES module each, for the dev server (bunfig.toml) and
 * `build/bun.ts build`.
 * Sources stay raw ES modules that Bun smoke tests import unchanged.
 * Build URLs resolve against the importing chunk; dev HMR uses the page instead
 * because its import.meta.url may be a file URL.
 * Dev bundles each target once per load: restart `bun run dev` after editing one.
 */
import { dirname, resolve } from 'node:path';

import type { BunPlugin, OnLoadResult, OnResolveResult } from 'bun';

const PATTERN = /new URL\(\s*'([^']+)\.ts',\s*import\.meta\.url\s*\)/g;

/** A subprocess, because Bun ≤1.5.0 deadlocks on Bun.build() inside a dev-server plugin callback. */
async function bundle(entry: string, minify: boolean): Promise<string> {
  const child = Bun.spawn(
    [
      process.execPath,
      'build',
      entry,
      '--target=browser',
      '--format=esm',
      ...(minify ? ['--minify'] : []),
    ],
    { stdout: 'pipe', stderr: 'pipe' }
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`[bundle] ${entry} failed:\n${stderr}`);
  return stdout;
}

const plugin: BunPlugin = {
  name: 'claude-of-duty',
  setup(build): void {
    const minify = !!build.config.minify;
    const urlBase = build.config.outdir ? 'import.meta.url' : 'location.href';
    // `ow-bundle:<entry>.js` names the emitted asset; it loads from <entry>.ts.
    build.onResolve({ filter: /^ow-bundle:/ }, ({ path }): OnResolveResult => ({
      path: path.slice('ow-bundle:'.length),
      namespace: 'ow-bundle',
    }));
    build.onLoad(
      { filter: /.*/, namespace: 'ow-bundle' },
      async ({ path }): Promise<OnLoadResult> => ({
        contents: await bundle(path.replace(/\.js$/, '.ts'), minify),
        loader: 'file',
      })
    );
    // A dev-server rebuild drops the import's `type: 'text'` and would serve the file's URL.
    build.onLoad({ filter: /\.wgsl$/ }, async ({ path }): Promise<OnLoadResult> => ({
      contents: await Bun.file(path).text(),
      loader: 'text',
    }));
    build.onLoad({ filter: /[\\/]src[\\/].*\.ts$/ }, async ({ path }): Promise<OnLoadResult> => {
      const source = await Bun.file(path).text();
      const imports: string[] = [];
      const contents = source.replace(PATTERN, (match: string, spec: string): string => {
        const asset = `ow-bundle:${resolve(dirname(path), spec)}.js`;
        const name = `__bundle${imports.length}`;
        imports.push(`import ${name} from ${JSON.stringify(asset)};`);
        // Keep the match's line breaks so later lines (and sourcemaps) stay aligned.
        const breaks = '\n'.repeat(match.split('\n').length - 1);
        return `new URL(${name}, ${urlBase}${breaks})`;
      });
      // Prepended on the first source line, again keeping line numbers.
      return imports.length ? { contents: imports.join(' ') + contents, loader: 'ts' } : undefined;
    });
  },
};

export default plugin;

import { type ChildProcess, spawn, type StdioOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Browser, chromium, type LaunchOptions, type Page } from 'playwright';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolveOpen): void => {
    const socket = net.connect({ port, host: '127.0.0.1' }, (): void => {
      socket.destroy();
      resolveOpen(true);
    });
    socket.once('error', (): void => resolveOpen(false));
    socket.setTimeout(400, (): void => {
      socket.destroy();
      resolveOpen(false);
    });
  });
}

export function freePort(): number {
  const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data(): void {} } });
  server.stop(true);
  return server.port;
}

interface DevServerOptions {
  port?: number;
  root?: string;
  stdio?: StdioOptions;
  preview?: boolean;
}
/** Start one HMR-free Bun dev (or preview) server, or share the one already on the requested port
 * and return no `server`. The default is PORT, else an unused port, so a run never picks up another
 * worktree's server by accident.
 * Dev generates assets before listening, so allow minutes and show build progress.
 * OW_STARTUP_TIMEOUT_MS overrides the default 15-minute startup deadline. */
export async function ensureDevServer({
  port = Number(process.env.PORT ?? freePort()),
  root = REPO_ROOT,
  // Keep capture/profile JSON on stdout; asset/server progress goes to stderr.
  stdio = ['ignore', 2, 2],
  preview = false,
}: DevServerOptions = {}): Promise<{ port: number; server: ChildProcess | null }> {
  if (await portOpen(port)) return { port, server: null };
  const timeoutMs = Number(process.env.OW_STARTUP_TIMEOUT_MS ?? 15 * 60 * 1000);

  const server = spawn(
    process.execPath,
    ['build/bun.ts', preview ? 'preview' : 'dev', '--port', String(port)],
    {
      cwd: root,
      stdio,
      env: { ...process.env, OW_NO_HMR: '1' },
    }
  );
  let startupError: Error | null = null;
  server.once('error', (error): void => {
    startupError = error;
  });
  server.once('exit', (code, signal): void => {
    startupError = new Error(
      signal ? `dev server exited on ${signal}` : `dev server exited with code ${code}`
    );
  });

  const deadline = performance.now() + timeoutMs;
  while (!startupError && performance.now() < deadline) {
    await new Promise<void>((resolveWait): void => {
      setTimeout(resolveWait, Math.min(250, Math.max(0, deadline - performance.now())));
    });
    if (startupError) break;
    if (performance.now() < deadline && (await portOpen(port))) return { port, server };
  }

  if (server.exitCode === null && server.signalCode === null) server.kill();
  throw (
    startupError ?? new Error(`dev server failed to start on port ${port} after ${timeoutMs} ms`)
  );
}

/** Collect page errors and console errors into `errors`. */
export function collectBrowserErrors(page: Pick<Page, 'on'>, errors: string[]): void {
  page.on('pageerror', (error): void => {
    errors.push(error.message);
  });
  page.on('console', (message): void => {
    if (message.type() === 'error') errors.push(message.text());
  });
}

export function stopDevServer(server: ChildProcess | null | undefined): void {
  if (server?.exitCode === null && server.signalCode === null) server.kill();
}

/** Metal on macOS, D3D11 on Windows, Vulkan on Linux with a DRM node. Empty
 *  in CI (no /dev/dri) so Chromium keeps SwiftShader. */
function gpuAngleArgs(): string[] {
  if (process.platform === 'darwin') return ['--use-angle=metal'];
  if (process.platform === 'win32') return ['--use-angle=d3d11'];
  if (existsSync('/dev/dri/renderD128')) {
    // Without a Vulkan surface, headless screenshots of a WebGPU canvas come out black.
    return ['--use-angle=vulkan'];
  }
  return [];
}

/**
 * Launch Chromium with the local GPU backend. Prefer Playwright's managed
 * binary, but fall back to a system browser when package and browser revisions
 * are temporarily out of sync (common after bun install in headless CI).
 */
export async function launchChromium(options: LaunchOptions = {}): Promise<Browser> {
  const launch = {
    ...options,
    args: [
      ...gpuAngleArgs(),
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--mute-audio',
      ...(process.platform === 'linux' ? ['--enable-features=Vulkan'] : []),
      ...(options.args ?? []),
    ],
  };
  if (launch.executablePath) return chromium.launch(launch);

  const managed = chromium.executablePath();
  if (existsSync(managed)) return chromium.launch(launch);

  const candidates = [
    process.env.CHROMIUM_PATH,
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
  ].filter((path): path is string => typeof path === 'string');
  const executablePath = candidates.find((path): boolean => existsSync(path));
  if (!executablePath) return chromium.launch(launch); // retain Playwright's useful install error
  return chromium.launch({ ...launch, executablePath });
}

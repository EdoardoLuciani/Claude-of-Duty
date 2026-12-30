import { test } from 'bun:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ensureDevServer, stopDevServer } from '../../tools/lib/browser-harness.ts';

test('browser startup respects deadlines, reuses a server and cleans up', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'cod-browser-startup-'));
  const previousTimeout = process.env.OW_STARTUP_TIMEOUT_MS;
  let server: ChildProcess | null = null;
  const wait = (ms: number): Promise<void> =>
    new Promise((resolve): void => {
      setTimeout(resolve, ms);
    });

  async function unusedPort(): Promise<number> {
    const socket = net.createServer();
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const address = socket.address();
    assert(address && typeof address !== 'string');
    const closed = once(socket, 'close');
    socket.close();
    await closed;
    return address.port;
  }

  try {
    mkdirSync(join(directory, 'build'));
    const entry = join(directory, 'build/bun.ts');
    const delayedServer = (delay: number): void => {
      // Real external Bun process: model asset work that finishes before listening.
      writeFileSync(
        entry,
        `import net from 'node:net';
if (process.env.OW_NO_HMR !== '1') process.exit(9);
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
setTimeout(() => net.createServer(socket => socket.end()).listen(port, '127.0.0.1'), ${delay});
`
      );
    };
    const port = await unusedPort();
    process.env.OW_STARTUP_TIMEOUT_MS = '3000';
    delayedServer(150);
    server = await ensureDevServer({ port, root: directory, stdio: 'ignore' });
    assert(server, 'slow preparation is allowed within the configured deadline');
    assert.equal(
      await ensureDevServer({ port, root: join(directory, 'absent') }),
      null,
      'reuse an existing listener without starting another process'
    );
    const exited = once(server, 'exit');
    stopDevServer(server);
    await exited;
    server = null;

    process.env.OW_STARTUP_TIMEOUT_MS = '80';
    delayedServer(500);
    await assert.rejects(
      ensureDevServer({ port, root: directory, stdio: 'ignore' }),
      /failed to start.*after 80 ms/
    );
    await wait(600);
    // The next startup must launch the fixture and report its exit, not reuse a leaked listener.

    process.env.OW_STARTUP_TIMEOUT_MS = '3000';
    for (const code of [0, 7]) {
      writeFileSync(entry, `process.exit(${code});\n`);
      await assert.rejects(
        ensureDevServer({ port, root: directory, stdio: 'ignore' }),
        new RegExp(`dev server exited with code ${code}`)
      );
    }
  } finally {
    if (server) {
      const exited = once(server, 'exit');
      stopDevServer(server);
      await exited;
    }
    if (previousTimeout === undefined) delete process.env.OW_STARTUP_TIMEOUT_MS;
    else process.env.OW_STARTUP_TIMEOUT_MS = previousTimeout;
    rmSync(directory, { recursive: true, force: true });
  }
});

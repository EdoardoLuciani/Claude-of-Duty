import { Database, SQLiteError } from 'bun:sqlite';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Write through a temporary file so readers never see partial data. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

/** A SQLite write transaction claims the lock atomically and releases it on close or
 * process exit. Never unlink the database: all waiters must lock the same file. */
export async function withLock(
  file: string,
  { label, timeoutMs, pollMs }: { label: string; timeoutMs: number; pollMs: number },
  fn: () => Promise<void>
): Promise<void> {
  mkdirSync(dirname(file), { recursive: true });
  using db = new Database(file);
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    try {
      db.run('BEGIN IMMEDIATE');
      break;
    } catch (error) {
      if (!(error instanceof SQLiteError) || error.code !== 'SQLITE_BUSY') throw error;
      if (performance.now() >= deadline)
        throw new Error(`[${label}] timed out waiting for exporter lock: ${file}`, {
          cause: error,
        });
      await Bun.sleep(pollMs);
    }
  }
  await fn();
}

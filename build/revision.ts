/** Names the code in this checkout, for telemetry and profiles. */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

/** The commit, with a hash of any uncommitted work, so that two dirty builds can be told apart. */
export function revision(): string {
  const options: ExecFileSyncOptionsWithStringEncoding = {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  };
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], options).trim();
    const diff = execFileSync('git', ['diff', 'HEAD', '--binary'], options);
    const untracked = ['ls-files', '--others', '--exclude-standard', '-z'];
    const added = execFileSync('git', untracked, options).split('\0').filter(Boolean);
    if (!diff && !added.length) return head;
    const hash = createHash('sha256').update(diff);
    for (const file of added) {
      hash.update(file);
      // Git also lists links to folders, broken links and nested repositories.
      const path = resolve(ROOT, file);
      if (statSync(path, { throwIfNoEntry: false })?.isFile()) hash.update(readFileSync(path));
    }
    return `${head}+dirty.${hash.digest('hex').slice(0, 12)}`;
  } catch {
    return 'unknown'; // Source archives need not include Git metadata or the Git binary.
  }
}

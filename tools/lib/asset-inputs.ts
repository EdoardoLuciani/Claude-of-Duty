/** Input closure and hash for Blender asset steps; `tools/build-assets.ts` keys its cache on these. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

// Git may check text out with CRLF; unchanged sources must not require Blender.
const canonicalText = (bytes: Buffer): Buffer =>
  Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));

function listFiles(root: string, path: string): string[] {
  const abs = join(root, path);
  if (!statSync(abs).isDirectory()) return [path];
  return readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter(
      (entry): boolean =>
        entry.isFile() && !entry.name.endsWith('.md') && !entry.parentPath.includes('__pycache__')
    )
    .map((entry): string => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

const PYTHON_IMPORT = /^\s*(?:from|import)\s+(\.?)(\w+)(?:\.(\w+))?/gm;

/** Blender build inputs plus the `tools/blender` and sibling modules their build scripts
 * import, transitively, so a build never lists the helper modules it uses. Checks beside
 * a build are not followed. */
export function blenderInputFiles(root: string, inputs: readonly string[]): string[] {
  const files = new Set(inputs.flatMap((path): string[] => listFiles(root, path)));
  const scripts = new Set(
    inputs
      .map((path): string => (path.endsWith('.py') ? path : `${path}/build.py`))
      .filter((path): boolean => existsSync(join(root, path)))
  );
  // Set iteration also visits the modules added while scanning.
  for (const script of scripts) {
    for (const [, dot, name, member] of readFileSync(join(root, script), 'utf8').matchAll(
      PYTHON_IMPORT
    )) {
      // Recipes import siblings by bare name (`from bake import ...`); packages use `from .surfaces`.
      const sibling = `${dirname(script)}/${name}.py`;
      const module = member ? `tools/blender/${name}/${member}.py` : undefined;
      const candidates = dot ? [sibling] : [`tools/blender/${name}.py`, sibling, module];
      for (const path of candidates) {
        if (!path || !existsSync(join(root, path))) continue;
        files.add(path);
        scripts.add(path);
      }
    }
  }
  // The one helper that reads committed data: its fonts are inputs too.
  if (files.has('tools/blender/marking_font.py'))
    for (const font of listFiles(root, 'tools/blender/marking_fonts')) files.add(font);
  return [...files];
}

/** Hash of `header` and the files, in order. Known text inputs are LF-normalized;
 * fonts, blends and other binaries are byte-exact. */
export function hashAssetInputs(
  root: string,
  header: readonly string[],
  files: readonly string[]
): string {
  const hash = createHash('sha256').update(header.join('\0'));
  for (const path of files) {
    const bytes = readFileSync(join(root, path));
    hash
      .update(path)
      .update('\0')
      .update(/\.(?:py|ts|json|txt)$/.test(path) ? canonicalText(bytes) : bytes)
      .update('\0');
  }
  return hash.digest('hex');
}

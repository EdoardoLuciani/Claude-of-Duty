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

// `import a, b`, `from .a import b` and `from a.b import (c, d)`, also after `;` or `:`.
const PYTHON_IMPORT = /(?:^|[;:])\s*(?:from\s+(\.?)([\w.]*)\s*)?\bimport\b\s*(\([^)]*\)|[^\n;]+)/gm;
// A comment may hold a `)`, and a backslash continues the line.
const PYTHON_NOISE = /#.*|\\\r?\n/g;

/** A step's inputs plus every `tools/blender` or sibling module its Blender `entries` import,
 * transitively, so a build never lists the helper modules it uses. Other Python files in an
 * input directory, such as checks, are not inputs. */
export function blenderInputFiles(
  root: string,
  inputs: readonly string[],
  entries: readonly string[]
): string[] {
  const scripts = new Set(entries);
  // Set iteration also visits the modules added while scanning.
  for (const script of scripts) {
    const source = readFileSync(join(root, script), 'utf8').replace(PYTHON_NOISE, '');
    for (const [, dot, from, names] of source.matchAll(PYTHON_IMPORT)) {
      // `from a import b` is module `a` or `a/b`. Words that name no file, like `as`, drop out below.
      const members = names.match(/[\w.]+/g) ?? [];
      const modules = from ? [from, ...members.map((name): string => `${from}.${name}`)] : members;
      for (const module of modules) {
        const file = `${module.replaceAll('.', '/')}.py`;
        // Recipes import siblings by bare name (`from bake import ...`); packages use `from .surfaces`.
        const sibling = `${dirname(script)}/${file}`;
        for (const path of dot ? [sibling] : [`tools/blender/${file}`, sibling])
          if (existsSync(join(root, path))) scripts.add(path);
      }
    }
  }
  const listed = inputs.flatMap((path): string[] => listFiles(root, path));
  const files = [...new Set([...listed, ...scripts])].filter(
    (file): boolean => !file.endsWith('.py') || file.endsWith('/__init__.py') || scripts.has(file)
  );
  // The one helper that reads committed data: its fonts are inputs too.
  if (scripts.has('tools/blender/marking_font.py'))
    files.push(...listFiles(root, 'tools/blender/marking_fonts'));
  return files;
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

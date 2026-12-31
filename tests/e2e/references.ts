/** Compares the staged captures with the committed images in tests/e2e/references/. */
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

const WIDTH = 1280;
const HEIGHT = 720;
/** Pixels that may differ within any 32-pixel square. The FPS counter and another GPU's rounding
 * reach about 100; a sun 20% dimmer or a missing normal map passes 200. */
const ALLOWED = 150;

/** Compare shots/e2e/<name>.png with its reference and return what is wrong, if anything.
 * `update` replaces a reference that is missing or no longer matches. */
export async function checkReference(name: string, update: boolean): Promise<string | null> {
  const reference = `tests/e2e/references/${name}.webp`;
  // Encoding both sides the same way keeps compression out of the difference.
  const actual = await new Bun.Image(`shots/e2e/${name}.png`)
    .resize(WIDTH, HEIGHT)
    .webp({ quality: 90 })
    .bytes();
  let problem = `${reference} is missing`;
  if (await Bun.file(reference).exists()) {
    const [before, after] = await Promise.all(
      [reference, actual].map(async (image): Promise<PNG> =>
        PNG.sync.read(await new Bun.Image(image).png().buffer())
      )
    );
    const diff = new PNG({ width: WIDTH, height: HEIGHT });
    const changed = pixelmatch(before.data, after.data, diff.data, WIDTH, HEIGHT, {
      threshold: 0.04,
      windowSize: 32,
    });
    if (changed <= ALLOWED) return null;
    const out = `shots/e2e/${name}-diff.png`;
    await Bun.write(out, PNG.sync.write(diff));
    problem = `differs from ${reference} (${changed} pixels in one spot, ${ALLOWED} allowed): ${out}`;
  }
  if (!update) return `${problem}\nIf intended: bun run test:e2e --update`;
  await Bun.write(reference, actual);
  console.log(`updated ${reference}`);
  return null;
}

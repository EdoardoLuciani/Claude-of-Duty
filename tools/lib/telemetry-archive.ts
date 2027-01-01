import { TELEMETRY_FORMAT, type TelemetryRun } from '../../src/dev/telemetry/format.ts';

/** The runs of an exported telemetry archive, in the order played. */
export async function readTelemetry(path: string): Promise<TelemetryRun[]> {
  const files = await new Bun.Archive(await Bun.file(path).bytes()).files();
  const runs: TelemetryRun[] = [];
  for (const [name, file] of files) {
    if (!/^run-\d+\.json$/.test(name)) continue;
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- the recorder wrote it; the format number is checked below.
    const run: TelemetryRun = await file.json();
    if (run.meta.format !== TELEMETRY_FORMAT)
      throw new Error(
        `${path} has format ${run.meta.format}; this checkout reads ${TELEMETRY_FORMAT}`
      );
    runs.push(run);
  }
  if (!runs.length)
    throw new Error(`${path} has no runs: it is older than this format, or no archive`);
  return runs.sort((a, b): number => a.meta.run - b.meta.run);
}

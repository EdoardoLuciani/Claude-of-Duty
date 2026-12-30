/** Authored clip durations and gameplay event timelines. */

interface ClipEvent {
  t: number;
  name: string;
}

export interface Clip {
  name: string;
  duration: number;
  events: ClipEvent[];
}

type ManifestClips = Record<
  string,
  { duration: number; events: { time: number; event: string }[] }
>;

/** Keep authored durations and ordered event beats for native weapon aliases. */
export function buildManifestClips(
  aliases: Record<string, string>,
  manifest: ManifestClips
): Record<string, Clip> {
  const clips: Record<string, Clip> = {};
  for (const [name, source] of Object.entries(aliases)) {
    const info = manifest[source] as ManifestClips[string] | undefined;
    // Aliases name authored asset clips; a missing one is an asset/alias mismatch.
    if (!info) throw new Error(`[weapons] animation manifest has no clip '${source}'`);
    clips[name] = {
      name,
      duration: info.duration,
      events: info.events.map((ev): ClipEvent => ({ t: ev.time, name: ev.event })),
    };
  }
  return clips;
}

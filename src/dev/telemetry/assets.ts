/** What the game loads its models and sounds from. */
const ASSET_PATH = /\/(?:models|audio)\//;

/** Fingerprint the models and sounds this page loaded, from the browser's own copies. */
export async function hashAssets(): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  if (!isSecureContext) return hashes; // Plain http from another machine has no hashing.
  for (const { name } of performance.getEntriesByType('resource')) {
    const { origin, pathname } = new URL(name);
    if (origin !== location.origin || !ASSET_PATH.test(pathname) || pathname in hashes) continue;
    try {
      const response = await fetch(name, { cache: 'force-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      hashes[pathname] = new Uint8Array(digest).toHex().slice(0, 12);
    } catch (error) {
      console.warn(`[telemetry] could not hash ${pathname}`, error);
    }
  }
  return hashes;
}

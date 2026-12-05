export const ANALYTICS_ORIGIN = 'https://claudeofduty.dev';

type GameEvent = 'landing_viewed' | 'game_started';

export function isGameEvent(event: string | null): event is GameEvent {
  return event === 'landing_viewed' || event === 'game_started';
}

const sent = new Set<GameEvent>();

export function recordGameEvent(event: GameEvent): void {
  if (
    location.origin !== ANALYTICS_ORIGIN ||
    ('globalPrivacyControl' in navigator && navigator.globalPrivacyControl === true) ||
    sent.has(event)
  )
    return;

  sent.add(event);
  const key = `cod:analytics:${event}`;
  try {
    if (sessionStorage.getItem(key) !== null) return;
    sessionStorage.setItem(key, '1');
  } catch {
    // Storage restrictions are fine: still deduplicate within the document.
  }
  void fetch(`/api/analytics?event=${event}`, {
    method: 'POST',
    credentials: 'omit',
    keepalive: true,
  }).catch((): void => {});
}

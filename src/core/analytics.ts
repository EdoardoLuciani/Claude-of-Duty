export const ANALYTICS_ORIGIN = 'https://claudeofduty.dev';

type GameEvent = 'landing_viewed' | 'game_started';

export function isGameEvent(event: string | null): event is GameEvent {
  return event === 'landing_viewed' || event === 'game_started';
}

let landingCounted = false;

export function recordGameEvent(event: GameEvent): void {
  if (location.origin !== ANALYTICS_ORIGIN) return;

  if (event === 'landing_viewed') {
    if (landingCounted) return;
    landingCounted = true;
    const key = 'cod:analytics:landing_viewed';
    try {
      if (sessionStorage.getItem(key) !== null) return;
      sessionStorage.setItem(key, '1');
    } catch {
      // Storage restrictions are fine: still deduplicate within the document.
    }
  }
  void fetch(`/api/analytics?event=${event}`, {
    method: 'POST',
    credentials: 'omit',
    keepalive: true,
  }).catch((): void => {});
}

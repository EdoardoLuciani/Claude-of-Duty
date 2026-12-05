type GameEvent = 'landing_viewed' | 'game_started';

/** Fire-and-forget; only the production Pages binding records it. */
export function recordGameEvent(event: GameEvent): void {
  void fetch(`/api/analytics?event=${event}`, {
    method: 'POST',
    credentials: 'omit',
    keepalive: true,
  }).catch((): void => {});
}

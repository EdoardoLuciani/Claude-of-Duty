type GameEvent = 'landing_viewed' | 'game_started';

/** Only the production Pages binding records it. */
export function recordGameEvent(event: GameEvent): void {
  navigator.sendBeacon(`/api/analytics?event=${event}`);
}

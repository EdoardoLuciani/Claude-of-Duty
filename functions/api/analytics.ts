const EVENTS = new Set(['landing_viewed', 'game_started']);

type AnalyticsContext = {
  request: Request;
  // Bound only on production; previews and local runs accept and drop events.
  env: { GAME_ANALYTICS?: { writeDataPoint(point: { blobs: string[] }): void } };
};

export function onRequestPost({ request, env }: AnalyticsContext): Response {
  const event = new URL(request.url).searchParams.get('event');
  if (event === null || !EVENTS.has(event)) return new Response(null, { status: 400 });
  env.GAME_ANALYTICS?.writeDataPoint({ blobs: [event] });
  return new Response(null, { status: 204 });
}

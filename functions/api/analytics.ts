import { ANALYTICS_ORIGIN, isGameEvent } from '../../src/core/analytics.ts';

type AnalyticsContext = {
  request: Request;
  env: {
    GAME_ANALYTICS: {
      writeDataPoint(point: { blobs: string[] }): void;
    };
  };
};

export function onRequest({ request, env }: AnalyticsContext): Response {
  const url = new URL(request.url);
  if (url.origin !== ANALYTICS_ORIGIN) return new Response(null, { status: 404 });
  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (request.headers.get('Origin') !== url.origin) return new Response(null, { status: 403 });
  if (request.headers.get('Sec-GPC') === '1') return new Response(null, { status: 204 });

  const event = url.searchParams.get('event');
  if (!isGameEvent(event)) return new Response(null, { status: 400 });
  env.GAME_ANALYTICS.writeDataPoint({ blobs: [event] });
  return new Response(null, { status: 204 });
}

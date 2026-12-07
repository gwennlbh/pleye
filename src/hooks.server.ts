import type { Handle } from '@sveltejs/kit/hooks';
import { recordRequest } from '#lib/server/metrics.js';

/**
 * Server-side request logging + metrics.
 *
 * Every request is logged (method, path, status, duration) so hot or slow
 * endpoints are easy to spot, and recorded as Prometheus metrics (request
 * volume + duration) served at `GET /metrics`. Remote-function calls are
 * included and labelled `route="remote"` so they can be told apart from page
 * and endpoint requests.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const start = performance.now();

	const response = await resolve(event);

	const durationMs = performance.now() - start;

	// Remote-function calls hit a generated endpoint and usually don't resolve to
	// a page route, so label them explicitly to keep them visible in metrics.
	const route = event.isRemoteRequest ? 'remote' : (event.route.id ?? 'unknown');

	recordRequest(
		{
			method: event.request.method,
			route,
			status: String(response.status)
		},
		durationMs / 1000
	);

	console.log(
		`${event.request.method} ${event.url.pathname} -> ${response.status} in ${durationMs.toFixed(1)}ms`
	);

	return response;
};

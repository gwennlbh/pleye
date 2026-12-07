import type { Handle } from '@sveltejs/kit/hooks';
import { recordRequest } from '#lib/server/metrics.js';

/**
 * Server-side request logging + metrics.
 *
 * Every request is logged (method, path, status, duration) so hot or slow
 * endpoints are easy to spot, and recorded as Prometheus metrics (request
 * volume + duration) served at `GET /metrics`.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const start = performance.now();

	const response = await resolve(event);

	const durationMs = performance.now() - start;

	// Use the original request URL: `event.url` can be rewritten while handling
	// the request (e.g. remote-function calls report the page they were called
	// from), which would hide which endpoint was actually hit.
	const { pathname } = new URL(event.request.url);

	recordRequest(
		{
			method: event.request.method,
			route: routeLabel(event, pathname),
			status: String(response.status)
		},
		durationMs / 1000
	);

	console.log(
		`${event.request.method} ${pathname} -> ${response.status} in ${durationMs.toFixed(1)}ms`
	);

	return response;
};

/**
 * A readable label for what was called:
 *
 * - remote-function calls get `remote:<function name>` (e.g. `remote:flakyTests`),
 *   so each function shows up as its own series instead of one shared bucket;
 * - everything else uses the matched route (e.g. `/`, `/[owner]/[repo]`).
 */
function routeLabel(
	event: { isRemoteRequest: boolean; route: { id: string | null } },
	pathname: string
): string {
	if (event.isRemoteRequest) return remoteFunctionLabel(pathname);
	return event.route.id ?? 'unknown';
}

/**
 * Extract the function name from a remote-function request pathname.
 *
 * SvelteKit dispatches remote calls (queries, commands, batches, live queries)
 * to `/<base>/<app_dir>/remote/<hash>/<name>[/<args>]`, where `<hash>` identifies
 * the `*.remote.ts` module and `<name>` is the exported function name. The hash
 * is a build artifact, so we use the name — it's the human-readable part.
 *
 * Exported for testing.
 */
export function remoteFunctionLabel(pathname: string): string {
	const marker = '/remote/';
	const i = pathname.indexOf(marker);
	if (i === -1) return 'remote';

	// everything after `/remote/` is `<hash>/<name>[/<args>]`
	const name = pathname.slice(i + marker.length).split('/')[1];
	return name ? `remote:${name}` : 'remote';
}

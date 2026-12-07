import { renderMetrics } from '#lib/server/metrics.js';

/**
 * Prometheus metrics endpoint.
 *
 * Exposes request volume, request duration (remote-function calls included) and
 * the number of active realtime SSE connections, in the Prometheus text
 * exposition format. Point a Prometheus scrape target at this route, or open it
 * in a browser to inspect the values.
 */
export async function GET() {
	return new Response(await renderMetrics(), {
		headers: {
			'Content-Type': 'text/plain; version=0.0.4; charset=utf-8'
		}
	});
}

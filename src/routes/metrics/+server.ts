import { renderMetrics } from '#lib/server/metrics.js';

/**
 * Prometheus metrics endpoint.
 *
 * Exposes request volume and duration (remote-function calls included), plus
 * Node process diagnostics (CPU, event-loop lag, GC, heap, active handles), in
 * the Prometheus text exposition format. Point a Prometheus scrape target at
 * this route, or open it in a browser to inspect the values.
 */
export async function GET() {
	return new Response(await renderMetrics(), {
		headers: {
			'Content-Type': 'text/plain; version=0.0.4; charset=utf-8'
		}
	});
}

/**
 * Prometheus metrics for request volume/duration and Node runtime diagnostics.
 *
 * Request metrics are recorded by the server `handle` hook (volume + duration,
 * including remote-function calls) and served at `GET /metrics` via
 * {@link renderMetrics}.
 *
 * On top of the app metrics, prom-client's default collectors expose
 * process-level diagnostics (CPU time, event-loop lag, GC, heap, active
 * handles/requests), so we can tell what the process itself is doing when CPU
 * climbs — including work that never reaches the `handle` hook (static assets
 * are served by the adapter before SvelteKit sees them).
 *
 * A dedicated registry is used instead of prom-client's default one so the
 * metrics survive module reloads (dev HMR) without "already registered"
 * collisions.
 */

import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';

/** A set of label key/value pairs attached to a metric sample. */
export type Labels = Record<string, string>;

const register = new Registry();

collectDefaultMetrics({ register });

const requestCounts = new Counter({
	name: 'http_requests_total',
	help: 'Total number of HTTP requests.',
	labelNames: ['method', 'route', 'status'],
	registers: [register]
});

const requestDurations = new Histogram({
	name: 'http_request_duration_seconds',
	help: 'HTTP request duration in seconds.',
	labelNames: ['method', 'route', 'status'],
	buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
	registers: [register]
});

/**
 * Record a single completed HTTP request: bump the volume counter and observe
 * the duration histogram. Called from the server `handle` hook for every
 * request, remote-function calls included.
 */
export function recordRequest(labels: Labels, durationSeconds: number): void {
	requestCounts.inc(labels);
	requestDurations.observe(labels, durationSeconds);
}

/** Render every registered metric in the Prometheus text exposition format. */
export function renderMetrics(): Promise<string> {
	return register.metrics();
}

/**
 * Prometheus metrics for request volume/duration and active SSE connections.
 *
 * Metrics are recorded by the server `handle` hook (request volume + duration,
 * including remote-function calls) and by the realtime SSE subscription
 * (active connection count), and are served at `GET /metrics` via
 * {@link renderMetrics}.
 *
 * A dedicated registry is used instead of prom-client's default one so the
 * metrics survive module reloads (dev HMR) without "already registered"
 * collisions, and so the exposition stays limited to what we actually track.
 */

import { Counter, Gauge, Histogram, Registry } from 'prom-client';

/** A set of label key/value pairs attached to a metric sample. */
export type Labels = Record<string, string>;

const register = new Registry();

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

const sseConnections = new Gauge({
	name: 'sse_connections_active',
	help: 'Current number of active realtime SSE connections.',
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

/** A realtime SSE connection was opened. */
export function sseConnectionOpened(): void {
	sseConnections.inc();
}

/** A realtime SSE connection was closed. */
export function sseConnectionClosed(): void {
	sseConnections.dec();
}

/** Render every registered metric in the Prometheus text exposition format. */
export function renderMetrics(): Promise<string> {
	return register.metrics();
}

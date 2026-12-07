import { describe, expect, it } from 'vitest';
import { recordRequest, renderMetrics } from './metrics';

describe('prometheus metrics', () => {
	it('exposes request volume and duration', async () => {
		recordRequest({ method: 'GET', route: '/', status: '200' }, 0.05);

		const output = await renderMetrics();

		// volume counter
		expect(output).toContain('http_requests_total{method="GET",route="/",status="200"} 1');

		// duration histogram — 0.05s lands in every bucket whose le >= 0.05
		expect(output).toContain(
			'http_request_duration_seconds_bucket{le="0.05",method="GET",route="/",status="200"} 1'
		);
		expect(output).toContain(
			'http_request_duration_seconds_bucket{le="+Inf",method="GET",route="/",status="200"} 1'
		);
		expect(output).toContain(
			'http_request_duration_seconds_count{method="GET",route="/",status="200"} 1'
		);

		// metric types are declared
		expect(output).toContain('# TYPE http_requests_total counter');
		expect(output).toContain('# TYPE http_request_duration_seconds histogram');
	});

	it('exposes Node process diagnostics', async () => {
		const output = await renderMetrics();

		// CPU burned by the process itself (user + system seconds)
		expect(output).toContain('# TYPE process_cpu_seconds_total counter');
		expect(output).toContain('process_cpu_seconds_total');

		// event-loop saturation / GC pressure / heap
		expect(output).toContain('nodejs_eventloop_lag_seconds');
		expect(output).toContain('nodejs_gc_duration_seconds');
		expect(output).toContain('nodejs_heap_size_used_bytes');

		// leak detection: live timers, sockets and in-flight requests
		expect(output).toContain('nodejs_active_handles');
		expect(output).toContain('nodejs_active_requests');

		// restart detection
		expect(output).toContain('process_start_time_seconds');
	});
});

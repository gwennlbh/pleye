import { describe, expect, it } from 'vitest';
import { recordRequest, renderMetrics, sseConnectionClosed, sseConnectionOpened } from './metrics';

describe('prometheus metrics', () => {
	it('exposes request volume, duration and SSE connections', async () => {
		recordRequest({ method: 'GET', route: '/', status: '200' }, 0.05);
		sseConnectionOpened();
		sseConnectionOpened();
		sseConnectionClosed();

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

		// SSE gauge — two opened, one closed
		expect(output).toContain('sse_connections_active 1');

		// metric types are declared
		expect(output).toContain('# TYPE http_requests_total counter');
		expect(output).toContain('# TYPE http_request_duration_seconds histogram');
		expect(output).toContain('# TYPE sse_connections_active gauge');
	});
});

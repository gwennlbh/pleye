import { describe, expect, it } from 'vitest';

import { traceZipUrl } from './trace-zip';

describe('traceZipUrl', () => {
	it('extracts an absolute trace param', () => {
		const viewer = new URL(
			'https://pleye.example.com/viewer?trace=https%3A%2F%2Fartifacts.example.com%2Fdata%2Fabc123.zip'
		);
		expect(traceZipUrl(viewer)?.toString()).toBe('https://artifacts.example.com/data/abc123.zip');
	});

	it('resolves a relative trace param against the viewer origin', () => {
		const viewer = new URL('https://pleye.example.com/viewer?trace=/data/abc123.zip');
		expect(traceZipUrl(viewer)?.toString()).toBe('https://pleye.example.com/data/abc123.zip');
	});

	it('decodes percent-encoding in the trace param', () => {
		const viewer = new URL('https://pleye.example.com/viewer?trace=%2Fdata%2Fabc%2Fdef%3F.zip');
		expect(traceZipUrl(viewer)?.toString()).toBe('https://pleye.example.com/data/abc/def?.zip');
	});

	it('accepts a string argument', () => {
		expect(
			traceZipUrl('https://pleye.example.com/viewer?trace=%2Fdata%2Fabc.zip')?.toString()
		).toBe('https://pleye.example.com/data/abc.zip');
	});

	it('returns null when there is no trace param', () => {
		expect(traceZipUrl('https://pleye.example.com/viewer')).toBeNull();
		expect(traceZipUrl('https://pleye.example.com/viewer?other=1')).toBeNull();
	});

	it('returns null for invalid URLs', () => {
		expect(traceZipUrl('not a url')).toBeNull();
		expect(traceZipUrl('')).toBeNull();
	});
});

import { describe, expect, it } from 'vitest';
import { remoteFunctionLabel } from './hooks.server';

describe('remote function labels', () => {
	it('extracts the function name from a remote endpoint pathname', () => {
		// `/_app/remote/<hash>/<name>` — hash identifies the *.remote.ts module
		expect(remoteFunctionLabel('/_app/remote/q5s0im/repositories')).toBe('remote:repositories');
		expect(remoteFunctionLabel('/_app/remote/1tnjhux/markRunDone')).toBe('remote:markRunDone');
	});

	it('works with a base path and trailing args', () => {
		expect(remoteFunctionLabel('/mybase/_app/remote/abc123/flakyTests')).toBe('remote:flakyTests');
		expect(remoteFunctionLabel('/_app/remote/abc123/someFn/extra-args')).toBe('remote:someFn');
	});

	it('falls back to "remote" when no name can be extracted', () => {
		expect(remoteFunctionLabel('/_app/remote/abc123')).toBe('remote');
		expect(remoteFunctionLabel('/some/other/path')).toBe('remote');
	});
});

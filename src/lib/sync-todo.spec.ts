import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SYNC_TODO_DEFAULT_BASE_URL, withSyncTodoBaseUrl } from './sync-todo.js';

const scriptsDir = new URL('../../scripts/', import.meta.url);

describe('sync-todo script downloads', () => {
	it('bake in exactly one default base URL each, so downloads can be rewritten per instance', () => {
		const counts = Object.fromEntries(
			['sync-todo.ps1', 'sync-todo.sh'].map((name) => {
				const script = readFileSync(new URL(name, scriptsDir), 'utf8');
				return [name, script.split(SYNC_TODO_DEFAULT_BASE_URL).length - 1];
			})
		);

		expect(counts).toEqual({ 'sync-todo.ps1': 1, 'sync-todo.sh': 1 });
	});

	it('rewrite the baked-in default to the base URL of the instance serving the script', () => {
		const rewritten = withSyncTodoBaseUrl(
			`default: ${SYNC_TODO_DEFAULT_BASE_URL} (or your own)`,
			'https://pleye.example.com'
		);

		expect(rewritten).toBe('default: https://pleye.example.com (or your own)');
	});
});
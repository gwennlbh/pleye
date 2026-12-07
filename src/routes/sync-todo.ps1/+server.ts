import { text } from '@sveltejs/kit';
import script from '../../../scripts/sync-todo.ps1?raw';
import { withSyncTodoBaseUrl } from '#lib/sync-todo.js';

/**
 * Serves the TODO.md sync script (see scripts/sync-todo.ps1), with its default
 * pleye URL set to this instance's origin.
 */
export function GET({ url }) {
	return text(withSyncTodoBaseUrl(script, url.origin), {
		headers: {
			'Content-Type': 'text/plain; charset=utf-8'
		}
	});
}
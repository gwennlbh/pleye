import script from '#lib/sync-todo.sh?raw';
import { withSyncTodoBaseUrl } from '#lib/sync-todo.js';

/**
 * Serves the TODO.md sync script (src/lib/sync-todo.sh), with its default
 * pleye URL set to this instance's origin.
 */
export function GET({ url }) {
	return new Response(withSyncTodoBaseUrl(script, url.origin), {
		headers: {
			'Content-Type': 'text/plain; charset=utf-8'
		}
	});
}
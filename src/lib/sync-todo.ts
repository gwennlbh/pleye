/**
 * The pleye URL baked into the sync-todo scripts (sync-todo.ps1 and
 * sync-todo.sh, next to this file) as their default `-BaseUrl`/`--base-url`.
 *
 * The download routes rewrite it to the origin serving the script, so a copy
 * downloaded from a pleye instance defaults to that instance. Keep this in sync
 * with the scripts' defaults - the spec checks they contain exactly one
 * occurrence of this URL.
 */
export const SYNC_TODO_DEFAULT_BASE_URL = 'https://pleye-biodimedia-data-terra.ai.meso.umontpellier.fr';

/** Rewrites a sync-todo script's baked-in default base URL to `baseUrl`. */
export function withSyncTodoBaseUrl(script: string, baseUrl: string): string {
	return script.split(SYNC_TODO_DEFAULT_BASE_URL).join(baseUrl);
}
/**
 * Preview deployments run this app read-only: they serve data from the
 * production database (via a read-only database user) but must never mutate
 * anything. The `PREVIEW` env var is set by the deployment that creates the
 * preview; when it is true, this module refuses every write endpoint with a
 * 405 instead of letting it reach the database.
 *
 * This guard is a defence-in-depth measure on top of the read-only database
 * user — the database is the authoritative enforcement. The guard turns bare
 * database errors into clean "405 Method Not Allowed" responses and keeps
 * the "interactive" mutation paths (webhooks, the CI reporter endpoints, and
 * the remote `markRunDone` command) from attempting writes at all.
 */

export const preview = process.env.PREVIEW === 'true';

/**
 * Returns a 405 Response for mutation attempts in preview mode, or null when
 * the app may write. Call at the top of every write endpoint:
 *
 * ```ts
 * const refused = readonlyRefused();
 * if (refused) return refused;
 * ```
 */
export function readonlyRefused(): Response | null {
	if (!preview) return null;
	return new Response(JSON.stringify({ message: 'Preview deployment: read-only.' }), {
		status: 405,
		headers: { 'content-type': 'application/json' }
	});
}

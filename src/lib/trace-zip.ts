/**
 * Derives the Playwright trace zip URL from a stored trace viewer URL.
 *
 * The reporter stores a trace viewer URL per result — e.g. the URL of a
 * trace viewer, whose query string carries the zip URL in a `trace`
 * search parameter:
 *
 * ```ts
 * new URL('/viewer?trace=/data/<sha1>.zip', 'https://example.com').toString()
 * // => https://example.com/viewer?trace=%2Fdata%2F<sha1>.zip
 * ```
 *
 * This extracts that `trace` search parameter and returns it as a URL. The
 * parameter may itself be absolute (e.g. a storage bucket URL) or relative
 * (resolved against the viewer URL's origin).
 *
 * Note: `URLSearchParams.get` decodes percent-encoding, so a `trace` parameter
 * of `%2Fdata%2F<sha1>.zip` comes back as `/data/<sha1>.zip`.
 *
 * Returns null when the URL cannot be parsed, or when it has no `trace`
 * search parameter.
 */
export function traceZipUrl(traceViewerUrl: string | URL): URL | null {
	let viewer: URL;
	try {
		viewer = traceViewerUrl instanceof URL ? traceViewerUrl : new URL(traceViewerUrl);
	} catch {
		return null;
	}

	const param = viewer.searchParams.get('trace');
	if (!param) return null;

	try {
		return new URL(param, viewer);
	} catch {
		return null;
	}
}

import { error } from '@sveltejs/kit';
import { applyCheckboxUpdates, buildChecklistItems, buildChecklistMarkdown } from '#lib/checklist.js';
import { db } from '#lib/server/db/index.js';
import * as tables from '#lib/server/db/schema.js';
import { getLatestChecklistRunData, toChecklistTestruns } from '#lib/server/checklist.js';
import { and, eq } from 'drizzle-orm';
import type { ChecklistTestrun } from '#lib/checklist.js';

/** Resolves the checklist testruns for this URL's repo/branch/commit, or 404s. */
async function loadChecklistTestruns(
	params: { owner: string; repo: string; branch: string },
	commit: string,
	url: URL
): Promise<ChecklistTestrun[]> {
	const repository = await db.query.repositories.findFirst({
		where: and(
			eq(tables.repositories.githubOwner, params.owner),
			eq(tables.repositories.githubRepo, params.repo)
		)
	});

	if (!repository) {
		error(404, `Repository at https://github.com/${params.owner}/${params.repo} not found.`);
	}

	// The rest parameter can match zero segments (`/branches/checklist.md`), which is
	// not a real branch - treat it as a 404 rather than looking up `undefined`.
	const branch = params.branch;
	if (!branch) {
		error(404, 'No branch in the checklist URL.');
	}

	const data = await getLatestChecklistRunData({
		repoId: repository.id,
		branch,
		commit: commit === 'latest' ? null : commit
	});

	if (!data) {
		const detail =
			commit === 'latest'
				? `no finished run found on branch "${branch}"`
				: `no finished run found for commit "${commit}" on branch "${branch}"`;
		error(404, detail);
	}

	return toChecklistTestruns(data, {
		origin: url.origin,
		owner: params.owner,
		repo: params.repo,
		branch
	});
}

/**
 * `?commit=` picks whose finished run the checklist is built from; omitted or
 * `latest` means the newest finished run on the branch.
 *
 * (The commit is a query parameter rather than a path segment because the branch
 * is a rest parameter: SvelteKit ranks `branches/[...branch]` above
 * `branches/[...branch]/[commit]/checklist.md`, so the latter would never be
 * reached - a rest parameter is only outranked by routes with a *static* segment
 * after it.)
 */
function commitFrom(url: URL): string {
	return url.searchParams.get('commit') || 'latest';
}

/** `?unchecked` (or `=true`/`=1`) asks for only the tests that still need to be done. */
function wantsUncheckedOnly(raw: string | null): boolean {
	return raw !== null && raw !== 'false' && raw !== '0';
}

export async function GET({ params, url }) {
	const testruns = await loadChecklistTestruns(params, commitFrom(url), url);
	const markdown = buildChecklistMarkdown(testruns, {
		onlyUnchecked: wantsUncheckedOnly(url.searchParams.get('unchecked'))
	});

	return new Response(markdown, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8'
		}
	});
}

/**
 * Accepts the body of an existing checklist and returns it with only the checkbox state
 * of its tests re-synced to the current run; everything else is preserved as-is. See
 * `applyCheckboxUpdates`.
 */
export async function POST({ params, url, request }) {
	const testruns = await loadChecklistTestruns(params, commitFrom(url), url);
	const items = buildChecklistItems(testruns);
	const body = await request.text();
	const updated = applyCheckboxUpdates(body, items);

	return new Response(updated, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8'
		}
	});
}

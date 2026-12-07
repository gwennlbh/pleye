import { error } from '@sveltejs/kit';
import { applyCheckboxUpdates, buildChecklistItems, buildChecklistMarkdown } from '#lib/checklist.ts';
import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { getLatestChecklistRunData, toChecklistTestruns } from '#lib/server/checklist.ts';
import { and, eq } from 'drizzle-orm';
import type { ChecklistTestrun } from '#lib/checklist.js';

/** Resolves the checklist testruns for this URL's repo/branch/commit, or 404s. */
async function loadChecklistTestruns(
	params: { owner: string; repo: string; branch: string; commit: string },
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

	const branch = params.branch;
	const commit = params.commit === 'latest' ? null : params.commit;

	const data = await getLatestChecklistRunData({ repoId: repository.id, branch, commit });

	if (!data) {
		const detail = commit
			? `no finished run found for commit "${commit}" on branch "${branch}"`
			: `no finished run found on branch "${branch}"`;
		error(404, detail);
	}

	return toChecklistTestruns(data, {
		origin: url.origin,
		owner: params.owner,
		repo: params.repo,
		branch
	});
}

/** `?unchecked` (or `=true`/`=1`) asks for only the tests that still need to be done. */
function wantsUncheckedOnly(raw: string | null): boolean {
	return raw !== null && raw !== 'false' && raw !== '0';
}

export async function GET({ params, url }) {
	const testruns = await loadChecklistTestruns(params, url);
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
	const testruns = await loadChecklistTestruns(params, url);
	const items = buildChecklistItems(testruns);
	const body = await request.text();
	const updated = applyCheckboxUpdates(body, items);

	return new Response(updated, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8'
		}
	});
}

import { error } from '@sveltejs/kit';
import { buildChecklistMarkdown } from '#lib/checklist.ts';
import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { getLatestChecklistRunData, toChecklistTestruns } from '#lib/server/checklist.ts';
import { and, eq } from 'drizzle-orm';

export async function GET({ params, url }) {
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

	const testruns = toChecklistTestruns(data, {
		origin: url.origin,
		owner: params.owner,
		repo: params.repo,
		branch
	});

	const markdown = buildChecklistMarkdown(testruns);

	return new Response(markdown, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8'
		}
	});
}

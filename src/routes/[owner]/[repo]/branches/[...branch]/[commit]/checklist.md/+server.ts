import { error } from '@sveltejs/kit';
import { buildChecklistMarkdown, type ChecklistTestrun } from '#lib/checklist.ts';
import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { getLatestChecklistRunData } from '#lib/server/checklist.ts';
import { linkToTest } from '../../../../[...test]/links.js';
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

	const origin = url.origin;

	const testruns: ChecklistTestrun[] = data.runs.flatMap((run) =>
		run.testruns.map((testrun): ChecklistTestrun => {
			const test = testrun.test;
			const testPageUrl = new URL(
				linkToTest({ owner: params.owner, repo: params.repo }, test, branch),
				origin
			).toString();

			return {
				testId: testrun.testId,
				title: test.title,
				filePath: test.filePath,
				path: test.path,
				locationInFile: test.locationInFile,
				projectId: testrun.projectId,
				projectName: testrun.projectName,
				outcome: testrun.outcome,
				expectedStatus: testrun.expectedStatus,
				traceViewerUrl: testrun.traceViewerUrl,
				testPageUrl,
				startedAt: testrun.startedAt
			};
		})
	);

	const markdown = buildChecklistMarkdown(testruns);

	return new Response(markdown, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8'
		}
	});
}

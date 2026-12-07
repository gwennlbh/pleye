import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { and, eq, inArray } from 'drizzle-orm';
import { linkToTest } from '../../routes/[owner]/[repo]/[...test]/links.js';
import type { ChecklistTestrun } from '#lib/checklist.js';

/**
 * Shared data access for the "copy markdown checklist of tests to do" feature
 * (see issue #72). Used by the branch page button (via a remote query) and by the
 * checklist.md API route.
 *
 * A "workflow run" here means a group of runs (jobs) sharing a `githubRunId`.
 * Latest-attempt-per-job is what the branch page renders, so the checklist reflects
 * the same final state the page shows.
 */
export interface ChecklistTestrunData {
	testId: number;
	projectId: number;
	projectName: string;
	outcome: (typeof tables.testruns.$inferSelect)['outcome'];
	expectedStatus: (typeof tables.testruns.$inferSelect)['expectedStatus'];
	/** Trace viewer URL of the most recent result carrying one, if any */
	traceViewerUrl: string | null;
	startedAt: Date;
	test: {
		id: number;
		title: string;
		filePath: string;
		path: string[];
		locationInFile: [number, number];
	};
}

export interface ChecklistRunData {
	githubRunId: number;
	commitSha: string;
	/** Latest attempt of each job in the workflow run */
	runs: Array<{
		id: number;
		githubJobId: number;
		githubJobName: string;
		startedAt: Date;
		testruns: ChecklistTestrunData[];
	}>;
}

async function fetchTestrunData(
	runs: Array<typeof tables.runs.$inferSelect>
): Promise<Map<number, ChecklistTestrunData[]>> {
	const runIds = runs.map((run) => run.id);
	const resultByRunId = new Map<number, ChecklistTestrunData[]>();
	for (const runId of runIds) resultByRunId.set(runId, []);

	if (runIds.length === 0) return resultByRunId;

	const testrunRows = await db
		.select({
			testruns: tables.testruns,
			tests: tables.tests,
			projects: tables.projects
		})
		.from(tables.testruns)
		.leftJoin(tables.tests, eq(tables.tests.id, tables.testruns.testId))
		.leftJoin(tables.projects, eq(tables.projects.id, tables.testruns.projectId))
		.where(inArray(tables.testruns.runId, runIds));

	if (testrunRows.length === 0) return resultByRunId;

	const testrunIds = testrunRows.map((row) => row.testruns.id);

	const resultRows = await db
		.select({ results: tables.results })
		.from(tables.results)
		.where(inArray(tables.results.testrunId, testrunIds));

	const resultsByTestrunId = new Map<number, (typeof tables.results.$inferSelect)[]>();
	for (const row of resultRows) {
		const list = resultsByTestrunId.get(row.results.testrunId) ?? [];
		list.push(row.results);
		resultsByTestrunId.set(row.results.testrunId, list);
	}

	// For each testrun, keep the trace viewer URL of the most recent attempt that has one
	const traceViewerUrlByTestrunId = new Map<number, string>();
	for (const [testrunId, results] of resultsByTestrunId) {
		const withTrace = results.filter((r) => r.traceViewerUrl);
		if (withTrace.length === 0) continue;
		withTrace.sort((a, b) => b.retry - a.retry);
		traceViewerUrlByTestrunId.set(testrunId, withTrace[0].traceViewerUrl!.toString());
	}

	for (const row of testrunRows) {
		if (!row.tests) continue; // dropped instead of crashing the whole checklist
		const test = row.tests;
		const entry: ChecklistTestrunData = {
			testId: row.testruns.testId,
			projectId: row.testruns.projectId,
			projectName: row.projects?.name ?? 'Unknown project',
			outcome: row.testruns.outcome,
			expectedStatus: row.testruns.expectedStatus,
			traceViewerUrl: traceViewerUrlByTestrunId.get(row.testruns.id) ?? null,
			startedAt: row.testruns.startedAt,
			test: {
				id: test.id,
				title: test.title,
				filePath: test.filePath,
				path: test.path,
				locationInFile: test.locationInFile
			}
		};
		resultByRunId.get(row.testruns.runId)?.push(entry);
	}

	return resultByRunId;
}

/** Pick the latest attempt of each job name (reruns included), like the branch page does. */
function latestAttemptPerJob(
	runs: Array<typeof tables.runs.$inferSelect>
): Array<typeof tables.runs.$inferSelect> {
	const byJobName = new Map<string, (typeof runs)[number]>();
	for (const run of runs) {
		const existing = byJobName.get(run.githubJobName);
		if (
			!existing ||
			new Date(run.startedAt) > new Date(existing.startedAt) ||
			(new Date(run.startedAt).getTime() === new Date(existing.startedAt).getTime() &&
				run.id > existing.id)
		) {
			byJobName.set(run.githubJobName, run);
		}
	}
	return [...byJobName.values()];
}

/** Latest finished (all runs completed) workflow run group on a branch. */
async function getLatestFinishedGroup({
	repoId,
	branch,
	commit
}: {
	repoId: number;
	branch: string;
	commit: string | null;
}): Promise<(typeof tables.runs.$inferSelect)[]> {
	const rows = await db
		.select({ runs: tables.runs, branches: tables.branches })
		.from(tables.runs)
		.leftJoin(tables.branches, eq(tables.branches.id, tables.runs.branchId))
		.where(and(eq(tables.runs.repositoryId, repoId), eq(tables.branches.name, branch)));

	const byWorkflow = new Map<number, (typeof tables.runs.$inferSelect)[]>();
	for (const row of rows) {
		const group = byWorkflow.get(row.runs.githubRunId) ?? [];
		group.push(row.runs);
		byWorkflow.set(row.runs.githubRunId, group);
	}

	let finished = [...byWorkflow.values()].filter(
		(group) => group.length > 0 && group.every((run) => run.status === 'completed')
	);

	if (commit) {
		finished = finished.filter((group) => group.some((run) => run.commitSha === commit));
	}

	// Pick the group with the latest min startedAt
	finished.sort((a, b) => {
		const minA = Math.min(...a.map((run) => new Date(run.startedAt).getTime()));
		const minB = Math.min(...b.map((run) => new Date(run.startedAt).getTime()));
		return minB - minA;
	});

	return finished[0] ?? [];
}

/** The workflow run group for a GitHub run ID, considering only its latest attempt per job. */
export async function getChecklistRunData({
	repoId,
	githubRunId
}: {
	repoId: number;
	githubRunId: number;
}): Promise<ChecklistRunData | null> {
	const group = await db
		.select()
		.from(tables.runs)
		.where(and(eq(tables.runs.repositoryId, repoId), eq(tables.runs.githubRunId, githubRunId)));

	if (group.length === 0) return null;

	const runs = latestAttemptPerJob(group);
	const testrunsByRunId = await fetchTestrunData(runs);

	return {
		githubRunId,
		commitSha: runs[0]?.commitSha ?? '',
		runs: runs.map((run) => ({
			id: run.id,
			githubJobId: run.githubJobId,
			githubJobName: run.githubJobName,
			startedAt: run.startedAt,
			testruns: testrunsByRunId.get(run.id) ?? []
		}))
	};
}

/**
 * The latest finished workflow run group on a branch (all runs completed),
 * optionally restricted to runs with `commit` as commit SHA.
 * Returns null when no finished group matches.
 */
export async function getLatestChecklistRunData({
	repoId,
	branch,
	commit
}: {
	repoId: number;
	branch: string;
	commit: string | null;
}): Promise<ChecklistRunData | null> {
	const group = await getLatestFinishedGroup({ repoId, branch, commit });
	if (group.length === 0) return null;

	const runs = latestAttemptPerJob(group);
	const testrunsByRunId = await fetchTestrunData(runs);

	return {
		githubRunId: runs[0]?.githubRunId ?? 0,
		commitSha: runs[0]?.commitSha ?? '',
		runs: runs.map((run) => ({
			id: run.id,
			githubJobId: run.githubJobId,
			githubJobName: run.githubJobName,
			startedAt: run.startedAt,
			testruns: testrunsByRunId.get(run.id) ?? []
		}))
	};
}

/**
 * Resolves a test's pleye page URL. `linkToTest` delegates to SvelteKit's
 * `resolve()`, which throws when a route parameter starts or ends with a
 * slash — which happens for a test whose title (or file path) is empty, since
 * the `test` param is `[filePath, ...describes, title].join('/')`. One such
 * test shouldn't fail the whole checklist, so we degrade to `null` (the test
 * name simply won't link to its pleye page) instead of letting it propagate.
 */
function testPageUrlFor(
	test: { filePath: string; path: string[]; title: string },
	{ origin, owner, repo, branch }: { origin: string; owner: string; repo: string; branch: string }
): string | null {
	try {
		return new URL(linkToTest({ owner, repo }, test, branch), origin).toString();
	} catch {
		return null;
	}
}

/**
 * Flattens a workflow run's data into the checklist testruns consumed by
 * `buildChecklistMarkdown`, resolving each test's pleye page URL from the
 * given origin, repository and branch. Shared by the branch page's copy
 * button (remote query) and the checklist.md API route.
 */
export function toChecklistTestruns(
	data: ChecklistRunData,
	{
		origin,
		owner,
		repo,
		branch
	}: {
		origin: string;
		owner: string;
		repo: string;
		branch: string;
	}
): ChecklistTestrun[] {
	return data.runs.flatMap((run) =>
		run.testruns.map((testrun): ChecklistTestrun => {
			const test = testrun.test;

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
				testPageUrl: testPageUrlFor(test, { origin, owner, repo, branch }),
				startedAt: testrun.startedAt
			};
		})
	);
}

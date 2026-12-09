import { command, query, requested } from '$app/server';
import { error } from '@sveltejs/kit';
import { preview } from '#lib/server/readonly.js';
import { getChecklistRunData, toChecklistTestruns } from '#lib/server/checklist.ts';
import { parseDuration } from '#lib/durations.ts';
import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { type } from 'arktype';
import { compareDesc as compareDatesDesc } from 'date-fns';
import { createSelectSchema } from 'drizzle-arktype';
import { and, avg, desc, eq, inArray, isNotNull } from 'drizzle-orm';

/**
 * Maximum number of runs (newest first) fetched per branch-page refresh.
 *
 * The join below multiplies out to one row per (run, testrun), and the page
 * re-runs this query every few seconds per open tab — so an unbounded version
 * let a busy branch allocate tens of thousands of rows (and then process them
 * quadratically) every few seconds, grinding the server's heap and CPU the
 * way the test page did before #60 bounded it.
 */
const MAX_RUNS = 100;

/**
 * The branch's most recent runs (bounded at `MAX_RUNS`, newest first),
 * grouped by GitHub workflow run id and sorted newest group first.
 *
 * Shared by `runsOfBranch`, which filters the groups down to those containing
 * a run of `status`, and `latestRunsOfBranch`, which keeps only the newest
 * group. `status` also narrows the interrupted-testrun lookup: a run's status
 * is fixed, so leaving it out yields the same per-testrun flags whichever
 * group each run ends up in.
 */
async function recentRunGroups(
	repoId: number,
	branch: string,
	status?: (typeof tables.runs.$inferSelect)['status']
) {
	const interruptedResults = await db
		.selectDistinct({ testrunId: tables.results.testrunId })
		.from(tables.results)
		.leftJoin(tables.testruns, eq(tables.testruns.id, tables.results.testrunId))
		.leftJoin(tables.runs, eq(tables.runs.id, tables.testruns.runId))
		.where(
			and(
				eq(tables.runs.repositoryId, repoId),
				status && eq(tables.runs.status, status),
				eq(tables.results.status, 'interrupted'),
				eq(tables.testruns.outcome, 'skipped')
			)
		);

	// Newest-first run ids for this branch, bounded at the SQL level: the
	// heavy join below only fetches testruns/tests for these runs.
	const recentRunIds = db
		.select({ id: tables.runs.id })
		.from(tables.runs)
		.innerJoin(tables.branches, eq(tables.branches.id, tables.runs.branchId))
		.where(and(eq(tables.runs.repositoryId, repoId), eq(tables.branches.name, branch)))
		.orderBy(desc(tables.runs.startedAt))
		.limit(MAX_RUNS);

	const rows = await db
		.select()
		.from(tables.runs)
		.innerJoin(tables.testruns, eq(tables.testruns.runId, tables.runs.id))
		.innerJoin(tables.tests, eq(tables.tests.id, tables.testruns.testId))
		.where(inArray(tables.runs.id, recentRunIds));

	// Group the rows by run in a single pass — the previous version filtered
	// the whole result set once per run (quadratic in the row count), and
	// checked the interrupted list with a .some() per testrun.
	const interruptedIds = new Set(interruptedResults.map((ir) => ir.testrunId));
	const richRuns = [...Map.groupBy(rows, (row) => row.runs.id)].map(([, runRows]) => ({
		...runRows[0].runs,
		testruns: runRows.map((row) => ({
			...row.testruns,
			test: row.tests,
			interrupted: interruptedIds.has(row.testruns.id)
		}))
	}));

	const byWorkflow = Map.groupBy(richRuns, (run) => run.githubRunId);

	return [...byWorkflow.entries()].sort(([, a], [, b]) => {
		const startedAt = (i: typeof a | typeof b) =>
			new Date(Math.min(...i.map((r) => r.startedAt.getTime())));

		return compareDatesDesc(startedAt(a), startedAt(b));
	});
}

export const runsOfBranch = query(
	type({
		repoId: 'number',
		branch: 'string',
		status: createSelectSchema(tables.runs).get('status')
	}),
	async (params) => {
		const groups = await recentRunGroups(params.repoId, params.branch, params.status);

		// Keep only the workflow groups that contain a run of the requested status
		return groups.filter(([, runs]) => runs.some((r) => r.status === params.status));
	}
);

/**
 * The latest run on the branch — the most recent workflow group, whatever
 * status it's in. The branch page shows it in a "Latest" section when
 * nothing is ongoing.
 */
export const latestRunsOfBranch = query(
	type({ repoId: 'number', branch: 'string' }),
	async (params) => {
		const groups = await recentRunGroups(params.repoId, params.branch);
		return groups.slice(0, 1);
	}
);

export const expectedTestrunDuration = query.batch(
	type({ testId: 'number', projectId: 'number', branch: 'string' }),
	async (params) => {
		// Get average of all testrun durations for the given testrun's test and project, considering only passing testruns that have their run on the main branch or on this branch

		const results = await db
			.select({
				testId: tables.testruns.testId,
				projectId: tables.testruns.projectId,
				averageDuration: avg(tables.testruns.duration)
			})
			.from(tables.testruns)
			.leftJoin(tables.runs, eq(tables.runs.id, tables.testruns.runId))
			.leftJoin(tables.tests, eq(tables.tests.id, tables.testruns.testId))
			.leftJoin(tables.branches, eq(tables.branches.id, tables.runs.branchId))
			.where(
				and(
					inArray(tables.branches.name, ['main', ...params.map((tr) => tr.branch)]),
					isNotNull(tables.testruns.duration),
					eq(tables.testruns.outcome, 'expected'),
					inArray(
						tables.testruns.testId,
						params.map((tr) => tr.testId)
					),
					inArray(
						tables.testruns.projectId,
						params.map((tr) => tr.projectId)
					)
				)
			)
			.groupBy(({ testId, projectId }) => [testId, projectId]);

		return ({ testId, projectId }) =>
			parseDuration(
				results.find((r) => r.testId === testId && r.projectId === projectId)?.averageDuration ??
					'00:00:00'
			);
	}
);

export const testsWithLatestTestrunOnBranch = query(
	type({ repoId: 'number', branch: 'string' }),
	async (params) => {
		const tests = await db.query.tests.findMany({
			where: eq(tables.tests.repositoryId, params.repoId)
		});

		const latestTestruns = await Promise.all(
			tests.map(async (test) =>
				db
					.select()
					.from(tables.testruns)
					.leftJoin(tables.runs, eq(tables.runs.id, tables.testruns.runId))
					.leftJoin(tables.branches, eq(tables.branches.id, tables.runs.branchId))
					.where(and(eq(tables.testruns.testId, test.id), eq(tables.branches.name, params.branch)))
					.orderBy(desc(tables.testruns.startedAt))
					.limit(1)
					.then((rows) => rows[0]?.testruns)
			)
		);

		return tests.map((test) => ({
			...test,
			testrun: latestTestruns.find((tr) => tr?.testId === test.id)
		}));
	}
);

/**
 * True when this app runs as a read-only preview deployment. Hidden client-side
 * mutation controls (e.g. the "mark done" button) key off this.
 */
export const previewMode = query(async () => preview);

/**
 * Manually mark a stuck workflow run (a group of `runs` sharing a `githubRunId`)
 * as completed. Used when pleye fails to receive the GitHub webhook events that
 * would normally transition the runs from `in_progress` to `completed`.
 *
 * Each still-incomplete run is flipped to `completed` with `completedAt` set to
 * now, and its `result` is derived from the testrun outcomes that were recorded
 * (a run with no recorded outcomes is treated as `interrupted`).
 */
export const markRunDone = command(
	type({
		repoId: 'number',
		githubRunId: 'number'
	}),
	async ({ repoId, githubRunId }) => {
		if (preview) error(405, 'Preview deployment: read-only.');

		const groupRuns = await db.query.runs.findMany({
			where: and(eq(tables.runs.repositoryId, repoId), eq(tables.runs.githubRunId, githubRunId))
		});

		if (groupRuns.length === 0) {
			error(404, `Run with GitHub Run ID ${githubRunId} not found.`);
		}

		const now = new Date();

		for (const run of groupRuns) {
			if (run.status === 'completed') continue;

			const runTestruns = await db.query.testruns.findMany({
				where: eq(tables.testruns.runId, run.id)
			});

			const outcomes = runTestruns.map((tr) => tr.outcome);
			const result = outcomes.includes('unexpected')
				? 'failed'
				: outcomes.every((o) => o === null)
					? 'interrupted'
					: 'passed';

			await db
				.update(tables.runs)
				.set({ status: 'completed', completedAt: now, result })
				.where(eq(tables.runs.id, run.id));
		}

		// Refresh the branch's run lists so the run moves from "Ongoing" to "Finished",
		// and keep the "Latest" section (shown when nothing is ongoing) up to date
		await requested(runsOfBranch, 2).refreshAll();
		await requested(latestRunsOfBranch, 1).refreshAll();
	}
);

export const checklistForRun = query(
	type({
		repoId: 'number',
		githubRunId: 'number',
		origin: 'string',
		owner: 'string',
		repo: 'string',
		branch: 'string'
	}),
	async ({ repoId, githubRunId, origin, owner, repo, branch }) => {
		const data = await getChecklistRunData({ repoId, githubRunId });
		if (!data) {
			error(404, `Run with GitHub Run ID ${githubRunId} not found.`);
		}
		return toChecklistTestruns(data, { origin, owner, repo, branch });
	}
);

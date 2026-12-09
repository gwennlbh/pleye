import { query } from '$app/server';
import { parseTestPathParam } from '#lib/params.ts';
import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { parseTrace } from '#lib/server/trace.ts';
import { error } from '@sveltejs/kit';
import { type } from 'arktype';
import { compareDesc as compareDatesDesc } from 'date-fns';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';

// How many most recent testruns of a test we load. Bounds the work (and the
// memory) done while building the page and the payload sent to the client.
const MAX_TESTRUNS = 100;

export const testInRepo = query(type({ repoId: 'number', test: 'string' }), async (params) => {
	const { filePath, path, title } = parseTestPathParam(params.test);

	const test = await db.query.tests.findFirst({
		where: and(
			eq(tables.tests.repositoryId, params.repoId),
			inArray(tables.tests.filePath, [filePath, '/' + filePath]),
			eq(tables.tests.path, path),
			eq(tables.tests.title, title)
		)
	});

	// Return null instead of throwing: the page load function is responsible
	// for the 404. (Throwing from a query makes the server crash — see the
	// git history of this file — so it must not happen here.)
	return test ?? null;
});

export const runsOfTest = query(
	type({
		testId: 'number',
		branches: 'string[] | null = null'
	}),
	async ({ testId: id, branches }) => {
		// Load the test's most recent testruns (bounded), one row per testrun.
		const rows = await db
			.select({
				testruns: tables.testruns,
				runs: tables.runs,
				branches: tables.branches
			})
			.from(tables.testruns)
			.leftJoin(tables.runs, eq(tables.runs.id, tables.testruns.runId))
			.leftJoin(tables.branches, eq(tables.branches.id, tables.runs.branchId))
			.where(
				and(
					eq(tables.testruns.testId, id),
					// Either we get runs from the request branch(es)
					branches ? inArray(tables.branches.name, branches) : undefined,
					// Or we get only runs from open PRs or non-PR branches
					branches
						? undefined
						: or(
								inArray(tables.branches.pullRequestState, ['open', 'draft']),
								isNull(tables.branches.pullRequestNumber)
							)
				)
			)
			.orderBy(desc(tables.testruns.startedAt))
			.limit(MAX_TESTRUNS);

		if (rows.length === 0) return new Map();

		// Fetch the results of those testruns, plus their errors, in two bounded
		// queries, and aggregate in memory.
		const testrunIds = rows.map((row) => row.testruns.id);

		const resultRows = await db
			.select({ results: tables.results })
			.from(tables.results)
			.where(inArray(tables.results.testrunId, testrunIds));

		const resultIds = resultRows.map((row) => row.results.id);

		const errorRows =
			resultIds.length > 0
				? await db
						.select({ errors: tables.errors })
						.from(tables.errors)
						.where(inArray(tables.errors.resultId, resultIds))
				: [];

		const errorsByResultId = new Map<number, typeof errorRows[number][]>();
		for (const row of errorRows) {
			const error = row.errors;
			if (error.resultId === null) continue;
			const list = errorsByResultId.get(error.resultId) ?? [];
			list.push(row);
			errorsByResultId.set(error.resultId, list);
		}

		const resultsByTestrunId = new Map<number, typeof resultRows[number][]>();
		for (const row of resultRows) {
			const list = resultsByTestrunId.get(row.results.testrunId) ?? [];
			list.push(row);
			resultsByTestrunId.set(row.results.testrunId, list);
		}

		// Assemble the page payload. Testruns whose run couldn't be joined
		// (e.g. dirty data) are dropped instead of crashing the whole page.
		const testruns = [];
		for (const row of rows) {
			if (!row.runs) continue;
			const results = (resultsByTestrunId.get(row.testruns.id) ?? []).map((resultRow) => ({
				...resultRow.results,
				errors: (errorsByResultId.get(resultRow.results.id) ?? []).map((r) => r.errors)
			}));

			testruns.push({
				...row.testruns,
				run: row.runs,
				results
			});
		}

		testruns.sort((a, b) => compareDatesDesc(a.startedAt, b.startedAt));

		return Map.groupBy(testruns, (tr) => tr.run.pullRequestNumber || tr.run.branch);
	}
);

export const traceOfResult = query(type({ resultId: 'number' }), async ({ resultId }) => {
	const result = await db.query.results.findFirst({
		where: eq(tables.results.id, resultId)
	});
	if (!result) error(404, 'Result not found');

	// Trace content is derived from the stored trace viewer URL, so we don't let
	// clients pick any arbitrary URL to fetch.
	if (!result.traceViewerUrl) {
		return { console: [], attachments: [], requests: [] };
	}

	return parseTrace(result.traceViewerUrl);
});

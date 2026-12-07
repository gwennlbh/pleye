import { errors, results, runs, steps, testruns, tests } from '#lib/server/db/schema.ts';
import { type } from 'arktype';
import { createInsertSchema } from 'drizzle-arktype';
import { findTestRun, parsePayload, TestIdentifier } from '../common';
import { db } from '#lib/server/db/index.ts';
import { and, eq } from 'drizzle-orm';
import { json } from '@sveltejs/kit';
import { push } from '#lib/server/realtime.js';
import { readonlyRefused } from '#lib/server/readonly.js';

const Outcome = createInsertSchema(testruns).get('outcome').extract('string');

export const _Body = type({
	githubJobId: 'number',
	outcome: Outcome,
	test: TestIdentifier,
	// Largest index of steps recorded + 1
	stepsCount: 'number',
	result: createInsertSchema(results)
		.omit('id', 'testrunId')
		.and({
			errors: createInsertSchema(errors).omit('id', 'resultId', 'stepId').array()
		})
});

export async function POST({ params, request }) {
	const refused = readonlyRefused();
	if (refused) return refused;

	const data = await parsePayload(request, _Body);

	let testrun = await findTestRun(params, data.githubJobId, data.test);

	if (data.stepsCount > 0) {
		await db
			.update(tests)
			.set({
				stepsCount: data.stepsCount
			})
			.where(eq(tests.id, testrun.testId));
	}

	const [result] = await db
		.insert(results)
		.values({
			testrunId: testrun.id,
			...data.result
		})
		.returning();

	for (const error of data.result.errors) {
		await db.insert(errors).values({
			resultId: result.id,
			...error
		});
	}

	[testrun] = await db
		.update(testruns)
		.set({
			outcome: data.outcome,
			duration: data.result.duration
		})
		.where(eq(testruns.id, testrun.id))
		.returning();

	push('test-end', testrun.runId, data.githubJobId, data.test);

	return json({ testrun, result });
}

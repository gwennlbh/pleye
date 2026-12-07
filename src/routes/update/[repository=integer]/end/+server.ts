import { db } from '#lib/server/db/index.ts';
import { runs } from '#lib/server/db/schema.ts';
import { json } from '@sveltejs/kit';
import { createInsertSchema } from 'drizzle-arktype';
import { and, eq } from 'drizzle-orm';
import { findRepository, parsePayload } from '../common';
import { push } from '#lib/server/realtime.js';
import { readonlyRefused } from '#lib/server/readonly.js';

export const _Body = createInsertSchema(runs).pick(
	'githubJobId',
	'completedAt',
	'result',
	'status'
);

export async function POST({ request, params }) {
	const refused = readonlyRefused();
	if (refused) return refused;

	const data = await parsePayload(request, _Body);

	const repository = await findRepository(params);

	const [run] = await db
		.update(runs)
		.set({
			completedAt: data.completedAt,
			result: data.result,
			status: data.status
		})
		.where(and(eq(runs.repositoryId, repository.id), eq(runs.githubJobId, data.githubJobId)))
		.returning();

	push('end', repository.githubId, run.githubJobId);

	return json({ run });
}

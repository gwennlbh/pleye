import { query } from '$app/server';
import { db } from '#lib/server/db/index.ts';

export const repositories = query(async () => {
	return db.query.repositories.findMany();
});

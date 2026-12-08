import { error } from '@sveltejs/kit';
import { projectsOfRepo, repository } from '../data.remote.js';
import { runsOfTest, testInRepo } from './data.remote.js';

export const ssr = false;

export async function load({ params, url }) {
	const branch = url.searchParams.get('branch');
	const repo = await repository(params);
	const test = await testInRepo({ ...params, repoId: repo.id });

	if (!test) {
		error(404, 'Test not found');
	}

	const [testruns, projects] = await Promise.all([
		runsOfTest({
			testId: test.id,
			branches: branch ? [branch] : null
		}),
		projectsOfRepo(repo.id)
	]);

	return { repo, test, testruns, projects };
}

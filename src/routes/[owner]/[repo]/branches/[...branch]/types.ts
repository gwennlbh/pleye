import type { projectsOfRepo, repository } from '../../data.remote.js';
import type * as tables from '#lib/server/db/schema.js';

/**
 * One run (a single GitHub workflow job) on the branch page, with its
 * testruns — the shape `runsOfBranch` returns.
 */
export type BranchRun = typeof tables.runs.$inferSelect & {
	testruns: Array<
		typeof tables.testruns.$inferSelect & {
			test: typeof tables.tests.$inferSelect;
			interrupted: boolean;
		}
	>;
};

export type BranchTestrun = BranchRun['testruns'][number];

/** Runs grouped by GitHub workflow run id: `[githubRunId, runs]`. */
export type RunGroups = Array<[number, BranchRun[]]>;

/**
 * Placeholder "run" synthesized by `fillMissingShards` for shards that haven't
 * reported yet. Carries only the fields the row renders.
 */
export type PlaceholderRun = {
	id: string;
	status: 'expecting';
	testruns: never[];
	result: null;
};

export type RunOrPlaceholder = BranchRun | PlaceholderRun;

export type Repo = Awaited<ReturnType<typeof repository>>;
export type Projects = Awaited<ReturnType<typeof projectsOfRepo>>;

export type BranchParams = { owner: string; repo: string; branch: string };

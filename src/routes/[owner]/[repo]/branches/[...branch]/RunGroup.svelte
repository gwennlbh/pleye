<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import { compareAsc as compareDatesAsc } from 'date-fns';
	import RelativeTime from '#lib/RelativeTime.svelte';
	import { aggregateRunResults, failureStats } from '#lib/status.js';
	import { commonPrefixAndSuffixTrimmer, smartStringCompare } from '#lib/utils.js';
	import RunRow from './RunRow.svelte';
	import RunSummary from './RunSummary.svelte';
	import type {
		BranchParams,
		BranchRun,
		PlaceholderRun,
		Projects,
		Repo,
		RunOrPlaceholder
	} from './types.js';

	interface Props {
		/** The GitHub workflow run id grouping these runs */
		runId: number;
		/** The runs sharing that id (one per GitHub job, possibly with reruns) */
		runs: BranchRun[];
		/** Force the details open, and always show the checklist button */
		openDetails: boolean;
		/** Remembers which groups the user opened, across refreshes */
		opened: SvelteSet<number>;
		/** Synthesize placeholder rows for missing numeric shards */
		fillMissingShards: boolean;
		repo: Repo;
		params: BranchParams;
		projects: Projects;
		isPreview: boolean;
		/** Current time, forwarded to running rows to age their duration */
		now: Date;
		markDone: (runId: number) => unknown;
		copyChecklist: (runId: number) => unknown;
	}

	const {
		runId,
		runs,
		openDetails,
		opened,
		fillMissingShards,
		repo,
		params,
		projects,
		isPreview,
		now,
		markDone,
		copyChecklist
	}: Props = $props();

	const inProgress = $derived(runs.some((run) => run.status === 'in_progress'));
	const startedAt = $derived(new Date(Math.min(...runs.map((run) => run.startedAt.getTime()))));

	const jobNameTrimmer = $derived(
		commonPrefixAndSuffixTrimmer(
			runs.map((run) => run.githubJobName),
			'0'
		)
	);

	const runsByJobName = $derived(
		Map.groupBy(runs, (run) => run.githubJobName)
			.entries()
			.toArray()
			.map(
				([jobName, jobRuns]) =>
					[jobName, jobRuns.toSorted((a, b) => compareDatesAsc(a.startedAt, b.startedAt))] as [
						string,
						BranchRun[]
					]
			)
			.toSorted(([a], [b]) => smartStringCompare(jobNameTrimmer(a), jobNameTrimmer(b)))
	);

	const trimmedShardNames = $derived(
		runsByJobName.map(([jobName]) => jobNameTrimmer(jobName).trim())
	);

	const runsByJob = $derived(
		fillMissingShards && trimmedShardNames.every((shard) => !Number.isNaN(Number(shard)))
			? Array.from({ length: Math.max(...trimmedShardNames.map(Number)) })
					.map((_, i) => i + 1)
					.map((i): [string, RunOrPlaceholder[]] => {
						const found = runsByJobName.find(([name]) => Number(jobNameTrimmer(name)) === i);
						if (found) return found;
						return [
							String(i).padStart(Math.max(...trimmedShardNames.map((name) => name.length)), '0'),
							[
								{
									id: `${runId}-placeholder-${i}`,
									status: 'expecting',
									testruns: [],
									result: null
								} satisfies PlaceholderRun
							]
						];
					})
			: runsByJobName
	);

	/** The latest attempt of each job — a rerun supersedes the attempts before it */
	const latestAttempts = $derived(runsByJobName.map(([, attempts]) => attempts.at(-1)!));

	const outcome = $derived(aggregateRunResults(latestAttempts));

	/** Failure ratio across the group's latest attempts, displayed by the summary line */
	const stats = $derived(failureStats(latestAttempts.flatMap((run) => run.testruns)));

	const jobNameLength = $derived(
		Math.max(...runs.map((run) => jobNameTrimmer(run.githubJobName).length))
	);

	const isOpen = $derived(openDetails || opened.has(runId));
</script>

<li style:--job-name-length={jobNameLength}>
	<details
		open={isOpen}
		ontoggle={(e) => {
			e.preventDefault();
			if (openDetails) return;
			if (e.currentTarget.open) {
				opened.add(runId);
			} else {
				opened.delete(runId);
			}
		}}
	>
		<RunSummary
			{repo}
			{runId}
			{startedAt}
			{runs}
			{outcome}
			{stats}
			{inProgress}
			{isPreview}
			open={isOpen}
			onMarkDone={markDone}
			onCopyChecklist={copyChecklist}
		/>

		<ul>
			{#each runsByJob as [jobName, jobRuns] (jobName)}
				{@const hasReruns = jobRuns.length > 1}
				{#if hasReruns}
					{const latest = $derived(jobRuns.at(-1))}
					<li class="testrun reruns-header">
						<span class="subdued">
							|{jobNameTrimmer(jobName)}]
						</span>
						<span class="subdued">
							{#if latest && 'startedAt' in latest}
								{jobRuns.length} runs, latest was <RelativeTime suffix date={latest.startedAt} />
							{:else}
								{jobRuns.length} runs
							{/if}
						</span>
					</li>
				{/if}
				{#each jobRuns as run, i (run.id)}
					<li
						class="testrun"
						data-run-id={run.id}
						class:has-progress-bar={['in_progress', 'expecting'].includes(run.status)}
					>
						<RunRow {run} index={i} {hasReruns} {jobNameTrimmer} {repo} {params} {projects} {now} />
					</li>
				{/each}
			{/each}
		</ul>
	</details>
</li>

<style>
	li {
		display: grid;
		grid-template-columns: minmax(max-content, 4ch) max-content 5ch 7ch 1fr;
		gap: 0 0.75em;
		overflow-x: hidden;
		width: 100%;

		&.has-progress-bar {
			grid-template-columns:
				minmax(max-content, 4ch) max-content repeat(3, 3ch)
				5ch 100px 4ch 4ch 1fr 1fr;
		}
	}

	/* Reruns headers and run rows look alike */
	.testrun {
		overflow-x: hidden;
		text-wrap: nowrap;
	}

	details:open {
		margin-bottom: 1.5em;
	}

	/* A progress row is set apart from non-progress rows around it */
	li.has-progress-bar + li:not(.has-progress-bar),
	li:not(.has-progress-bar) + li.has-progress-bar {
		margin-top: 0.5em;
	}
</style>

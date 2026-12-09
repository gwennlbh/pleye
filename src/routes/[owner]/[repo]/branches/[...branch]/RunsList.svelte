<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import RunGroup from './RunGroup.svelte';
	import type { BranchParams, Projects, Repo, RunGroups } from './types.js';

	interface Props {
		/** Runs grouped by GitHub workflow run id: `[githubRunId, runs]` */
		groupedRuns: RunGroups;
		/** Force each group's details open, and always show the checklist button */
		openDetails?: boolean;
		/** Synthesize placeholder rows for missing numeric shards */
		fillMissingShards?: boolean;
		/** Remembers which groups the user opened, across refreshes */
		opened: SvelteSet<number>;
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
		groupedRuns,
		openDetails = false,
		fillMissingShards = false,
		opened,
		repo,
		params,
		projects,
		isPreview,
		now,
		markDone,
		copyChecklist
	}: Props = $props();
</script>

<ul>
	{#each groupedRuns as [runId, runs] (runId)}
		<RunGroup
			{runId}
			{runs}
			{openDetails}
			{fillMissingShards}
			{opened}
			{repo}
			{params}
			{projects}
			{isPreview}
			{now}
			{markDone}
			{copyChecklist}
		/>
	{:else}
		<li class="empty">Nyathing here</li>
	{/each}
</ul>

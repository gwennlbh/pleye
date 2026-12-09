<script lang="ts">
	import Button from '#lib/Button.svelte';
	import CommitSummary from '#lib/components/CommitSummary.svelte';
	import ExternalLink from '#lib/ExternalLink.svelte';
	import RelativeTime from '#lib/RelativeTime.svelte';
	import { commitURL, workflowRunURL } from '#lib/github.js';
	import type { BranchRun, Repo } from './types.js';

	interface Props {
		repo: Repo;
		/** The workflow run's GitHub id, shown as `#id` and used by the action buttons */
		runId: number;
		/** The earliest start time of the group's runs */
		startedAt: Date;
		/** The group's runs; commit info is read from the first one */
		runs: BranchRun[];
		/** Aggregated result of the group's runs, colors the summary */
		outcome: BranchRun['result'];
		inProgress: boolean;
		isPreview: boolean;
		/** Whether the group's details is open — shows the checklist button, spaces the summary */
		open: boolean;
		onMarkDone: (runId: number) => unknown;
		onCopyChecklist: (runId: number) => unknown;
	}

	const {
		repo,
		runId,
		startedAt,
		runs,
		outcome,
		inProgress,
		isPreview,
		open,
		onMarkDone,
		onCopyChecklist
	}: Props = $props();

	const { commitSha, commitTitle, commitAuthorUsername, commitAuthorName } = $derived(runs[0]);
</script>

<summary
	class={{
		// TODO
		// warning: outcome === 'flaky',
		failure: outcome === 'failed' || outcome === 'timedout',
		subdued: outcome === 'interrupted',
		open
	}}
>
	<ExternalLink sneaky url={workflowRunURL(repo, { githubRunId: runId })}>
		#{runId}
	</ExternalLink>
	<RelativeTime suffix date={startedAt} />
	<ExternalLink sneaky url={commitURL(repo, { commitSha })}>
		{commitSha.slice(0, 7)}
	</ExternalLink>
	<CommitSummary {commitTitle} {commitAuthorName} {commitAuthorUsername} />
	<span class="summary-buttons">
		{#if inProgress && !isPreview}
			<Button
				onclick={(event) => {
					event.stopPropagation();
					return onMarkDone(runId);
				}}
				title="Mark this run as done (use when pleye missed the webhook events)"
			>
				mark done
			</Button>
		{/if}
		{#if open}
			<Button
				onclick={(event) => {
					event.stopPropagation();
					return onCopyChecklist(runId);
				}}
				success="copied!"
				title="Copy a markdown list of tests to do (for this run)"
			>
				checklist
			</Button>
		{/if}
	</span>
</summary>

<style>
	summary {
		display: grid;
		grid-template-columns: max-content 16ch 7ch 800px 1fr max-content;
		gap: 0 0.75em;
		align-items: center;
		width: 100%;
	}

	.summary-buttons {
		display: flex;
		align-items: center;
		gap: 0.5em;
	}

	/* The open group's summary is spaced from the rows below it */
	summary.open {
		margin-bottom: 0.75em;
	}
</style>

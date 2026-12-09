<script lang="ts">
	import { resolve } from '$app/paths';
	import { durationIsLonger, durationToMilliseconds, formatDurationShort } from '#lib/durations.js';
	import { gradientedColor } from '#lib/color.js';
	import ExternalLink from '#lib/ExternalLink.svelte';
	import { workflowJobURL } from '#lib/github.js';
	import StatusIcon from '#lib/StatusIcon.svelte';
	import { testrunIsOngoing } from '#lib/status.js';
	import { clamp } from '#lib/utils.js';
	import { compareDesc as compareDatesDesc, formatDuration, intervalToDuration } from 'date-fns';
	import { expectedTestrunDuration } from './data.remote.js';
	import { linkToTest } from '../../[...test]/links.js';
	import type { BranchParams, Projects, Repo, RunOrPlaceholder } from './types.js';

	interface Props {
		/** A single run attempt, or a placeholder when a shard hasn't reported yet */
		run: RunOrPlaceholder;
		/** This attempt's position within its job */
		index: number;
		/** Whether the job has multiple attempts (reruns) */
		hasReruns: boolean;
		/** Trims the common affixes off job names within a group */
		jobNameTrimmer: (jobName: string) => string;
		repo: Repo;
		params: BranchParams;
		projects: Projects;
		/** Current time, aged periodically by the page, to age the running testrun's duration */
		now: Date;
	}

	const { run, index, hasReruns, jobNameTrimmer, repo, params, projects, now }: Props = $props();

	const currentTestrun = $derived(
		run.status === 'in_progress'
			? run.testruns
					.filter(testrunIsOngoing)
					.toSorted((a, b) => compareDatesDesc(a.startedAt, b.startedAt))
					.at(0)
			: undefined
	);

	const dones = $derived(run.testruns.filter((tr) => !testrunIsOngoing(tr)));
	const okays = $derived(dones.filter((tr) => tr.outcome !== 'unexpected'));
	const interrupteds = $derived(dones.filter((tr) => tr.interrupted));
	const failures = $derived(dones.filter((tr) => tr.outcome === 'unexpected'));
	const flakies = $derived(dones.filter((tr) => tr.outcome === 'flaky'));
</script>

<span class="job-name subdued" class:is-rerun={hasReruns}>
	{#if hasReruns && 'githubJobId' in run}
		| <ExternalLink sneaky url={workflowJobURL(repo, run)} title={run.githubJobName}>
			{index}
		</ExternalLink>
	{:else if 'githubJobId' in run}
		[<ExternalLink sneaky url={workflowJobURL(repo, run)} title={run.githubJobName}>
			{jobNameTrimmer(run.githubJobName)}
		</ExternalLink>]
	{:else}
		[--]
	{/if}
</span>
{#if run.status === 'in_progress'}
	<span class="icon">·</span>
	<span class="failure">
		{#if failures.length > 0}{failures.length}✘{/if}
	</span>
	<span class="warning">
		{#if flakies.length > 0}{flakies.length}~{/if}
	</span>
	<span class="success">
		{#if okays.length > 0}{okays.length}✓{/if}
	</span>
	<span class="progress">
		{dones.length + 1}/{run.testrunsCount}
	</span>
	<progress max={run.testrunsCount} value={dones.length}></progress>
	{#if currentTestrun}
		{@const project = projects.get(currentTestrun.projectId)!}
		{@const duration = intervalToDuration({
			start: currentTestrun.startedAt,
			end: now
		})}

		{#await expectedTestrunDuration({ ...currentTestrun, branch: params.branch })}
			<span class="subdued">
				{formatDurationShort(duration)}
			</span>
		{:then expectedDuration}
			{@const currently = durationToMilliseconds(duration)}
			{@const expected = durationToMilliseconds(expectedDuration)}
			{#if durationIsLonger(duration, expectedDuration, { seconds: 2 })}
				<span
					class="failure"
					style:color={gradientedColor(1, 2, currently / expected, 'subdued', 'failure')}
					title="Test is running overtime. It takes on average {formatDuration(
						expectedDuration
					)} on {project.name}"
				>
					{formatDurationShort(duration)}!
				</span>
			{:else}
				<span
					class="subdued"
					title="On {project.name}, it usually runs in {formatDuration(expectedDuration)}"
				>
					{(clamp(currently / expected) * 100).toFixed(0).padStart(2, ' ')}%
				</span>
			{/if}
		{:catch}
			<span class="subdued">{formatDurationShort(duration)}</span>
		{/await}
		<span class="subdued">
			{'{'}<a
				class="sneaky"
				title={project.name}
				href={resolve('/[owner]/[repo]/projects/[project]', {
					...params,
					project: project.name
				})}
			>
				{project.abbreviation}
			</a>{'}'}
		</span>
		<span class="rest">
			<a class="sneaky" href={linkToTest(params, currentTestrun.test, params.branch)}>
				{currentTestrun.test.title}
			</a>
		</span>
	{:else}
		<span class="step-progress"></span>
		<span class="subdued">waiting...</span>
	{/if}
{:else if run.status === 'expecting'}
	<span class="icon">·</span>
	<span class="failure"></span>
	<span class="warning"></span>
	<span class="success"></span>
	<span class="progress"></span>
	<progress max="0" value="0"></progress>
	<span class="step-progress"></span>
	<span class="subdued">not there yet...</span>
{:else if run.result === 'interrupted'}
	<StatusIcon outcome={null} />
	<span class="subdued">interrupted</span>
{:else if run.result === 'passed'}
	{#if flakies.length === 0}
		<StatusIcon outcome="expected" />
		<span class="count">{okays.length}</span>
		<span class="thing">passed</span>
	{:else}
		<StatusIcon outcome="flaky" />
		<span class="count">
			<span class="warning">{flakies.length}</span>/{dones.length}
		</span>
		<span class="thing"> flakes: </span>
		<span class="flakies">
			{#each flakies as flaky, i (flaky.id)}
				{#if i > 0},
				{/if}
				<a class="sneaky" href={linkToTest(params, flaky.test, params.branch)}>
					{flaky.test.title}
				</a>
			{/each}
		</span>
	{/if}
{:else if run.result === 'failed'}
	<StatusIcon outcome="unexpected" />
	{#if failures.length > 0}
		<span class="count">
			<span class="failure">{failures.length}</span>/{dones.length}
		</span>
		<span class="thing failure"> failed: </span>
		<span class="failures">
			<span class="failure">
				{#each failures.slice(0, 4) as failure, i (failure.id)}
					{#if i > 0},
					{/if}
					<a class="sneaky" href={linkToTest(params, failure.test, params.branch)}>
						{failure.test.title}
					</a>
				{/each}
			</span>
		</span>
	{:else if interrupteds.length > 0}
		<span class="count">
			<span class="failure">{interrupteds.length}</span>/{dones.length}
		</span>
		<span class="thing failure"> interr:</span>
		<span class="failures">
			{#each interrupteds.slice(0, 4) as interrupted, i (interrupted.id)}
				{#if i > 0},&nbsp;
				{/if}
				<a class="sneaky failure" href={linkToTest(params, interrupted.test, params.branch)}>
					{interrupted.test.title}
				</a>
			{/each}
		</span>
	{:else}
		<span class="failure count">{interrupteds.length}/{dones.length}</span>
		<span class="failure thing"> passed,</span>
		<span class="failure failures">but something went wrong</span>
	{/if}
{/if}

<style>
	progress {
		align-self: center;
	}

	.count {
		text-align: right;
	}

	.job-name {
		width: calc(var(--job-name-length) * 1ch + 2ch);
	}

	.failures .failure {
		display: flex;
		flex-wrap: wrap;
	}
</style>

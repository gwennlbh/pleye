<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import TestTree from '#lib/components/TestTree.svelte';
	import { aggregateTestrunOutcomes } from '#lib/status.js';
	import { vscodeURL } from '#lib/filepaths.js';
	import StatusIcon from '#lib/StatusIcon.svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { tick } from 'svelte';
	import { linkToTest } from '../../[...test]/links.js';
	import { projectsOfRepo, repository, testsWithLatestTestrun } from '../../data.remote.js';
	import { buildChecklistMarkdown } from '#lib/checklist.js';
	import { copyTextToClipboard } from '#lib/clipboard.js';
	import {
		checklistForRun,
		latestRunsOfBranch,
		markRunDone,
		previewMode,
		runsOfBranch
	} from './data.remote.js';
	import { holdingKeys } from '../../../../+layout.svelte';
	import RunsList from './RunsList.svelte';

	const { params } = $props();
	const repo = $derived(await repository(params));
	const projects = $derived(await projectsOfRepo(repo.id));

	let refreshing = $state(false);

	const ongoing = $derived(
		await runsOfBranch({ ...params, repoId: repo.id, status: 'in_progress' })
	);
	const completed = $derived(
		await runsOfBranch({ ...params, repoId: repo.id, status: 'completed' })
	);
	/** The latest run on the branch, shown in place of Ongoing when nothing is ongoing */
	const latest = $derived(await latestRunsOfBranch({ ...params, repoId: repo.id }));
	const isPreview = $derived(await previewMode());

	const currently = $derived(await testsWithLatestTestrun({ ...params, repoId: repo.id }));

	const refreshRate = $derived(Number(page.url.searchParams.get('refresh') ?? 3) * 1000);

	let interval: number | NodeJS.Timeout | undefined = $state();
	$effect(() => {
		interval = setInterval(() => {
			refreshing = true;
			void runsOfBranch({ ...params, repoId: repo.id, status: 'in_progress' })
				.refresh()
				.then(async () => tick())
				.then(() => {
					// Nothing is ongoing: the page shows the Latest section instead
					// of Ongoing, so keep it as fresh as the ongoing list itself.
					if (ongoing.length === 0) {
						return latestRunsOfBranch({ ...params, repoId: repo.id }).refresh();
					}
				})
				.then(() => tick())
				.then(() => {
					requestAnimationFrame(() => {
						refreshing = false;
					});
				});
		}, refreshRate);

		return () => clearInterval(interval);
	});

	const opened = new SvelteSet<number>();

	async function markDone(githubRunId: number) {
		await markRunDone({ repoId: repo.id, githubRunId }).updates(
			runsOfBranch({ ...params, repoId: repo.id, status: 'in_progress' }),
			runsOfBranch({ ...params, repoId: repo.id, status: 'completed' }),
			latestRunsOfBranch({ ...params, repoId: repo.id })
		);
	}

	async function copyChecklist(githubRunId: number) {
		const testruns = await checklistForRun({
			...params,
			repoId: repo.id,
			githubRunId,
			origin: window.location.origin
		});

		const markdown = buildChecklistMarkdown(testruns);

		if (!(await copyTextToClipboard(markdown))) {
			throw new Error('Failed to copy checklist to the clipboard.');
		}
	}

	let now = $state(new Date());
	$effect(() => {
		const timer = setInterval(() => {
			now = new Date();
		}, 100);

		return () => clearInterval(timer);
	});
</script>

<header>
	<a href={resolve('/[owner]/[repo]', params)}>back</a>

	<h1>Runs on {params.branch}</h1>
</header>

{#if ongoing.length === 0}
	<section>
		<h2>Latest</h2>

		<RunsList
			groupedRuns={latest}
			openDetails
			{opened}
			{repo}
			{params}
			{projects}
			{isPreview}
			{now}
			{markDone}
			{copyChecklist}
		/>
	</section>
{:else}
	<section>
		<h2>
			Ongoing
			<span class="ping" class:loaded={!refreshing} title="Refreshing every {refreshRate * 1e-3}s">
				&bull;
			</span>
		</h2>

		<RunsList
			groupedRuns={ongoing}
			fillMissingShards
			openDetails
			{opened}
			{repo}
			{params}
			{projects}
			{isPreview}
			{now}
			{markDone}
			{copyChecklist}
		/>
	</section>
{/if}

<section>
	<h2>Currently</h2>

	<TestTree tests={currently}>
		{#snippet node(parent, tests)}
			<span class="node-status" data-hide-if-open>
				<StatusIcon
					outcome={aggregateTestrunOutcomes(
						tests.some((t) => t.latestTestruns.some(({ run }) => run.status === 'in_progress')),
						tests.flatMap((t) => t.latestTestruns)
					)}
				/>
			</span>
			{parent}
		{/snippet}
		{#snippet leaf({ latestTestruns, ...test })}
			<span
				class="status"
				title={latestTestruns
					.map((tr) =>
						[projects.get(tr.projectId)?.name ?? 'Unknown project', tr.outcome || 'unknown'].join(
							': '
						)
					)
					.join(', ')}
			>
				{#if holdingKeys.shift}
					{#each latestTestruns as { run, projectId, outcome, id }, i (id)}
						{@const project = projects.get(projectId)!}
						{#if i > 0}&nbsp;{/if}
						<span class="per-project-status">
							<StatusIcon inProgress={run.status === 'in_progress'} {outcome} />
							<span class="subdued">
								{'{'}<a
									class="sneaky"
									href={resolve('/[owner]/[repo]/projects/[project]', {
										...params,
										project: project.name
									})}
								>
									{project.abbreviation}
								</a>{'}'}
							</span>
						</span>
					{/each}
				{:else}
					<StatusIcon
						outcome={aggregateTestrunOutcomes(
							latestTestruns.some(({ run }) => run.status === 'in_progress'),
							latestTestruns
						)}
					/>
				{/if}
			</span>
			<a
				href={linkToTest(params, test, params.branch)}
				oncontextmenu={(e) => {
					if (!vscodeURL(test)) return;
					e.preventDefault();
					e.currentTarget.href = vscodeURL(test);
					e.currentTarget.click();
				}}
			>
				{test.title}
			</a>
		{/snippet}
	</TestTree>
</section>

<section>
	<h2>Finished</h2>

	<RunsList
		groupedRuns={completed}
		{opened}
		{repo}
		{params}
		{projects}
		{isPreview}
		{now}
		{markDone}
		{copyChecklist}
	/>
</section>

<style>
	@keyframes fadeout {
		from {
			opacity: 1;
		}
		to {
			opacity: 0;
		}
	}

	.ping.loaded {
		animation: fadeout 600ms ease-out forwards;
	}
</style>

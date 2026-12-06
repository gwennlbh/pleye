<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { traceZipUrl } from '#lib/trace-zip.js';
	import { formatDurationShort } from '#lib/durations.js';
	import ExternalLink from '#lib/ExternalLink.svelte';
	import { vscodeURL } from '#lib/filepaths.js';
	import {
		branchURL,
		commitURL,
		pullRequestURL,
		userProfileURL,
		workflowJobURL
	} from '#lib/github.js';
	import RelativeTime from '#lib/RelativeTime.svelte';
	import StatusIcon from '#lib/StatusIcon.svelte';
	import { FancyAnsi } from 'fancy-ansi';
	import TracePanel from './TracePanel.svelte';

	const { params, data } = $props();
	const { test, repo, testruns: runs, projects } = $derived(data);

	// Client-side state for the trace zip HEAD check, keyed by result id.
	// 'loading' memoizes in-flight checks; 'ok'/'unavailable' are terminal.
	let traceCheckStatus = $state<Record<number, 'loading' | 'ok' | 'unavailable'>>({});

	/**
	 * Derives the trace zip URL from the stored trace viewer URL and probes it
	 * with a HEAD request. Client-side only, and only when the enclosing
	 * <details> is expanded — collapsed testruns never issue requests.
	 */
	async function checkTraceZip(resultId: number, traceViewerUrl: string) {
		if (traceCheckStatus[resultId]) return;

		const traceUrl = traceZipUrl(traceViewerUrl);
		if (!traceUrl) return;

		traceCheckStatus = { ...traceCheckStatus, [resultId]: 'loading' };
		try {
			const response = await fetch(traceUrl, { method: 'HEAD' });
			traceCheckStatus = { ...traceCheckStatus, [resultId]: response.ok ? 'ok' : 'unavailable' };
		} catch {
			traceCheckStatus = { ...traceCheckStatus, [resultId]: 'unavailable' };
		}
	}

	function checkResults(results: Array<{ id: number; traceViewerUrl: string | null }>) {
		for (const result of results) {
			if (result.traceViewerUrl) void checkTraceZip(result.id, result.traceViewerUrl);
		}
	}

	// Details that render open never fire a toggle event — check their traces
	// on mount instead, so the latest testrun's buttons appear immediately.
	onMount(() => {
		for (const [, testruns] of runs) {
			const latestCommit = testruns[0].run.commitSha;
			for (const { run, results } of testruns) {
				if (run.commitSha === latestCommit) checkResults(results);
			}
		}
	});

	function ansiToHtml(input: string) {
		const converter = new FancyAnsi();
		let out = '';

		for (const line of input.split('\n')) {
			out += converter.toHtml(line) + '<br>';
		}

		return out;
	}

	function linkifyFilepaths(rootDirectory: string | null, input: string) {
		if (!rootDirectory) return input;

		const pattern = new RegExp(`${rootDirectory}/([^:]+):(\\d+):(\\d+)`, 'g');

		return input.replaceAll(pattern, (_match, relativePath, line, column) => {
			const url = vscodeURL({
				filePath: relativePath,
				locationInFile: [Number(line), Number(column)]
			});

			return `<a rel="external" href="${url}">${relativePath}:${line}:${column}</a>`;
		});
	}
</script>

<svelte:window
	onkeypress={(e) => {
		if (e.key === 'e') {
			window.open(vscodeURL(test));
		}
	}}
/>

<header>
	<p>
		<a href={resolve('/[owner]/[repo]', params)}>back</a> ·
		<a title="click or E to open in VS Code" rel="external" href={vscodeURL(test)}>
			{test.filePath}:{test.locationInFile.join(':')}
		</a>
		{#if page.url.searchParams.has('branch')}
			@ {page.url.searchParams.get('branch')}
			<a href={resolve('/[owner]/[repo]/[...test]', params)}>all</a>
		{/if}
		<span>
			{['', ...test.path].join(' / ')}
		</span>
	</p>
	<h1>
		{test.title}
	</h1>
</header>

{#each runs as [grouping, testruns] (grouping)}
	{@const run = testruns[0].run}
	{@const latestCommit = testruns[0].run.commitSha}
	<section>
		<h2>
			Runs
			{#if run.pullRequestNumber}
				for
				<ExternalLink url={pullRequestURL(repo, run)}>#{run.pullRequestNumber}</ExternalLink>
				{run.pullRequestTitle}
			{:else}
				on
				<ExternalLink url={branchURL(repo, run)}>{run.branch}</ExternalLink>
			{/if}
		</h2>
		<ul>
			{#each testruns as { run, results, ...testrun } (testrun.id)}
				{@const project = projects.get(testrun.projectId)}
				<li>
					<details
						open={run.commitSha === latestCommit}
						ontoggle={(e) => {
							if (e.currentTarget.open) checkResults(results);
						}}
					>
						<summary>
							<ExternalLink sneaky url={commitURL(repo, run)}>
								{run.commitSha.slice(0, 7)}
							</ExternalLink>
							<StatusIcon {results} {...testrun} inProgress={run.status === 'in_progress'} />
							<span
								class="testrun-header"
								class:failure={testrun.outcome === 'unexpected'}
								class:warning={testrun.outcome === 'flaky'}
								class:subdued={testrun.outcome === 'skipped'}
							>
								<span class="run">
									Run
									<ExternalLink sneaky url={workflowJobURL(repo, run)}>
										#{run.githubJobId}
									</ExternalLink>
								</span>
								<span class="duration subdued">
									{#if testrun.duration}
										{formatDurationShort(testrun.duration)}
									{/if}
								</span>
								<span class="project">
									on
									{#if project}
										<a
											class="sneaky"
											href={resolve('/[owner]/[repo]/projects/[project]', {
												...params,
												project: project.name
											})}
										>
											{project.name}
										</a>
									{:else}
										<span class="subdued">project #{testrun.projectId}</span>
									{/if}
								</span>
								<span class="title">{run.commitTitle}</span>
								<span class="author">
									by
									{#if run.commitAuthorUsername}
										<ExternalLink sneaky url={userProfileURL(run.commitAuthorUsername)}>
											{run.commitAuthorName}
										</ExternalLink>
									{:else}
										{run.commitAuthorName}
									{/if}
								</span>
								<span class="committed-at">
									{#if run.committedAt}
										<RelativeTime suffix date={run.committedAt} />
									{/if}
								</span>
							</span>
						</summary>

						{#if results.some((r) => r.errors.length > 0)}
							<ul class="results">
								{#each results.toSorted((a, b) => a.retry - b.retry) as { errors, traceViewerUrl, retry, id, status } (id)}
									{let toggleTracePanel = $state<(area: 'console' | 'attachments') => void>()}
									{let tracePanelShown = $state<'console' | 'attachments' | null>(null)}
									<li class="result" class:no-errors={errors.length === 0}>
										<header>
											<StatusIcon {status} />
											<strong>
												{retry ? `Retry #${retry}` : 'Initial run'}
											</strong>
											{#if traceViewerUrl}
												<ExternalLink url={traceViewerUrl}>Trace viewer</ExternalLink>
												{#if traceCheckStatus[id] === 'ok'}
													<button
														class="as-link"
														class:subdued={tracePanelShown === 'console'}
														onclick={() => toggleTracePanel?.('console')}
														disabled={!toggleTracePanel}
													>
														{#if tracePanelShown === 'console'}
															Close
														{:else}
															Console logs
														{/if}
													</button>
													<button
														class="as-link"
														class:subdued={tracePanelShown === 'attachments'}
														onclick={() => toggleTracePanel?.('attachments')}
														disabled={!toggleTracePanel}
													>
														{#if tracePanelShown === 'attachments'}
															Close
														{:else}
															Attachments
														{/if}
													</button>
												{/if}
											{:else if errors.length > 0}
												<span class="subdued">No trace</span>
											{/if}
										</header>

										{#if traceViewerUrl}
											<TracePanel
												resultId={id}
												bind:open={tracePanelShown}
												bind:toggle={toggleTracePanel}
											/>
										{/if}

										<ul class="errors">
											{#each errors as { id, message, stack, ...location } (id)}
												{@const locationInStack = stack?.includes(
													`${run.baseDirectory}/${location.filePath}:${location.locationInFile?.join(':')}`
												)}

												<li class="error">
													{#if location.filePath && location.locationInFile && !locationInStack}
														<a rel="external" href={vscodeURL(location)}>
															{location.filePath}:{location.locationInFile.join(':')}
														</a>
													{/if}
													<p>
														<!-- {@html linkifyFilepaths(
															run.baseDirectory,
															ansiToHtml(stack || message || '')
														)} -->
														{@html ansiToHtml(stack || message || '')}
													</p>
												</li>
											{/each}
										</ul>
									</li>
								{/each}
							</ul>
						{/if}
					</details>
				</li>
			{/each}
		</ul>
	</section>
{/each}

<style>
	section {
		--l-muted: color-mix(in srgb, currentColor 5%, transparent);
		--d-muted: color-mix(in srgb, currentColor 7%, transparent);
		--muted: light-dark(var(--l-muted), var(--d-muted));
	}

	.results {
		padding-left: 1.25em;
		border-left: 3px solid var(--muted);
	}

	.result {
		margin: 1em 0 2em;

		&.no-errors {
			margin: 1em 0;
		}
	}

	.errors {
		margin-top: 0.5em;
	}

	.error {
		padding: 1.5em;
		background: var(--muted);
		border-radius: 0.5em;
		font-size: 0.9em;
		max-width: 800px;
		overflow-x: auto;
		text-wrap: nowrap;
		margin-bottom: 0.5em;
	}

	summary {
		display: flex;
		align-items: center;
		flex-wrap: nowrap;
		gap: 0.75em;
	}

	.testrun-header {
		display: inline-grid;
		grid-template-columns: max-content 4ch 12ch 40vw max-content max-content;
		gap: 0 0.75em;
	}

	summary .title {
		white-space: nowrap;
		overflow-x: hidden;
		text-overflow: ellipsis;
	}
</style>

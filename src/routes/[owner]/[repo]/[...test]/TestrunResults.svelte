<script lang="ts" module>
	/**
	 * Result of the trace-zip HEAD check, keyed by result id. Owned by the page
	 * (memoized across testruns); the results component reads it to decide
	 * whether to show the console/attachments/requests buttons.
	 */
	export type TraceCheckStatus = Record<number, 'loading' | 'ok' | 'unavailable'>;
</script>

<script lang="ts">
	import { FancyAnsi } from 'fancy-ansi';
	import ExternalLink from '#lib/ExternalLink.svelte';
	import StatusIcon from '#lib/StatusIcon.svelte';
	import { vscodeURL } from '#lib/filepaths.js';
	import type { errors, results as resultsTable } from '#lib/server/db/schema.js';
	import TracePanel, { type TraceArea } from './TracePanel.svelte';

	type ResultWithErrors = typeof resultsTable.$inferSelect & {
		errors: (typeof errors.$inferSelect)[];
	};

	interface Props {
		results: ResultWithErrors[];
		/** The run's base directory, used to link error locations */
		baseDirectory: string | null;
		traceCheckStatus: TraceCheckStatus;
	}

	let { results, baseDirectory, traceCheckStatus }: Props = $props();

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

{#if results.some((r) => r.errors.length > 0)}
	<ul class="results">
		{#each results.toSorted((a, b) => a.retry - b.retry) as { errors, traceViewerUrl, retry, id, status } (id)}
			{let toggleTracePanel = $state<(area: TraceArea) => void>()}
			{let tracePanelShown = $state<TraceArea | null>(null)}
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
								Console logs
							</button>
							<button
								class="as-link"
								class:subdued={tracePanelShown === 'attachments'}
								onclick={() => toggleTracePanel?.('attachments')}
								disabled={!toggleTracePanel}
							>
								Attachments
							</button>
							<button
								class="as-link"
								class:subdued={tracePanelShown === 'requests'}
								onclick={() => toggleTracePanel?.('requests')}
								disabled={!toggleTracePanel}
							>
								HTTP Requests
							</button>
						{/if}
					{:else if errors.length > 0}
						<span class="subdued">No trace</span>
					{/if}
				</header>

				{#if traceViewerUrl}
					<TracePanel resultId={id} bind:open={tracePanelShown} bind:toggle={toggleTracePanel} />
				{/if}

				<ul class="errors">
					{#each errors as { id, message, stack, ...location } (id)}
						{@const locationInStack = stack?.includes(
							`${baseDirectory}/${location.filePath}:${location.locationInFile?.join(':')}`
						)}

						<li class="error">
							{#if location.filePath && location.locationInFile && !locationInStack}
								<a
									rel="external"
									href={vscodeURL({
										filePath: location.filePath,
										locationInFile: location.locationInFile
									})}
								>
									{location.filePath}:{location.locationInFile.join(':')}
								</a>
							{/if}
							<p>
								<!-- {@html linkifyFilepaths(
									baseDirectory,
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

<style>
	/* --muted is defined by the page's <section>, inherited through the DOM */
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
</style>

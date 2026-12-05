<script lang="ts">
	import { resolve } from '$app/paths';
	import { traceOfResult } from './data.remote.js';
	import type { ParsedTrace } from '$lib/server/trace.js';

	interface Props {
		resultId: number;
	}

	const { resultId }: Props = $props();

	let open = $state(false);
	let status = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
	let trace = $state<ParsedTrace | null>(null);
	let errorMessage = $state<string | null>(null);

	async function toggle() {
		if (open) {
			open = false;
			return;
		}
		open = true;
		// Already have a result (the user might just be re-opening the panel)
		if (status === 'ready') return;
		status = 'loading';
		errorMessage = null;
		try {
			trace = await traceOfResult({ resultId });
			status = 'ready';
		} catch (e) {
			errorMessage = e instanceof Error ? e.message : String(e);
			status = 'error';
		}
	}
</script>

<button class="parse-button" type="button" onclick={toggle}>
	{open ? 'Hide trace' : 'Parse trace'}
</button>

{#if open}
	{#if status === 'loading'}
		<p class="subdued">Parsing trace…</p>
	{:else if status === 'error'}
		<p class="error">Failed to parse trace: {errorMessage}</p>
	{:else if trace}
		{#if trace.console.length === 0 && trace.attachments.length === 0}
			<p class="subdued">No console messages or attachments in this trace.</p>
		{/if}

		{#if trace.console.length > 0}
			<h4>Console messages <span class="count">({trace.console.length})</span></h4>
			<ul class="console-list">
				{#each trace.console as entry (entry.timestamp + '|' + entry.source + '|' + entry.text)}
					<li>
						<span class="timestamp">{entry.timestamp}</span>
						<span class="source">[{entry.source}]</span>
						<span class="level" class:level-error={entry.level === 'error'}>{entry.level}</span>
						<span class="text">{entry.text}</span>
						{#if entry.location}
							<span class="location">{entry.location}</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}

		{#if trace.attachments.length > 0}
			<h4>Attachments <span class="count">({trace.attachments.length})</span></h4>
			<ul class="attachments-list">
				{#each trace.attachments as attachment (attachment.index)}
					<li>
						<a
							href={resolve('/attachment/[resultId=integer]/[index=integer]', {
								resultId: String(resultId),
								index: String(attachment.index)
							})}
							target="_blank"
							rel="external">{attachment.name}</a
						>
						<span class="content-type">{attachment.contentType}</span>
						<span class="action">action {attachment.action}</span>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
{/if}

<style>
	.parse-button {
		margin-left: auto;
		padding: 0.2em 0.6em;
		font-size: 0.85em;
		cursor: pointer;
	}

	h4 {
		margin: 0.75em 0 0.25em;
		font-size: 0.9em;
	}

	.count {
		color: var(--muted, #888);
		font-weight: normal;
	}

	.console-list,
	.attachments-list {
		margin: 0;
		padding-left: 1.5em;
		font-size: 0.85em;
	}

	.console-list li {
		display: flex;
		gap: 0.6em;
		align-items: baseline;
		padding: 0.2em 0;
		border-bottom: 1px solid var(--muted, #eee);
	}

	.timestamp,
	.source,
	.location,
	.content-type,
	.action {
		color: #888;
		font-size: 0.85em;
		white-space: nowrap;
	}

	.console-list .text {
		flex: 1;
		word-break: break-word;
	}

	.level-error {
		color: #dc2626;
		font-weight: bold;
	}

	.attachments-list a {
		word-break: break-all;
	}

	.attachments-list {
		display: flex;
		flex-direction: column;
		gap: 0.25em;
	}

	.attachments-list li {
		display: flex;
		gap: 0.6em;
		align-items: baseline;
	}

	.error {
		color: #dc2626;
		margin: 0.5em 0;
	}

	.subdued {
		color: #888;
		margin: 0.5em 0;
	}
</style>

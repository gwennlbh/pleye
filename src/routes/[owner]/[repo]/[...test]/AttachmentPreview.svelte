<script lang="ts">
	import { resolve } from '$app/paths';
	import { Debounced } from 'runed';
	import type { TraceAttachment } from '#lib/server/trace.js';
	import type { AttachmentPreview } from '#lib/server/attachment-preview.js';
	import {
		MAX_INLINE_TEXT_BYTES,
		formatFileSize,
		previewModeFor
	} from '#lib/attachment-preview.js';

	interface Props {
		resultId: number;
		attachment: TraceAttachment;
	}

	let { resultId, attachment }: Props = $props();

	const mode = $derived(previewModeFor(attachment.contentType, attachment.size));

	const previewUrl = $derived(
		resolve('/attachment/[resultId=integer]/[index=integer]/preview', {
			resultId: String(resultId),
			index: String(attachment.index)
		})
	);

	let jqInput = $state('');
	let status = $state<'loading' | 'ready' | 'error'>('loading');
	let preview = $state<AttachmentPreview | null>(null);
	let loadError = $state<string | null>(null);
	// Guards against a slow earlier response landing after a newer one.
	let loadSeq = 0;
	// Aborts the in-flight preview request when a newer one starts.
	let controller: AbortController | null = null;

	// The filter runs once the user stops typing, the way the trace panel's
	// search does — no button to press, and no request per keystroke.
	const jq = new Debounced(() => jqInput.trim(), 250);

	async function load(expression: string | null) {
		controller?.abort();
		const current = new AbortController();
		controller = current;
		const seq = ++loadSeq;
		status = 'loading';
		loadError = null;
		try {
			const url = expression ? `${previewUrl}?jq=${encodeURIComponent(expression)}` : previewUrl;
			const response = await fetch(url, { signal: current.signal });
			if (seq !== loadSeq) return;
			if (!response.ok) {
				let message = `Could not load the preview (HTTP ${response.status})`;
				try {
					const body = await response.json();
					if (typeof body?.message === 'string') message = body.message;
				} catch {
					// Not a JSON error body — keep the status-message.
				}
				throw new Error(message);
			}
			const body: AttachmentPreview = await response.json();
			if (seq !== loadSeq) return;
			preview = body;
			status = 'ready';
		} catch (e) {
			if (seq !== loadSeq) return;
			loadError = e instanceof Error ? e.message : String(e);
			status = 'error';
		}
	}

	// Images are rendered by the browser straight from the preview URL; every
	// other kind comes back as a JSON envelope this component renders. The
	// effect re-runs whenever the debounced filter settles.
	$effect(() => {
		if (mode === 'image') return;
		load(jq.current || null);
	});
</script>

{#if mode === 'image'}
	<div class="image-preview">
		<img src={previewUrl} alt={attachment.name} loading="lazy" />
	</div>
{:else if preview?.kind === 'json'}
	<div class="jq-row">
		<input
			type="text"
			bind:value={jqInput}
			placeholder="jq expression — e.g. .items[] | .name"
			aria-label="jq filter expression"
			autocomplete="off"
			spellcheck="false"
		/>
		{#if status === 'loading'}
			<span class="subdued jq-status">Filtering…</span>
		{/if}
	</div>
	{#if preview.jqError}
		<p class="error">{preview.jqError}</p>
	{/if}
	{#if status === 'error' && loadError}
		<p class="error">{loadError}</p>
	{/if}
	{#if preview.html}
		<div class="code-block">
			<!-- The HTML comes from our own preview route: shiki's output, or
			     HTML-escaped text when highlighting is unavailable. -->
			<!-- eslint-disable-next-line svelte/no-at-html-tags -->
			{@html preview.html}
		</div>
	{:else if !preview.jqError && status !== 'error'}
		<p class="subdued">The jq expression matched nothing.</p>
	{/if}
	{#if preview.truncated}
		<p class="subdued">
			Truncated at {formatFileSize(MAX_INLINE_TEXT_BYTES)} — use the jq expression above to filter the
			rest.
		</p>
	{/if}
{:else if preview?.kind === 'text'}
	<pre class="preview-text">{preview.text}</pre>
{:else if preview?.kind === 'code'}
	<div class="code-block">
		<!-- Shiki's output from our own preview route (see the JSON branch). -->
		<!-- eslint-disable-next-line svelte/no-at-html-tags -->
		{@html preview.html}
	</div>
{:else if preview?.kind === 'too-large'}
	<p class="subdued">Too large to preview ({formatFileSize(preview.size)}).</p>
{:else if preview?.kind === 'unsupported'}
	<p class="subdued">No inline preview for this content.</p>
{:else if status === 'loading'}
	<p class="subdued">Loading preview…</p>
{:else if status === 'error'}
	<p class="error">{loadError}</p>
{/if}

<style>
	.image-preview img {
		max-width: 100%;
		max-height: 24em;
		object-fit: contain;
		border: 1px solid light-dark(#ddd, #333);
		border-radius: 3px;
	}

	.preview-text {
		margin: 0.25em 0;
		overflow: auto;
		max-height: 30em;
		white-space: pre-wrap;
		word-break: break-word;
	}

	/* Shiki emits the light colors inline and the dark ones as --shiki-dark
	   custom properties; switch to the dark ones under a dark scheme. */
	.code-block {
		overflow: auto;
		max-height: 30em;
	}

	.code-block :global(pre.shiki) {
		margin: 0;
		font-size: 1em;
	}

	@media (prefers-color-scheme: dark) {
		.code-block :global(pre.shiki) {
			background-color: var(--shiki-dark-bg) !important;
			color: var(--shiki-dark) !important;
		}

		.code-block :global(pre.shiki span) {
			color: var(--shiki-dark) !important;
		}
	}

	.jq-row {
		display: flex;
		gap: 0.5em;
		align-items: baseline;
		margin: 0.25em 0;
	}

	.jq-row input {
		flex: 1;
		min-width: 0;
		font: inherit;
		color: inherit;
		background: none;
		border: 1px solid light-dark(#ccc, #444);
		border-radius: 3px;
		padding: 0.15em 0.4em;
	}

	.jq-row input:focus-visible {
		outline: 1px solid var(--accent);
	}

	.jq-status {
		font-size: 0.85em;
		white-space: nowrap;
	}

	.error {
		color: #dc2626;
		margin: 0.25em 0;
	}

	.subdued {
		color: #888;
		margin: 0.25em 0;
	}
</style>

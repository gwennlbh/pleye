<script lang="ts">
	import { resolve } from '$app/paths';
	import { traceOfResult } from './data.remote.js';
	import type { ParsedTrace, TraceConsoleEntry } from '$lib/server/trace.js';
	import Fuse from 'fuse.js';

	interface Props {
		resultId: number;
	}

	interface SearchHit {
		entry: TraceConsoleEntry;
		textParts: Array<{ text: string; match: boolean }>;
		locationParts: Array<{ text: string; match: boolean }>;
	}

	const { resultId }: Props = $props();

	// Console levels we can filter on, in display order. Unknown levels (rare)
	// still appear as chips, below.
	const KNOWN_LEVELS = ['error', 'warning', 'info', 'log', 'debug'];

	const levelClass = (level: string) => `level-${level.toLowerCase()}`;

	// Splits `text` into matched and unmatched parts, using fuse's match indices
	// ([start, end], end inclusive).
	function splitHighlight(
		text: string,
		indices: ReadonlyArray<[number, number]> | undefined
	): Array<{ text: string; match: boolean }> {
		if (!indices || indices.length === 0) return [{ text, match: false }];
		const parts: Array<{ text: string; match: boolean }> = [];
		let pos = 0;
		for (const [start, end] of [...indices].sort((a, b) => a[0] - b[0])) {
			const startIdx = Math.max(0, start);
			const endIdx = Math.min(end, text.length - 1);
			if (endIdx < startIdx) continue;
			if (startIdx > pos) parts.push({ text: text.slice(pos, startIdx), match: false });
			parts.push({ text: text.slice(startIdx, endIdx + 1), match: true });
			pos = Math.max(pos, endIdx + 1);
		}
		if (pos < text.length) parts.push({ text: text.slice(pos), match: false });
		if (parts.length === 0) parts.push({ text, match: false });
		return parts;
	}

	let open = $state(false);
	let status = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
	let trace = $state<ParsedTrace | null>(null);
	let errorMessage = $state<string | null>(null);
	let query = $state('');
	let hiddenLevels = $state<string[]>([]);

	const consoleEntries = $derived(trace?.console ?? []);

	const levelList = $derived.by(() => {
		const counts: Record<string, number> = {};
		const seen: string[] = [];
		for (const entry of consoleEntries) {
			counts[entry.level] = (counts[entry.level] ?? 0) + 1;
			if (!seen.includes(entry.level)) seen.push(entry.level);
		}
		const known = KNOWN_LEVELS.filter((l) => l in counts);
		const unknown = seen.filter((l) => !KNOWN_LEVELS.includes(l)).sort();
		return [...known, ...unknown].map((level) => ({ level, count: counts[level] }));
	});

	// Console entries passing the level filter, searched with fuse.js. Timeline
	// order is kept (no score sorting), so matches highlight in place.
	const hits = $derived.by((): SearchHit[] => {
		const base = consoleEntries.filter((entry) => !hiddenLevels.includes(entry.level));
		const q = query.trim();
		if (!q) {
			return base.map((entry) => ({
				entry,
				textParts: [{ text: entry.text, match: false }],
				locationParts: entry.location ? [{ text: entry.location, match: false }] : []
			}));
		}
		const view = base.map((entry) => ({
			entry,
			text: entry.text,
			location: entry.location ?? ''
		}));
		const fuse = new Fuse(view, {
			keys: ['text', 'location'],
			threshold: 0.35,
			includeMatches: true,
			ignoreLocation: true,
			shouldSort: false
		});
		return fuse.search(q).map(({ item, matches }) => {
			const textMatch = matches?.find((m) => m.key === 'text');
			const locationMatch = matches?.find((m) => m.key === 'location');
			return {
				entry: item.entry,
				textParts: splitHighlight(item.entry.text, textMatch?.indices),
				locationParts: item.location ? splitHighlight(item.location, locationMatch?.indices) : []
			};
		});
	});

	const shownCount = $derived(hits.length);
	const totalCount = $derived(consoleEntries.length);
	const isFiltered = $derived(hiddenLevels.length > 0 || query.trim() !== '');

	function toggleLevel(level: string) {
		if (hiddenLevels.includes(level)) {
			hiddenLevels = hiddenLevels.filter((l) => l !== level);
		} else {
			hiddenLevels = [...hiddenLevels, level];
		}
	}

	function resetFilters() {
		hiddenLevels = [];
		query = '';
	}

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

	// Ctrl+F (or Cmd+F on macOS) jumps to the search bar of the first visible
	// panel — relevant when a page hosts several results.
	function onPanelKeydown(e: KeyboardEvent) {
		if (!(e.ctrlKey || e.metaKey)) return;
		if (e.key.toLowerCase() !== 'f') return;

		const panels = [...document.querySelectorAll<HTMLElement>('[data-trace-panel]')];
		const first = panels.find((p) => p.querySelector('.search-input'));
		if (!first) return;

		e.preventDefault();
		const input = first.querySelector<HTMLInputElement>('.search-input');
		input?.focus();
		input?.select();
	}
</script>

<div class="trace-panel" data-trace-panel role="presentation" onkeydown={onPanelKeydown}>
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
				<h4>Console messages <span class="count">({totalCount})</span></h4>

				<div class="console-toolbar">
					<div class="level-filters" role="group" aria-label="Filter by level">
						{#each levelList as item (item.level)}
							<button
								type="button"
								class="chip {levelClass(item.level)}"
								class:chip-off={hiddenLevels.includes(item.level)}
								aria-pressed={!hiddenLevels.includes(item.level)}
								title={hiddenLevels.includes(item.level)
									? `Show ${item.level} messages`
									: `Hide ${item.level} messages`}
								onclick={() => toggleLevel(item.level)}
							>
								{item.level}
								<span class="chip-count">{item.count}</span>
							</button>
						{/each}
					</div>

					<div class="search-wrap">
						<input
							class="search-input"
							type="text"
							placeholder="Search console…"
							bind:value={query}
							aria-label="Search console messages"
							onkeydown={(e: KeyboardEvent) => {
								if (e.key === 'Escape') query = '';
							}}
						/>
						<kbd class="search-hint">Ctrl+F</kbd>
					</div>

					{#if isFiltered}
						<button type="button" class="reset-button" onclick={resetFilters}>Reset</button>
					{/if}
				</div>

				{#if hits.length === 0}
					<p class="subdued">No console messages match the current filters.</p>
				{:else}
					{#if isFiltered}
						<p class="subdued count-line">Showing {shownCount} of {totalCount}</p>
					{/if}
					<ul class="console-list">
						{#each hits as hit (hit.entry.id)}
							<li class={levelClass(hit.entry.level)}>
								<span class="timestamp">{hit.entry.timestamp}</span>
								<span class="source">[{hit.entry.source}]</span>
								<span class="level">{hit.entry.level}</span>
								<span class="text">
									{#each hit.textParts as part, i (i)}{#if part.match}<mark>{part.text}</mark
											>{:else}{part.text}{/if}{/each}
								</span>
								{#if hit.entry.location}
									<span class="location">
										{#each hit.locationParts as part, i (i)}{#if part.match}<mark>{part.text}</mark
												>{:else}{part.text}{/if}{/each}
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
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
</div>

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

	.console-toolbar {
		display: flex;
		align-items: center;
		gap: 0.75em;
		flex-wrap: wrap;
		margin: 0.4em 0 0.2em;
	}

	.level-filters {
		display: flex;
		gap: 0.35em;
		flex-wrap: wrap;
	}

	.chip {
		padding: 0.1em 0.45em;
		font-size: 0.8em;
		font-family: inherit;
		border: 1px solid var(--chip-color, #888);
		border-radius: 0.4em;
		background: transparent;
		color: var(--chip-color, #888);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 0.35em;
		transition: opacity 0.1s ease;
	}

	.chip-off {
		--chip-color: #888;
		border-color: #888;
		color: #888;
		opacity: 0.45;
		text-decoration: line-through;
	}

	.chip-count {
		font-size: 0.85em;
		opacity: 0.75;
	}

	.chip.level-error {
		--chip-color: #dc2626;
	}

	.chip.level-warning {
		--chip-color: light-dark(rgb(202, 138, 4), #facc15);
	}

	.chip.level-info,
	.chip.level-log {
		--chip-color: var(--subdued);
	}

	.chip.level-debug {
		--chip-color: #888;
		opacity: 0.7;
	}

	.search-wrap {
		display: flex;
		align-items: center;
		gap: 0.4em;
		flex: 1;
		min-width: 12em;
	}

	.search-input {
		flex: 1;
		padding: 0.2em 0.5em;
		font-size: 0.85em;
		font-family: inherit;
		background: transparent;
		border: 1px solid #888;
		border-radius: 0.3em;
		color: inherit;
		outline: none;
	}

	.search-input:focus {
		border-color: var(--accent, #e939c3);
	}

	.search-hint {
		font-size: 0.75em;
		padding: 0.1em 0.35em;
		border-radius: 0.3em;
		border: 1px solid #888;
		opacity: 0.6;
		white-space: nowrap;
	}

	.reset-button {
		padding: 0.15em 0.5em;
		font-size: 0.8em;
		font-family: inherit;
		border: 1px solid #888;
		border-radius: 0.3em;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}

	.reset-button:hover {
		background: rgba(128, 128, 128, 0.12);
	}

	.count-line {
		margin: 0.2em 0;
		font-size: 0.8em;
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

	mark {
		background: light-dark(#ffe066, rgba(250, 204, 21, 0.4));
		color: inherit;
		padding: 0 0.1em;
		border-radius: 0.15em;
	}

	.level-error .level {
		color: #dc2626;
		font-weight: bold;
	}

	.level-warning .level {
		color: light-dark(rgb(202, 138, 4), #facc15);
		font-weight: bold;
	}

	.level-info .level,
	.level-log .level {
		color: var(--subdued);
	}

	.level-debug {
		opacity: 0.55;
	}

	.level-debug .level {
		color: var(--subdued);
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

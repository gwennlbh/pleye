<script lang="ts">
	import { resolve } from '$app/paths';
	import { traceOfResult } from './data.remote.js';
	import type { ParsedTrace, TraceConsoleEntry } from '#lib/server/trace.js';
	import Fuse from 'fuse.js';
	import { on } from 'svelte/events';
	import { Debounced } from 'runed';
	import { tick } from 'svelte';

	interface Props {
		resultId: number;
		/** Bindable, readonly, area shown, null if closed */
		open: 'console' | 'attachments' | null;
		/**
		 * Bindable, use to toggle the panel. The panel assigns itself at mount
		 * so the parent's buttons always reference the real implementation.
		 */
		toggle: undefined | ((area: 'console' | 'attachments') => void);
	}

	interface SearchHit {
		entry: TraceConsoleEntry;
		textParts: Array<{ text: string; match: boolean }>;
		locationParts: Array<{ text: string; match: boolean }>;
	}

	type Row =
		| { kind: 'hit'; entry: TraceConsoleEntry; hit: SearchHit }
		| { kind: 'context'; entry: TraceConsoleEntry };

	// How many hidden lines (above and below) each click reveal's, in order.
	const EXPAND_STEPS = [1, 4, 8, 12, 20];

	let { resultId, toggle = $bindable(), open = $bindable(null) }: Props = $props();

	// Announce the panel's toggle function to the parent so its buttons can
	// open and close it. (Without this, `toggle` stays undefined and the
	// parent's Open/Close buttons render disabled.)
	toggle = togglePanel;

	let el = $state<HTMLElement>();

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

	let status = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
	let trace = $state<ParsedTrace | null>(null);
	let errorMessage = $state<string | null>(null);
	let query = $state('');
	let hiddenLevels = $state<string[]>(['debug']);
	// Entry id -> context radius (hidden lines shown above/below the line)
	let expanded = $state<Record<number, number>>({});

	const consoleEntries = $derived(
		trace?.console?.map((entry) => ({
			...entry,
			source: { browser: '📱' }[entry.source] ?? entry.source
		})) ?? []
	);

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

	const base = $derived(consoleEntries.filter((entry) => !hiddenLevels.includes(entry.level)));

	const view = $derived(
		base.map((entry) => ({
			entry,
			text: entry.text,
			location: entry.location ?? ''
		}))
	);

	const fuse = $derived(
		new Fuse(view, {
			keys: ['text', 'location'],
			threshold: 0.35,
			includeMatches: true,
			ignoreLocation: true,
			shouldSort: false
		})
	);

	const q = new Debounced(() => query.trim(), 250);

	// Console entries passing the level filter, searched with fuse.js. Timeline
	// order is kept (no score sorting), so matches highlight in place.
	const hits = $derived.by((): SearchHit[] => {
		if (!q.current) {
			return base.map((entry) => ({
				entry,
				textParts: [{ text: entry.text, match: false }],
				locationParts: entry.location ? [{ text: entry.location, match: false }] : []
			}));
		}

		return fuse.search(q.current).map(({ item, matches }) => {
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

	// The visible list: hits (filtered) interleaved with the hidden context
	// lines revealed by expanding a hit. Each line is keyed by entry.id, so hit
	// and context rows are globally unique.
	const rows = $derived.by((): Row[] => {
		const isHit = (entry: TraceConsoleEntry) => hits.some((h) => h.entry.id === entry.id);

		// Hidden neighbors of expanded hits, in reveal order.
		const contextIds: number[] = [];
		if (isFiltered) {
			for (const hit of hits) {
				const radius = expanded[hit.entry.id] ?? 0;
				if (radius <= 0) continue;
				const idx = consoleEntries.findIndex((e) => e.id === hit.entry.id);
				if (idx === -1) continue;
				let above = 0;
				let below = 0;
				for (let j = idx - 1; j >= 0 && above < radius; j--) {
					const e = consoleEntries[j];
					if (!isHit(e)) {
						contextIds.push(e.id);
						above++;
					}
				}
				for (let j = idx + 1; j < consoleEntries.length && below < radius; j++) {
					const e = consoleEntries[j];
					if (!isHit(e)) {
						contextIds.push(e.id);
						below++;
					}
				}
			}
		}

		const out: Row[] = [];
		const emitted: number[] = [];
		for (const entry of consoleEntries) {
			const hit = hits.find((h) => h.entry.id === entry.id);
			if (hit) {
				out.push({ kind: 'hit', entry, hit });
			} else if (contextIds.includes(entry.id) && !emitted.includes(entry.id)) {
				out.push({ kind: 'context', entry });
				emitted.push(entry.id);
			}
		}
		return out;
	});

	const contextCount = $derived(rows.filter((r) => r.kind === 'context').length);

	async function keepRowUnderCursor(entryId: number, actions: () => void) {
		const element = el?.querySelector<HTMLElement>(`[data-entry-id="${entryId}"]`);
		if (!element) return;

		const y0 = element.offsetTop;

		actions();
		await tick();

		const y1 = element.offsetTop;

		// if the delta is positive, that means offsetTop increased
		// which means the row was moved down
		// so we need to scroll down
		// so we need to increase scrollTop
		window.scrollBy({
			behavior: 'instant',
			top: y1 - y0
		});
	}

	// Clicking a line reveals more context around it: 1 above/below, then 4/4,
	// 8/8, 12/12 and 20/20. Shift-click and double-click reset to 0.
	async function onExpandClick(event: MouseEvent, entryId: number) {
		if (!isFiltered) return;
		await keepRowUnderCursor(entryId, () => {
			if (event.shiftKey) {
				deleteExpanded(entryId);
				return;
			}
			const current = expanded[entryId] ?? 0;
			const next = EXPAND_STEPS.find((s) => s > current) ?? current;
			if (next !== current) expanded = { ...expanded, [entryId]: next };
		});
	}

	async function onExpandDblclick(entryId: number) {
		if (!isFiltered) return;
		await keepRowUnderCursor(entryId, () => {
			deleteExpanded(entryId);
		});
	}

	async function deleteExpanded(entryId: number) {
		if (!(entryId in expanded)) return;
		await keepRowUnderCursor(entryId, () => {
			const next = { ...expanded };
			delete next[entryId];
			expanded = next;
		});
	}

	function toggleLevel(level: string) {
		// Select a single level when everything was shown
		if (levelList.every(({ level }) => !hiddenLevels.includes(level))) {
			hiddenLevels = levelList.map((l) => l.level).filter((l) => l !== level);
			return;
		}

		if (hiddenLevels.includes(level)) {
			hiddenLevels = hiddenLevels.filter((l) => l !== level);
		} else {
			hiddenLevels = [...hiddenLevels, level];
		}

		if (levelList.every(({ level }) => hiddenLevels.includes(level))) {
			hiddenLevels = [];
		}
	}

	function resetFilters() {
		hiddenLevels = [];
		query = '';
	}

	async function togglePanel(area: 'console' | 'attachments') {
		if (open === area) {
			open = null;
			return;
		}

		open = area;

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
	$effect(() => {
		return on(window, 'keyup', (e) => {
			if (!(e.ctrlKey || e.metaKey)) return;
			if (e.key.toLowerCase() !== 'f') return;

			const panels = [...document.querySelectorAll('[data-trace-panel]')];
			const first = panels.find((p) => p.querySelector('search input'));
			if (!first) return;

			e.preventDefault();
			const input = first.querySelector<HTMLInputElement>('search input');
			input?.focus();
			input?.select();
		});
	});
</script>

<div class="trace-panel" data-trace-panel role="presentation" bind:this={el}>
	{#if open}
		{#if status === 'loading'}
			<p class="subdued">Parsing trace…</p>
		{:else if status === 'error'}
			<p class="error">
				{#await Promise.try(() => JSON.parse(errorMessage)) then parsed}
					{#if Object.keys(parsed).length === 1 && 'message' in parsed}
						{parsed.message}
					{:else}
						{errorMessage}
					{/if}
				{:catch}
					{errorMessage}
				{/await}
			</p>
		{:else if trace}
			{#if trace.console.length === 0 && trace.attachments.length === 0}
				<p class="subdued">No console messages or attachments in this trace.</p>
			{/if}

			{#if open === 'console' && trace.console.length > 0}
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
								<span class="chip-count">{item.count}</span>
								{item.level}
							</button>
						{/each}
					</div>

					<search class="search-wrap">
						<input
							class="search-input"
							type="text"
							placeholder="Search console… (Ctrl+F)"
							bind:value={query}
							aria-label="Search console messages"
							onblur={() => {
								query = '';
								q.updateImmediately();
							}}
						/>
					</search>

					{#if isFiltered}
						<button type="button" class="reset-button" onclick={resetFilters}>Reset</button>
					{/if}
				</div>

				{#if hits.length === 0}
					<p class="subdued">No console messages match the current filters.</p>
				{:else}
					{#if isFiltered}
						<p class="subdued count-line">
							Showing {shownCount} of {totalCount}
							{#if contextCount > 0}
								<span class="context-count">· +{contextCount} context </span>
							{/if}
						</p>
					{/if}
					<ul class="console-list">
						{#each rows as row (row.entry.id)}
							{#if row.kind === 'hit'}
								{@const radius = expanded[row.entry.id] ?? 0}
								<li
									class="console-row {levelClass(row.entry.level)}"
									data-entry-id={row.entry.id}
									class:expanded={radius > 0}
									class:clickable={isFiltered}
									role="presentation"
									title={isFiltered
										? 'Click to reveal more context · shift-click / double-click to collapse'
										: undefined}
									onclick={async (e: MouseEvent) => onExpandClick(e, row.entry.id)}
									ondblclick={async () => onExpandDblclick(row.entry.id)}
								>
									<span class="timestamp">{row.entry.timestamp}</span>
									<span class="source">{row.entry.source}</span>
									<span class="level">{row.entry.level}</span>
									<span class="text">
										{#each row.hit.textParts as part, i (i)}{#if part.match}<mark>
													{part.text}
												</mark>{:else}{part.text}{/if}{/each}
									</span>
									{#if row.entry.location}
										<span class="location">
											{#each row.hit.locationParts as part, i (i)}{#if part.match}<mark>
														{part.text}
													</mark>{:else}{part.text}{/if}{/each}
										</span>
									{/if}
									{#if isFiltered}
										<span class="expand-hint" aria-hidden="true">
											{radius > 0 ? `+${radius}` : '+'}
										</span>
									{/if}
								</li>
							{:else}
								<li class="console-row context {levelClass(row.entry.level)}">
									<span class="timestamp">{row.entry.timestamp}</span>
									<span class="source">{row.entry.source}</span>
									<span class="level">{row.entry.level}</span>
									<span class="text">{row.entry.text}</span>
									{#if row.entry.location}
										<span class="location">{row.entry.location}</span>
									{/if}
								</li>
							{/if}
						{/each}
					</ul>
				{/if}
			{/if}

			{#if open === 'attachments' && trace.attachments.length > 0}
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
								rel="external"
							>
								{attachment.name}
							</a>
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
		padding: 0.2em 2px;
		border-bottom: 1px solid transparent;
		border-left: 2px solid transparent;
		border-right: 2px solid transparent;
	}

	.console-row.clickable {
		cursor: pointer;
	}

	.console-row.clickable:hover {
		background: rgba(128, 128, 128, 0.1);
	}

	.console-row.expanded {
		background: rgba(128, 128, 128, 0.07);
		border-left: 2px solid var(--accent);
		border-right: 2px solid var(--accent);
	}

	.console-row.context {
		border-left: 2px dashed var(--accent);
		border-right: 2px dashed var(--accent);

		.console-row:has(+ &.first),
		&.last {
			border-bottom-color: var(--accent);
			border-bottom-style: dashed;
		}
	}

	.expand-hint {
		margin-left: auto;
		color: var(--subdued, #888);
		font-size: 0.8em;
		font-weight: bold;
		opacity: 0;
		transition: opacity 0.1s ease;
	}

	.console-row.clickable:hover .expand-hint,
	.console-row.expanded .expand-hint {
		opacity: 0.8;
	}

	.context-count {
		opacity: 0.85;
	}

	mark {
		background: light-dark(#ffe066, rgba(250, 204, 21, 0.4));
		color: inherit;
		padding: 0 0.1em;
		border-radius: 0.15em;
	}

	.level {
		width: 10ch;
		overflow: clip;
		text-overflow: ellipsis;
		text-align: right;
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

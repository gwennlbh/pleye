<script lang="ts" module>
	/** The areas the trace panel can show, one at a time. */
	export type TraceArea = 'console' | 'attachments' | 'requests';
</script>

<script lang="ts">
	import { resolve } from '$app/paths';
	import { traceOfResult } from './data.remote.js';
	import type { ParsedTrace, TraceConsoleEntry, TraceHttpRequest } from '#lib/server/trace.js';
	import FilterBar, { type FilterBarItem } from '#lib/components/FilterBar.svelte';
	import AttachmentPreview from './AttachmentPreview.svelte';
	import { contentTypeKind, formatFileSize, previewModeFor } from '#lib/attachment-preview.js';
	import Fuse from 'fuse.js';
	import { on } from 'svelte/events';
	import { Debounced } from 'runed';
	import { tick } from 'svelte';

	interface Props {
		resultId: number;
		/** Bindable, readonly, area shown, null if closed */
		open: TraceArea | null;
		/**
		 * Bindable, use to toggle the panel. The panel assigns itself at mount
		 * so the parent's buttons always reference the real implementation.
		 */
		toggle: undefined | ((area: TraceArea) => void);
	}

	interface SearchHit {
		entry: TraceConsoleEntry;
		textParts: Array<{ text: string; match: boolean }>;
		locationParts: Array<{ text: string; match: boolean }>;
	}

	type Row =
		| { kind: 'hit'; entry: TraceConsoleEntry; hit: SearchHit }
		| { kind: 'context'; entry: TraceConsoleEntry };

	interface RequestHit {
		request: TraceHttpRequest;
		pathParts: Array<{ text: string; match: boolean }>;
	}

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

	/** The levels hidden out of the box, and what Reset goes back to. */
	const DEFAULT_HIDDEN_LEVELS = ['debug'];

	/** Chip colour per console level, as understood by {@link FilterBar}. */
	const LEVEL_COLORS: Record<string, FilterBarItem['color']> = {
		error: 'danger',
		warning: 'warning',
		info: 'muted',
		log: 'muted',
		debug: 'dimmed'
	};

	const levelClass = (level: string) => `level-${level.toLowerCase()}`;

	/**
	 * Toggles one chip of a filter group: clicking a chip while everything is
	 * shown selects just it, and hiding the last one shows everything again.
	 */
	function toggleFilter(all: string[], hidden: string[], key: string): string[] {
		if (all.every((k) => !hidden.includes(k))) {
			return all.filter((k) => k !== key);
		}

		const next = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key];

		return all.every((k) => next.includes(k)) ? [] : next;
	}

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
	let hiddenLevels = $state<string[]>([...DEFAULT_HIDDEN_LEVELS]);
	// Entry id -> context radius (hidden lines shown above/below the line)
	let expanded = $state<Record<number, number>>({});
	// Attachment index -> whether its inline preview is shown
	let openPreview = $state<Record<number, boolean>>({});

	const consoleEntries = $derived(
		trace?.console?.map((entry) => ({
			...entry,
			source: { browser: '[]', stdout: '>_' }[entry.source] ?? entry.source
		})) ?? []
	);

	const levelList = $derived.by((): FilterBarItem[] => {
		const counts: Record<string, number> = {};
		const seen: string[] = [];
		for (const entry of consoleEntries) {
			counts[entry.level] = (counts[entry.level] ?? 0) + 1;
			if (!seen.includes(entry.level)) seen.push(entry.level);
		}
		const known = KNOWN_LEVELS.filter((l) => l in counts);
		const unknown = seen.filter((l) => !KNOWN_LEVELS.includes(l)).sort();
		return [...known, ...unknown].map((level) => ({
			key: level,
			label: level,
			count: counts[level],
			color: LEVEL_COLORS[level]
		}));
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

	// --- HTTP requests -----------------------------------------------------

	// Statuses we can filter on, in display order. `ERR` is what the CLI prints
	// for a request that never got a response.
	const STATUS_CLASSES = ['1xx', '2xx', '3xx', '4xx', '5xx', 'ERR'] as const;
	type StatusClass = (typeof STATUS_CLASSES)[number];

	/** The statuses the panel shows out of the box: everything that failed. */
	const FAILED_STATUSES: StatusClass[] = ['4xx', '5xx', 'ERR'];

	/**
	 * The media types the panel hides out of the box: the page's own styles and
	 * scripts, which drown out everything worth looking at.
	 */
	const DEFAULT_HIDDEN_TYPES = ['text/css', 'text/javascript'];

	const nonFailedStatuses = (): string[] =>
		STATUS_CLASSES.filter((s) => !FAILED_STATUSES.includes(s));

	function statusClassOf(status: number | null): StatusClass {
		if (status === null) return 'ERR';
		if (status < 200) return '1xx';
		if (status < 300) return '2xx';
		if (status < 400) return '3xx';
		if (status < 500) return '4xx';
		return '5xx';
	}

	const statusColor: Record<StatusClass, FilterBarItem['color']> = {
		'1xx': 'muted',
		'2xx': 'success',
		'3xx': 'muted',
		'4xx': 'warning',
		'5xx': 'danger',
		ERR: 'danger'
	};

	let requestQuery = $state('');
	let hiddenStatuses = $state<string[]>(nonFailedStatuses());
	let hiddenTypes = $state<string[]>([...DEFAULT_HIDDEN_TYPES]);

	const requests = $derived(trace?.requests ?? []);

	const statusList = $derived.by((): FilterBarItem[] => {
		const counts: Record<string, number> = {};
		for (const request of requests) {
			const status = statusClassOf(request.status);
			counts[status] = (counts[status] ?? 0) + 1;
		}
		return STATUS_CLASSES.filter((s) => s in counts).map((s) => ({
			key: s,
			label: s,
			count: counts[s],
			color: statusColor[s]
		}));
	});

	const typeList = $derived.by((): FilterBarItem[] => {
		const counts: Record<string, number> = {};
		for (const request of requests) {
			const type = request.mimeType ?? 'unknown';
			counts[type] = (counts[type] ?? 0) + 1;
		}
		return Object.entries(counts)
			.toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
			.map(([type, count]) => ({ key: type, label: type, count }));
	});

	const requestFuse = $derived(
		new Fuse(requests, {
			keys: ['path'],
			threshold: 0.35,
			includeMatches: true,
			ignoreLocation: true,
			shouldSort: false
		})
	);

	const rq = new Debounced(() => requestQuery.trim(), 250);

	const passesFilters = (request: TraceHttpRequest) =>
		!hiddenStatuses.includes(statusClassOf(request.status)) &&
		!hiddenTypes.includes(request.mimeType ?? 'unknown');

	// Requests passing the status and media-type filters, searched with fuse.js.
	// Trace order is kept (no score sorting), so matches highlight in place.
	const requestHits = $derived.by((): RequestHit[] => {
		const base = requests.filter(passesFilters);
		if (!rq.current) {
			return base.map((request) => ({
				request,
				pathParts: [{ text: request.path, match: false }]
			}));
		}

		return requestFuse
			.search(rq.current)
			.filter(({ item }) => passesFilters(item))
			.map(({ item, matches }) => {
				const match = matches?.find((m) => m.key === 'path');
				return {
					request: item,
					pathParts: splitHighlight(item.path, match?.indices)
				};
			});
	});

	const shownRequestCount = $derived(requestHits.length);
	const totalRequestCount = $derived(requests.length);
	const isRequestsFiltered = $derived(
		hiddenStatuses.length > 0 || hiddenTypes.length > 0 || requestQuery.trim() !== ''
	);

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
		hiddenLevels = toggleFilter(
			levelList.map((item) => item.key),
			hiddenLevels,
			level
		);
	}

	function toggleStatus(status: string) {
		hiddenStatuses = toggleFilter(
			statusList.map((item) => item.key),
			hiddenStatuses,
			status
		);
	}

	function toggleType(type: string) {
		hiddenTypes = toggleFilter(
			typeList.map((item) => item.key),
			hiddenTypes,
			type
		);
	}

	function resetFilters() {
		// Back to how the panel opened: debug logs hidden.
		hiddenLevels = [...DEFAULT_HIDDEN_LEVELS];
		query = '';
	}

	function resetRequestFilters() {
		// Back to how the panel opened: only failed requests, no styles or scripts.
		hiddenStatuses = nonFailedStatuses();
		hiddenTypes = [...DEFAULT_HIDDEN_TYPES];
		requestQuery = '';
	}

	async function togglePanel(area: TraceArea) {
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
			{#if trace.console.length === 0 && trace.attachments.length === 0 && trace.requests.length === 0}
				<p class="subdued">No console messages, attachments or HTTP requests in this trace.</p>
			{/if}

			{#if open === 'console' && trace.console.length > 0}
				<h4>Console messages <span class="count">({totalCount})</span></h4>

				<FilterBar
					groups={[
						{
							label: 'Filter by level',
							items: levelList,
							hidden: hiddenLevels,
							onToggle: toggleLevel
						}
					]}
					bind:query
					placeholder="Search console… (Ctrl+F)"
					searchLabel="Search console messages"
					filtered={isFiltered}
					onreset={resetFilters}
					onSearchClear={() => q.updateImmediately()}
				/>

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
						{@const mode = previewModeFor(attachment.contentType, attachment.size)}
						<li>
							<div class="attachment-row">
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
								{#if attachment.size !== null}
									<span class="size">{formatFileSize(attachment.size)}</span>
								{/if}
								{#if mode !== 'none'}
									<button
										class="as-link"
										aria-expanded={openPreview[attachment.index] ?? false}
										onclick={() => {
											openPreview[attachment.index] = !(openPreview[attachment.index] ?? false);
										}}
									>
										{openPreview[attachment.index] ? 'Hide preview' : 'Preview'}
									</button>
								{:else if attachment.size !== null && contentTypeKind(attachment.contentType) !== 'binary'}
									<span class="subdued size-hint">too large to preview</span>
								{/if}
							</div>
							{#if mode !== 'none' && openPreview[attachment.index]}
								<AttachmentPreview {resultId} {attachment} />
							{/if}
						</li>
					{/each}
				</ul>
			{/if}

			{#if open === 'requests' && trace.requests.length > 0}
				<h4>HTTP requests <span class="count">({totalRequestCount})</span></h4>

				<FilterBar
					groups={[
						{
							label: 'Filter by status',
							items: statusList,
							hidden: hiddenStatuses,
							onToggle: toggleStatus
						},
						{
							label: 'Filter by media type',
							items: typeList,
							hidden: hiddenTypes,
							onToggle: toggleType
						}
					]}
					bind:query={requestQuery}
					placeholder="Search requests… (Ctrl+F)"
					searchLabel="Search HTTP requests"
					filtered={isRequestsFiltered}
					onreset={resetRequestFilters}
					onSearchClear={() => rq.updateImmediately()}
				/>

				{#if requestHits.length === 0}
					<p class="subdued">No HTTP requests match the current filters.</p>
				{:else}
					{#if isRequestsFiltered}
						<p class="subdued count-line">
							Showing {shownRequestCount} of {totalRequestCount}
						</p>
					{/if}
					<ul class="requests-list">
						{#each requestHits as { request, pathParts } (request.ordinal)}
							<li class="request-row status-{statusClassOf(request.status).toLowerCase()}">
								<span class="status">{request.status ?? 'ERR'}</span>
								<span class="method">{request.method}</span>
								<span class="type">{request.mimeType ?? 'unknown'}</span>
								<span class="path">
									{#each pathParts as part, i (i)}{#if part.match}<mark>
												{part.text}
											</mark>{:else}{part.text}{/if}{/each}
								</span>
								<span class="duration">{request.duration}</span>
							</li>
						{/each}
					</ul>
				{/if}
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

	.count-line {
		margin: 0.2em 0;
		font-size: 0.8em;
	}

	.console-list,
	.attachments-list,
	.requests-list {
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
	.size,
	.method,
	.type,
	.duration {
		color: #888;
		font-size: 0.85em;
		white-space: nowrap;
	}

	.console-list .text {
		flex: 1;
		word-break: break-word;
	}

	.requests-list li {
		display: flex;
		gap: 0.6em;
		align-items: baseline;
	}

	.status {
		width: 4ch;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	.status-5xx .status,
	.status-err .status {
		color: var(--failure);
		font-weight: bold;
	}

	.status-4xx .status {
		color: var(--warning);
		font-weight: bold;
	}

	.status-2xx .status {
		color: var(--success);
	}

	.status-1xx .status,
	.status-3xx .status {
		color: var(--subdued);
	}

	.method {
		width: 6ch;
	}

	.type {
		width: 22ch;
		overflow: clip;
		text-overflow: ellipsis;
	}

	.duration {
		font-variant-numeric: tabular-nums;
	}

	.requests-list .path {
		flex: 1;
		word-break: break-all;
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
		flex-direction: column;
		gap: 0.25em;
	}

	.attachment-row {
		display: flex;
		gap: 0.6em;
		align-items: baseline;
	}

	.size-hint {
		font-size: 0.85em;
		white-space: nowrap;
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

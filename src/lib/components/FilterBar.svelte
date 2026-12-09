<script lang="ts" module>
	/** One toggleable filter chip. */
	export interface FilterBarItem {
		key: string;
		label: string;
		/** How many entries the filter matches, shown on the chip */
		count: number;
		/**
		 * Colour modifier — one of the palette classes this component styles
		 * (`danger`, `warning`, `success`, `muted`, `dimmed`). Omit it for a
		 * colourless chip.
		 */
		color?: 'danger' | 'warning' | 'success' | 'muted' | 'dimmed';
	}

	/** A row of chips filtering one aspect of a list. */
	export interface FilterBarGroup {
		/** Accessible name of the group, e.g. `Filter by level` */
		label: string;
		items: FilterBarItem[];
		/** Keys of the currently hidden items */
		hidden: string[];
		onToggle: (key: string) => void;
	}
</script>

<script lang="ts">
	interface Props {
		groups: FilterBarGroup[];
		/** Bindable search text */
		query: string;
		placeholder: string;
		/** Accessible name of the search input */
		searchLabel: string;
		/** Whether any filter is active — shows the Reset button */
		filtered: boolean;
		onreset: () => void;
		/** Runs after the search box was cleared because it lost focus */
		onSearchClear?: () => void;
	}

	let {
		groups,
		query = $bindable(''),
		placeholder,
		searchLabel,
		filtered,
		onreset,
		onSearchClear
	}: Props = $props();
</script>

<div class="filter-bar">
	{#each groups as group (group.label)}
		<div class="chip-group" role="group" aria-label={group.label}>
			{#each group.items as item (item.key)}
				{@const shown = !group.hidden.includes(item.key)}
				<button
					type="button"
					class="chip {item.color ?? ''}"
					class:chip-off={!shown}
					aria-pressed={shown}
					title={shown ? `Hide ${item.label}` : `Show ${item.label}`}
					onclick={() => group.onToggle(item.key)}
				>
					<span class="chip-count">{item.count}</span>
					{item.label}
				</button>
			{/each}
		</div>
	{/each}

	<search class="search-wrap">
		<input
			class="search-input"
			type="text"
			{placeholder}
			aria-label={searchLabel}
			bind:value={query}
			onblur={() => {
				query = '';
				onSearchClear?.();
			}}
		/>
	</search>

	{#if filtered}
		<button type="button" class="reset-button" onclick={onreset}>Reset</button>
	{/if}
</div>

<style>
	.filter-bar {
		display: flex;
		align-items: center;
		gap: 0.75em;
		flex-wrap: wrap;
		margin: 0.4em 0 0.2em;
	}

	.chip-group {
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

	.chip.danger {
		--chip-color: var(--failure);
	}

	.chip.warning {
		--chip-color: var(--warning);
	}

	.chip.success {
		--chip-color: var(--success);
	}

	.chip.muted {
		--chip-color: var(--subdued);
	}

	.chip.dimmed {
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
</style>

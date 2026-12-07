<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		/** Called when the button is clicked; while it runs, the button shows `pending` */
		onclick?: (event: MouseEvent) => unknown;
		/** Text shown while `onclick` is running */
		pending?: string;
		/**
		 * Text shown for `successDuration` ms after `onclick` resolved successfully.
		 * Omit it to not show any success state.
		 */
		success?: string;
		/** How long `success` is shown, in milliseconds */
		successDuration?: number;
		/** Whether the button is disabled even when no handler is running */
		disabled?: boolean;
		/** Tooltip */
		title?: string;
		/** Extra CSS class; the component's own styles always apply on top */
		class?: string;
		children?: Snippet<[]>;
	}

	let {
		onclick,
		pending = '…',
		success,
		successDuration = 1500,
		disabled = false,
		children,
		...rest
	}: Props = $props();

	let running = $state(false);
	let succeeded = $state(false);
	let successTimeout: number | NodeJS.Timeout | undefined;

	async function handleClick(event: MouseEvent) {
		if (running) return;

		running = true;
		try {
			await onclick?.(event);
			if (success !== undefined) {
				succeeded = true;
				clearTimeout(successTimeout);
				successTimeout = setTimeout(() => {
					succeeded = false;
				}, successDuration);
			}
		} finally {
			running = false;
		}
	}
</script>

<button {...rest} disabled={disabled || running} onclick={handleClick}>
	{#if running}
		{pending}
	{:else if succeeded && success !== undefined}
		{success}
	{:else}
		{@render children?.()}
	{/if}
</button>

<style>
	button {
		font: inherit;
		color: var(--subdued);
		background: none;
		border: 1px solid var(--subdued);
		border-radius: 0.25em;
		padding: 0.1em 0.5em;
		cursor: pointer;
		white-space: nowrap;

		&:hover:not(:disabled) {
			color: var(--accent);
			border-color: var(--accent);
		}

		&:disabled {
			opacity: 0.5;
			cursor: default;
		}
	}
</style>

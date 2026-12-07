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

	let buttonEl = $state<HTMLButtonElement | undefined>();
	let idleWidth = $state<number | undefined>();

	// Capture the button's idle width, so that swapping the label for the
	// pending/success text (which can be a different width) doesn't make the
	// layout jump. Re-measured whenever the button is back to its idle label.
	$effect(() => {
		if (buttonEl && !running && !succeeded) {
			idleWidth = buttonEl.offsetWidth;
		}
	});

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
		} catch (error) {
			// A failing handler shouldn't surface as an unhandled rejection; the
			// button just drops back to its idle label (no success state).
			console.error(error);
		} finally {
			running = false;
		}
	}
</script>

<button
	bind:this={buttonEl}
	style:width={idleWidth !== undefined && (running || succeeded) ? `${idleWidth}px` : undefined}
	{...rest}
	disabled={disabled || running}
	onclick={handleClick}
>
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
		/* Pin the box to exactly one line so a button appearing/disappearing in a
		   run summary doesn't change the row's height. Border-box (global reset)
		   keeps the border inside this height. */
		height: 1lh;
		cursor: pointer;
		white-space: nowrap;
		display: flex;
		align-items: center;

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

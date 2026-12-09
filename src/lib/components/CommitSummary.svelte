<script lang="ts">
	import ExternalLink from '#lib/ExternalLink.svelte';
	import { userProfileURL } from '#lib/github.js';

	interface Props {
		commitTitle: string;
		commitAuthorName: string;
		commitAuthorUsername?: string | null;
	}

	const { commitTitle, commitAuthorName, commitAuthorUsername }: Props = $props();
</script>

<span class="title">{commitTitle}</span>
<span class="author">
	by
	{#if commitAuthorUsername}
		<ExternalLink sneaky url={userProfileURL(commitAuthorUsername)}>
			{commitAuthorName}
		</ExternalLink>
	{:else}
		{commitAuthorName}
	{/if}
</span>

<style>
	.title {
		white-space: nowrap;
		overflow-x: hidden;
		text-overflow: ellipsis;
	}
</style>

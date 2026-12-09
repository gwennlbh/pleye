import adapter from '@sveltejs/adapter-node';
import devtoolsJson from 'vite-plugin-devtools-json';
import { defineConfig } from 'vitest/config';
import { sveltekit } from '@sveltejs/kit/vite';

export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: { experimental: { async: true } },
			adapter: adapter(),
			experimental: { remoteFunctions: true }
		}),
		devtoolsJson()
	],
	build: {
		// Latest browsers only: don't lower CSS (e.g. light-dark()) or JS for
		// older targets. This is what the site relies on.
		target: 'esnext'
	},
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					// The server tests shell out to the Playwright CLI, several
					// times over; vitest's 5s default is not enough on a busy
					// machine.
					testTimeout: 30_000,
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});

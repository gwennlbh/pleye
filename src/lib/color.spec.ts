import { describe, expect, it } from 'vitest';
import { failureCountColor } from './color.js';

describe('failureCountColor', () => {
	it('is the foreground neutral color for no failing tests', () => {
		expect(failureCountColor(0)).toBe('var(--foreground)');
	});

	it('is solid failure for 15 failing tests or more', () => {
		expect(failureCountColor(15)).toBe('var(--failure)');
		expect(failureCountColor(20)).toBe('var(--failure)');
		expect(failureCountColor(100)).toBe('var(--failure)');
	});

	it('mixes failure and foreground in between', () => {
		const color = failureCountColor(7);
		expect(color).toContain('color-mix');
		expect(color).toContain('var(--failure)');
		expect(color).toContain('var(--foreground)');
	});

	it('leans towards foreground for a single failing test', () => {
		const color = failureCountColor(1);
		expect(color).toContain('color-mix');
		expect(color).toContain('var(--failure)');
		expect(color).toContain('var(--foreground)');
	});
});

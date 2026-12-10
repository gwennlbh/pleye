import { describe, expect, it } from 'vitest';
import { failureStats } from './status.js';

describe('failureStats', () => {
	it('returns a null ratio for empty input', () => {
		expect(failureStats([])).toEqual({ failed: 0, counted: 0, ratio: null });
	});

	it('counts every passed testrun as a pass', () => {
		expect(
			failureStats([{ outcome: 'expected' }, { outcome: 'expected' }, { outcome: 'expected' }])
		).toEqual({ failed: 0, counted: 3, ratio: 0 });
	});

	it('counts every failed testrun as a failure', () => {
		expect(
			failureStats([
				{ outcome: 'unexpected' },
				{ outcome: 'unexpected' },
				{ outcome: 'unexpected' }
			])
		).toEqual({ failed: 3, counted: 3, ratio: 1 });
	});

	it('computes the ratio of failed over counted testruns', () => {
		expect(
			failureStats([
				{ outcome: 'unexpected' },
				{ outcome: 'unexpected' },
				{ outcome: 'expected' },
				{ outcome: 'expected' }
			])
		).toEqual({ failed: 2, counted: 4, ratio: 0.5 });
	});

	it('counts flaky testruns as passes', () => {
		expect(failureStats([{ outcome: 'flaky' }, { outcome: 'unexpected' }])).toEqual({
			failed: 1,
			counted: 2,
			ratio: 0.5
		});
	});

	it('removes skipped testruns from the count', () => {
		expect(
			failureStats([
				{ outcome: 'skipped' },
				{ outcome: 'skipped' },
				{ outcome: 'unexpected' },
				{ outcome: 'expected' }
			])
		).toEqual({ failed: 1, counted: 2, ratio: 0.5 });
	});

	it('removes never-reported (cancelled) testruns from the count', () => {
		expect(
			failureStats([
				{ outcome: null },
				{ outcome: null },
				{ outcome: 'unexpected' },
				{ outcome: 'expected' }
			])
		).toEqual({ failed: 1, counted: 2, ratio: 0.5 });
	});

	it('returns a null ratio when no testrun counts', () => {
		expect(failureStats([{ outcome: 'skipped' }, { outcome: null }])).toEqual({
			failed: 0,
			counted: 0,
			ratio: null
		});
	});

	it('accepts iterators', () => {
		const testruns: Array<{ outcome: 'unexpected' | 'expected' }> = [
			{ outcome: 'unexpected' },
			{ outcome: 'expected' }
		];
		expect(failureStats(testruns[Symbol.iterator]())).toEqual({
			failed: 1,
			counted: 2,
			ratio: 0.5
		});
	});
});

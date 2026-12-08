import { describe, expect, it } from 'vitest';
import {
	applyCheckboxUpdates,
	buildChecklistItems,
	buildChecklistMarkdown,
	type ChecklistTestrun
} from './checklist.js';

function testrun(overrides: Partial<ChecklistTestrun> = {}): ChecklistTestrun {
	return {
		testId: 1,
		title: 'renders the page',
		filePath: 'tests/example.spec.ts',
		path: ['describe something'],
		locationInFile: [10, 3],
		projectId: 1,
		projectName: 'Chromium',
		outcome: 'unexpected',
		expectedStatus: 'passed',
		traceViewerUrl: null,
		testPageUrl: null,
		startedAt: new Date('2026-01-01T00:00:00Z'),
		...overrides
	};
}

describe('buildChecklistMarkdown', () => {
	it('renders a failed test as an unchecked item with a file location link', () => {
		const markdown = buildChecklistMarkdown([testrun()]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		);
	});

	it('renders a passed test as a checked item', () => {
		const markdown = buildChecklistMarkdown([testrun({ outcome: 'expected' })]);

		expect(markdown).toBe(
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		);
	});

	it('renders a flaky test as a checked item', () => {
		const markdown = buildChecklistMarkdown([testrun({ outcome: 'flaky' })]);

		expect(markdown).toBe(
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		);
	});

	it('links the test name to the trace viewer URL when available', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ traceViewerUrl: 'https://pleye.example.com/traces/abc' })
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) [describe something › renders the page](<https://pleye.example.com/traces/abc>)'
		);
	});

	it('falls back to the test page URL when there is no trace viewer URL', () => {
		const markdown = buildChecklistMarkdown([
			testrun({
				testPageUrl: 'https://pleye.example.com/owner/repo/tests/example.spec.ts/renders-the-page'
			})
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) [describe something › renders the page](<https://pleye.example.com/owner/repo/tests/example.spec.ts/renders-the-page>)'
		);
	});

	it('prefers the trace viewer URL over the test page URL', () => {
		const markdown = buildChecklistMarkdown([
			testrun({
				traceViewerUrl: 'https://pleye.example.com/traces/abc',
				testPageUrl: 'https://pleye.example.com/owner/repo/tests/example.spec.ts/renders-the-page'
			})
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) [describe something › renders the page](<https://pleye.example.com/traces/abc>)'
		);
	});

	it('includes the test.describe()s in the shown title, separated by a caret', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ path: ['outer describe', 'inner describe'], title: 'does the thing' })
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) outer describe › inner describe › does the thing'
		);
	});

	it('shows the test title alone when there are no describes', () => {
		const markdown = buildChecklistMarkdown([testrun({ path: [] })]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) renders the page'
		);
	});

	it('escapes brackets in the describes and the test title', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ path: ['describe [with] brackets'], title: 'test [with] brackets' })
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe \\[with\\] brackets › test \\[with\\] brackets'
		);
	});

	it('omits skipped testruns entirely', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ outcome: 'skipped' }),
			testrun({
				testId: 2,
				title: 'skipped via expected status',
				outcome: null,
				expectedStatus: 'skipped'
			}),
			testrun({ testId: 3, title: 'actually failed', outcome: 'unexpected' })
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › actually failed'
		);
	});

	it('omits ongoing testruns entirely', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ outcome: null, expectedStatus: 'passed' }),
			testrun({ testId: 2, title: 'failed', outcome: 'unexpected' })
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › failed'
		);
	});

	it('collapses identical outcomes across projects into a single item', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'unexpected' })
		]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		);
	});

	it('expands divergent outcomes across projects into one item per project', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'expected' })
		]);

		expect(markdown).toBe(
			[
				'- [ ] (Chromium) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
				'- [x] (Firefox) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
			].join('\n')
		);
	});

	it('collapses a test that only fails in one project into per-project items', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'flaky' })
		]);

		expect(markdown).toBe(
			[
				'- [ ] (Chromium) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
				'- [x] (Firefox) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
			].join('\n')
		);
	});

	it('keeps the latest testrun per project', () => {
		const markdown = buildChecklistMarkdown([
			testrun({
				outcome: 'unexpected',
				startedAt: new Date('2026-01-01T00:00:00Z')
			}),
			testrun({
				outcome: 'expected',
				startedAt: new Date('2026-01-02T00:00:00Z')
			})
		]);

		expect(markdown).toBe(
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		);
	});

	it('escapes brackets in the test title', () => {
		const markdown = buildChecklistMarkdown([testrun({ title: 'test [with] brackets' })]);

		expect(markdown).toBe(
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › test \\[with\\] brackets'
		);
	});

	it('sorts by file location, not by pass/fail state', () => {
		// The passing test's file sorts first, even though the failing test would come
		// first in a failed-first ordering.
		const markdown = buildChecklistMarkdown([
			testrun({
				testId: 1,
				title: 'zzz fails',
				filePath: 'tests/a.spec.ts',
				outcome: 'unexpected'
			}),
			testrun({
				testId: 2,
				title: 'aaa passes',
				filePath: 'tests/b.spec.ts',
				outcome: 'expected'
			})
		]);

		expect(markdown).toBe(
			[
				'- [ ] [a.spec.ts:10](<./tests/a.spec.ts>) describe something › zzz fails',
				'- [x] [b.spec.ts:10](<./tests/b.spec.ts>) describe something › aaa passes'
			].join('\n')
		);
	});

	it('keeps tests generated from the same call site next to each other, in title order', () => {
		// Five `run N/5` tests from one describe, all at the same file and line: some
		// fail, some pass, and they must still end up adjacent and sorted by title.
		const numbers = [3, 1, 5, 2, 4];
		const testruns = numbers.map((n) =>
			testrun({
				testId: n,
				title: `run ${n}/5`,
				filePath: 'tests/performance.spec.ts',
				outcome: n === 2 || n === 5 ? 'unexpected' : 'expected'
			})
		);

		expect(buildChecklistMarkdown(testruns)).toBe(
			[
				'- [x] [performance.spec.ts:10](<./tests/performance.spec.ts>) describe something › run 1/5',
				'- [ ] [performance.spec.ts:10](<./tests/performance.spec.ts>) describe something › run 2/5',
				'- [x] [performance.spec.ts:10](<./tests/performance.spec.ts>) describe something › run 3/5',
				'- [x] [performance.spec.ts:10](<./tests/performance.spec.ts>) describe something › run 4/5',
				'- [ ] [performance.spec.ts:10](<./tests/performance.spec.ts>) describe something › run 5/5'
			].join('\n')
		);
	});

	it('returns an empty string when no testruns are done', () => {
		expect(buildChecklistMarkdown([])).toBe('');
		expect(buildChecklistMarkdown([testrun({ outcome: 'skipped' })])).toBe('');
	});

	it('orders per-project rows of the same test deterministically, whatever the input order', () => {
		// Three projects, all at the same file/line/title: they tie on location and
		// title, so they must fall back to the project-name tiebreaker rather than
		// input order.
		const chromium = testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' });
		const firefox = testrun({ projectId: 2, projectName: 'Firefox', outcome: 'unexpected' });
		const webkit = testrun({ projectId: 3, projectName: 'WebKit', outcome: 'expected' });

		const expected = [
			'- [ ] (Chromium) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
			'- [ ] (Firefox) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
			'- [x] (WebKit) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		].join('\n');

		expect(buildChecklistMarkdown([chromium, firefox, webkit])).toBe(expected);
		expect(buildChecklistMarkdown([webkit, firefox, chromium])).toBe(expected);
		expect(buildChecklistMarkdown([firefox, webkit, chromium])).toBe(expected);
	});
});

describe('buildChecklistItems onlyUnchecked', () => {
	it('drops checked (passed/flaky) rows and keeps failed ones', () => {
		const testruns = [
			testrun({ testId: 1, title: 'fails', outcome: 'unexpected' }),
			testrun({ testId: 2, title: 'passes', outcome: 'expected' }),
			testrun({ testId: 3, title: 'flakes', outcome: 'flaky' })
		];

		const items = buildChecklistItems(testruns, { onlyUnchecked: true });

		expect(items.map((item) => item.title)).toEqual(['describe something › fails']);
		expect(items.every((item) => !item.checked)).toBe(true);
	});

	it('includes every row when the option is not set', () => {
		const testruns = [
			testrun({ testId: 1, title: 'fails', outcome: 'unexpected' }),
			testrun({ testId: 2, title: 'passes', outcome: 'expected' })
		];

		expect(buildChecklistItems(testruns)).toHaveLength(2);
		expect(buildChecklistMarkdown(testruns, { onlyUnchecked: false })).toBe(
			buildChecklistMarkdown(testruns)
		);
	});

	it('keeps only the failed project rows of a divergent test', () => {
		const testruns = [
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'expected' })
		];

		const items = buildChecklistItems(testruns, { onlyUnchecked: true });

		expect(items).toHaveLength(1);
		expect(items[0].projectName).toBe('Chromium');
	});
});

describe('applyCheckboxUpdates', () => {
	const failing = testrun({
		testId: 1,
		title: 'renders the page',
		outcome: 'unexpected',
		testPageUrl: 'https://pleye.example.com/owner/repo/tests/example.spec.ts/renders-the-page'
	});
	const passing = testrun({
		testId: 2,
		title: 'does the thing',
		outcome: 'expected',
		testPageUrl: 'https://pleye.example.com/owner/repo/tests/example.spec.ts/does-the-thing'
	});
	const items = buildChecklistItems([failing, passing]);

	it('syncs checkboxes to the current items, leaving the rest of each line untouched', () => {
		// A stale checklist whose checkboxes are the wrong way round
		const body = [
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › does the thing'
		].join('\n');

		const updated = applyCheckboxUpdates(body, items);

		expect(updated).toBe(
			[
				// 'renders the page' failed in the current run -> unchecked
				'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
				// 'does the thing' passed -> checked
				'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › does the thing'
			].join('\n')
		);
	});

	it('preserves manual annotations and order, updating only the checkbox character', () => {
		const body = [
			'# my checklist',
			'',
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page  <- TODO fix',
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › does the thing',
			'- [ ] not a checklist line'
		].join('\n');

		const updated = applyCheckboxUpdates(body, items);

		expect(updated).toBe(
			[
				'# my checklist',
				'',
				// still unchecked: this test failed in the current run
				'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page  <- TODO fix',
				// now checked: this test passed
				'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › does the thing',
				// untouched: not a checklist item
				'- [ ] not a checklist line'
			].join('\n')
		);
	});

	it('leaves tests that are not in the current run unchanged', () => {
		// The body already lists both current tests (so nothing is "missing"), plus a stale
		// test that no longer exists; that stale line must be left exactly as it is.
		const body = [
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › does the thing',
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › a test that no longer exists'
		].join('\n');

		expect(applyCheckboxUpdates(body, items)).toBe(body);
	});

	it('slots current unchecked tests that are missing from the body into the list', () => {
		// 'renders the page' is failing but absent from the body -> slotted in after the
		// existing row, since its title sorts after 'does the thing'.
		const body =
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › does the thing';

		const updated = applyCheckboxUpdates(body, items);

		expect(updated).toBe(
			[
				'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › does the thing',
				'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) [describe something › renders the page](<https://pleye.example.com/owner/repo/tests/example.spec.ts/renders-the-page>)'
			].join('\n')
		);
	});

	it('slots a newly-failing test between existing rows, keeping the stable order', () => {
		// 'b second' starts failing; it must land between 'a first' and 'c third' rather
		// than being appended at the end.
		const rows = buildChecklistItems([
			testrun({ testId: 1, title: 'a first', outcome: 'unexpected' }),
			testrun({ testId: 2, title: 'b second', outcome: 'unexpected' }),
			testrun({ testId: 3, title: 'c third', outcome: 'unexpected' })
		]);
		const body = [
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › a first',
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › c third'
		].join('\n');

		const updated = applyCheckboxUpdates(body, rows);

		expect(updated).toBe(
			[
				'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › a first',
				'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › b second',
				'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › c third'
			].join('\n')
		);
	});

	it('adds the newly-failing project row when a test regresses from passing everywhere', () => {
		// Old checklist (an unchecked to-do list) didn't include this test because it passed
		// on every project. Now it fails on Chromium but still passes on Firefox.
		const regressed = buildChecklistItems([
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'expected' })
		]);
		const body = '- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › an unrelated passing test';

		const updated = applyCheckboxUpdates(body, regressed);

		// The failing Chromium row is added (the body has no current row to order it
		// against, so it goes after the list); the passing Firefox row is not.
		expect(updated.split('\n')).toEqual([
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › an unrelated passing test',
			'- [ ] (Chromium) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		]);
	});

	it('matches per-project rows by their project label', () => {
		const divergent = buildChecklistItems([
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'expected' })
		]);
		const body = [
			'- [x] (Chromium) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
			'- [ ] (Firefox) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
		].join('\n');

		const updated = applyCheckboxUpdates(body, divergent);

		expect(updated).toBe(
			[
				'- [ ] (Chromium) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page',
				'- [x] (Firefox) [example.spec.ts:10](<./tests/example.spec.ts>) describe something › renders the page'
			].join('\n')
		);
	});

	it('matches titles that contain escaped brackets', () => {
		const tricky = buildChecklistItems([
			testrun({ title: 'handles [edge] cases', outcome: 'expected' })
		]);
		const body =
			'- [ ] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › handles \\[edge\\] cases';

		expect(applyCheckboxUpdates(body, tricky)).toBe(
			'- [x] [example.spec.ts:10](<./tests/example.spec.ts>) describe something › handles \\[edge\\] cases'
		);
	});

	it('round-trips a freshly built checklist without changes', () => {
		const markdown = buildChecklistMarkdown([failing, passing]);
		expect(applyCheckboxUpdates(markdown, items)).toBe(markdown);
	});
});

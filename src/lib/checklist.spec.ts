import { describe, expect, it } from 'vitest';
import { buildChecklistMarkdown, type ChecklistTestrun } from './checklist.js';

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
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page'
		);
	});

	it('renders a passed test as a checked item', () => {
		const markdown = buildChecklistMarkdown([testrun({ outcome: 'expected' })]);

		expect(markdown).toBe(
			'- [x] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page'
		);
	});

	it('renders a flaky test as a checked item', () => {
		const markdown = buildChecklistMarkdown([testrun({ outcome: 'flaky' })]);

		expect(markdown).toBe(
			'- [x] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page'
		);
	});

	it('links the test name to the trace viewer URL when available', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ traceViewerUrl: 'https://pleye.example.com/traces/abc' })
		]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) [describe something › renders the page](<https://pleye.example.com/traces/abc>)'
		);
	});

	it('falls back to the test page URL when there is no trace viewer URL', () => {
		const markdown = buildChecklistMarkdown([
			testrun({
				testPageUrl: 'https://pleye.example.com/owner/repo/tests/example.spec.ts/renders-the-page'
			})
		]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) [describe something › renders the page](<https://pleye.example.com/owner/repo/tests/example.spec.ts/renders-the-page>)'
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
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) [describe something › renders the page](<https://pleye.example.com/traces/abc>)'
		);
	});

	it('includes the test.describe()s in the shown title, separated by a caret', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ path: ['outer describe', 'inner describe'], title: 'does the thing' })
		]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) outer describe › inner describe › does the thing'
		);
	});

	it('shows the test title alone when there are no describes', () => {
		const markdown = buildChecklistMarkdown([testrun({ path: [] })]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) renders the page'
		);
	});

	it('escapes brackets in the describes and the test title', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ path: ['describe [with] brackets'], title: 'test [with] brackets' })
		]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe \\[with\\] brackets › test \\[with\\] brackets'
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
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › actually failed'
		);
	});

	it('omits ongoing testruns entirely', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ outcome: null, expectedStatus: 'passed' }),
			testrun({ testId: 2, title: 'failed', outcome: 'unexpected' })
		]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › failed'
		);
	});

	it('collapses identical outcomes across projects into a single item', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'unexpected' })
		]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page'
		);
	});

	it('expands divergent outcomes across projects into one item per project', () => {
		const markdown = buildChecklistMarkdown([
			testrun({ projectId: 1, projectName: 'Chromium', outcome: 'unexpected' }),
			testrun({ projectId: 2, projectName: 'Firefox', outcome: 'expected' })
		]);

		expect(markdown).toBe(
			[
				'- [ ] (Chromium) [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page',
				'- [x] (Firefox) [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page'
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
				'- [ ] (Chromium) [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page',
				'- [x] (Firefox) [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page'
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
			'- [x] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › renders the page'
		);
	});

	it('escapes brackets in the test title', () => {
		const markdown = buildChecklistMarkdown([testrun({ title: 'test [with] brackets' })]);

		expect(markdown).toBe(
			'- [ ] [tests/example.spec.ts:10:3](<file://./tests/example.spec.ts:10:3>) describe something › test \\[with\\] brackets'
		);
	});

	it('sorts failed tests before passing ones', () => {
		const markdown = buildChecklistMarkdown([
			testrun({
				testId: 1,
				title: 'passing [a]',
				filePath: 'tests/b.spec.ts',
				outcome: 'expected'
			}),
			testrun({
				testId: 2,
				title: 'failing [b]',
				filePath: 'tests/a.spec.ts',
				outcome: 'unexpected'
			})
		]);

		expect(markdown).toBe(
			[
				'- [ ] [tests/a.spec.ts:10:3](<file://./tests/a.spec.ts:10:3>) describe something › failing \\[b\\]',
				'- [x] [tests/b.spec.ts:10:3](<file://./tests/b.spec.ts:10:3>) describe something › passing \\[a\\]'
			].join('\n')
		);
	});

	it('returns an empty string when no testruns are done', () => {
		expect(buildChecklistMarkdown([])).toBe('');
		expect(buildChecklistMarkdown([testrun({ outcome: 'skipped' })])).toBe('');
	});
});

/**
 * The terminal piece of a test run (a GitHub workflow run) that we list in the checklist:
 * one testrun, already filtered to enforced done/recorded tests.
 *
 * Only tests that are done and not skipped make it in — skipped tests are omitted
 * entirely from the checklist, and in-progress tests (null outcome) are excluded by
 * the caller or by `buildChecklistMarkdown`.
 */
export interface ChecklistTestrun {
	testId: number;
	title: string;
	filePath: string;
	path: string[];
	locationInFile: [number, number];
	projectId: number;
	projectName: string;
	outcome: 'skipped' | 'expected' | 'unexpected' | 'flaky' | null;
	expectedStatus: 'passed' | 'failed' | 'timedOut' | 'interrupted' | 'skipped' | null;
	/** Trace viewer URL of the most recent result with one, if any */
	traceViewerUrl: string | null;
	/** Absolute URL to the pleye test page, used when there's no trace viewer URL */
	testPageUrl: string | null;
	startedAt: Date | string;
}

interface MarkdownItem {
	/** `true` if the test succeeded or flaked (checked), `false` if it failed */
	checked: boolean;
	/** Project name in parentheses; null when the outcome is the same across projects */
	projectName: string | null;
	filePath: string;
	line: number;
	column: number;
	title: string;
	traceViewerUrl: string | null;
	testPageUrl: string | null;
}

function escapeLinkText(text: string): string {
	return text.replace(/([\\[\]])/g, '\\$1');
}

function isSkipped(testrun: ChecklistTestrun): boolean {
	return (
		testrun.outcome === 'skipped' ||
		(testrun.outcome === null && testrun.expectedStatus === 'skipped')
	);
}

function isOngoing(testrun: ChecklistTestrun): boolean {
	return testrun.outcome === null && testrun.expectedStatus !== 'skipped';
}

/** Playwright marks a test "expected" when it passed as expected, "flaky" when it flaked */
function isChecked(testrun: ChecklistTestrun): boolean {
	return testrun.outcome === 'expected' || testrun.outcome === 'flaky';
}

/**
 * The test title as Playwright's line reporter shows it: the `test.describe()`s
 * (in order) followed by the test title, separated by ` › `.
 */
function fullTitle(testrun: ChecklistTestrun): string {
	return [...testrun.path, testrun.title].join(' › ');
}

/** The file's basename; test file paths are repo-root-relative */
function basename(filePath: string): string {
	return filePath.split(/[\\/]/).pop() ?? filePath;
}

function compareItems(a: MarkdownItem, b: MarkdownItem): number {
	// Failed tests first, then by file location
	if (a.checked !== b.checked) return a.checked ? 1 : -1;
	if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
	if (a.line !== b.line) return a.line - b.line;
	if (a.column !== b.column) return a.column - b.column;
	return a.title.localeCompare(b.title);
}

/**
 * Builds the markdown checklist of tests to do for a run.
 *
 * Format (see GitHub issue #72):
 *
 * ```markdown
 * - [S] (project if relevant) [file location](file:// link to file location and line number, relative to repo root) [test name](link to playwright trace viewer)
 * ```
 *
 * - `S` is `" "` (unchecked) if the test failed, `"x"` if it succeeded or flaked
 * - `(project if relevant)` is the project name in parentheses, shown only when `S` differs
 *   across some projects of a test; when `S` is identical across projects the item is collapsed
 *   into a single list entry without the project name
 * - the file location link shows only the file's basename and line number as its text (the
 *   directory part of the path can be long), while the link itself points to the full
 *   repo-root-relative path and line/column
 * - the test name includes its `test.describe()`s, separated by ` › ` like Playwright's line
 *   reporter (e.g. `outer › inner › does the thing`)
 *
 * Tests that are skipped, or still in progress (no outcome yet), are omitted entirely.
 */
export function buildChecklistMarkdown(testruns: ChecklistTestrun[]): string {
	const finished = testruns.filter((tr) => !isSkipped(tr) && !isOngoing(tr));

	// Collapse to one row per (test, project); prefer the latest testrun per project
	const byTestAndProject = new Map<string, ChecklistTestrun[]>();
	for (const testrun of finished) {
		const key = `${testrun.testId}`;
		const group = byTestAndProject.get(key) ?? [];
		group.push(testrun);
		byTestAndProject.set(key, group);
	}

	const items: MarkdownItem[] = [];

	for (const group of byTestAndProject.values()) {
		const byProject = new Map<number, ChecklistTestrun>();
		for (const testrun of group) {
			const existing = byProject.get(testrun.projectId);
			if (!existing || new Date(testrun.startedAt) > new Date(existing.startedAt)) {
				byProject.set(testrun.projectId, testrun);
			}
		}
		const perProject = [...byProject.values()];

		const allChecked = perProject.every((tr) => isChecked(tr));
		const allFailed = perProject.every((tr) => !isChecked(tr));

		if (perProject.length === 1 || allChecked || allFailed) {
			// Same outcome across projects: collapse into a single item
			const representative = perProject[0];
			const checked = isChecked(representative);
			const traceViewerUrl = perProject.find((tr) => tr.traceViewerUrl)?.traceViewerUrl ?? null;
			items.push({
				checked,
				projectName: null,
				filePath: representative.filePath,
				line: representative.locationInFile[0],
				column: representative.locationInFile[1],
				title: fullTitle(representative),
				traceViewerUrl,
				testPageUrl: representative.testPageUrl
			});
			continue;
		}

		// Outcome differs across projects: one item per project, with the project name in parentheses
		for (const testrun of perProject) {
			items.push({
				checked: isChecked(testrun),
				projectName: testrun.projectName,
				filePath: testrun.filePath,
				line: testrun.locationInFile[0],
				column: testrun.locationInFile[1],
				title: fullTitle(testrun),
				traceViewerUrl: testrun.traceViewerUrl,
				testPageUrl: testrun.testPageUrl
			});
		}
	}

	items.sort(compareItems);

	if (items.length === 0) return '';

	return items
		.map((item) => {
			const checkbox = item.checked ? 'x' : ' ';
			const project = item.projectName ? ` (${item.projectName})` : '';
			const locationText = `${basename(item.filePath)}:${item.line}`;
			const locationHref = `file://./${item.filePath}:${item.line}:${item.column}`;
			const location = `[${escapeLinkText(locationText)}](<${locationHref}>)`;
			const link = item.traceViewerUrl ?? item.testPageUrl;
			const name = link ? `[${escapeLinkText(item.title)}](<${link}>)` : escapeLinkText(item.title);
			return `- [${checkbox}]${project} ${location} ${name}`;
		})
		.join('\n');
}

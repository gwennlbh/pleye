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

/** One rendered row of the checklist, after collapsing/expanding across projects. */
export interface ChecklistItem {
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

export interface ChecklistOptions {
	/**
	 * When true, only tests that still need to be done (failed, i.e. rendered with an
	 * empty checkbox) are included; passed/flaky (checked) tests are omitted.
	 */
	onlyUnchecked?: boolean;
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

function compareItems(a: ChecklistItem, b: ChecklistItem): number {
	// By file location, then title: tests of the same file stay together in source order,
	// and tests generated from the same call site (say, a loop of `run 1/5` … `run 5/5`)
	// end up next to each other in title order — whatever their checkbox state. (Sorting
	// failed-first would tear such groups apart: the failing runs would jump to the top
	// of the list, away from their passing siblings.) The trailing comparisons make this
	// a *total* order, so the output order depends only on the data and never on the
	// (unordered) order rows come back from the database: a test whose outcome differs
	// across projects is listed once per project, and those rows must stay in a stable order.
	if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
	if (a.line !== b.line) return a.line - b.line;
	if (a.column !== b.column) return a.column - b.column;
	if (a.title !== b.title) return a.title.localeCompare(b.title);
	// Same test, one row per project: project names are unique within a repo, so this is
	// the final tiebreaker. Collapsed rows carry no project name.
	if (a.projectName !== b.projectName) {
		if (a.projectName === null) return 1;
		if (b.projectName === null) return -1;
		return a.projectName.localeCompare(b.projectName);
	}
	return 0;
}

/**
 * Builds the list of checklist rows for a run, in their final (stable) order:
 * by file path, then line, then column, then title — the order the tests appear
 * in the source — so that tests generated from the same call site stay next to
 * each other. Checkbox state is not part of the order.
 *
 * One row per test, collapsed into a single row when the outcome is the same across
 * all of that test's projects; expanded to one row per project (each labelled with the
 * project name) when outcomes diverge. Skipped and in-progress testruns are omitted.
 */
export function buildChecklistItems(
	testruns: ChecklistTestrun[],
	{ onlyUnchecked = false }: ChecklistOptions = {}
): ChecklistItem[] {
	const finished = testruns.filter((tr) => !isSkipped(tr) && !isOngoing(tr));

	// Collapse to one row per (test, project); prefer the latest testrun per project
	const byTestAndProject = new Map<string, ChecklistTestrun[]>();
	for (const testrun of finished) {
		const key = `${testrun.testId}`;
		const group = byTestAndProject.get(key) ?? [];
		group.push(testrun);
		byTestAndProject.set(key, group);
	}

	const items: ChecklistItem[] = [];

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

	const visible = onlyUnchecked ? items.filter((item) => !item.checked) : items;
	visible.sort(compareItems);
	return visible;
}

function renderChecklistItem(item: ChecklistItem): string {
	const checkbox = item.checked ? 'x' : ' ';
	const project = item.projectName ? ` (${item.projectName})` : '';
	const locationText = `${basename(item.filePath)}:${item.line}`;
	const locationHref = `./${item.filePath}`;
	const location = `[${escapeLinkText(locationText)}](<${locationHref}>)`;
	const link = (item.traceViewerUrl ?? item.testPageUrl)?.replace(/%3F$/, '');
	const name = link ? `[${escapeLinkText(item.title)}](<${link}>)` : escapeLinkText(item.title);
	return `- [${checkbox}]${project} ${location} ${name}`;
}

/**
 * Builds the markdown checklist of tests to do for a run.
 *
 * Format (see GitHub issue #72):
 *
 * ```markdown
 * - [S] (project if relevant) [file location](./ path to file, relative to repo root) [test name](link to playwright trace viewer)
 * ```
 *
 * - `S` is `" "` (unchecked) if the test failed, `"x"` if it succeeded or flaked
 * - `(project if relevant)` is the project name in parentheses, shown only when `S` differs
 *   across some projects of a test; when `S` is identical across projects the item is collapsed
 *   into a single list entry without the project name
 * - the file location link shows the file's basename and line number as its text (the
 *   directory part of the path can be long), while the link itself points to the
 *   repo-root-relative path (without line/column)
 * - the test name includes its `test.describe()`s, separated by ` › ` like Playwright's line
 *   reporter (e.g. `outer › inner › does the thing`)
 *
 * Tests that are skipped, or still in progress (no outcome yet), are omitted entirely.
 * With `onlyUnchecked`, only the tests that still need to be done (failed) are included.
 */
export function buildChecklistMarkdown(
	testruns: ChecklistTestrun[],
	options: ChecklistOptions = {}
): string {
	const items = buildChecklistItems(testruns, options);
	if (items.length === 0) return '';
	return items.map(renderChecklistItem).join('\n');
}

/* ---------------------------------------------------------------------------
 * Re-syncing the checkboxes of an already-written checklist (API only)
 * ------------------------------------------------------------------------ */

/** Strips the markdown escapes `escapeLinkText` adds, so titles can be compared. */
function unescapeLinkText(text: string): string {
	return text.replace(/\\([\]\\[])/g, '$1');
}

/** Normalizes a title for matching: unescapes markdown, collapses whitespace, trims. */
function normalizeTitle(text: string): string {
	return unescapeLinkText(text).replace(/\s+/g, ' ').trim();
}

function buildTitleLookup(items: ChecklistItem[]): Map<string, ChecklistItem[]> {
	const byTitle = new Map<string, ChecklistItem[]>();
	for (const item of items) {
		const key = normalizeTitle(item.title);
		const list = byTitle.get(key) ?? [];
		list.push(item);
		byTitle.set(key, list);
	}
	return byTitle;
}

/**
 * Pulls the test title out of the text that follows the checkbox (and optional project
 * label). Handles the file location as a link or as plain `basename:line` text, and a
 * title that is itself a markdown link.
 */
function extractTitle(rest: string): string | null {
	let s = rest.replace(/^\s+/, '');
	// A leading file-location link, e.g. [example.spec.ts:10](<file://./tests/example.spec.ts:10:3>)
	const locationLink = s.match(/^\[[^\]]*\]\([^)]*\)\s*/);
	if (locationLink) {
		s = s.slice(locationLink[0].length);
	} else {
		// A plain "basename:line" location token, e.g. example.spec.ts:10
		const locationPlain = s.match(/^[^\s]+:\d+\s+/);
		if (locationPlain) s = s.slice(locationPlain[0].length);
	}
	s = s.trim();
	if (!s) return null;
	// If what's left is a single markdown link, its text is the title
	const link = s.match(/^\[([\s\S]*?)\]\([^)]*\)$/);
	if (link) return link[1];
	return s;
}

function findItemForLine(
	byTitle: Map<string, ChecklistItem[]>,
	items: ChecklistItem[],
	title: string,
	projectName: string | null
): ChecklistItem | null {
	const normalized = normalizeTitle(title);

	let matches = byTitle.get(normalized);
	if (!matches || matches.length === 0) {
		// The line may carry trailing text (a manual note, say); fall back to the longest
		// item title that is a prefix of what we extracted.
		let longest = '';
		for (const item of items) {
			const itemTitle = normalizeTitle(item.title);
			if (itemTitle.length > longest.length && normalized.startsWith(itemTitle)) {
				longest = itemTitle;
			}
		}
		if (longest) {
			matches = items.filter((item) => normalizeTitle(item.title) === longest);
		}
	}

	if (!matches || matches.length === 0) return null;
	if (matches.length === 1) return matches[0];
	// Same title on several projects: pick the row matching this line's project label
	if (projectName !== null) {
		const match = matches.find((item) => item.projectName === projectName);
		if (match) return match;
	}
	return matches[0];
}

/** One line of the checklist body being re-synced, paired with the current row it matched. */
interface ChecklistLine {
	text: string;
	item: ChecklistItem | null;
}

/**
 * Rewrites the checkbox state of the tests an existing checklist lists, syncing them with
 * `items` (the current run's checklist rows). Line order, project labels, file-location and
 * trace links, and any extra text are preserved byte-for-byte; lines that aren't checklist
 * items, or that don't match a current test, are left untouched.
 *
 * Tests that have started failing since the checklist was written (i.e. current unchecked
 * rows the body doesn't mention) are slotted into the list at their stable-order position,
 * so re-syncing keeps a to-do list complete and sorted.
 *
 * Tests are matched by their title (the `describe › … › title` shown in the checklist),
 * disambiguated by project name when the same title appears more than once.
 */
export function applyCheckboxUpdates(body: string, items: ChecklistItem[]): string {
	const byTitle = buildTitleLookup(items);
	const matched = new Set<ChecklistItem>();
	const lines: ChecklistLine[] = body.split('\n').map((line) => {
		// Keep a trailing carriage return (CRLF bodies) exactly as it was
		const carriageReturn = line.endsWith('\r') ? '\r' : '';
		const content = carriageReturn ? line.slice(0, -1) : line;
		const { text, item } = updateChecklistLine(content, byTitle, items);
		if (item) matched.add(item);
		return { text: text + carriageReturn, item };
	});

	// Current unchecked rows the body doesn't mention (tests that started failing), in the
	// checklist's stable order, so each can be slotted in where it belongs.
	const missing = items.filter((item) => !item.checked && !matched.has(item)).sort(compareItems);

	for (const missingItem of missing) {
		const entry: ChecklistLine = { text: renderChecklistItem(missingItem), item: missingItem };
		// Insert just before the first existing checklist row that sorts after it…
		let insertAt = -1;
		for (let i = 0; i < lines.length; i++) {
			const existing = lines[i].item;
			if (existing !== null && compareItems(missingItem, existing) < 0) {
				insertAt = i;
				break;
			}
		}
		if (insertAt === -1) {
			// …or, when it sorts last, right after the final checklist row (or at the very end).
			let lastChecklist = -1;
			for (let i = lines.length - 1; i >= 0; i--) {
				if (lines[i].item !== null) {
					lastChecklist = i;
					break;
				}
			}
			insertAt = lastChecklist === -1 ? lines.length : lastChecklist + 1;
		}
		lines.splice(insertAt, 0, entry);
	}

	return lines.map((l) => l.text).join('\n');
}

function updateChecklistLine(
	line: string,
	byTitle: Map<string, ChecklistItem[]>,
	items: ChecklistItem[]
): { text: string; item: ChecklistItem | null } {
	// Only checklist rows start with `- [..]`; anything else passes through untouched
	const match = line.match(/^(\s*-\s*)\[([^\]]*)\](.*)$/);
	if (!match) return { text: line, item: null };
	const prefix = match[1];
	const rest = match[3];
	// Optional leading "(project)" label
	const projectMatch = rest.match(/^\s*\(([^)]*)\)\s*/);
	const projectName = projectMatch ? projectMatch[1] : null;
	const afterProject = projectMatch ? rest.slice(projectMatch[0].length) : rest;
	const title = extractTitle(afterProject);
	if (title === null) return { text: line, item: null };
	const item = findItemForLine(byTitle, items, title, projectName);
	if (!item) return { text: line, item: null };
	// Replace only the checkbox; keep the rest of the line byte-for-byte
	return { text: `${prefix}[${item.checked ? 'x' : ' '}]${rest}`, item };
}

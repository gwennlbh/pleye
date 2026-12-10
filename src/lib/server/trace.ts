import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { traceZipUrl } from '#lib/trace-zip.ts';

const FETCH_TIMEOUT_MS = 30_000;
// Large traces are loaded by the CLI several times over (extraction, then one
// per `trace console` / `trace attachments` call), so the per-call budget
// needs to be generous enough for a slow box and a big trace.
const CLI_TIMEOUT_MS = 180_000;
const MAX_ZIP_BYTES = 200 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_CLI_BUFFER = 32 * 1024 * 1024;

export interface TraceConsoleEntry {
	/** Stable, unique (per parse) id — used as an each-block key in the UI */
	id: number;
	/** Timestamp as printed by the CLI, e.g. `0:00.500` (time since trace start) */
	timestamp: string;
	/** `browser`, `stdout` or `stderr` (from the Playwright trace CLI) */
	source: string;
	/** e.g. `log`, `error`, `warning`, `info` */
	level: string;
	text: string;
	/** e.g. `test.ts:42` — the best-effort source location, if any */
	location: string | null;
}

export interface TraceAttachment {
	/** 1-based ordinal, as used by `npx playwright trace attachment <index>` */
	index: number;
	name: string;
	contentType: string;
	/** Ordinal or callId of the action the attachment is on, e.g. `1` */
	action: string;
	/**
	 * Size of the attachment's content in bytes, or null when it could not be
	 * determined. The CLI does not report sizes; they are matched from the
	 * trace's own resource files (see {@link parseTrace}).
	 */
	size: number | null;
}

export interface TraceHttpRequest {
	/** 1-based ordinal, as printed by `npx playwright trace requests` */
	ordinal: number;
	method: string;
	/** HTTP status; `null` when the request never got a response (the CLI prints `ERR`) */
	status: number | null;
	/** Full request URL, or the short name the CLI printed when it is unknown */
	path: string;
	/**
	 * Response media type, e.g. `application/json`, without the `Content-Type`
	 * parameters; `null` when it wasn't recorded
	 */
	mimeType: string | null;
	/** Duration as printed by the CLI, e.g. `88ms` or `1.0s` */
	duration: string;
}

export interface ParsedTrace {
	console: TraceConsoleEntry[];
	attachments: TraceAttachment[];
	requests: TraceHttpRequest[];
}

/**
 * Resolves the Playwright CLI entrypoint. We invoke the CLI directly via
 * `process.execPath` instead of shelling out to `npx` so this works no matter
 * which runtime is hosting the app (Node or Bun).
 */
function playwrightCliPath(): string {
	const require = createRequire(import.meta.url);
	const packageJson = require.resolve('playwright/package.json');
	return path.join(path.dirname(packageJson), 'cli.js');
}

interface CliFailure {
	code?: unknown;
	signal?: unknown;
	killed?: unknown;
	stdout?: unknown;
	stderr?: unknown;
	message?: unknown;
}

/**
 * Builds a human-readable description of a failed CLI run. Raw child-process
 * errors otherwise get reduced to a bare "Command failed" message with the
 * exit code missing, which makes the server logs nearly useless for diagnosing
 * the failure in production.
 */
export function describeCliError(error: unknown): string {
	const e = (error ?? {}) as CliFailure;
	const stderr = typeof e.stderr === 'string' && e.stderr.trim() ? e.stderr.trim() : null;
	const stdout = typeof e.stdout === 'string' && e.stdout.trim() ? e.stdout.trim() : null;
	const cap = (s: string) => (s.length > 1000 ? s.slice(0, 1000) + '…' : s);

	const exitCode =
		e.code !== undefined && e.code !== null && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
			? String(e.code)
			: null;

	let reason: string;
	if (e.killed && e.signal === 'SIGTERM') {
		// The CLI timeout kills the child with SIGTERM.
		reason = `timed out after ${Math.round(CLI_TIMEOUT_MS / 1000)}s`;
	} else if (e.killed) {
		// Killed by something else, e.g. SIGKILL on OOM.
		reason = `process killed (${e.signal ? String(e.signal) : 'unknown signal'})`;
	} else if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
		reason = `CLI output exceeded the ${Math.round(MAX_CLI_BUFFER / 1024 / 1024)}MB buffer limit`;
	} else if (exitCode !== null) {
		reason = `exited with code ${exitCode}`;
	} else if (e.message != null) {
		reason = String(e.message);
	} else {
		reason = 'failed';
	}

	// When describing an exit code, also show what the process itself printed:
	// that is where the actual error is usually recorded. Other failures keep
	// the stderr-only shape.
	if (exitCode !== null) {
		const out = [stderr ? `stderr: ${cap(stderr)}` : null, stdout ? `stdout: ${cap(stdout)}` : null]
			.filter(Boolean)
			.join(' | ');
		return out ? `${reason}: ${out}` : reason;
	}

	return stderr ? `${reason}: ${cap(stderr)}` : reason;
}

/**
 * Buffers chunks from a CLI output stream and logs them one line at a time,
 * so lines stay readable even when a chunk ends mid-line, and interleaved
 * stdout/stderr stays attributable to its stream.
 */
function createLineLogger(prefix: string, log: (line: string) => void) {
	let pending = '';
	return {
		push(chunk: string) {
			pending += chunk;
			const lines = pending.split('\n');
			pending = lines.pop() ?? '';
			for (const line of lines) {
				log(`${prefix} ${line}`);
			}
		},
		flush() {
			if (pending) {
				log(`${prefix} ${pending}`);
				pending = '';
			}
		}
	};
}

/**
 * Runs one `playwright trace` CLI invocation, streaming its stdout and stderr
 * to the server logs as they are produced.
 *
 * The output is logged while the CLI runs — not only after it finishes — so a
 * parse that dies mid-way (e.g. the container getting OOM-killed) still leaves
 * the CLI's last words in the server logs. The full stdout is also collected
 * and returned for parsing; stderr is only used for error reporting.
 */
async function spawnTraceCli(cwd: string, ...args: string[]): Promise<string> {
	const label = `trace ${args.join(' ')}`;
	const child = spawn(process.execPath, [playwrightCliPath(), 'trace', ...args], {
		cwd,
		stdio: ['ignore', 'pipe', 'pipe']
	});

	const startedAt = performance.now();
	console.log(`[trace-cli] running: ${label}`);

	const stdoutChunks: string[] = [];
	const stderrChunks: string[] = [];
	let stdoutBytes = 0;
	let stderrBytes = 0;
	let timedOut = false;
	let bufferOverflow = false;
	let settled = false;

	const logStdout = createLineLogger(`[trace-cli] ${label} stdout:`, (line) => console.log(line));
	const logStderr = createLineLogger(`[trace-cli] ${label} stderr:`, (line) => console.error(line));

	child.stdout?.setEncoding('utf8');
	child.stderr?.setEncoding('utf8');

	child.stdout?.on('data', (chunk: string) => {
		stdoutBytes += Buffer.byteLength(chunk);
		if (stdoutBytes > MAX_CLI_BUFFER) {
			// Keep the old execFile maxBuffer behaviour: stop collecting and
			// kill the child. Everything logged up to here stays in the logs.
			bufferOverflow = true;
			child.kill('SIGTERM');
		} else {
			stdoutChunks.push(chunk);
		}
		logStdout.push(chunk);
	});

	child.stderr?.on('data', (chunk: string) => {
		stderrBytes += Buffer.byteLength(chunk);
		if (stderrBytes > MAX_CLI_BUFFER) {
			bufferOverflow = true;
			child.kill('SIGTERM');
		} else {
			stderrChunks.push(chunk);
		}
		logStderr.push(chunk);
	});

	const timeout = setTimeout(() => {
		timedOut = true;
		child.kill('SIGTERM');
	}, CLI_TIMEOUT_MS);

	return new Promise<string>((resolve, reject) => {
		child.on('error', (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			reject(error);
		});

		child.on('close', (code, signal) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);

			logStdout.flush();
			logStderr.flush();

			const durationMs = Math.round(performance.now() - startedAt);
			const stdout = stdoutChunks.join('');
			const stderr = stderrChunks.join('');

			let outcome: string;
			let failure: (Error & CliFailure) | null = null;

			if (timedOut) {
				outcome = `timed out after ${Math.round(CLI_TIMEOUT_MS / 1000)}s`;
				failure = Object.assign(new Error(`Command failed: ${label}`), {
					killed: true,
					signal: 'SIGTERM',
					stdout,
					stderr
				});
			} else if (bufferOverflow) {
				outcome = `output exceeded the ${Math.round(MAX_CLI_BUFFER / 1024 / 1024)}MB buffer limit`;
				failure = Object.assign(new Error(`Command failed: ${label}`), {
					code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
					stdout,
					stderr
				});
			} else if (signal !== null) {
				outcome = `killed by ${signal}`;
				failure = Object.assign(new Error(`Command failed: ${label}`), {
					killed: true,
					signal,
					stdout,
					stderr
				});
			} else if (code !== 0) {
				outcome = `exited with code ${code}`;
				failure = Object.assign(new Error(`Command failed: ${label}`), {
					code,
					stdout,
					stderr
				});
			} else {
				outcome = 'exited with code 0';
			}

			console.log(
				`[trace-cli] ${label} ${outcome} after ${durationMs}ms (stdout: ${stdoutBytes} bytes, stderr: ${stderrBytes} bytes)`
			);

			if (failure) {
				reject(failure);
			} else {
				resolve(stdout);
			}
		});
	});
}

/**
 * Wraps a failed CLI run with a description of what went wrong, so the server
 * logs (and the error shown to the user) say more than a bare "Command
 * failed".
 */
async function runCli(cwd: string, ...args: string[]): Promise<string> {
	try {
		return await spawnTraceCli(cwd, ...args);
	} catch (e) {
		throw new Error(
			`Playwright trace CLI failed (${describeCliError(e)}): trace ${args.join(' ')}`,
			{ cause: e }
		);
	}
}

async function downloadZip(zipUrl: string): Promise<Buffer> {
	const response = await fetch(zipUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
	if (!response.ok) {
		throw new Error(
			`Could not download trace zip (HTTP ${response.status} ${response.statusText})`
		);
	}
	const contentLength = Number(response.headers.get('content-length') ?? 0);
	if (contentLength > MAX_ZIP_BYTES) {
		throw new Error(`Trace zip is too large (${Math.round(contentLength / 1e6)}MB)`);
	}
	const buffer = Buffer.from(await response.arrayBuffer());
	if (buffer.length > MAX_ZIP_BYTES) {
		throw new Error(`Trace zip is too large (${Math.round(buffer.length / 1e6)}MB)`);
	}
	return buffer;
}

/**
 * Parses the plain-text output of `npx playwright trace console`.
 * Timestamps are printed relative to the trace start, e.g. `0:00.500`.
 *
 * Each message is one line:
 *
 * ```
 *   0:00.500  [browser]  log      Hello world  test.ts:42
 * ```
 *
 * i.e. two spaces, timestamp, two spaces, `[source]`, level, text and an
 * optional `  filename:line` suffix. Malformed lines are skipped.
 */
export function parseConsoleOutput(stdout: string): TraceConsoleEntry[] {
	const entries: TraceConsoleEntry[] = [];
	for (const raw of stdout.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		if (line === 'No console entries') continue;

		const match = /^(\S+)\s+\[([^\]]+)\]\s+(\S+)\s+(.*)$/.exec(line);
		if (!match) continue;

		const [, timestamp, source, level, rest] = match;
		const restMatch = /^(.*)\s{2}([^\s]+:\d+(?::\d+)?)$/.exec(rest);
		const location = restMatch ? restMatch[2] : null;
		const text = restMatch ? restMatch[1].trimEnd() : rest.trim();

		entries.push({ id: entries.length, timestamp, source, level, text, location });
	}
	return entries;
}

/**
 * Parses the plain-text output of `npx playwright trace attachments`.
 *
 * Rows look like:
 *
 * ```
 *     1. hello.txt                                text/plain                     1
 * ```
 *
 * i.e. a 1-based ordinal, the name, the content type and the action
 * ordinal/callId. The columns are split from the right so names with spaces
 * survive. Malformed lines are skipped.
 */
export function parseAttachmentsOutput(stdout: string): TraceAttachment[] {
	const attachments: TraceAttachment[] = [];
	for (const raw of stdout.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		if (line === 'No attachments') continue;
		if (line.startsWith('#') || line.startsWith('─')) continue;

		const ordinalMatch = /^(\d+)\.\s+(.*)$/.exec(line);
		if (!ordinalMatch) continue;

		const index = Number(ordinalMatch[1]);
		// Split from the right: the action is the last token, the content type
		// the one before it, and the name the rest (names may contain spaces).
		const tokens = ordinalMatch[2].trim().split(/\s+/);
		if (tokens.length < 2) continue;

		const action = tokens.pop()!;
		const contentType = tokens.pop() ?? '';
		const name = tokens.join(' ').trim();

		if (!name || !action) continue;

		attachments.push({ index, name, contentType, action, size: null });
	}
	return attachments;
}

/**
 * One attachment as the trace itself records it: an action event's
 * `attachments` entry. The content lives either in a resource file of the zip
 * (`resources/<sha1>`) or inline as base64.
 */
export interface AttachmentContentRef {
	name: string;
	contentType: string;
	/** Path of the content's resource file within the trace, null when inlined */
	file: string | null;
	/** Size of inline (base64) content in bytes, null when the content is a file */
	inlineSize: number | null;
}

/**
 * Collects the attachments a trace's events reference, in the order they
 * appear in the file.
 *
 * Attachments ride on action-like events (`before`, `input`, `after`,
 * `action`); each entry carries a `sha1` (older traces) or `file` (newer
 * ones) pointing at the trace's `resources/` directory, or the content itself
 * as `base64`. Lines without attachments — and malformed lines — are skipped
 * before JSON.parse, the way {@link parseNetworkEntries} skips snapshot events.
 */
export function parseAttachmentRefs(traceText: string): AttachmentContentRef[] {
	const refs: AttachmentContentRef[] = [];
	for (const raw of traceText.split('\n')) {
		if (!raw.includes('"attachments"')) continue;

		let event: unknown;
		try {
			event = JSON.parse(raw);
		} catch {
			continue;
		}

		const attachments = (event as { attachments?: unknown } | null)?.attachments;
		if (!Array.isArray(attachments)) continue;

		for (const attachment of attachments) {
			if (!attachment || typeof attachment !== 'object') continue;
			const { name, contentType, file, sha1, base64 } = attachment as Record<string, unknown>;
			if (typeof name !== 'string') continue;

			refs.push({
				name,
				contentType: typeof contentType === 'string' ? contentType : '',
				file:
					typeof file === 'string' ? file : typeof sha1 === 'string' ? `resources/${sha1}` : null,
				inlineSize: typeof base64 === 'string' ? base64ByteLength(base64) : null
			});
		}
	}
	return refs;
}

/** Size in bytes of base64-encoded content, as `Buffer.from(base64, 'base64')` would decode it. */
function base64ByteLength(base64: string): number {
	const trimmed = base64.trimEnd();
	const padding = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0;
	return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

/**
 * Sizes for the CLI's attachment rows, matched against the attachments the
 * trace's events reference.
 *
 * The CLI lists attachments in its own (model) order and does not report
 * sizes, while the trace's events carry the name, content type and resource
 * of each attachment. Rows are matched to refs by name and content type,
 * taking the matches in order; a row whose match cannot be found — or whose
 * resource file is missing — gets null.
 */
export function attachmentSizesFor(
	rows: TraceAttachment[],
	refs: AttachmentContentRef[],
	fileSizes: Map<string, number>
): (number | null)[] {
	const refsByKey = new Map<string, AttachmentContentRef[]>();
	for (const ref of refs) {
		const key = `${ref.name}\u0000${ref.contentType}`;
		const list = refsByKey.get(key);
		if (list) list.push(ref);
		else refsByKey.set(key, [ref]);
	}

	const used = new Set<AttachmentContentRef>();
	return rows.map((row) => {
		const list = refsByKey.get(`${row.name}\u0000${row.contentType}`);
		const ref = list?.find((candidate) => !used.has(candidate));
		if (!ref) return null;
		used.add(ref);
		if (ref.file !== null) return fileSizes.get(path.basename(ref.file)) ?? null;
		return ref.inlineSize;
	});
}

/**
 * Reads the attachments referenced by every `.trace` file of an extracted
 * trace, in file-name order.
 */
export async function readAttachmentRefs(dir: string): Promise<AttachmentContentRef[]> {
	let names: string[];
	try {
		names = await entryNames(dir);
	} catch (e) {
		console.warn(`[trace] could not read the extracted trace at ${dir}: ${String(e)}`);
		return [];
	}

	const refs: AttachmentContentRef[] = [];
	for (const name of names.sort()) {
		if (!name.endsWith('.trace')) continue;
		let text: string;
		try {
			text = await readFile(path.join(dir, name), 'utf8');
		} catch {
			continue;
		}
		refs.push(...parseAttachmentRefs(text));
	}
	return refs;
}

/** Maps the base name of every file under `dir` to its size in bytes. */
async function fileSizesByName(dir: string): Promise<Map<string, number>> {
	const sizes = new Map<string, number>();
	let names: string[];
	try {
		names = await entryNames(dir);
	} catch {
		return sizes;
	}
	for (const name of names) {
		try {
			const stats = await stat(path.join(dir, name));
			if (stats.isFile()) sizes.set(path.basename(name), stats.size);
		} catch {
			// A file that vanished mid-walk: leave it out.
		}
	}
	return sizes;
}

/** Route notes the CLI can print in the last column of `trace requests`. */
const ROUTE_STATUSES = new Set(['aborted', 'continued', 'fulfilled', 'api']);

/**
 * One row of `npx playwright trace requests`, before it is enriched with the
 * trace's own network entries.
 */
export interface TraceRequestRow {
	ordinal: number;
	method: string;
	status: number | null;
	/** The CLI's short name: the URL's last path segment plus its query string */
	name: string;
	duration: string;
}

/**
 * Parses the plain-text output of `npx playwright trace requests`.
 *
 * Rows look like:
 *
 * ```
 *      # Start     Method   Status   Name              Duration     Size Route
 *  ──── ───────── ──────── ──────── ─────────────── ────────── ──────── ────────
 *    1. 0:01.000  GET      404      users?page=2          88ms      500
 * ```
 *
 * i.e. a 1-based ordinal, the start time on the trace clock, the method, the
 * status (`ERR` when the request never got a response), the URL's last path
 * segment plus its query string, the duration, the size and an optional route
 * note. The trailing columns are split off from the right, because the name
 * may contain spaces and the route note is empty — and so trimmed away — for
 * most requests. Malformed lines are skipped.
 */
export function parseRequestsOutput(stdout: string): TraceRequestRow[] {
	const rows: TraceRequestRow[] = [];
	for (const raw of stdout.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		if (line === 'No network requests') continue;
		if (line.startsWith('#') || line.startsWith('─')) continue;

		const match = /^(\d+)\.\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
		if (!match) continue;

		const [, ordinal, , method, status, rest] = match;

		const tokens = rest.split(/\s+/).filter(Boolean);
		// The route note is the only optional trailing column.
		if (tokens.length >= 3 && ROUTE_STATUSES.has(tokens.at(-1)!)) tokens.pop();
		const size = tokens.pop() ?? '';
		const duration = tokens.pop() ?? '';
		const name = tokens.join(' ');

		if (!name || !size || !duration) continue;

		rows.push({
			ordinal: Number(ordinal),
			method,
			status: /^\d+$/.test(status) ? Number(status) : null,
			name,
			duration
		});
	}
	return rows;
}

/**
 * A network entry of an extracted trace, in the order `trace requests` numbers
 * them.
 */
export interface TraceResource {
	monotonicTime: number | null;
	url: string;
	method: string;
	status: number;
	mimeType: string | null;
}

/** Where `playwright trace open` extracts the zip to, relative to its cwd. */
const EXTRACTED_TRACE_DIR = path.join('.playwright-cli', 'trace');

/** Lists `dir` recursively, the way the trace CLI's own loader walks it. */
async function entryNames(dir: string, prefix = ''): Promise<string[]> {
	const names: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const name = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			names.push(...(await entryNames(path.join(dir, entry.name), name)));
		} else {
			names.push(name);
		}
	}
	return names;
}

/**
 * Reads the network entries of one `<name>.trace` / `<name>.network` pair.
 *
 * Every entry is one JSON object per line; the ones describing a request are
 * `resource-snapshot` events. Lines we can't make sense of are skipped.
 */
export function parseNetworkEntries(text: string): TraceResource[] {
	const resources: TraceResource[] = [];

	for (const raw of text.split('\n')) {
		// Most lines describe DOM snapshots, which are big and useless here —
		// skip them before paying for JSON.parse.
		if (!raw.includes('resource-snapshot')) continue;

		let event: unknown;
		try {
			event = JSON.parse(raw);
		} catch {
			continue;
		}

		const { type, snapshot } = (event ?? {}) as { type?: unknown; snapshot?: unknown };
		if (type !== 'resource-snapshot' || typeof snapshot !== 'object' || !snapshot) continue;

		const entry = snapshot as {
			_monotonicTime?: unknown;
			request?: { url?: unknown; method?: unknown };
			response?: { status?: unknown; content?: { mimeType?: unknown } };
		};

		resources.push({
			monotonicTime: typeof entry._monotonicTime === 'number' ? entry._monotonicTime : null,
			url: typeof entry.request?.url === 'string' ? entry.request.url : '',
			method: typeof entry.request?.method === 'string' ? entry.request.method : '',
			status: typeof entry.response?.status === 'number' ? entry.response.status : 0,
			mimeType: mediaType(entry.response?.content?.mimeType)
		});
	}

	return resources;
}

/**
 * Strips the parameters off a media type: trace entries record the whole
 * `Content-Type` header value, and its parameters — usually just
 * `; charset=utf-8` — only make one media type look like several.
 */
function mediaType(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const [type] = value.split(';');
	return type?.trim() || null;
}

/**
 * Reads the network entries out of the trace `playwright trace open` extracted
 * into `dir`.
 *
 * `trace requests` prints the rows we list, but not the full URL nor the
 * response's media type — both of which the UI wants, and both of which the
 * CLI only exposes one request at a time (`trace request <id>`). Shelling out
 * per row costs about half a second each and doesn't parallelize well, so we
 * read the extracted files instead.
 *
 * Returns an empty list when the directory is missing or unreadable: the CLI's
 * own rows are enough to list requests, they're just missing their enrichment.
 */
export async function readTraceResources(dir: string): Promise<TraceResource[]> {
	let entries: string[];
	try {
		entries = await entryNames(dir);
	} catch (e) {
		console.warn(`[trace] could not read the extracted trace at ${dir}: ${String(e)}`);
		return [];
	}

	// The CLI loads every `<name>.trace` together with its `<name>.network`
	// counterpart, one context at a time.
	const resources: TraceResource[] = [];
	for (const entry of entries) {
		if (!entry.endsWith('.trace')) continue;
		const prefix = entry.slice(0, -'.trace'.length);

		for (const suffix of ['.trace', '.network']) {
			let text: string;
			try {
				text = await readFile(path.join(dir, prefix + suffix), 'utf8');
			} catch {
				continue;
			}
			resources.push(...parseNetworkEntries(text));
		}
	}

	// Rows are numbered by position in this list, sorted by the monotonic
	// clock — not by the order the entries appear in the files.
	resources.sort((a, b) =>
		a.monotonicTime !== null && b.monotonicTime !== null ? a.monotonicTime - b.monotonicTime : 0
	);

	return resources;
}

/**
 * Merges the CLI's rows with the trace's own network entries, so that each
 * request also carries its full URL and media type.
 *
 * The entries are matched positionally, by the CLI's ordinal. A row whose
 * entry doesn't look like the same request is left unenriched: showing
 * another request's URL would be worse than showing none.
 */
export function buildTraceRequests(
	rows: TraceRequestRow[],
	resources: TraceResource[]
): TraceHttpRequest[] {
	return rows.map((row) => {
		const resource = resources[row.ordinal - 1];
		const isSameRequest =
			!!resource &&
			resource.method.toLowerCase() === row.method.toLowerCase() &&
			(row.status === null ? resource.status <= 0 : resource.status === row.status);

		return {
			ordinal: row.ordinal,
			method: row.method,
			status: row.status,
			path: isSameRequest && resource.url ? resource.url : row.name,
			mimeType: isSameRequest ? resource.mimeType : null,
			duration: row.duration
		};
	});
}

/**
 * Downloads and extracts the trace zip, then runs the Playwright trace CLI
 * against it, returning the parsed console entries, attachments and network
 * requests.
 */
async function doParseTrace(zipUrl: string): Promise<ParsedTrace> {
	const data = await downloadZip(zipUrl);
	const dir = await mkdtemp(path.join(tmpdir(), 'pleye-trace-'));
	try {
		const zipPath = path.join(dir, 'trace.zip');
		await writeFile(zipPath, data);

		// Isolate each parse in its own temp cwd so the CLI's global
		// `.playwright-cli/trace` state never clobbers another parse.
		await runCli(dir, 'open', zipPath);
		const [consoleOut, attachmentsOut, requestsOut] = await Promise.all([
			runCli(dir, 'console'),
			runCli(dir, 'attachments'),
			runCli(dir, 'requests')
		]);

		// The extracted trace carries the full URLs and media types the CLI's
		// `requests` output leaves out. Read it while the temp dir still exists.
		const resources = await readTraceResources(path.join(dir, EXTRACTED_TRACE_DIR));

		// The CLI lists attachments but not their sizes; the trace's own events
		// reference each attachment's content, and the extracted trace carries
		// the content files. Match the two while the temp dir still exists.
		const attachments = parseAttachmentsOutput(attachmentsOut);
		const extractedDir = path.join(dir, EXTRACTED_TRACE_DIR);
		const [refs, fileSizes] = await Promise.all([
			readAttachmentRefs(extractedDir),
			fileSizesByName(extractedDir)
		]);
		const sizes = attachmentSizesFor(attachments, refs, fileSizes);
		attachments.forEach((attachment, i) => {
			attachment.size = sizes[i];
		});

		return {
			console: parseConsoleOutput(consoleOut),
			attachments,
			requests: buildTraceRequests(parseRequestsOutput(requestsOut), resources)
		};
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

// Traces are immutable for a given URL, so cache the parse briefly.
const parsedTraceCache = new Map<string, { promise: Promise<ParsedTrace>; expiresAt: number }>();
const CACHE_TTL_MS = 30 * 60 * 1000;
/**
 * Upper bound on cached parses. Each entry pins its parsed console text —
 * megabytes for noisy traces (the CLI output buffer alone allows 32MB per
 * stream) — so the map must not grow with every distinct URL ever parsed:
 * entries used to be replaced but never removed, pinning every parsed trace
 * for the life of the process. Eviction is lazy (no timers): on a cache
 * miss, expired entries are swept and least-recently-used ones trimmed.
 */
const MAX_CACHED_TRACES = 10;

export function parseTrace(traceViewerUrl: string | URL): Promise<ParsedTrace> {
	const zipUrl = traceZipUrl(traceViewerUrl);
	if (!zipUrl) {
		return Promise.reject(
			new Error('Could not derive a trace zip URL from the stored trace viewer URL')
		);
	}
	const key = zipUrl.toString();
	const now = Date.now();
	const hit = parsedTraceCache.get(key);
	if (hit && hit.expiresAt > now) {
		return hit.promise;
	}

	for (const [cachedKey, entry] of parsedTraceCache) {
		if (entry.expiresAt <= now) parsedTraceCache.delete(cachedKey);
	}

	const promise = doParseTrace(key).catch((e) => {
		parsedTraceCache.delete(key);
		throw e;
	});
	// delete-then-set moves a re-parsed key to the back, so the trim below
	// evicts least-recently-used rather than first-inserted entries.
	parsedTraceCache.delete(key);
	parsedTraceCache.set(key, { promise, expiresAt: now + CACHE_TTL_MS });

	while (parsedTraceCache.size > MAX_CACHED_TRACES) {
		const oldest = parsedTraceCache.keys().next();
		if (oldest.done) break;
		parsedTraceCache.delete(oldest.value);
	}

	return promise;
}

export interface ExtractedAttachment {
	name: string;
	contentType: string;
	data: Buffer;
}

/**
 * Cache of extracted attachments, keyed by trace zip URL and attachment
 * index. Traces are immutable, so extracted content never changes; a byte
 * budget keeps the memory bounded, evicting least-recently-used entries
 * first. Previews re-run jq filters over the same attachment, so caching
 * turns each filter keystroke from a zip download into a map lookup.
 */
const attachmentCache = new Map<string, ExtractedAttachment>();
const MAX_CACHED_ATTACHMENT_BYTES = 64 * 1024 * 1024;

/**
 * Extracts a single attachment from the zip referenced by `traceViewerUrl`.
 * `index` is the 1-based ordinal as listed by `npx playwright trace attachments`.
 */
export async function extractAttachment(
	traceViewerUrl: string | URL,
	index: number
): Promise<ExtractedAttachment> {
	const zipUrl = traceZipUrl(traceViewerUrl);
	if (!zipUrl) {
		return Promise.reject(
			new Error('Could not derive a trace zip URL from the stored trace viewer URL')
		);
	}

	const key = `${zipUrl}\u0000${index}`;
	const hit = attachmentCache.get(key);
	if (hit) {
		// Re-insert to mark it most-recently-used.
		attachmentCache.delete(key);
		attachmentCache.set(key, hit);
		return hit;
	}

	const attachment = await extractAttachmentUncached(zipUrl.toString(), traceViewerUrl, index);

	attachmentCache.set(key, attachment);
	let total = 0;
	for (const entry of attachmentCache.values()) total += entry.data.length;
	for (const [cachedKey, entry] of attachmentCache) {
		if (total <= MAX_CACHED_ATTACHMENT_BYTES) break;
		attachmentCache.delete(cachedKey);
		total -= entry.data.length;
	}

	return attachment;
}

async function extractAttachmentUncached(
	zipUrl: string,
	traceViewerUrl: string | URL,
	index: number
): Promise<ExtractedAttachment> {
	// Cheap metadata lookup (cached) so we can report the right name/type.
	const summary = await parseTrace(traceViewerUrl);
	const meta = summary.attachments.find((a) => a.index === index);
	if (!meta) {
		throw new Error(`Attachment ${index} not found`);
	}

	const data = await downloadZip(zipUrl);
	const dir = await mkdtemp(path.join(tmpdir(), 'pleye-trace-'));
	try {
		const zipPath = path.join(dir, 'trace.zip');
		await writeFile(zipPath, data);
		await runCli(dir, 'open', zipPath);

		const outPath = path.join(dir, 'attachment');
		await runCli(dir, 'attachment', String(index), '-o', outPath);

		const buffer = await readFile(outPath);
		if (buffer.length > MAX_ATTACHMENT_BYTES) {
			throw new Error(`Attachment is too large (${Math.round(buffer.length / 1e6)}MB)`);
		}
		return { name: meta.name, contentType: meta.contentType, data: buffer };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
}

export interface ParsedTrace {
	console: TraceConsoleEntry[];
	attachments: TraceAttachment[];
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

		attachments.push({ index, name, contentType, action });
	}
	return attachments;
}

/**
 * Downloads and extracts the trace zip, then runs the Playwright trace CLI
 * against it, returning the parsed console entries and attachments.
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
		const [consoleOut, attachmentsOut] = await Promise.all([
			runCli(dir, 'console'),
			runCli(dir, 'attachments')
		]);

		return {
			console: parseConsoleOutput(consoleOut),
			attachments: parseAttachmentsOutput(attachmentsOut)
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
 * Extracts a single attachment from the zip referenced by `traceViewerUrl`.
 * `index` is the 1-based ordinal as listed by `npx playwright trace attachments`.
 */
export async function extractAttachment(
	traceViewerUrl: string | URL,
	index: number
): Promise<ExtractedAttachment> {
	const zipUrl = traceZipUrl(traceViewerUrl);
	if (!zipUrl) {
		throw new Error('Could not derive a trace zip URL from the stored trace viewer URL');
	}

	// Cheap metadata lookup (cached) so we can report the right name/type.
	const summary = await parseTrace(traceViewerUrl);
	const meta = summary.attachments.find((a) => a.index === index);
	if (!meta) {
		throw new Error(`Attachment ${index} not found`);
	}

	const data = await downloadZip(zipUrl.toString());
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

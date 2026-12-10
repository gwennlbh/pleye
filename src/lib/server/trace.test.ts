import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rm } from 'node:fs/promises';

import {
	attachmentSizesFor,
	buildTraceRequests,
	describeCliError,
	extractAttachment,
	parseAttachmentRefs,
	parseAttachmentsOutput,
	parseConsoleOutput,
	parseNetworkEntries,
	parseRequestsOutput,
	parseTrace,
	readTraceResources
} from './trace';

// ---------------------------------------------------------------------------
// Minimal in-memory ZIP writer (store method, no compression). Only what the
// integration test below needs — just enough to package a trace fixture.
// ---------------------------------------------------------------------------

let crcTable: Uint32Array | null = null;
function makeCrcTable(): Uint32Array {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let j = 0; j < 8; j++) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
}

function crc32(buf: Buffer): number {
	crcTable ??= makeCrcTable();
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function zip(entries: { name: string; data: Buffer }[]): Buffer {
	const chunks: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = Buffer.from(entry.name, 'utf8');
		const crc = crc32(entry.data);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4); // version needed
		local.writeUInt16LE(0, 6); // flags
		local.writeUInt16LE(0, 8); // method: store
		local.writeUInt16LE(0, 10); // time
		local.writeUInt16LE(0, 12); // date
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(entry.data.length, 18);
		local.writeUInt32LE(entry.data.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28); // extra length
		chunks.push(local, name, entry.data);

		const centralEntry = Buffer.alloc(46);
		centralEntry.writeUInt32LE(0x02014b50, 0);
		centralEntry.writeUInt16LE(20, 4); // version made by
		centralEntry.writeUInt16LE(20, 6); // version needed
		centralEntry.writeUInt16LE(0, 8); // flags
		centralEntry.writeUInt16LE(0, 10); // method
		centralEntry.writeUInt16LE(0, 12); // time
		centralEntry.writeUInt16LE(0, 14); // date
		centralEntry.writeUInt32LE(crc, 16);
		centralEntry.writeUInt32LE(entry.data.length, 20);
		centralEntry.writeUInt32LE(entry.data.length, 24);
		centralEntry.writeUInt16LE(name.length, 28);
		centralEntry.writeUInt16LE(0, 30); // extra
		centralEntry.writeUInt16LE(0, 32); // comment
		centralEntry.writeUInt16LE(0, 34); // disk number
		centralEntry.writeUInt16LE(0, 36); // internal attrs
		centralEntry.writeUInt32LE(0, 38); // external attrs
		centralEntry.writeUInt32LE(offset, 42);
		central.push(centralEntry, name);

		offset += 30 + name.length + entry.data.length;
	}

	const centralBuf = Buffer.concat(central);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4); // disk
	eocd.writeUInt16LE(0, 6); // central dir disk
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralBuf.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20); // comment length

	return Buffer.concat([...chunks, centralBuf, eocd]);
}

/**
 * Builds one `resource-snapshot` event — the network entry the trace stores
 * per request, and the one `trace requests` lists a row for.
 */
function resourceSnapshot(entry: {
	monotonicTime: number;
	url: string;
	method: string;
	status: number;
	mimeType: string;
	duration: number;
}) {
	return JSON.stringify({
		type: 'resource-snapshot',
		snapshot: {
			startedDateTime: new Date(1750000000000 + entry.monotonicTime).toISOString(),
			time: entry.duration,
			_monotonicTime: entry.monotonicTime,
			request: { method: entry.method, url: entry.url, headers: [] },
			response: {
				status: entry.status,
				statusText: 'OK',
				headers: [],
				content: { size: 10, mimeType: entry.mimeType },
				bodySize: 10
			},
			cache: {},
			timings: {}
		}
	});
}

// The requests are deliberately written out of order, and split across the two
// files: the CLI numbers them by their monotonic time, not by the order they
// appear in the trace.
const TRACE_TRACE = `{"type":"context-options","version":8,"origin":"testRunner","browserName":"chromium","platform":"linux","playwrightVersion":"1.61.1","title":"demo test","wallTime":1750000000000,"monotonicTime":1000000,"sdkLanguage":"javascript","options":{"viewport":{"width":1280,"height":800},"isMobile":false,"deviceScaleFactor":1}}
{"type":"console","time":1000500,"messageType":"log","text":"Hello world","args":null,"location":{"url":"http://localhost/test.ts","lineNumber":42,"columnNumber":8},"pageId":"page1"}
{"type":"console","time":1001000,"messageType":"error","text":"Something failed","args":null,"location":{"url":"http://localhost/test.ts","lineNumber":88,"columnNumber":3},"pageId":"page1"}
{"type":"stderr","text":"warning happened","timestamp":1001500}
{"type":"action","callId":"call@1","startTime":1002000,"endTime":1002500,"class":"Test","method":"run","params":{},"error":null,"result":null,"attachments":[{"name":"hello.txt","contentType":"text/plain","sha1":"d428e6004b0e102ba7b6d69549974bbd271f7be0"},{"name":"screenshot.png","contentType":"image/png","sha1":"a94a8fe5ccb19ba61c4c0873d391e987982fbbd3"},{"name":"inline.json","contentType":"application/json","base64":"eyJoZWxsbyI6Impzb24ifQ=="}]}
${resourceSnapshot({
	monotonicTime: 1003000,
	url: 'http://localhost:3000/api/users?page=2',
	method: 'GET',
	status: 404,
	mimeType: 'application/json',
	duration: 88
})}
${resourceSnapshot({
	monotonicTime: 1001000,
	url: 'http://localhost:3000/',
	method: 'GET',
	status: 200,
	mimeType: 'text/html',
	duration: 45
})}
`;

const ATTACHMENT_CONTENT = 'hello from the attachment';
const ATTACHMENT_IMAGE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ATTACHMENT_INLINE = Buffer.from('{"hello":"json"}', 'utf8');

const TRACE_NETWORK = [
	resourceSnapshot({
		monotonicTime: 1002000,
		url: 'http://localhost:3000/assets/app.js',
		method: 'GET',
		status: 200,
		// The recorded Content-Type carries its parameters; they're trimmed off.
		mimeType: 'text/javascript; charset=utf-8',
		duration: 12
	}),
	resourceSnapshot({
		monotonicTime: 1004000,
		url: 'http://localhost:3000/api/upload',
		method: 'POST',
		status: 0,
		mimeType: 'text/plain',
		duration: 250
	})
].join('\n');

function makeTraceZip(): Buffer {
	return zip([
		{ name: 'trace.trace', data: Buffer.from(TRACE_TRACE, 'utf8') },
		{ name: 'trace.network', data: Buffer.from(TRACE_NETWORK, 'utf8') },
		{
			name: 'resources/d428e6004b0e102ba7b6d69549974bbd271f7be0',
			data: Buffer.from(ATTACHMENT_CONTENT, 'utf8')
		},
		{
			name: 'resources/a94a8fe5ccb19ba61c4c0873d391e987982fbbd3',
			data: ATTACHMENT_IMAGE
		}
	]);
}

// ---------------------------------------------------------------------------

describe('describeCliError', () => {
	it('describes a killed (timed out) child', () => {
		const error = Object.assign(
			new Error(
				'Command failed: /bin/bun /app/node_modules/playwright/cli.js trace open /tmp/zip.zip'
			),
			{
				code: null,
				killed: true,
				signal: 'SIGTERM',
				stderr: ''
			}
		);

		expect(describeCliError(error)).toBe('timed out after 180s');
	});

	it('describes a child killed for another reason, e.g. OOM', () => {
		const error = Object.assign(new Error('Command failed'), {
			code: null,
			killed: true,
			signal: 'SIGKILL',
			stderr: ''
		});

		expect(describeCliError(error)).toBe('process killed (SIGKILL)');
	});

	it('includes stderr for a non-zero exit', () => {
		const error = Object.assign(new Error('Command failed'), {
			code: 1,
			stderr: 'TraceVersionError: The trace was created by a newer version of Playwright'
		});

		expect(describeCliError(error)).toBe(
			'exited with code 1: stderr: TraceVersionError: The trace was created by a newer version of Playwright'
		);
	});

	it('includes stderr and stdout for a non-zero exit', () => {
		const error = Object.assign(new Error('Command failed'), {
			code: 3,
			stdout: 'some output',
			stderr: 'some error'
		});

		expect(describeCliError(error)).toBe(
			'exited with code 3: stderr: some error | stdout: some output'
		);
	});

	it('includes stdout alone for a non-zero exit', () => {
		const error = Object.assign(new Error('Command failed'), {
			code: 3,
			stdout: 'some output',
			stderr: ''
		});

		expect(describeCliError(error)).toBe('exited with code 3: stdout: some output');
	});

	it('omits output for a non-zero exit when the process printed nothing', () => {
		const error = Object.assign(new Error('Command failed'), {
			code: 3,
			stdout: '',
			stderr: ''
		});

		expect(describeCliError(error)).toBe('exited with code 3');
	});

	it('caps long stdout and stderr', () => {
		const error = Object.assign(new Error('Command failed'), {
			code: 1,
			stdout: 'o'.repeat(2000),
			stderr: 'e'.repeat(2000)
		});

		const description = describeCliError(error);
		expect(description).toBe(
			`exited with code 1: stderr: ${'e'.repeat(1000)}… | stdout: ${'o'.repeat(1000)}…`
		);
	});

	it('describes a maxBuffer overflow', () => {
		const error = Object.assign(new Error('stdout maxBuffer length exceeded'), {
			code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
			stderr: ''
		});

		expect(describeCliError(error)).toBe('CLI output exceeded the 32MB buffer limit');
	});

	it('falls back to the raw error message', () => {
		const error = Object.assign(new Error('some unexpected error'), { stderr: '' });

		expect(describeCliError(error)).toBe('some unexpected error');
	});
});

describe('parseConsoleOutput', () => {
	it('parses browser and stderr entries with locations', () => {
		const out = `  0:00.500  [browser]  log      Hello world  test.ts:42
  0:01.000  [browser]  error    Something failed  test.ts:88
  0:01.500  [stderr]   error    warning happened
`;

		const entries = parseConsoleOutput(out);
		expect(entries).toHaveLength(3);
		expect(entries[0]).toEqual({
			id: 0,
			timestamp: '0:00.500',
			source: 'browser',
			level: 'log',
			text: 'Hello world',
			location: 'test.ts:42'
		});
		expect(entries[1]).toMatchObject({
			timestamp: '0:01.000',
			source: 'browser',
			level: 'error',
			text: 'Something failed',
			location: 'test.ts:88'
		});
		expect(entries[2]).toMatchObject({
			source: 'stderr',
			level: 'error',
			text: 'warning happened',
			location: null
		});
	});

	it('returns an empty list for empty or missing output', () => {
		expect(parseConsoleOutput('  No console entries\n')).toEqual([]);
		expect(parseConsoleOutput('')).toEqual([]);
		expect(parseConsoleOutput('\n\n  \n')).toEqual([]);
	});

	it('skips lines that do not match the expected shape', () => {
		const out = `  0:00.500  [browser]  log      Hello world  test.ts:42
garbage line
  0:00.600  [browser]  error    unparsable\n`;
		const entries = parseConsoleOutput(out);
		expect(entries).toHaveLength(2);
		expect(entries[1].text).toBe('unparsable');
	});
});

describe('parseAttachmentsOutput', () => {
	it('parses rows with a 1-based ordinal', () => {
		const out = `     # Name                                     Content-Type                   Action
  ──── ──────────────────────────────────────── ────────────────────────────── ────────
    1. hello.txt                                text/plain                     1
    2. screenshot.png                           image/png                      3
`;

		const attachments = parseAttachmentsOutput(out);
		expect(attachments).toHaveLength(2);
		expect(attachments[0]).toEqual({
			index: 1,
			name: 'hello.txt',
			contentType: 'text/plain',
			action: '1',
			size: null
		});
		expect(attachments[1]).toEqual({
			index: 2,
			name: 'screenshot.png',
			contentType: 'image/png',
			action: '3',
			size: null
		});
	});

	it('handles names with spaces', () => {
		const out = `     # Name                                     Content-Type                   Action
  ──── ──────────────────────────────────────── ────────────────────────────── ────────
    1. my screenshot.png                        image/png                      2
`;

		const attachments = parseAttachmentsOutput(out);
		expect(attachments).toEqual([
			{ index: 1, name: 'my screenshot.png', contentType: 'image/png', action: '2', size: null }
		]);
	});

	it('returns an empty list when there are no attachments', () => {
		expect(parseAttachmentsOutput('  No attachments\n')).toEqual([]);
		expect(parseAttachmentsOutput('')).toEqual([]);
	});

	it('skips malformed lines', () => {
		const out = `    1. hello.txt                                text/plain                     1
not a row
    2.                                                                         3
`;

		const attachments = parseAttachmentsOutput(out);
		expect(attachments).toHaveLength(1);
		expect(attachments[0].name).toBe('hello.txt');
	});
});

describe('parseAttachmentRefs', () => {
	it('collects attachments from action events, in order', () => {
		const text = [
			'{"type":"context-options","version":8}',
			'{"type":"console","text":"Hello world"}',
			'{"type":"action","callId":"call@1","attachments":[{"name":"hello.txt","contentType":"text/plain","sha1":"d428"}]}',
			'not json',
			'{"type":"action","callId":"call@2","attachments":[{"name":"shot.png","contentType":"image/png","file":"resources/a94a"},{"name":"big.bin","contentType":"application/octet-stream"}]}',
			'{"type":"action","callId":"call@3"}'
		].join('\n');

		expect(parseAttachmentRefs(text)).toEqual([
			{ name: 'hello.txt', contentType: 'text/plain', file: 'resources/d428', inlineSize: null },
			{ name: 'shot.png', contentType: 'image/png', file: 'resources/a94a', inlineSize: null },
			{
				name: 'big.bin',
				contentType: 'application/octet-stream',
				file: null,
				inlineSize: null
			}
		]);
	});

	it('sizes inline base64 content', () => {
		const text = JSON.stringify({
			type: 'action',
			attachments: [{ name: 'a.txt', contentType: 'text/plain', base64: 'aGVsbG8=' }]
		});
		// 'hello' is 5 bytes; 'aGVsbG8=' is its base64 with one padding char.
		expect(parseAttachmentRefs(text)[0].inlineSize).toBe(5);
	});
});

describe('attachmentSizesFor', () => {
	const rows = [
		{ index: 1, name: 'hello.txt', contentType: 'text/plain', action: '1', size: null },
		{ index: 2, name: 'hello.txt', contentType: 'text/plain', action: '1', size: null },
		{ index: 3, name: 'gone.bin', contentType: 'application/octet-stream', action: '2', size: null }
	];

	it('matches rows to refs by name and content type, in order', () => {
		const refs = [
			{ name: 'hello.txt', contentType: 'text/plain', file: 'resources/aaa', inlineSize: null },
			{ name: 'hello.txt', contentType: 'text/plain', file: 'resources/bbb', inlineSize: null },
			{ name: 'other.txt', contentType: 'text/plain', file: 'resources/ccc', inlineSize: null }
		];
		const fileSizes = new Map([
			['aaa', 10],
			['bbb', 20]
		]);

		expect(attachmentSizesFor(rows, refs, fileSizes)).toEqual([10, 20, null]);
	});

	it('uses the inline size for base64 attachments', () => {
		const refs = [
			{ name: 'hello.txt', contentType: 'text/plain', file: null, inlineSize: 7 },
			{ name: 'hello.txt', contentType: 'text/plain', file: null, inlineSize: 9 }
		];

		expect(attachmentSizesFor(rows, refs, new Map())).toEqual([7, 9, null]);
	});

	it('returns null when the resource file is missing', () => {
		const refs = [
			{ name: 'hello.txt', contentType: 'text/plain', file: 'resources/aaa', inlineSize: null },
			{ name: 'hello.txt', contentType: 'text/plain', file: 'resources/bbb', inlineSize: null }
		];

		expect(attachmentSizesFor(rows, refs, new Map())).toEqual([null, null, null]);
	});
});

describe('parseRequestsOutput', () => {
	const HEADER = `     # Start     Method   Status   Name                                            Duration     Size Route
  ──── ───────── ──────── ──────── ───────────────────────────────────────────── ────────── ──────── ──────────
`;

	it('parses rows, including a failed one and a route note', () => {
		const out = `${HEADER}    1. 0:01.000  GET      200      localhost:3000                                      45ms      500
    2. 0:02.000  GET      404      users?page=2                                        88ms      500
    3. 0:03.000  POST     ERR      upload                                               1.0s      500 aborted
`;

		expect(parseRequestsOutput(out)).toEqual([
			{ ordinal: 1, method: 'GET', status: 200, name: 'localhost:3000', duration: '45ms' },
			{ ordinal: 2, method: 'GET', status: 404, name: 'users?page=2', duration: '88ms' },
			{ ordinal: 3, method: 'POST', status: null, name: 'upload', duration: '1.0s' }
		]);
	});

	it('returns an empty list when there are no requests', () => {
		expect(parseRequestsOutput('  No network requests\n')).toEqual([]);
		expect(parseRequestsOutput('')).toEqual([]);
	});

	it('skips lines that do not match the expected shape', () => {
		const out = `${HEADER}    1. 0:01.000  GET      200      localhost:3000                                      45ms      500
garbage line
    2. 0:02.000  GET      200                                                            12ms      500
`;

		const rows = parseRequestsOutput(out);
		expect(rows).toHaveLength(1);
		expect(rows[0].ordinal).toBe(1);
	});
});

describe('buildTraceRequests', () => {
	const row = { ordinal: 1, method: 'GET', status: 404, name: 'users?page=2', duration: '88ms' };
	const resource = {
		monotonicTime: 1000,
		url: 'http://localhost:3000/api/users?page=2',
		method: 'GET',
		status: 404,
		mimeType: 'application/json'
	};

	it('enriches a row with the matching entry’s URL and media type', () => {
		expect(buildTraceRequests([row], [resource])).toEqual([
			{
				ordinal: 1,
				method: 'GET',
				status: 404,
				path: 'http://localhost:3000/api/users?page=2',
				mimeType: 'application/json',
				duration: '88ms'
			}
		]);
	});

	it('treats a request without a response as failed on both sides', () => {
		const rows = [{ ...row, status: null }];
		const resources = [{ ...resource, status: 0 }];
		expect(buildTraceRequests(rows, resources)[0]).toMatchObject({
			path: 'http://localhost:3000/api/users?page=2',
			mimeType: 'application/json'
		});
	});

	it('falls back to the CLI’s name when the entry is not the same request', () => {
		const requests = buildTraceRequests([row], [{ ...resource, method: 'POST' }]);
		expect(requests[0]).toMatchObject({ path: 'users?page=2', mimeType: null });
	});

	it('falls back to the CLI’s name when there is no entry at all', () => {
		expect(buildTraceRequests([row], [])[0]).toMatchObject({
			path: 'users?page=2',
			mimeType: null
		});
	});
});

describe('readTraceResources', () => {
	it('returns an empty list for a directory that is not there', async () => {
		expect(await readTraceResources('/nonexistent/trace/dir')).toEqual([]);
	});
});

describe('parseNetworkEntries', () => {
	it('reads the media type without its Content-Type parameters', () => {
		const text = [
			resourceSnapshot({
				monotonicTime: 1000,
				url: 'http://localhost:3000/',
				method: 'GET',
				status: 200,
				mimeType: 'text/html; charset=utf-8',
				duration: 45
			}),
			resourceSnapshot({
				monotonicTime: 1001,
				url: 'http://localhost:3000/a.css',
				method: 'GET',
				status: 200,
				mimeType: 'text/css',
				duration: 9
			}),
			// Not a request, and not even JSON: both are skipped.
			'{"type":"console","text":"Hello world"}',
			'nonsense'
		].join('\n');

		expect(parseNetworkEntries(text)).toEqual([
			{
				monotonicTime: 1000,
				url: 'http://localhost:3000/',
				method: 'GET',
				status: 200,
				mimeType: 'text/html'
			},
			{
				monotonicTime: 1001,
				url: 'http://localhost:3000/a.css',
				method: 'GET',
				status: 200,
				mimeType: 'text/css'
			}
		]);
	});

	it('has no media type when the response recorded none', () => {
		const text = JSON.stringify({
			type: 'resource-snapshot',
			snapshot: {
				_monotonicTime: 1000,
				request: { method: 'GET', url: 'http://localhost:3000/' },
				response: { status: 204 }
			}
		});

		expect(parseNetworkEntries(text)[0]).toMatchObject({ mimeType: null, status: 204 });
	});
});

describe('parseTrace (integration)', () => {
	let server: Server | null = null;
	let tmpDir: string | null = null;

	afterEach(async () => {
		for (const close of [server]) {
			if (close) await new Promise<void>((resolve) => close.close(() => resolve()));
		}
		server = null;
		if (tmpDir) {
			await rm(tmpDir, { recursive: true, force: true });
			tmpDir = null;
		}
	});

	async function serveZip() {
		const buf = makeTraceZip();
		server = createServer((req, res) => {
			res.writeHead(200, {
				'Content-Type': 'application/zip',
				'Content-Length': buf.length
			});
			res.end(buf);
		});
		await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
		const address = server.address() as AddressInfo;
		return `http://127.0.0.1:${address.port}`;
	}

	it('parses a trace zip served over HTTP', async () => {
		const origin = await serveZip();
		const viewerUrl = `${origin}/viewer?trace=${encodeURIComponent('/trace.zip')}`;

		const parsed = await parseTrace(viewerUrl);

		expect(parsed.console.length).toBeGreaterThanOrEqual(3);
		expect(parsed.console[0]).toMatchObject({
			source: 'browser',
			level: 'log',
			text: 'Hello world'
		});
		expect(parsed.console.some((e) => e.text === 'Something failed')).toBe(true);
		expect(parsed.console.some((e) => e.source === 'stderr' && e.text === 'warning happened')).toBe(
			true
		);

		expect(parsed.attachments).toHaveLength(3);
		expect(parsed.attachments[0]).toMatchObject({
			index: 1,
			name: 'hello.txt',
			contentType: 'text/plain',
			size: ATTACHMENT_CONTENT.length
		});
		// The image's size comes from its resource file in the zip …
		expect(parsed.attachments[1]).toMatchObject({
			index: 2,
			name: 'screenshot.png',
			contentType: 'image/png',
			size: ATTACHMENT_IMAGE.length
		});
		// … and the inline one's from its base64 content.
		expect(parsed.attachments[2]).toMatchObject({
			index: 3,
			name: 'inline.json',
			contentType: 'application/json',
			size: ATTACHMENT_INLINE.length
		});

		// Numbered by monotonic time, across both trace files, and enriched
		// with the full URL and media type the CLI's own output leaves out.
		expect(parsed.requests).toEqual([
			{
				ordinal: 1,
				method: 'GET',
				status: 200,
				path: 'http://localhost:3000/',
				mimeType: 'text/html',
				duration: '45ms'
			},
			{
				ordinal: 2,
				method: 'GET',
				status: 200,
				path: 'http://localhost:3000/assets/app.js',
				mimeType: 'text/javascript',
				duration: '12ms'
			},
			{
				ordinal: 3,
				method: 'GET',
				status: 404,
				path: 'http://localhost:3000/api/users?page=2',
				mimeType: 'application/json',
				duration: '88ms'
			},
			{
				ordinal: 4,
				method: 'POST',
				status: null,
				path: 'http://localhost:3000/api/upload',
				mimeType: 'text/plain',
				duration: '250ms'
			}
		]);
	});

	it('extracts a single attachment', async () => {
		const origin = await serveZip();
		const viewerUrl = `${origin}/viewer?trace=${encodeURIComponent('/trace.zip')}`;

		const attachment = await extractAttachment(viewerUrl, 1);
		expect(attachment.name).toBe('hello.txt');
		expect(attachment.contentType).toBe('text/plain');
		expect(attachment.data.toString('utf8')).toBe(ATTACHMENT_CONTENT);

		// File-backed and inline (base64) attachments both extract.
		const image = await extractAttachment(viewerUrl, 2);
		expect(image.name).toBe('screenshot.png');
		expect(image.data.equals(ATTACHMENT_IMAGE)).toBe(true);

		const inline = await extractAttachment(viewerUrl, 3);
		expect(inline.name).toBe('inline.json');
		expect(inline.data.toString('utf8')).toBe(ATTACHMENT_INLINE.toString('utf8'));
	});

	it('rejects with a useful error when the zip is unreachable', async () => {
		// Closed port on localhost: connection refused.
		await expect(parseTrace('http://127.0.0.1:1/viewer?trace=%2Ftrace.zip')).rejects.toThrow();
	});

	it('streams the CLI output to the server logs', async () => {
		const origin = await serveZip();
		const viewerUrl = `${origin}/viewer?trace=${encodeURIComponent('/trace.zip')}`;

		const logged: string[] = [];
		const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
			logged.push(args.map((a) => String(a)).join(' '));
		});
		const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
			logged.push(args.map((a) => String(a)).join(' '));
		});

		try {
			await parseTrace(viewerUrl);
		} finally {
			logSpy.mockRestore();
			errorSpy.mockRestore();
		}

		const traceCliLogs = logged.filter((l) => l.startsWith('[trace-cli]'));
		// Every CLI invocation is announced, its output is streamed line by
		// line while it runs, and its exit is reported — so a parse that gets
		// killed mid-way still leaves a trail in the logs.
		expect(traceCliLogs.some((l) => l.includes('running: trace open'))).toBe(true);
		expect(traceCliLogs.some((l) => l.includes('running: trace console'))).toBe(true);
		expect(traceCliLogs.some((l) => l.includes('running: trace attachments'))).toBe(true);
		expect(traceCliLogs.some((l) => l.includes('running: trace requests'))).toBe(true);
		expect(traceCliLogs.some((l) => l.includes('stdout:') && l.includes('Hello world'))).toBe(true);
		expect(traceCliLogs.filter((l) => l.includes('exited with code 0'))).toHaveLength(4);
	});

	it('reports a failing CLI run with a description of the failure', async () => {
		// A zip whose trace file is not a valid trace makes the CLI fail.
		const buf = zip([{ name: 'trace.trace', data: Buffer.from('not a valid trace', 'utf8') }]);
		server = createServer((req, res) => {
			res.writeHead(200, {
				'Content-Type': 'application/zip',
				'Content-Length': buf.length
			});
			res.end(buf);
		});
		await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
		const address = server.address() as AddressInfo;
		const viewerUrl = `http://127.0.0.1:${address.port}/viewer?trace=${encodeURIComponent('/trace.zip')}`;

		await expect(parseTrace(viewerUrl)).rejects.toThrow(/Playwright trace CLI failed/);
	});
});

import { parse as parseDevalue } from 'devalue';
import { raw as runJq } from 'jq-wasm/inline';
import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { bundledLanguages, type BundledLanguage } from 'shiki/langs';
import { bundledThemes, type BundledTheme } from 'shiki/themes';

import {
	HIGHLIGHTABLE_LANGUAGES,
	MAX_INLINE_TEXT_BYTES,
	contentTypeKind,
	languageForAttachment
} from '#lib/attachment-preview.ts';

/**
 * Builds the inline previews the trace panel shows for trace attachments:
 * text and code (syntax-highlighted with shiki), images (raw bytes — the route
 * serves those directly), and JSON — including `application/x-devalue`, whose
 * content is devalue's JSON-encoded form and is turned back into regular JSON
 * before being shown or filtered.
 *
 * JSON and devalue attachments can be filtered with a jq expression however
 * large they are: the expression runs against the attachment's content and
 * only the (capped) result of the filter is sent to the browser, so the whole
 * file never travels to it.
 */

const LIGHT_THEME: BundledTheme = 'github-light-default';
const DARK_THEME: BundledTheme = 'github-dark-default';

/** The JSON envelope the preview route sends for everything but images. */
export type AttachmentPreview =
	| { kind: 'text'; text: string }
	| { kind: 'code'; language: string; html: string }
	| { kind: 'json'; html: string; jq: string | null; truncated: boolean; jqError?: string }
	| { kind: 'too-large'; size: number }
	| { kind: 'unsupported'; contentType: string };

export interface AttachmentPreviewInput {
	name: string;
	contentType: string;
	data: Buffer;
}

export async function buildAttachmentPreview(
	input: AttachmentPreviewInput,
	jqExpression: string | null = null
): Promise<AttachmentPreview> {
	const kind = contentTypeKind(input.contentType);
	const size = input.data.length;

	if (kind === 'binary') return { kind: 'unsupported', contentType: input.contentType };

	const text = input.data.toString('utf8');
	// A media type says text, but NUL bytes mean it is really binary.
	if (text.includes('\0')) return { kind: 'unsupported', contentType: input.contentType };

	if (kind === 'image') {
		// The route serves images that fit as raw bytes; getting here means the
		// image was too large to inline.
		return { kind: 'too-large', size };
	}

	if (kind === 'json' || kind === 'devalue') {
		return buildJsonPreview(input, text, kind, size, jqExpression);
	}

	return buildTextPreview(input, text);
}

async function buildJsonPreview(
	input: AttachmentPreviewInput,
	text: string,
	kind: 'json' | 'devalue',
	size: number,
	jqExpression: string | null
): Promise<AttachmentPreview> {
	if (kind === 'devalue') {
		let value: unknown;
		try {
			value = parseDevalue(text);
		} catch {
			// Not devalue after all — show the content as plain text instead.
			return buildTextPreview(input, text);
		}
		if (jqExpression) {
			// jq sees the value as regular JSON, whatever size it is.
			const filtered = await filterJson(printJson(value).text, jqExpression);
			return jsonPreview(filtered, jqExpression);
		}
		// Too large to show whole: the beginning of the pretty-printed value,
		// with jq available to filter the rest.
		const printed = printJson(
			value,
			size > MAX_INLINE_TEXT_BYTES ? MAX_INLINE_TEXT_BYTES : Infinity
		);
		return {
			kind: 'json',
			html: await highlightJson(printed.text),
			jq: null,
			truncated: printed.truncated
		};
	}

	if (jqExpression) {
		// jq parses the raw text itself, so the document is never materialized
		// as a JavaScript value here.
		const filtered = await filterJson(text, jqExpression);
		return jsonPreview(filtered, jqExpression);
	}

	if (size > MAX_INLINE_TEXT_BYTES) {
		// Too large to show whole: its beginning, with jq available to filter.
		const head = capText(text);
		return { kind: 'json', html: await highlightJson(head.text), jq: null, truncated: true };
	}

	try {
		const printed = printJson(JSON.parse(text));
		return {
			kind: 'json',
			html: await highlightJson(printed.text),
			jq: null,
			truncated: printed.truncated
		};
	} catch {
		// Not valid JSON after all — show the content as plain text instead.
		return buildTextPreview(input, text);
	}
}

async function buildTextPreview(
	input: AttachmentPreviewInput,
	text: string
): Promise<AttachmentPreview> {
	if (input.data.length > MAX_INLINE_TEXT_BYTES) {
		return { kind: 'too-large', size: input.data.length };
	}
	const language = languageForAttachment(input.name, input.contentType);
	if (language) {
		const html = await highlightCode(text, language);
		if (html !== null) return { kind: 'code', language, html };
	}
	return { kind: 'text', text };
}

async function jsonPreview(
	filtered: { output: string } | { error: string },
	jqExpression: string
): Promise<AttachmentPreview> {
	if ('error' in filtered) {
		return { kind: 'json', html: '', jq: jqExpression, truncated: false, jqError: filtered.error };
	}
	// A filter that matches nothing produces no output; there is nothing to
	// highlight, and the panel says so instead of showing an empty block.
	if (filtered.output.trim() === '') {
		return { kind: 'json', html: '', jq: jqExpression, truncated: false };
	}
	const capped = capText(filtered.output);
	return {
		kind: 'json',
		html: await highlightJson(capped.text),
		jq: jqExpression,
		truncated: capped.truncated
	};
}

// --- jq ----------------------------------------------------------------------

/** Runs a jq expression over JSON text and returns jq's output, or its error. */
async function filterJson(
	jsonText: string,
	expression: string
): Promise<{ output: string } | { error: string }> {
	const result = await runJq(jsonText, expression);
	if (result.exitCode !== 0) {
		const message =
			result.stderr.split('\n')[0]?.trim() || `jq exited with code ${result.exitCode}`;
		return { error: capText(message, 500).text };
	}
	return { output: result.stdout };
}

// --- pretty printing ----------------------------------------------------------

interface PrintedJson {
	text: string;
	truncated: boolean;
}

const CIRCULAR = '[Circular]';

/**
 * Pretty-prints a value like `JSON.stringify(value, null, 2)`, except that it
 * stops at `maxChars` and reports that it truncated, so previews of huge
 * values stay small.
 *
 * It also normalizes the values devalue can produce that JSON cannot hold —
 * `Map`, `Set`, `Date`, `RegExp`, `BigInt`, `undefined`, typed arrays — into
 * JSON shapes, and replaces a value that references one of its ancestors with
 * `"[Circular]"` instead of looping forever.
 */
function printJson(value: unknown, maxChars: number = Number.POSITIVE_INFINITY): PrintedJson {
	const chunks: string[] = [];
	let length = 0;
	let truncated = false;
	const ancestors = new Set<object>();

	function emit(text: string): boolean {
		if (length + text.length > maxChars) {
			truncated = true;
			return false;
		}
		chunks.push(text);
		length += text.length;
		return true;
	}

	function printArray(items: readonly unknown[], depth: number): void {
		if (items.length === 0) {
			emit('[]');
			return;
		}
		const pad = '  '.repeat(depth + 1);
		const closingPad = '  '.repeat(depth);
		if (!emit('[\n')) return;
		for (let i = 0; i < items.length; i++) {
			if (i > 0 && !emit(',\n')) return;
			if (!emit(pad)) return;
			print(items[i], depth + 1);
			if (truncated) return;
		}
		emit(`${closingPad}]`);
	}

	function printObject(entries: [string, unknown][], depth: number): void {
		if (entries.length === 0) {
			emit('{}');
			return;
		}
		const pad = '  '.repeat(depth + 1);
		const closingPad = '  '.repeat(depth);
		if (!emit('{\n')) return;
		for (let i = 0; i < entries.length; i++) {
			if (i > 0 && !emit(',\n')) return;
			if (!emit(pad)) return;
			if (!emit(`${JSON.stringify(entries[i][0])}: `)) return;
			print(entries[i][1], depth + 1);
			if (truncated) return;
		}
		emit(`${closingPad}}`);
	}

	function print(value: unknown, depth: number): void {
		if (value === null || typeof value === 'boolean') {
			emit(String(value));
			return;
		}
		if (typeof value === 'number') {
			// NaN and infinities have no JSON form; JSON.stringify nulls them.
			emit(Number.isFinite(value) ? String(value) : 'null');
			return;
		}
		if (typeof value === 'bigint') {
			emit(value.toString());
			return;
		}
		if (typeof value === 'string') {
			emit(JSON.stringify(value));
			return;
		}
		if (value === undefined || typeof value === 'undefined') {
			emit('null');
			return;
		}
		if (typeof value !== 'object') {
			// Symbols and functions cannot appear in devalue output; be safe.
			emit(JSON.stringify(String(value)));
			return;
		}

		if (ancestors.has(value)) {
			emit(JSON.stringify(CIRCULAR));
			return;
		}

		if (value instanceof Date) {
			let iso: string;
			try {
				iso = value.toISOString();
			} catch {
				iso = 'Invalid Date';
			}
			emit(JSON.stringify(iso));
			return;
		}
		if (value instanceof RegExp) {
			emit(JSON.stringify(String(value)));
			return;
		}
		if (value instanceof Map) {
			ancestors.add(value);
			printObject(
				[...value].map(([key, item]) => [jsonKey(key), item] as [string, unknown]),
				depth
			);
			ancestors.delete(value);
			return;
		}
		if (value instanceof Set) {
			ancestors.add(value);
			printArray([...value], depth);
			ancestors.delete(value);
			return;
		}
		if (Array.isArray(value)) {
			ancestors.add(value);
			printArray(value, depth);
			ancestors.delete(value);
			return;
		}
		if (value instanceof DataView) {
			emit(JSON.stringify('<DataView>'));
			return;
		}
		if (ArrayBuffer.isView(value)) {
			ancestors.add(value);
			// Every typed array is iterable (DataView, handled above, is not).
			printArray([...(value as unknown as Iterable<number>)], depth);
			ancestors.delete(value);
			return;
		}
		if (value instanceof ArrayBuffer) {
			ancestors.add(value);
			printArray([...new Uint8Array(value)], depth);
			ancestors.delete(value);
			return;
		}

		// Plain object: undefined properties are dropped, like JSON.stringify.
		ancestors.add(value);
		printObject(
			Object.entries(value).filter(([, item]) => item !== undefined) as [string, unknown][],
			depth
		);
		ancestors.delete(value);
	}

	print(value, 0);
	return { text: chunks.join(''), truncated };
}

/** A Map key rendered as a JSON object key. */
function jsonKey(key: unknown): string {
	if (typeof key === 'string') return key;
	if (key instanceof Date) {
		try {
			return key.toISOString();
		} catch {
			return String(key);
		}
	}
	return String(key);
}

// --- highlighting --------------------------------------------------------------

let highlighterPromise: Promise<HighlighterCore> | null = null;

function getHighlighter(): Promise<HighlighterCore> {
	highlighterPromise ??= createHighlighterCore({
		langs: HIGHLIGHTABLE_LANGUAGES.map((id) => bundledLanguages[id as BundledLanguage]),
		themes: [bundledThemes[LIGHT_THEME], bundledThemes[DARK_THEME]],
		engine: createJavaScriptRegexEngine()
	});
	return highlighterPromise;
}

/**
 * Highlights `code` as HTML with shiki's inline styles. The light colors are
 * emitted inline and the dark ones as `--shiki-*` custom properties; the
 * preview component switches between them with `prefers-color-scheme`.
 *
 * Returns null when the language is unknown or the grammar fails — a plain
 * preview beats no preview.
 */
async function highlightCode(code: string, language: string): Promise<string | null> {
	try {
		const highlighter = await getHighlighter();
		return highlighter.codeToHtml(code, {
			lang: language,
			themes: { light: LIGHT_THEME, dark: DARK_THEME }
		});
	} catch {
		return null;
	}
}

/** JSON is always highlighted, but a grammar failure must not lose the preview. */
async function highlightJson(code: string): Promise<string> {
	const html = await highlightCode(code, 'json');
	if (html !== null) return html;
	const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	return `<pre class="plain"><code>${escaped}</code></pre>`;
}

// --- misc -----------------------------------------------------------------------

function capText(
	text: string,
	maxChars: number = MAX_INLINE_TEXT_BYTES
): { text: string; truncated: boolean } {
	if (text.length <= maxChars) return { text, truncated: false };
	return { text: text.slice(0, maxChars), truncated: true };
}

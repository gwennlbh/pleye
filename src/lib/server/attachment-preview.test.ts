import { describe, expect, it } from 'vitest';

import { MAX_INLINE_TEXT_BYTES } from '../attachment-preview.js';
import { buildAttachmentPreview } from './attachment-preview';

/** Strips shiki's markup so the highlighted text can be asserted on. */
function text(html: string): string {
	return html.replace(/<[^>]+>/g, '');
}

function json(text: string) {
	return Buffer.from(text, 'utf8');
}

describe('buildAttachmentPreview — JSON', () => {
	it('pretty-prints a small JSON attachment', async () => {
		const preview = await buildAttachmentPreview({
			name: 'data.json',
			contentType: 'application/json',
			data: json('{"a":1,"b":[true,null]}')
		});
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(preview.truncated).toBe(false);
		expect(preview.jq).toBe(null);
		const printed = text(preview.html);
		expect(printed).toContain('"a": 1');
		expect(printed).toContain('"b": [');
		expect(printed).toContain('true');
		expect(printed).toContain('null');
	});

	it('highlights JSON as code', async () => {
		const preview = await buildAttachmentPreview({
			name: 'data.json',
			contentType: 'application/json',
			data: json('{"a":1}')
		});
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		// shiki emits inline styles and dark-scheme custom properties.
		expect(preview.html).toContain('style="color:');
		expect(preview.html).toContain('--shiki-dark');
	});

	it('filters JSON with a jq expression', async () => {
		const preview = await buildAttachmentPreview(
			{
				name: 'data.json',
				contentType: 'application/json',
				data: json('{"items":[{"name":"a"},{"name":"b"}]}')
			},
			'.items[].name'
		);
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(preview.jq).toBe('.items[].name');
		expect(text(preview.html)).toContain('"a"');
		expect(text(preview.html)).toContain('"b"');
	});

	it('reports a jq error instead of output', async () => {
		const preview = await buildAttachmentPreview(
			{ name: 'data.json', contentType: 'application/json', data: json('{"a":1}') },
			'.a['
		);
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(preview.jqError).toContain('jq: error');
		expect(preview.html).toBe('');
	});

	it('reports an empty result without an error', async () => {
		// `?` on a missing field makes the filter produce no output at all.
		const preview = await buildAttachmentPreview(
			{ name: 'data.json', contentType: 'application/json', data: json('{"a":1}') },
			'.missing[]?'
		);
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(preview.jqError).toBeUndefined();
		expect(preview.html).toBe('');
	});

	it('falls back to text when the content is not valid JSON', async () => {
		const preview = await buildAttachmentPreview({
			name: 'data.json',
			contentType: 'application/json',
			data: json('{oops')
		});
		// Not JSON, but still shown — highlighted as the file name suggests.
		expect(preview.kind).toBe('code');
		if (preview.kind !== 'code') return;
		expect(preview.language).toBe('json');
		expect(text(preview.html)).toContain('{oops');
	});

	it('shows the beginning of a JSON attachment that is too large', async () => {
		const big = JSON.stringify({ items: Array.from({ length: 30_000 }, (_, i) => ({ i })) });
		expect(big.length).toBeGreaterThan(MAX_INLINE_TEXT_BYTES);

		const preview = await buildAttachmentPreview({
			name: 'big.json',
			contentType: 'application/json',
			data: json(big)
		});
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(preview.truncated).toBe(true);
		expect(text(preview.html).length).toBeLessThanOrEqual(MAX_INLINE_TEXT_BYTES);
	});

	it('filters a JSON attachment that is too large, without sending it whole', async () => {
		const big = JSON.stringify({ items: Array.from({ length: 30_000 }, (_, i) => ({ i })) });

		const preview = await buildAttachmentPreview(
			{ name: 'big.json', contentType: 'application/json', data: json(big) },
			'.items[-1].i'
		);
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(preview.truncated).toBe(false);
		expect(text(preview.html)).toContain('29999');
	});
});

describe('buildAttachmentPreview — devalue', () => {
	it('turns devalue back into regular JSON', async () => {
		// The attachment's content is what `devalue.stringify` produced.
		const { stringify } = await import('devalue');
		const serialized = stringify({
			name: 'test',
			when: new Date('2026-01-02T03:04:05Z'),
			tags: new Set(['a', 'b']),
			meta: new Map([['k', 1]]),
			big: 10n,
			nothing: undefined
		});

		const preview = await buildAttachmentPreview({
			name: 'state.devalue',
			contentType: 'application/x-devalue',
			data: json(serialized)
		});
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;

		const printed = text(preview.html);
		expect(printed).toContain('"name": "test"');
		expect(printed).toContain('"when": "2026-01-02T03:04:05.000Z"');
		expect(printed).toContain('"tags": [');
		expect(printed).toContain('"a"');
		expect(printed).toContain('"meta": {');
		expect(printed).toContain('"k": 1');
		// BigInt becomes a plain JSON number, undefined is dropped.
		expect(printed).toContain('"big": 10');
		expect(printed).not.toContain('nothing');
	});

	it('marks circular values instead of looping', async () => {
		const { stringify } = await import('devalue');
		const value: Record<string, unknown> = { name: 'root' };
		value['self'] = value;
		const serialized = stringify(value);

		const preview = await buildAttachmentPreview({
			name: 'state.devalue',
			contentType: 'application/x-devalue',
			data: json(serialized)
		});
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(text(preview.html)).toContain('"[Circular]"');
	});

	it('filters devalue content with a jq expression', async () => {
		const { stringify } = await import('devalue');
		const serialized = stringify({ items: [{ name: 'a' }, { name: 'b' }] });

		const preview = await buildAttachmentPreview(
			{ name: 'state.devalue', contentType: 'application/x-devalue', data: json(serialized) },
			'.items[1].name'
		);
		expect(preview.kind).toBe('json');
		if (preview.kind !== 'json') return;
		expect(preview.jq).toBe('.items[1].name');
		expect(text(preview.html)).toContain('"b"');
		expect(text(preview.html)).not.toContain('"a"');
	});

	it('falls back to text when the content is not devalue', async () => {
		const preview = await buildAttachmentPreview({
			name: 'state.devalue',
			contentType: 'application/x-devalue',
			data: json('this is not devalue')
		});
		expect(preview.kind).toBe('text');
	});
});

describe('buildAttachmentPreview — text and code', () => {
	it('shows plain text without highlighting', async () => {
		const preview = await buildAttachmentPreview({
			name: 'notes.txt',
			contentType: 'text/plain',
			data: json('just some notes')
		});
		expect(preview).toEqual({ kind: 'text', text: 'just some notes' });
	});

	it('syntax-highlights code, judged by the file extension', async () => {
		const preview = await buildAttachmentPreview({
			name: 'script.ts',
			contentType: 'text/plain',
			data: json('const x: number = 1;')
		});
		expect(preview.kind).toBe('code');
		if (preview.kind !== 'code') return;
		expect(preview.language).toBe('typescript');
		expect(preview.html).toContain('style="color:');
	});

	it('syntax-highlights code, judged by the media type', async () => {
		const preview = await buildAttachmentPreview({
			name: 'script',
			contentType: 'text/x-python',
			data: json('print("hello")')
		});
		expect(preview.kind).toBe('code');
		if (preview.kind !== 'code') return;
		expect(preview.language).toBe('python');
	});

	it('does not highlight text in a language it does not bundle', async () => {
		const preview = await buildAttachmentPreview({
			name: 'notes.abc999',
			contentType: 'text/plain',
			data: json('some content')
		});
		expect(preview).toEqual({ kind: 'text', text: 'some content' });
	});

	it('refuses to preview text that is too large', async () => {
		const preview = await buildAttachmentPreview({
			name: 'big.txt',
			contentType: 'text/plain',
			data: json('x'.repeat(MAX_INLINE_TEXT_BYTES + 1))
		});
		expect(preview.kind).toBe('too-large');
		if (preview.kind !== 'too-large') return;
		expect(preview.size).toBe(MAX_INLINE_TEXT_BYTES + 1);
	});

	it('refuses to preview content that is not text', async () => {
		const preview = await buildAttachmentPreview({
			name: 'archive.zip',
			contentType: 'application/zip',
			data: json('PK…')
		});
		expect(preview.kind).toBe('unsupported');
	});

	it('refuses to preview text media types that carry NUL bytes', async () => {
		const preview = await buildAttachmentPreview({
			name: 'weird.txt',
			contentType: 'text/plain',
			data: Buffer.from([0x68, 0x69, 0x00, 0x61])
		});
		expect(preview.kind).toBe('unsupported');
	});

	it('reports images as too large — the route serves them as bytes', async () => {
		const preview = await buildAttachmentPreview({
			name: 'shot.png',
			contentType: 'image/png',
			data: json('not really a png')
		});
		expect(preview.kind).toBe('too-large');
	});
});

import { describe, expect, it } from 'vitest';

import {
	HIGHLIGHTABLE_LANGUAGES,
	MAX_INLINE_IMAGE_BYTES,
	MAX_INLINE_TEXT_BYTES,
	contentTypeKind,
	formatFileSize,
	languageForAttachment,
	previewModeFor
} from './attachment-preview.js';

describe('contentTypeKind', () => {
	it('classifies images', () => {
		expect(contentTypeKind('image/png')).toBe('image');
		expect(contentTypeKind('image/svg+xml')).toBe('image');
	});

	it('classifies JSON, including structured-syntax suffixes', () => {
		expect(contentTypeKind('application/json')).toBe('json');
		expect(contentTypeKind('text/json')).toBe('json');
		expect(contentTypeKind('application/vnd.api+json')).toBe('json');
		expect(contentTypeKind('application/problem+json; charset=utf-8')).toBe('json');
	});

	it('classifies devalue', () => {
		expect(contentTypeKind('application/x-devalue')).toBe('devalue');
	});

	it('classifies text, including the application types that carry it', () => {
		expect(contentTypeKind('text/plain')).toBe('text');
		expect(contentTypeKind('text/plain; charset=utf-8')).toBe('text');
		expect(contentTypeKind('text/javascript')).toBe('text');
		expect(contentTypeKind('application/javascript')).toBe('text');
		expect(contentTypeKind('application/xml')).toBe('text');
		expect(contentTypeKind('application/sql')).toBe('text');
	});

	it('classifies everything else as binary', () => {
		expect(contentTypeKind('application/zip')).toBe('binary');
		expect(contentTypeKind('application/octet-stream')).toBe('binary');
		expect(contentTypeKind('')).toBe('binary');
	});
});

describe('previewModeFor', () => {
	it('offers images up to the inline limit', () => {
		expect(previewModeFor('image/png', 1024)).toBe('image');
		expect(previewModeFor('image/png', MAX_INLINE_IMAGE_BYTES)).toBe('image');
		expect(previewModeFor('image/png', MAX_INLINE_IMAGE_BYTES + 1)).toBe('none');
		// Unknown size: offer the preview, let the server enforce the limit.
		expect(previewModeFor('image/png', null)).toBe('image');
	});

	it('offers text up to the inline limit', () => {
		expect(previewModeFor('text/plain', 1024)).toBe('inline');
		expect(previewModeFor('text/plain', MAX_INLINE_TEXT_BYTES)).toBe('inline');
		expect(previewModeFor('text/plain', MAX_INLINE_TEXT_BYTES + 1)).toBe('none');
		expect(previewModeFor('text/plain', null)).toBe('inline');
	});

	it('offers JSON and devalue a jq-filtered preview at any size', () => {
		expect(previewModeFor('application/json', 1)).toBe('json');
		expect(previewModeFor('application/json', 500 * 1024 * 1024)).toBe('json');
		expect(previewModeFor('application/x-devalue', 500 * 1024 * 1024)).toBe('json');
	});

	it('offers nothing for binary content', () => {
		expect(previewModeFor('application/zip', 10)).toBe('none');
		expect(previewModeFor('application/zip', null)).toBe('none');
	});
});

describe('formatFileSize', () => {
	it('formats bytes', () => {
		expect(formatFileSize(0)).toBe('0 B');
		expect(formatFileSize(27)).toBe('27 B');
		expect(formatFileSize(1023)).toBe('1023 B');
	});

	it('formats kilobytes and above, with a decimal below ten', () => {
		expect(formatFileSize(1024)).toBe('1 KB');
		expect(formatFileSize(1536)).toBe('1.5 KB');
		expect(formatFileSize(10 * 1024)).toBe('10 KB');
		expect(formatFileSize(15360)).toBe('15 KB');
		expect(formatFileSize(1024 * 1024)).toBe('1 MB');
		expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1.5 MB');
		expect(formatFileSize(1024 * 1024 * 1024)).toBe('1 GB');
	});

	it('handles nonsense sizes', () => {
		expect(formatFileSize(-1)).toBe('?');
		expect(formatFileSize(Number.NaN)).toBe('?');
	});
});

describe('languageForAttachment', () => {
	it('judges by the file extension first', () => {
		expect(languageForAttachment('script.ts', 'text/plain')).toBe('typescript');
		expect(languageForAttachment('script.TS', 'text/plain')).toBe('typescript');
		expect(languageForAttachment('app.py', 'application/octet-stream')).toBe('python');
		expect(languageForAttachment('data.json', 'text/plain')).toBe('json');
		expect(languageForAttachment('page.vue', 'text/plain')).toBe('vue');
	});

	it('falls back to the media type', () => {
		expect(languageForAttachment('script', 'text/x-python')).toBe('python');
		expect(languageForAttachment('styles', 'text/css')).toBe('css');
		expect(languageForAttachment('page', 'text/html')).toBe('html');
	});

	it('knows extension-less file names', () => {
		expect(languageForAttachment('Dockerfile', 'text/plain')).toBe('dockerfile');
		expect(languageForAttachment('Makefile', 'text/plain')).toBe('makefile');
		expect(languageForAttachment('docs/Dockerfile', 'text/plain')).toBe('dockerfile');
	});

	it('returns null for non-code', () => {
		expect(languageForAttachment('notes.txt', 'text/plain')).toBe(null);
		expect(languageForAttachment('shot.png', 'image/png')).toBe(null);
		expect(languageForAttachment('notes.abc999', 'text/plain')).toBe(null);
	});

	it('only offers languages the server highlighter bundles', () => {
		const bundled = new Set(HIGHLIGHTABLE_LANGUAGES);
		for (const name of ['a.ts', 'a.py', 'a.go', 'a.rs', 'a.yml', 'a.sql', 'a.html', 'a.css']) {
			const language = languageForAttachment(name, 'text/plain');
			expect(language).not.toBe(null);
			expect(bundled.has(language!)).toBe(true);
		}
	});
});

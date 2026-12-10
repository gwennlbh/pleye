/**
 * Helpers shared by the server (which builds attachment previews) and the
 * trace panel (which decides which previews to offer): what kind of content an
 * attachment carries, how big a preview may get, and how to name it.
 */

/**
 * Text and code attachments bigger than this are not inlined as a preview.
 * JSON and devalue attachments get a jq-filtered preview at any size instead.
 */
export const MAX_INLINE_TEXT_BYTES = 256 * 1024;

/** Image attachments bigger than this are not inlined as a preview. */
export const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

/** What an attachment's media type says it carries, for preview purposes. */
export type AttachmentContentKind = 'image' | 'json' | 'devalue' | 'text' | 'binary';

/** Media types that carry text but don't start with `text/`. */
const TEXT_APPLICATION_TYPES = new Set([
	'application/javascript',
	'application/x-javascript',
	'application/typescript',
	'application/xml',
	'application/xhtml+xml',
	'application/sql',
	'application/x-sh',
	'application/x-yaml'
]);

/** Strips the parameters off a media type and lower-cases it. */
function bareType(contentType: string): string {
	return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

/** Classifies an attachment's media type into what the preview can do with it. */
export function contentTypeKind(contentType: string): AttachmentContentKind {
	const type = bareType(contentType);
	if (!type) return 'binary';
	if (type.startsWith('image/')) return 'image';
	if (type === 'application/json' || type === 'text/json' || type.endsWith('+json')) return 'json';
	if (type === 'application/x-devalue') return 'devalue';
	if (type.startsWith('text/') || TEXT_APPLICATION_TYPES.has(type)) return 'text';
	return 'binary';
}

/**
 * What the trace panel does with an attachment: show nothing, an inline image,
 * inline text (syntax-highlighted when it is code), or a JSON preview whose
 * content can be filtered with a jq expression.
 *
 * A `null` size means the size is unknown; the preview is offered anyway and
 * the server enforces the limits.
 */
export type PreviewMode = 'none' | 'image' | 'inline' | 'json';

export function previewModeFor(contentType: string, size: number | null): PreviewMode {
	switch (contentTypeKind(contentType)) {
		case 'image':
			return size === null || size <= MAX_INLINE_IMAGE_BYTES ? 'image' : 'none';
		case 'json':
		case 'devalue':
			// JSON and devalue get a jq-filterable preview at any size.
			return 'json';
		case 'text':
			return size === null || size <= MAX_INLINE_TEXT_BYTES ? 'inline' : 'none';
		default:
			return 'none';
	}
}

/** Formats a byte count the way file sizes are read, e.g. `27 B`, `1.5 KB`, `3 MB`. */
export function formatFileSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '?';
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KB', 'MB', 'GB', 'TB'];
	let value = bytes;
	let unit = -1;
	do {
		value /= 1024;
		unit++;
	} while (value >= 1024 && unit < units.length - 1);
	const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
	return `${rounded} ${units[unit]}`;
}

/** File extensions that carry code, mapped to their shiki language id. */
const EXTENSION_LANGUAGES: Record<string, string> = {
	ts: 'typescript',
	tsx: 'tsx',
	mts: 'typescript',
	cts: 'typescript',
	js: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	jsx: 'jsx',
	json: 'json',
	jsonc: 'jsonc',
	json5: 'json5',
	jsonl: 'jsonl',
	py: 'python',
	rb: 'ruby',
	go: 'go',
	rs: 'rust',
	java: 'java',
	kt: 'kotlin',
	kts: 'kotlin',
	c: 'c',
	h: 'c',
	cpp: 'cpp',
	cc: 'cpp',
	cxx: 'cpp',
	hpp: 'cpp',
	cs: 'csharp',
	php: 'php',
	swift: 'swift',
	scala: 'scala',
	sh: 'shellscript',
	bash: 'bash',
	zsh: 'zsh',
	ps1: 'powershell',
	bat: 'batch',
	cmd: 'batch',
	yml: 'yaml',
	yaml: 'yaml',
	toml: 'toml',
	ini: 'ini',
	properties: 'properties',
	html: 'html',
	htm: 'html',
	css: 'css',
	scss: 'scss',
	less: 'less',
	vue: 'vue',
	svelte: 'svelte',
	sql: 'sql',
	xml: 'xml',
	svg: 'xml',
	md: 'markdown',
	markdown: 'markdown',
	graphql: 'graphql',
	gql: 'graphql',
	proto: 'protobuf',
	tf: 'terraform',
	tfvars: 'terraform',
	hcl: 'hcl',
	lua: 'lua',
	r: 'r',
	pl: 'perl',
	pm: 'perl',
	ex: 'elixir',
	exs: 'elixir',
	erl: 'erlang',
	hs: 'haskell',
	ml: 'ocaml',
	zig: 'zig',
	nim: 'nim',
	dart: 'dart',
	clj: 'clojure',
	groovy: 'groovy',
	gradle: 'groovy',
	diff: 'diff',
	patch: 'diff',
	cmake: 'cmake',
	nix: 'nix',
	vim: 'viml'
};

/** Media types that carry code, mapped to their shiki language id. */
const CONTENT_TYPE_LANGUAGES: Record<string, string> = {
	'text/javascript': 'javascript',
	'application/javascript': 'javascript',
	'text/typescript': 'typescript',
	'application/typescript': 'typescript',
	'text/json': 'json',
	'application/json': 'json',
	'text/html': 'html',
	'application/xhtml+xml': 'html',
	'text/css': 'css',
	'text/xml': 'xml',
	'application/xml': 'xml',
	'text/x-python': 'python',
	'text/x-shellscript': 'shellscript',
	'text/yaml': 'yaml',
	'text/markdown': 'markdown',
	'text/x-sql': 'sql',
	'text/ini': 'ini',
	'text/vnd.dart': 'dart'
};

/** Names without an extension that still carry code. */
const FILENAME_LANGUAGES: Record<string, string> = {
	dockerfile: 'dockerfile',
	makefile: 'makefile'
};

/**
 * The shiki language to highlight an attachment with, judged by its file name
 * first and its media type second. `null` when the content is not code, or is
 * code in a language we don't bundle.
 */
export function languageForAttachment(name: string, contentType: string): string | null {
	const fileName = name.split(/[\\/]/).pop() ?? name;
	const lower = fileName.toLowerCase();
	const dot = lower.lastIndexOf('.');
	if (dot !== -1) {
		const language = EXTENSION_LANGUAGES[lower.slice(dot + 1)];
		if (language) return language;
	}
	const byName = FILENAME_LANGUAGES[lower];
	if (byName) return byName;
	return CONTENT_TYPE_LANGUAGES[bareType(contentType)] ?? null;
}

/**
 * Every language {@link languageForAttachment} can return — the server loads
 * exactly these into its highlighter, so the two never drift apart.
 */
export const HIGHLIGHTABLE_LANGUAGES: readonly string[] = Object.freeze([
	...new Set([...Object.values(EXTENSION_LANGUAGES), ...Object.values(CONTENT_TYPE_LANGUAGES)])
]);

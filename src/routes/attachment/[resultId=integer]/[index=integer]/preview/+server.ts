import { error, type RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';

import { MAX_INLINE_IMAGE_BYTES, contentTypeKind } from '#lib/attachment-preview.ts';
import { buildAttachmentPreview } from '#lib/server/attachment-preview.ts';
import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { extractAttachment } from '#lib/server/trace.ts';

/**
 * Inline preview of a trace attachment.
 *
 * Images that fit the inline limit are served as their own bytes, so the
 * panel can embed them with a plain `<img>`. Everything else comes back as a
 * JSON envelope the panel renders: plain text, syntax-highlighted code, or —
 * for `application/json` and `application/x-devalue` — JSON content filtered
 * by the optional `jq` query parameter, however large the attachment is.
 */
export const GET: RequestHandler = async ({ params, url }) => {
	const resultId = Number(params.resultId);
	const index = Number(params.index);
	if (!Number.isInteger(resultId) || !Number.isInteger(index)) {
		error(400, 'Invalid attachment parameters');
	}

	const result = await db.query.results.findFirst({
		where: eq(tables.results.id, resultId)
	});
	if (!result) error(404, 'Result not found');
	if (!result.traceViewerUrl) error(404, 'Result has no trace');

	let attachment;
	try {
		attachment = await extractAttachment(result.traceViewerUrl, index);
	} catch (e) {
		console.error('Failed to extract attachment', e);
		error(404, 'Attachment not found');
	}

	if (
		contentTypeKind(attachment.contentType) === 'image' &&
		attachment.data.length <= MAX_INLINE_IMAGE_BYTES
	) {
		return new Response(new Uint8Array(attachment.data), {
			headers: {
				'content-type': attachment.contentType,
				// Attachments are content the repo's tests produced, and an
				// image can be an SVG carrying scripts. The panel embeds these
				// in <img> tags, where they are inert anyway; sandbox the
				// response so opening the URL directly stays harmless.
				'content-security-policy': 'sandbox',
				'cache-control': 'private, max-age=3600'
			}
		});
	}

	const jq = url.searchParams.get('jq')?.trim();
	const preview = await buildAttachmentPreview(
		{ name: attachment.name, contentType: attachment.contentType, data: attachment.data },
		jq ? jq : null
	);

	return Response.json(preview, {
		headers: { 'cache-control': 'private, max-age=3600' }
	});
};

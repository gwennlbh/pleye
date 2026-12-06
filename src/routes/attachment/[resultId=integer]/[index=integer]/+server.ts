import { error, type RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';

import { db } from '#lib/server/db/index.ts';
import * as tables from '#lib/server/db/schema.ts';
import { extractAttachment } from '#lib/server/trace.ts';

export const GET: RequestHandler = async ({ params }) => {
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

	const filename = attachment.name.replace(/["\r\n]/g, '_');

	return new Response(new Uint8Array(attachment.data), {
		headers: {
			'content-type': attachment.contentType,
			'content-disposition': `inline; filename="${filename}"`,
			'content-length': String(attachment.data.length),
			'cache-control': 'private, max-age=3600'
		}
	});
};

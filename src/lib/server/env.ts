import arkenv from '@arkenv/core';

export const env = arkenv({
	DATABASE_URL: 'string.url',
	MASTER_KEY: 'string > 10'
});

import { describe, expect, it } from 'vitest';
import { missingShardNumbers } from './utils.js';

describe('missingShardNumbers', () => {
	it('returns the shard numbers missing between the lowest and the highest one', () => {
		expect(missingShardNumbers(['1', '2', '4'])).toEqual([3]);
		expect(missingShardNumbers(['1', '4'])).toEqual([2, 3]);
		expect(missingShardNumbers(['2', '3', '5'])).toEqual([4]);
	});

	it('returns an empty array when no shards are missing', () => {
		expect(missingShardNumbers(['1', '2', '3'])).toEqual([]);
		expect(missingShardNumbers(['1'])).toEqual([]);
	});

	it('handles names with padded numbers', () => {
		expect(missingShardNumbers(['01', '02', '04'])).toEqual([3]);
	});

	it('returns null when some names do not parse to integers', () => {
		expect(missingShardNumbers(['1', 'lint'])).toBeNull();
		expect(missingShardNumbers(['1/4', '2/4'])).toBeNull();
		expect(missingShardNumbers(['1.5', '2'])).toBeNull();
		expect(missingShardNumbers(['01', 'latest'])).toBeNull();
	});

	it('returns null for empty input', () => {
		expect(missingShardNumbers([])).toBeNull();
	});
});

import { defineParams } from '@sveltejs/kit/params';

function matchInteger(value: string): boolean {
	return /^-?\d+$/.test(value);
}

export const params = defineParams({
	integer: (param) => (matchInteger(param) ? param : undefined)
});

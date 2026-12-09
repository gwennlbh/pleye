export async function GET() {
	return new Response(process.env.VERSION || '(none)');
}

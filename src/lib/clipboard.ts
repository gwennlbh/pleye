/**
 * Copies text to the clipboard, falling back to a hidden textarea and the
 * legacy `execCommand` API when the async Clipboard API is unavailable (e.g.
 * in insecure contexts). Returns whether the copy succeeded.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		try {
			const textarea = document.createElement('textarea');
			textarea.value = text;
			textarea.style.position = 'fixed';
			textarea.style.opacity = '0';
			document.body.appendChild(textarea);
			textarea.select();
			const ok = document.execCommand('copy');
			document.body.removeChild(textarea);
			return ok;
		} catch {
			return false;
		}
	}
}

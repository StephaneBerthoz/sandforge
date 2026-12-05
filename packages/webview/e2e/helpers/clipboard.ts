import type { Page } from '@playwright/test';

/**
 * The text on the system clipboard, its lines ended as the page wrote them.
 *
 * Windows keeps text on its clipboard with CRLF line endings: read back there,
 * a copy has `\r\n` where the page wrote `\n`, as a copy pasted into an editor
 * or a terminal of that system should. A spec compares the text the page
 * wrote: six copies of several lines failed on the Windows runner alone, on
 * every run, for that `\r` (run 47295911675). Elsewhere the text is returned
 * as it was read, a `\r` the page wrote itself included.
 */
export async function clipboardText(page: Page): Promise<string> {
  const text = await page.evaluate(() => navigator.clipboard.readText());
  return process.platform === 'win32' ? text.replace(/\r\n/g, '\n') : text;
}

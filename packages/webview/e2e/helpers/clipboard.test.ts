import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { clipboardText } from './clipboard';

/**
 * The clipboard as the specs read it. The Windows runner hands a copy of
 * several lines back with `\r\n`; this checks, on any system, what the helper
 * makes of the text each system hands back.
 */

/** A page whose clipboard holds `text`, as the system hands it back. */
const holding = (text: string): Page => ({ evaluate: async () => text }) as unknown as Page;

/** What the helper reads of `text` on `platform`. */
async function readOn(platform: NodeJS.Platform, text: string): Promise<string> {
  const real = process.platform;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return await clipboardText(holding(text));
  } finally {
    Object.defineProperty(process, 'platform', { value: real });
  }
}

test('gives a copy of several lines back with the \\n the page wrote, on Windows as elsewhere', async () => {
  expect(await readOn('win32', 'heading\r\n\r\n- a change\r\n')).toBe('heading\n\n- a change\n');
  expect(await readOn('linux', 'heading\n\n- a change\n')).toBe('heading\n\n- a change\n');
});

test('leaves a \\r the page wrote itself where Windows does not end its lines so', async () => {
  expect(await readOn('linux', 'one\r\ntwo')).toBe('one\r\ntwo');
  expect(await readOn('darwin', 'one\r\ntwo')).toBe('one\r\ntwo');
  expect(await readOn('win32', 'a lone \r stays')).toBe('a lone \r stays');
});

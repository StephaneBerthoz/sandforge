import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/** Press a button as a keyboard user does: the focus put on it, then Enter. */
export async function pressByKeyboard(page: Page, button: Locator): Promise<void> {
  await button.focus();
  await page.keyboard.press('Enter');
}

/** Ask a typed confirmation from `opener`, without the mouse: its field takes the keyboard. */
export async function askByKeyboard(page: Page, opener: Locator): Promise<void> {
  await pressByKeyboard(page, opener);
  await expect(page.getByTestId('danger-input')).toBeFocused();
}

/** Type `word` in the open confirmation, then Enter: it leaves the page. */
export async function confirmByKeyboard(page: Page, word: string): Promise<void> {
  await page.getByTestId('danger-input').focus();
  await page.keyboard.type(word);
  await expect(page.getByTestId('danger-confirm-btn')).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('danger-title')).toHaveCount(0);
}

/**
 * What says the act is under way holds the keyboard for as long as it lasts:
 * the button that asked stopped answering, or went, and the focus fell to
 * `<body>` until the outcome.
 */
export async function expectWorkFocused(line: Locator): Promise<void> {
  await expect(line).toBeFocused({ timeout: 10_000 });
}

/**
 * What says how the confirmed act went holds the keyboard, and the next Tab
 * goes on from it: on `<body>`, it started over at the top of the panel.
 */
export async function expectOutcomeFocused(outcome: Locator): Promise<void> {
  await expect(outcome).toBeFocused({ timeout: 10_000 });
}

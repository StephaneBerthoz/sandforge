import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * Press `button` with the keyboard on it, as Enter does: a click fired alone
 * leaves the focus where it was, and says nothing of where it goes next.
 */
export function pressFromTheKeyboard(button: HTMLElement): void {
  act(() => button.focus());
  fireEvent.click(button);
}

/**
 * Confirm the question on the page, `word` typed when it asks for one, and
 * wait until it has left: what waited behind it has the keyboard by then.
 */
export async function confirmFromTheKeyboard(word?: string): Promise<void> {
  if (word !== undefined) {
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: word } });
  }
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
  await waitFor(() => expect(screen.queryByTestId('danger-title')).toBeNull());
}

/** What holds the keyboard, by its test id: `null` when it fell to the page. */
export function keyboardOn(): string | null {
  const focused = document.activeElement;
  // A button that stopped answering has it no more in a browser, which jsdom does not follow.
  if (focused === null || focused === document.body || focused.matches(':disabled')) return null;
  return focused.getAttribute('data-testid') ?? focused.id ?? focused.tagName;
}

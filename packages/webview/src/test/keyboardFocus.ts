import { createElement } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect } from 'vitest';
import { useWorkFocus } from '../hooks/useOutcomeFocus';

/** The real one, under a test's fake timers too. */
const nextTurn = globalThis.setTimeout;

// A question the last test left on the page says it has gone a turn after the
// page is taken down: until then, what a test confirms or starts waits for it.
beforeEach(async () => {
  await new Promise<void>((resolve) => {
    nextTurn(resolve);
  });
});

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

/**
 * What holds the keyboard once the page has drawn something in the place of
 * what held it: a turn later than what a confirmation or a start waits for.
 */
export async function keyboardWentOnTo(): Promise<string | null> {
  await act(async () => undefined);
  return keyboardOn();
}

/** The next screen of an act: the line that says it is under way. */
const NextScreen = () => {
  const line = useWorkFocus<HTMLParagraphElement>('under way');
  return createElement('p', { ref: line, tabIndex: -1, 'data-testid': 'next-screen' });
};

/**
 * Whether the button just pressed handed the keyboard on: the screen that
 * says the act is under way, drawn by another component, takes it as it comes.
 */
export function nextScreenTakesTheKeyboard(): boolean {
  render(createElement(NextScreen));
  return keyboardOn() === 'next-screen';
}

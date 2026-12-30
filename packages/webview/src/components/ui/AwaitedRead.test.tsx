import { beforeAll, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { AwaitedRead } from './AwaitedRead';
import { keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { loadHintWords } from '../../hooks/useHintWords';

const read = {
  readingText: 'Reading the objects of DEV-SB…',
  reading: false,
  error: null,
  errorCode: null,
  onRetry: vi.fn(),
  testId: 'some-objects',
};

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('AwaitedRead', () => {
  it('says the list is being read, out loud too', () => {
    render(<AwaitedRead {...read} reading />);

    const said = screen.getByTestId('some-objects-reading');
    expect(said).toHaveTextContent('Reading the objects of DEV-SB…');
    expect(said).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says why the list could not be read, with what the code means, and reads it again on Retry', () => {
    const onRetry = vi.fn();
    render(
      <AwaitedRead
        {...read}
        error="INVALID_SESSION_ID: Session expired or invalid"
        errorCode="INVALID_SESSION_ID"
        onRetry={onRetry}
      />,
    );

    expect(screen.getByTestId('some-objects-error')).toHaveTextContent(
      'INVALID_SESSION_ID: Session expired or invalid',
    );
    expect(screen.getByTestId('error-hint')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('some-objects-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('says the reading alone while a list that failed is read again', () => {
    render(<AwaitedRead {...read} reading error="The org did not answer." />);

    expect(screen.getByTestId('some-objects-reading')).toBeInTheDocument();
    expect(screen.queryByTestId('some-objects-error')).toBeNull();
  });

  it('hands the keyboard of Retry to the line of its reading, then to why it failed again, or to what was read', async () => {
    const page = (now: { reading?: boolean; error?: string }, list = false) => (
      <>
        <AwaitedRead {...read} {...now} />
        {list && <input aria-label="Objects" data-testid="some-objects-list" />}
      </>
    );
    const { rerender } = render(page({ error: 'The org did not answer.' }));
    for (const answer of ['some-objects-error', 'some-objects-list']) {
      pressFromTheKeyboard(screen.getByTestId('some-objects-retry'));
      rerender(page({ reading: true }));
      expect(await keyboardWentOnTo()).toBe('some-objects-reading');

      if (answer === 'some-objects-error') rerender(page({ error: 'It did not answer again.' }));
      else rerender(page({}, true));
      expect(await keyboardWentOnTo()).toBe(answer);
    }
  });

  it('shows nothing once the list is read', () => {
    const { container } = render(<AwaitedRead {...read} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps the name a page gave the line of its reading', () => {
    render(<AwaitedRead {...read} reading readingTestId="some-objects-loading" />);
    expect(screen.getByTestId('some-objects-loading')).toBeInTheDocument();
  });
});

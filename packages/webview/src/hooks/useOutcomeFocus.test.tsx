import { StrictMode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { questionAsked, questionConfirmed, questionLeft, useOutcomeFocus } from './useOutcomeFocus';

/** A card that asks, and says how it went once `result` is known. */
function Card({
  result = null,
  asking = true,
  more = null,
}: {
  result?: string | null;
  asking?: boolean;
  more?: string | null;
}) {
  const heading = useOutcomeFocus<HTMLHeadingElement>(result);
  const under = useOutcomeFocus<HTMLHeadingElement>(more);
  return (
    <>
      {asking && <button>Remove</button>}
      <button>Elsewhere</button>
      {result !== null && (
        <h4 ref={heading} tabIndex={-1}>
          {result}
        </h4>
      )}
      {more !== null && (
        <h4 ref={under} tabIndex={-1}>
          {more}
        </h4>
      )}
    </>
  );
}

/** The question asked from the Remove button, confirmed and gone from the page. */
function confirmAndLeave(): void {
  const opener = screen.getByRole('button', { name: 'Remove' });
  opener.focus();
  questionAsked();
  // The dialog held the keyboard, and took it with it.
  opener.blur();
  questionConfirmed(opener);
}

afterEach(() => {
  // What a test left waiting is no other's: confirmed anew, then settled.
  questionConfirmed(null);
  render(<Card result="Settled" />);
  questionLeft(null);
  cleanup();
});

describe('useOutcomeFocus', () => {
  it('hands the keyboard to what says how it went, without scrolling to it', () => {
    const { rerender } = render(<Card />);
    confirmAndLeave();
    questionLeft(null);
    rerender(<Card asking={false} />);
    expect(document.activeElement).toBe(document.body);

    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    try {
      rerender(<Card asking={false} result="Removed 3 records" />);
      expect(document.activeElement).toBe(screen.getByRole('heading'));
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    } finally {
      focus.mockRestore();
    }
  });

  it('takes it from the button that asked, still on the page', () => {
    const { rerender } = render(<Card />);
    confirmAndLeave();
    questionLeft(screen.getByRole('button', { name: 'Remove' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove' }));

    rerender(<Card result="Removed 3 records" />);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });

  it('leaves it to the person who moved it meanwhile', () => {
    const { rerender } = render(<Card />);
    confirmAndLeave();
    questionLeft(null);
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());

    rerender(<Card asking={false} result="Removed 3 records" />);
    expect(document.activeElement).toBe(elsewhere);

    // Settled: a later outcome takes nothing either.
    act(() => elsewhere.blur());
    rerender(<Card asking={false} result="Removed 4 records" />);
    expect(document.activeElement).toBe(document.body);
  });

  it('waits for the question to leave, then goes to the first part that says it', () => {
    const { rerender } = render(<Card />);
    confirmAndLeave();
    rerender(<Card asking={false} result="Removed 3 records" more="Gave back 2 records" />);
    expect(document.activeElement).toBe(document.body);

    questionLeft(null);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Removed 3 records' }));
  });

  it('takes nothing for an outcome no confirmation waits for', () => {
    render(<Card result="Removed 3 records" />);
    expect(document.activeElement).toBe(document.body);
  });

  it('gives the keyboard back to the button of a question closed since, and to the outcome once that button is gone', () => {
    const { rerender } = render(<Card />);
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    confirmAndLeave();
    questionLeft(null);
    // The act goes on, and another question is asked meanwhile.
    questionAsked();
    rerender(<Card asking={false} result="Removed 3 records" />);
    expect(document.activeElement).toBe(document.body);
    questionLeft(elsewhere);
    expect(document.activeElement).toBe(elsewhere);

    elsewhere.blur();
    questionConfirmed(null);
    questionLeft(null);
    const gone = document.createElement('button');
    questionAsked();
    rerender(<Card asking={false} result="Removed 4 records" />);
    questionLeft(gone);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });

  it('goes to the title of a result whose parts, inside it, say theirs too', () => {
    /** A removal's result, what its sweep did said inside it. */
    function Part({ said }: { said: string }) {
      const heading = useOutcomeFocus<HTMLHeadingElement>(said);
      return (
        <h5 ref={heading} tabIndex={-1}>
          {said}
        </h5>
      );
    }
    function Whole({ said }: { said: string }) {
      const heading = useOutcomeFocus<HTMLHeadingElement>(said);
      return (
        <section>
          <h4 ref={heading} tabIndex={-1}>
            {said}
          </h4>
          <Part said="Swept 2 records" />
        </section>
      );
    }
    const { rerender } = render(<Card />);
    confirmAndLeave();
    questionLeft(null);
    rerender(<Whole said="Removed 3 records" />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Removed 3 records' }));

    // And the same when the question is still leaving as the result is drawn.
    rerender(<Card />);
    confirmAndLeave();
    rerender(<Whole said="Removed 4 records" />);
    questionLeft(null);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Removed 4 records' }));
  });

  it('takes it once under StrictMode, whose effects run twice', () => {
    const { rerender } = render(<Card />, { wrapper: StrictMode });
    confirmAndLeave();
    questionLeft(null);
    rerender(<Card asking={false} result="Removed 3 records" />);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });
});

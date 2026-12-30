import { StrictMode, useRef, type ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Button } from '../components/ui/Button';
import { keyboardOn, keyboardWentOnTo } from '../test/keyboardFocus';
import { useFocusOnChange } from './useFocusOnChange';
import {
  actStarted,
  heldButton,
  keyboardGoesOn,
  questionAsked,
  questionConfirmed,
  questionLeft,
  useOutcomeFocus,
  useWorkFocus,
} from './useOutcomeFocus';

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

describe('useWorkFocus', () => {
  /** A card that asks or starts, says what is under way, then how it went. */
  function Act({
    work = null,
    result = null,
    button = 'there',
    beside = null,
  }: {
    work?: string | null;
    result?: string | null;
    button?: 'there' | 'disabled' | 'gone';
    beside?: string | null;
  }) {
    const line = useWorkFocus<HTMLParagraphElement>(work);
    const second = useWorkFocus<HTMLParagraphElement>(beside);
    const heading = useOutcomeFocus<HTMLHeadingElement>(result);
    return (
      <section tabIndex={-1} aria-label="Step">
        {button !== 'gone' && <button disabled={button === 'disabled'}>Remove</button>}
        <button>Elsewhere</button>
        {work !== null && (
          <p ref={line} role="status" tabIndex={-1}>
            {work}
          </p>
        )}
        {beside !== null && (
          <p ref={second} role="status" tabIndex={-1}>
            {beside}
          </p>
        )}
        {result !== null && (
          <h4 ref={heading} tabIndex={-1}>
            {result}
          </h4>
        )}
      </section>
    );
  }

  const button = (name: string): HTMLElement => screen.getByRole('button', { name });
  const said = (text: string): HTMLElement => screen.getByText(text);

  it('holds the keyboard from the confirmation to the outcome, without scrolling to either', () => {
    const { rerender } = render(<Act />);
    const opener = button('Remove');
    confirmAndLeave();
    rerender(<Act button="disabled" work="Removing" />);
    expect(document.activeElement).toBe(document.body);

    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    try {
      questionLeft(opener);
      expect(document.activeElement).toBe(said('Removing'));
      rerender(<Act button="gone" result="Removed 3 records" />);
      expect(document.activeElement).toBe(screen.getByRole('heading'));
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }], [{ preventScroll: true }]]);
    } finally {
      focus.mockRestore();
    }
  });

  it('takes it from the line even while the button that asked still answers', () => {
    const { rerender } = render(<Act />);
    const opener = button('Remove');
    confirmAndLeave();
    rerender(<Act work="Removing" />);
    questionLeft(opener);
    expect(document.activeElement).toBe(said('Removing'));

    rerender(<Act work="Removing" result="Removed 3 records" />);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });

  it('takes it late, from the button or from nowhere, when what is under way is said late', () => {
    const { rerender } = render(<Act />);
    confirmAndLeave();
    questionLeft(button('Remove'));
    expect(document.activeElement).toBe(button('Remove'));
    rerender(<Act work="Removing" />);
    expect(document.activeElement).toBe(said('Removing'));

    // A button that stops answering loses the focus in a browser; jsdom leaves it there.
    rerender(<Act />);
    button('Remove').focus();
    actStarted();
    rerender(<Act button="disabled" work="Reading" />);
    expect(document.activeElement).toBe(said('Reading'));
  });

  it('leaves it to the person who moved it, and to the outcome once what they were on is gone', () => {
    const { rerender } = render(<Act />);
    confirmAndLeave();
    rerender(<Act button="gone" work="Removing" />);
    questionLeft(null);
    act(() => button('Elsewhere').focus());

    // The next stage of the act takes nothing from them, nor does its outcome.
    rerender(<Act button="gone" work="Stopping" />);
    expect(document.activeElement).toBe(button('Elsewhere'));
    rerender(<Act button="gone" result="Removed 3 records" />);
    expect(document.activeElement).toBe(button('Elsewhere'));

    // On the act's own Stop, which goes with it, the outcome has the keyboard.
    rerender(<Act work="Removing" />);
    button('Remove').focus();
    actStarted();
    rerender(<Act button="gone" result="Removed 4 records" />);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });

  it('takes nothing for an act neither confirmed nor started from the page', () => {
    render(<Act work="Removing" />);
    expect(document.activeElement).toBe(document.body);
  });

  it('goes to the first of two lines drawn at once, and stays there', () => {
    const { rerender } = render(<Act />);
    button('Remove').focus();
    actStarted();
    rerender(<Act button="gone" work="Removing" beside="Reading the org" />);
    expect(document.activeElement).toBe(said('Removing'));

    // And the same when the question is still leaving as both are drawn.
    rerender(<Act />);
    confirmAndLeave();
    rerender(<Act button="gone" work="Removing" beside="Reading the org" />);
    questionLeft(null);
    expect(document.activeElement).toBe(said('Removing'));
  });

  it('takes it from the step a wizard shows, which holds the line, then the outcome', () => {
    const { rerender } = render(<Act />);
    button('Remove').focus();
    actStarted();
    act(() => screen.getByRole('region', { name: 'Step' }).focus());
    rerender(<Act button="gone" work="Copying" />);
    expect(document.activeElement).toBe(said('Copying'));

    act(() => screen.getByRole('region', { name: 'Step' }).focus());
    rerender(<Act button="gone" result="Copied 3 records" />);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });

  it('is the line the outcome takes it from when the screen of the run had it already', () => {
    // A screen that takes the keyboard as it is drawn, and stays once refused.
    const Phase = ({ phase, refusal = null }: { phase: string; refusal?: string | null }) => {
      const screenRef = useRef<HTMLDivElement>(null);
      useFocusOnChange(screenRef, phase);
      useWorkFocus(phase === 'run' && refusal === null ? 'running' : null, screenRef);
      const why = useOutcomeFocus<HTMLHeadingElement>(refusal);
      return (
        <>
          {refusal !== null && (
            <h4 ref={why} tabIndex={-1}>
              {refusal}
            </h4>
          )}
          {phase === 'ask' && <button>Start</button>}
          <div ref={screenRef} tabIndex={-1} role="group" aria-label={phase} />
        </>
      );
    };
    const { rerender } = render(<Phase phase="ask" />);
    button('Start').focus();
    actStarted();
    rerender(<Phase phase="run" />);
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'run' }));
    rerender(<Phase phase="run" refusal="Refused" />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Refused' }));
  });

  it('gives it back to the line when a question asked meanwhile is closed and its button is gone', () => {
    const { rerender } = render(<Act />);
    const opener = button('Remove');
    confirmAndLeave();
    questionLeft(opener);
    questionAsked();
    opener.blur();
    rerender(<Act button="gone" work="Removing" />);
    questionLeft(opener);
    expect(document.activeElement).toBe(said('Removing'));
  });

  it('gives it back to the button of the act when its refusal asked again by itself, and is closed', () => {
    const { rerender } = render(<Act />);
    const opener = button('Remove');
    confirmAndLeave();
    rerender(<Act button="disabled" work="Restoring" />);
    questionLeft(opener);
    expect(document.activeElement).toBe(said('Restoring'));

    // The refusal: what was under way goes, and the question opens on no button.
    rerender(<Act />);
    questionAsked();
    questionLeft(null);
    expect(document.activeElement).toBe(button('Remove'));
  });

  it('keeps an act confirmed by a question as that question’s, started as it closes', () => {
    const { rerender } = render(<Act />);
    const opener = button('Remove');
    confirmAndLeave();
    actStarted();
    rerender(<Act work="Removing" />);
    questionLeft(opener);
    expect(document.activeElement).toBe(said('Removing'));
  });

  it('takes it once under StrictMode, whose effects run twice', () => {
    const { rerender } = render(<Act />, { wrapper: StrictMode });
    button('Remove').focus();
    actStarted();
    rerender(<Act button="gone" work="Removing" />);
    expect(document.activeElement).toBe(said('Removing'));
  });
});

/** A read that failed, its Retry between a heading and a button that stay. */
const page = (part: ReactNode) => (
  <StrictMode>
    <h2 tabIndex={-1} data-testid="title">
      What is read
    </h2>
    <button data-testid="before">Before</button>
    <div>{part}</div>
    <button data-testid="after">After</button>
  </StrictMode>
);
const retry = (
  <div>
    <p>It could not be read.</p>
    <Button ref={keyboardGoesOn} data-testid="retry">
      Retry
    </Button>
  </div>
);
const reading = (
  <p ref={keyboardGoesOn} role="status" tabIndex={-1} data-testid="reading">
    Reading…
  </p>
);

/** Draw `part`, the keyboard on the element of `testId`. */
function drawn(part: ReactNode, testId: string): (next: ReactNode) => void {
  const { rerender } = render(page(part));
  act(() => screen.getByTestId(testId).focus());
  return (next) => rerender(page(next));
}

describe('keyboardGoesOn', () => {
  it('goes from Retry to the line that says the reading, then to the first control of what was read', async () => {
    const redraw = drawn(retry, 'retry');
    redraw(reading);
    expect(await keyboardWentOnTo()).toBe('reading');
    redraw(
      <ul>
        <li>
          <input type="hidden" />
          <button disabled>Not yet</button>
          <button tabIndex={-1}>Not a stop of Tab</button>
          <input data-testid="first" aria-label="Filter" />
        </li>
      </ul>,
    );
    expect(await keyboardWentOnTo()).toBe('first');
  });

  it('goes to why it failed again, said before its Retry', async () => {
    const redraw = drawn(reading, 'reading');
    redraw(
      <div role="alert" tabIndex={-1} data-testid="refusal">
        <button>Copy</button>
      </div>,
    );
    expect(await keyboardWentOnTo()).toBe('refusal');
  });

  it('goes on to what comes next when nothing took its place, never back to the top', async () => {
    const redraw = drawn(retry, 'retry');
    redraw(null);
    expect(await keyboardWentOnTo()).toBe('after');
  });

  it('goes back to what stood just before when nothing follows', async () => {
    const last = (part: ReactNode) => (
      <>
        <button>First</button>
        <button data-testid="just-before">Just before</button>
        <div>{part}</div>
      </>
    );
    const { rerender } = render(last(retry));
    act(() => screen.getByTestId('retry').focus());
    rerender(last(null));
    expect(await keyboardWentOnTo()).toBe('just-before');
  });

  it('goes to nothing hidden, closed or set aside', async () => {
    const redraw = drawn(retry, 'retry');
    redraw(
      <>
        <div hidden>
          <button>Hidden</button>
        </div>
        <div aria-hidden="true">
          <button>Not said</button>
        </div>
        <div inert>
          <button>Set aside</button>
        </div>
        <h3 tabIndex={-1} data-testid="found">
          Found
        </h3>
      </>,
    );
    expect(await keyboardWentOnTo()).toBe('found');
  });

  it('stays in the dialog that held it, on the part of it that takes the keyboard', async () => {
    const dialog = (part: ReactNode) =>
      page(
        <div role="dialog" aria-label="Question" tabIndex={-1} data-testid="dialog">
          {part}
        </div>,
      );
    const { rerender } = render(dialog(retry));
    act(() => screen.getByTestId('retry').focus());
    rerender(dialog(null));
    expect(await keyboardWentOnTo()).toBe('dialog');
  });

  it('takes the keyboard from nobody: neither from elsewhere, nor from what took it as the page redrew', async () => {
    const redraw = drawn(retry, 'before');
    redraw(reading);
    expect(await keyboardWentOnTo()).toBe('before');

    act(() => screen.getByTestId('reading').focus());
    redraw(null);
    act(() => screen.getByTestId('title').focus());
    expect(await keyboardWentOnTo()).toBe('title');
  });

  it('leaves the keyboard on an element that stays, drawn again', async () => {
    const focused = vi.fn();
    const redraw = drawn(retry, 'retry');
    screen.getByTestId('retry').addEventListener('focus', focused);
    redraw(retry);
    expect(await keyboardWentOnTo()).toBe('retry');
    expect(focused).not.toHaveBeenCalled();
    expect(keyboardOn()).toBe('retry');
  });
});

describe('heldButton', () => {
  it('answers its clicks while nothing holds it', () => {
    const start = vi.fn();
    const props = heldButton(start, { busy: false });
    expect(props).toEqual({
      disabled: false,
      'aria-disabled': undefined,
      'aria-busy': undefined,
      onClick: start,
    });
  });

  it('says it is busy and ignores its clicks while its work goes on, never disabled, which loses the keyboard', () => {
    const props = heldButton(vi.fn(), { busy: true, unavailable: true });
    expect(props).toEqual({
      disabled: false,
      'aria-disabled': true,
      'aria-busy': true,
      onClick: undefined,
    });
  });

  it('is disabled while it has nothing to act on', () => {
    expect(heldButton(vi.fn(), { busy: false, unavailable: true }).disabled).toBe(true);
  });
});

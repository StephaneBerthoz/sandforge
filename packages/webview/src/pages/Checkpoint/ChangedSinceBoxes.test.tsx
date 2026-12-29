import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import {
  ChangedSinceBoxes,
  NOTHING_ACCEPTED,
  outdatedAcceptances,
  sinceAccepted,
  sinceWaits,
} from './ChangedSinceBoxes';

const MASKED = { fields: ['Contact.Email', 'Contact.Phone'], at: '2026-10-22T14:09:00.000Z' };
const ERASED = { objects: ['Case', 'Contact'], at: '2026-10-23T08:00:00.000Z' };
const WORDS = {
  masked: (fields: string, at: string) => `masked ${fields} on ${at}`,
  acceptUnmask: 'accept the values',
  erased: (objects: string, at: string) => `erased from ${objects} on ${at}`,
  acceptErased: 'accept the person',
};

function renderBoxes(since: Parameters<typeof sinceWaits>[0], accepted = NOTHING_ACCEPTED) {
  const onAccepted = vi.fn();
  const { container } = render(
    <ChangedSinceBoxes
      since={since}
      accepted={accepted}
      onAccepted={onAccepted}
      words={WORDS}
      testId="run"
    />,
  );
  return { onAccepted, container };
}

describe('the boxes of what DataOps masked or erased since', () => {
  it('say nothing, wait for nothing and send nothing where DataOps changed nothing', () => {
    expect(renderBoxes({}).container).toBeEmptyDOMElement();
    expect(sinceWaits({}, NOTHING_ACCEPTED)).toBe(false);
    // A box ticked for what is no longer shown is not sent.
    expect(sinceAccepted({}, { unmask: MASKED.at, erased: ERASED.at })).toEqual({});
  });

  it('name what each is about and are ticked one by one, neither standing for the other', () => {
    const since = { maskedSince: MASKED, erasedSince: ERASED };
    const [unmask, erased] = [MASKED.at, ERASED.at];
    const { onAccepted } = renderBoxes(since, { unmask });
    expect(screen.getByTestId('run-masked-since')).toHaveTextContent(
      'masked Contact.Email and Contact.Phone on Oct 22, 2026',
    );
    expect(screen.getByTestId('run-erased-since')).toHaveTextContent(
      'erased from Case and Contact',
    );
    expect(screen.getByLabelText('accept the values')).toBeChecked();
    // Ticked for this list, or never ticked: nothing unticked either.
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByLabelText('accept the person'));
    expect(onAccepted).toHaveBeenCalledWith({ unmask, erased });
    fireEvent.click(screen.getByLabelText('accept the values'));
    expect(onAccepted).toHaveBeenLastCalledWith({});

    expect(sinceWaits(since, { unmask })).toBe(true);
    expect(sinceWaits(since, { erased })).toBe(true);
    expect(sinceWaits(since, { unmask, erased })).toBe(false);
    expect(sinceAccepted(since, { unmask })).toEqual({ acceptUnmask: true, maskedShownAt: unmask });
    expect(sinceAccepted(since, { unmask, erased })).toEqual({
      acceptUnmask: true,
      maskedShownAt: unmask,
      acceptErased: true,
      erasedShownAt: erased,
    });
  });

  it('find a box ticked under a list read again since unticked, and send nothing for it', () => {
    const accepted = { unmask: MASKED.at, erased: ERASED.at };
    const later = '2026-10-24T09:00:00.000Z';
    const since = {
      maskedSince: { fields: ['Contact.Email', 'Contact.Phone', 'Lead.Email'], at: later },
      erasedSince: ERASED,
      erasedInTarget: { objects: ['Lead'], at: later },
    };

    renderBoxes(since, accepted);

    expect(screen.getByLabelText('accept the values')).not.toBeChecked();
    expect(screen.getByLabelText('accept the person')).not.toBeChecked();
    // Each says why: unticked without a word, the box looked never ticked.
    expect(screen.getByTestId('run-unmask-unticked')).toHaveTextContent(
      'This box was unticked: what DataOps masked has changed since you ticked it.',
    );
    expect(screen.getByTestId('run-erased-unticked')).toHaveTextContent(
      'This box was unticked: what DataOps erased has changed since you ticked it.',
    );
    expect(outdatedAcceptances(since, accepted)).toEqual(accepted);
    expect(outdatedAcceptances(since, { unmask: later, erased: later })).toEqual({});
    expect(sinceWaits(since, accepted)).toBe(true);
    expect(sinceAccepted(since, accepted)).toEqual({});
    expect(sinceAccepted(since, { unmask: later, erased: later })).toEqual({
      acceptUnmask: true,
      maskedShownAt: later,
      acceptErased: true,
      erasedShownAt: later,
    });
  });
});

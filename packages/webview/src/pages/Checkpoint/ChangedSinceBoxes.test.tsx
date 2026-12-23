import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import {
  ChangedSinceBoxes,
  NOTHING_ACCEPTED,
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
    expect(sinceAccepted({}, { unmask: true, erased: true })).toEqual({});
  });

  it('name what each is about and are ticked one by one, neither standing for the other', () => {
    const since = { maskedSince: MASKED, erasedSince: ERASED };
    const { onAccepted } = renderBoxes(since, { unmask: true, erased: false });
    expect(screen.getByTestId('run-masked-since')).toHaveTextContent(
      'masked Contact.Email and Contact.Phone on Oct 22, 2026',
    );
    expect(screen.getByTestId('run-erased-since')).toHaveTextContent(
      'erased from Case and Contact',
    );
    expect(screen.getByLabelText('accept the values')).toBeChecked();
    fireEvent.click(screen.getByLabelText('accept the person'));
    expect(onAccepted).toHaveBeenCalledWith({ unmask: true, erased: true });

    expect(sinceWaits(since, { unmask: true, erased: false })).toBe(true);
    expect(sinceWaits(since, { unmask: false, erased: true })).toBe(true);
    expect(sinceWaits(since, { unmask: true, erased: true })).toBe(false);
    expect(sinceAccepted(since, { unmask: true, erased: false })).toEqual({ acceptUnmask: true });
    expect(sinceAccepted(since, { unmask: true, erased: true })).toEqual({
      acceptUnmask: true,
      acceptErased: true,
    });
  });
});

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { SyncAlreadyCopiedLine } from './SyncAlreadyCopiedLine';

describe('SyncAlreadyCopiedLine', () => {
  it('says what a run left, and what a simulated one would leave, as an earlier run copied it', () => {
    const { rerender } = render(<SyncAlreadyCopiedLine count={2} testId="copied" />);
    expect(screen.getByTestId('copied').textContent).toBe(
      '2 records already copied by an earlier run of this configuration, left as they were.',
    );

    rerender(<SyncAlreadyCopiedLine count={1} simulated testId="copied" />);
    expect(screen.getByTestId('copied').textContent).toBe(
      '1 already copied by an earlier run of this configuration, left as it is.',
    );
  });

  it('says that a run that anonymizes leaves them as they are, never of those an earlier run linked', () => {
    const { rerender } = render(<SyncAlreadyCopiedLine count={2} anonymizes testId="copied" />);
    expect(screen.getByTestId('copied').textContent).toBe(
      '2 records already copied by an earlier run of this configuration, left as they were. ' +
        "This run doesn't anonymize them: if that earlier run didn't either, they keep the " +
        "source's personal data. Delete what that run created, from the history, and run this " +
        'again, or mask them in the target in DataOps.',
    );

    rerender(<SyncAlreadyCopiedLine count={1} simulated anonymizes testId="copied" />);
    expect(screen.getByTestId('copied').textContent).toContain(
      "This run doesn't anonymize it: if that earlier run didn't either, it keeps",
    );

    rerender(<SyncAlreadyCopiedLine count={1} linked anonymizes testId="copied" />);
    expect(screen.getByTestId('copied').textContent).not.toContain('anonymize');
  });
});

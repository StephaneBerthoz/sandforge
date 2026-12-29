import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MaskingsAhead } from '@sandforge/shared';

import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { MaskingsAheadNote, type MaskingsAheadNoteProps } from './MaskingsAheadNote';

function show(maskings?: MaskingsAhead, read: Partial<MaskingsAheadNoteProps['read']> = {}) {
  return render(
    <MaskingsAheadNote
      read={{ data: maskings ? { maskings } : {}, loading: false, error: null, ...read }}
      org="UAT"
      testId="ahead"
    />,
  );
}

const said = (): string[] =>
  [...screen.getByTestId('ahead').querySelectorAll('li')].map((line) => line.textContent ?? '');

const ACCOUNTS: MaskingsAhead = {
  inClear: [
    { objectApiName: 'Contact', records: 1200, along: 1150 },
    { objectApiName: 'Lead', records: 1 },
  ],
  forgotten: true,
  slices: [{ setId: 'set-1', maskAgain: 1200, readAgain: 3 }],
  neverRead: [{ setId: 'set-1', objectApiName: 'Contact', records: 1 }],
};

describe('MaskingsAheadNote', () => {
  it('says how many records come back in clear, those that come with their account apart, and what becomes of each masking', () => {
    show(ACCOUNTS);

    expect(said()).toEqual([
      'Contact: up to 1,200 records come back in clear: a masking left stopped on UAT had gone ' +
        'past them. 1,150 of them come back with the record they hang from, as contacts with ' +
        'their account.',
      'Lead: up to 1 record comes back in clear: a masking left stopped on UAT had gone past it.',
      expect.stringMatching(/^Where that masking stopped is then forgotten/),
      expect.stringMatching(/^The masking in slices set-1 masks 1,200 records again once resumed/),
      expect.stringMatching(
        /^The masking in slices set-1, held to a filter, reads 3 records again/,
      ),
      expect.stringMatching(/^Contact: up to 1 record comes back that the masking in slices set-1/),
    ]);
  });

  it('says what could not be read, and that the act would stop', () => {
    show({
      inClear: [],
      unread: [{ objectApiName: 'Contact', reason: 'no access' }],
      stops: 'Close what holds the file',
      failed: 'the org did not answer',
    });

    expect(said()).toEqual([
      expect.stringContaining('Contact: which records come back with the others could not be read'),
      expect.stringContaining('Close what holds the file. Then start this again.'),
      expect.stringContaining('was not read whole (the org did not answer)'),
    ]);
  });

  it('says it is reading, then nothing where no masking is concerned, and warns when the read failed', () => {
    const { unmount } = show(undefined, { data: null, loading: true });
    expect(screen.getByTestId('ahead-reading').textContent).toContain('left stopped on UAT');
    unmount();

    const none = show();
    expect(none.container.childElementCount).toBe(0);
    none.unmount();

    show(undefined, { data: null, error: 'the session has expired' });
    expect(screen.getByTestId('ahead-unanswered').textContent).toContain(
      'could not be read (the session has expired). They may come back in clear',
    );
  });

  it('says it in the language of the interface', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    show(ACCOUNTS);
    try {
      await act(() => i18n.changeLanguage('fr'));
      expect(said()[1]).toBe(
        "Lead : jusqu'à 1 enregistrement revient en clair : un masquage arrêté sur UAT l'avait " +
          'déjà traité.',
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });
});

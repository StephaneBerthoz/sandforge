import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import fr from '../i18n/locales/fr.json';
import { rawKeysOnScreen, startAsAPanel } from '../i18n/testing/panelStart';
import { loadRunNotes, useRunNoteText } from './useRunNotes';

/*
 * A run's lines as a panel says them, with the words it starts with: those of
 * the lines are fetched by the first results drawn, and are on their way here.
 */
let panel: ReturnType<typeof startAsAPanel>;
beforeAll(() => {
  // Alone on its way: a loader that did not name it would show its keys.
  panel = startAsAPanel(['common-rowNote']);
});
afterEach(cleanup);
afterAll(async () => {
  panel.putBack();
  await i18n.changeLanguage('en');
});

/** A row the target refused, the run's own note after what the target said. */
const REFUSED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access';
const LINE = `${REFUSED} ${en.common.rowNote.notSentWithAnother}`;

function Line() {
  const noteText = useRunNoteText();
  return <p data-testid="line">{noteText(LINE)}</p>;
}

describe('the lines of a run before and after their words are in', () => {
  it('says them as they came, no key among them, then in the interface language', async () => {
    render(<Line />);
    expect(screen.getByTestId('line').textContent).toBe(LINE);
    expect(rawKeysOnScreen()).toEqual([]);

    panel.letGo();
    await act(async () => {
      await loadRunNotes();
    });
    expect(screen.getByTestId('line').textContent).toBe(LINE);
    expect(rawKeysOnScreen()).toEqual([]);

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    expect(screen.getByTestId('line').textContent).toBe(
      `${REFUSED} ${fr.common.rowNote.notSentWithAnother}`,
    );
  });
});

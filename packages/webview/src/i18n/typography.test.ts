import { afterEach, describe, expect, it, vi } from 'vitest';

import i18n from './index';
import de from './locales/de.json';
import fr from './locales/fr.json';
import ja from './locales/ja.json';
import { frenchSpaces, semicolon, settleStops, withColon } from './typography';

const BUNDLES: Record<string, Record<string, unknown>> = { de, fr, ja };

async function speak(lng: string): Promise<void> {
  if (!i18n.hasResourceBundle(lng, 'translation')) {
    i18n.addResourceBundle(lng, 'translation', BUNDLES[lng], true, true);
  }
  await i18n.changeLanguage(lng);
}

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the sentence of someone else, put in one of ours', () => {
  const stopped = (error: string) =>
    i18n.t('sync.simulation.stoppedAt', { object: 'Account', error });

  it('ends once, whether or not it brought its own full stop', async () => {
    const once =
      'The simulation stopped at Account: Nothing was written. A run would stop there too.';
    expect(stopped('Nothing was written.')).toBe(once);
    expect(stopped('Nothing was written')).toBe(once);

    await speak('fr');
    expect(stopped('Nothing was written.')).not.toMatch(/\.\s*\./u);
    await speak('ja');
    expect(stopped('何も書き込まれていません。')).not.toMatch(/。\s*[。.]/u);
  });

  it('keeps the mark it ends with: a question, an ellipsis', () => {
    expect(stopped('Is the org awake?')).toContain('Is the org awake? A run');
    expect(stopped('Loading…')).toContain('Loading… A run');
  });

  it('gives up its full stop before a comma, a colon or a closing bracket', () => {
    expect(settleStops('Not read (Session expired.): kept', { why: 'Session expired.' })).toBe(
      'Not read (Session expired): kept',
    );
    expect(settleStops('読み取れません（期限切れ。）', { said: '期限切れ。' })).toBe(
      '読み取れません（期限切れ）',
    );
  });

  it('leaves alone a name that ends with a full stop, a path and an ellipsis', () => {
    expect(settleStops('Copied into Acme Inc., then read', { org: 'Acme Inc.' })).toBe(
      'Copied into Acme Inc., then read',
    );
    expect(settleStops('Copied into Acme Inc..', { org: 'Acme Inc.' })).toBe(
      'Copied into Acme Inc.',
    );
    expect(settleStops('Open ../runs/a.json: it says why', { path: '../runs/a.json' })).toBe(
      'Open ../runs/a.json: it says why',
    );
    expect(settleStops('Not read (and so on...)', { why: 'and so on...' })).toBe(
      'Not read (and so on...)',
    );
  });
});

describe('the spaces of a French sentence', () => {
  it('do not break before a colon, a mark, a closing quote or a unit', () => {
    expect(frenchSpaces('Stockage : 0,05 Mo sur 12 % ; encore ?')).toBe(
      'Stockage\u00a0: 0,05\u00a0Mo sur 12\u00a0%\u202f; encore\u202f?',
    );
    expect(frenchSpaces('Choisissez « Relancer » !')).toBe(
      'Choisissez «\u00a0Relancer\u00a0»\u202f!',
    );
    expect(frenchSpaces('dans 30 s')).toBe('dans 30\u00a0s');
  });

  it('leave a filter, a time and an ordinary space as written', () => {
    for (const text of ["Status != 'Closed'", 'à 12:30', '3 objets sur 12', "3 s'ajoutent"]) {
      expect(frenchSpaces(text)).toBe(text);
    }
  });

  it('reach every text of the panel in French, and none in another language', async () => {
    // The panel as it starts, without the plain spaces of the other tests.
    i18n.off('initialized');
    vi.resetModules();
    await import('./index');

    await speak('fr');
    expect(i18n.t('sync.simulation.stoppedAt', { object: 'Lead', error: 'x' })).toContain(
      'Lead\u00a0: x',
    );
    await speak('de');
    expect(i18n.t('sync.simulation.stoppedAt', { object: 'Lead', error: 'x' })).not.toMatch(
      /[\u00a0\u202f]/u,
    );
  });
});

describe('withColon', () => {
  it('writes the colon after a label as the interface language does', async () => {
    expect(withColon('Processed')).toBe('Processed:');
    await speak('fr');
    expect(withColon('Traités')).toBe('Traités\u00a0:');
    await speak('de');
    expect(withColon('Verarbeitet')).toBe('Verarbeitet:');
  });
});

describe('semicolon', () => {
  it('sets a space before the mark in French, and none elsewhere', () => {
    expect(['un', 'deux'].join(semicolon('fr'))).toBe('un\u202f; deux');
    expect(['one', 'two'].join(semicolon('en'))).toBe('one; two');
    expect(['eins', 'zwei'].join(semicolon('de'))).toBe('eins; zwei');
  });
});
